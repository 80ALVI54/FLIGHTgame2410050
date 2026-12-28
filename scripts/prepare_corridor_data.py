#!/usr/bin/env python3
"""Create corridor-only terrain and OSM streaming assets from approved sources."""

from __future__ import annotations

import gzip
import json
import math
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image


WEST, SOUTH, EAST, NORTH = 91.4, 21.1, 92.5, 22.7
GRID_STEP = 1 / 3600
GRID_COLS = round((EAST - WEST) / GRID_STEP)
GRID_ROWS = round((NORTH - SOUTH) / GRID_STEP)
TILE_SIZE = 2_000
ORIGIN_LON, ORIGIN_LAT = 91.8344348, 22.333778
ORIGIN_WORLD_X, ORIGIN_WORLD_Z = 8500.0, 13500.0
CITY_EXCLUSION_RADIUS = 450.0
DEFAULT_SOURCE_DIR = Path("/tmp/flightgame-phase1-corridor/source")
DEFAULT_OUTPUT_DIR = Path("public/data/corridor")

DEM_PATTERN = "Copernicus_DSM_COG_10_N{lat:02d}_00_E{lon:03d}_00_DEM.tif"


def read_varint(data: memoryview, offset: int) -> tuple[int, int]:
    value = 0
    shift = 0
    while True:
        byte = data[offset]
        offset += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, offset
        shift += 7


def zigzag(value: int) -> int:
    return (value >> 1) ^ -(value & 1)


def fields(data: bytes | memoryview):
    view = memoryview(data)
    offset = 0
    while offset < len(view):
        key, offset = read_varint(view, offset)
        number, wire = key >> 3, key & 7
        if wire == 0:
            value, offset = read_varint(view, offset)
            yield number, wire, value
        elif wire == 1:
            yield number, wire, view[offset : offset + 8]
            offset += 8
        elif wire == 2:
            length, offset = read_varint(view, offset)
            yield number, wire, view[offset : offset + length]
            offset += length
        elif wire == 5:
            yield number, wire, view[offset : offset + 4]
            offset += 4
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire}")


def packed_varints(data: memoryview, signed: bool = False) -> list[int]:
    values = []
    offset = 0
    while offset < len(data):
        value, offset = read_varint(data, offset)
        values.append(zigzag(value) if signed else value)
    return values


def decode_blob(data: bytes) -> bytes:
    raw = None
    compressed = None
    for number, wire, value in fields(data):
        if number == 1 and wire == 2:
            raw = bytes(value)
        elif number == 3 and wire == 2:
            compressed = bytes(value)
    if raw is not None:
        return raw
    if compressed is not None:
        import zlib

        return zlib.decompress(compressed)
    raise ValueError("OSM PBF blob has no supported raw or zlib payload")


def unpack_header(data: bytes) -> tuple[str, int]:
    kind = ""
    size = 0
    for number, wire, value in fields(data):
        if number == 1 and wire == 2:
            kind = bytes(value).decode("ascii")
        elif number == 3 and wire == 0:
            size = int(value)
    return kind, size


def string_table(data: memoryview) -> list[str]:
    return [bytes(value).decode("utf-8", errors="replace") for number, wire, value in fields(data) if number == 1 and wire == 2]


def decode_tags(keys: list[int], values: list[int], strings: list[str]) -> dict[str, str]:
    return {strings[k]: strings[v] for k, v in zip(keys, values)}


def unpack_node(data: memoryview, strings: list[str], granularity: int, lat_offset: int, lon_offset: int):
    node_id = lat = lon = 0
    keys: list[int] = []
    values: list[int] = []
    for number, wire, value in fields(data):
        if number in (1, 8, 9) and wire == 0:
            decoded = zigzag(int(value))
            if number == 1:
                node_id = decoded
            elif number == 8:
                lat = decoded
            else:
                lon = decoded
        elif number == 2 and wire == 2:
            keys = packed_varints(value)
        elif number == 3 and wire == 2:
            values = packed_varints(value)
    return node_id, (lon_offset + granularity * lon) * 1e-9, (lat_offset + granularity * lat) * 1e-9, decode_tags(keys, values, strings)


def unpack_dense_nodes(data: memoryview, granularity: int, lat_offset: int, lon_offset: int, nodes: dict[int, tuple[float, float]]) -> int:
    id_deltas: list[int] = []
    lat_deltas: list[int] = []
    lon_deltas: list[int] = []
    kv_data: list[int] = []
    for number, wire, value in fields(data):
        if number in (1, 8, 9, 10) and wire == 2:
            parsed = packed_varints(value, signed=number != 10)
            if number == 1:
                id_deltas = parsed
            elif number == 8:
                lat_deltas = parsed
            elif number == 9:
                lon_deltas = parsed
            else:
                kv_data = parsed
    node_id = lat = lon = 0
    tag_offset = 0
    for id_delta, lat_delta, lon_delta in zip(id_deltas, lat_deltas, lon_deltas):
        node_id += id_delta
        lat += lat_delta
        lon += lon_delta
        nodes[node_id] = (
            (lon_offset + granularity * lon) * 1e-9,
            (lat_offset + granularity * lat) * 1e-9,
        )
        while tag_offset < len(kv_data) and kv_data[tag_offset] != 0:
            tag_offset += 2
        tag_offset += 1
    return len(id_deltas)


def unpack_way(data: memoryview, strings: list[str]) -> tuple[dict[str, str], list[int]]:
    keys: list[int] = []
    values: list[int] = []
    ref_deltas: list[int] = []
    for number, wire, value in fields(data):
        if number == 2 and wire == 2:
            keys = packed_varints(value)
        elif number == 3 and wire == 2:
            values = packed_varints(value)
        elif number == 8 and wire == 2:
            ref_deltas = packed_varints(value, signed=True)
    refs = []
    ref = 0
    for delta in ref_deltas:
        ref += delta
        refs.append(ref)
    return decode_tags(keys, values, strings), refs


def parse_pbf(path: Path):
    nodes: dict[int, tuple[float, float]] = {}
    ways: list[tuple[dict[str, str], list[int]]] = []
    with path.open("rb") as stream:
        while size_bytes := stream.read(4):
            if len(size_bytes) != 4:
                raise ValueError("Truncated PBF blob header")
            header_size = struct.unpack(">I", size_bytes)[0]
            header_data = stream.read(header_size)
            if len(header_data) != header_size:
                raise ValueError("Truncated PBF blob header")
            kind, blob_size = unpack_header(header_data)
            blob_data = stream.read(blob_size)
            if len(blob_data) != blob_size:
                raise ValueError("Truncated PBF blob")
            if kind != "OSMData":
                continue
            block = decode_blob(blob_data)
            strings: list[str] = []
            groups: list[memoryview] = []
            granularity = 100
            lat_offset = lon_offset = 0
            for number, wire, value in fields(block):
                if number == 1 and wire == 2:
                    strings = string_table(value)
                elif number == 2 and wire == 2:
                    groups.append(value)
                elif number == 17 and wire == 0:
                    granularity = int(value)
                elif number == 19 and wire == 0:
                    lat_offset = zigzag(int(value))
                elif number == 20 and wire == 0:
                    lon_offset = zigzag(int(value))
            for group in groups:
                for number, wire, value in fields(group):
                    if number == 1 and wire == 2:
                        node_id, lon, lat, _ = unpack_node(value, strings, granularity, lat_offset, lon_offset)
                        nodes[node_id] = (lon, lat)
                    elif number == 2 and wire == 2:
                        unpack_dense_nodes(value, granularity, lat_offset, lon_offset, nodes)
                    elif number == 3 and wire == 2:
                        ways.append(unpack_way(value, strings))
    return nodes, ways


def project_utm(lon: float, lat: float) -> tuple[float, float]:
    a = 6378137.0
    f = 1 / 298.257223563
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    k0 = 0.9996
    p = math.radians(lat)
    l = math.radians(lon - 93)
    s, c, t = math.sin(p), math.cos(p), math.tan(p)
    n = a / math.sqrt(1 - e2 * s * s)
    t2, c2, aa = t * t, ep2 * c * c, c * l
    m = a * (
        (1 - e2 / 4 - 3 * e2**2 / 64 - 5 * e2**3 / 256) * p
        - (3 * e2 / 8 + 3 * e2**2 / 32 + 45 * e2**3 / 1024) * math.sin(2 * p)
        + (15 * e2**2 / 256 + 45 * e2**3 / 1024) * math.sin(4 * p)
        - 35 * e2**3 / 3072 * math.sin(6 * p)
    )
    east = 500000 + k0 * n * (
        aa
        + (1 - t2 + c2) * aa**3 / 6
        + (5 - 18 * t2 + t2**2 + 72 * c2 - 58 * ep2) * aa**5 / 120
    )
    north = k0 * (
        m
        + n
        * t
        * (
            aa**2 / 2
            + (5 - t2 + 9 * c2 + 4 * c2**2) * aa**4 / 24
            + (61 - 58 * t2 + t2**2 + 600 * c2 - 330 * ep2) * aa**6 / 720
        )
    )
    return east, north


ORIGIN_EAST, ORIGIN_NORTH = project_utm(ORIGIN_LON, ORIGIN_LAT)


def to_world(lon: float, lat: float) -> tuple[float, float]:
    east, north = project_utm(lon, lat)
    return ORIGIN_WORLD_X + east - ORIGIN_EAST, ORIGIN_WORLD_Z - (north - ORIGIN_NORTH)


def clip_segment(a: tuple[float, float], b: tuple[float, float], bounds: tuple[float, float, float, float]):
    xmin, ymin, xmax, ymax = bounds
    dx, dy = b[0] - a[0], b[1] - a[1]
    low, high = 0.0, 1.0
    for p, q in ((-dx, a[0] - xmin), (dx, xmax - a[0]), (-dy, a[1] - ymin), (dy, ymax - a[1])):
        if abs(p) < 1e-12:
            if q < 0:
                return None
            continue
        r = q / p
        if p < 0:
            low = max(low, r)
        else:
            high = min(high, r)
        if low > high:
            return None
    return (a[0] + low * dx, a[1] + low * dy), (a[0] + high * dx, a[1] + high * dy)


def clipped_lines(points: list[tuple[float, float]], bounds: tuple[float, float, float, float]):
    paths: list[list[tuple[float, float]]] = []
    current: list[tuple[float, float]] = []
    for a, b in zip(points, points[1:]):
        clipped = clip_segment(a, b, bounds)
        if clipped is None:
            if len(current) > 1:
                paths.append(current)
            current = []
            continue
        start, end = clipped
        if current and math.dist(current[-1], start) < 1e-8:
            current.append(end)
        else:
            if len(current) > 1:
                paths.append(current)
            current = [start, end]
    if len(current) > 1:
        paths.append(current)
    return paths


def clip_polygon(points: list[tuple[float, float]], bounds: tuple[float, float, float, float]):
    xmin, ymin, xmax, ymax = bounds
    polygon = points[:-1] if len(points) > 1 and points[0] == points[-1] else points[:]
    edges = (
        (lambda p: p[0] >= xmin, lambda a, b: (xmin, a[1] + (b[1] - a[1]) * (xmin - a[0]) / (b[0] - a[0]))),
        (lambda p: p[0] <= xmax, lambda a, b: (xmax, a[1] + (b[1] - a[1]) * (xmax - a[0]) / (b[0] - a[0]))),
        (lambda p: p[1] >= ymin, lambda a, b: (a[0] + (b[0] - a[0]) * (ymin - a[1]) / (b[1] - a[1]), ymin)),
        (lambda p: p[1] <= ymax, lambda a, b: (a[0] + (b[0] - a[0]) * (ymax - a[1]) / (b[1] - a[1]), ymax)),
    )
    for inside, intersection in edges:
        if not polygon:
            break
        output = []
        previous = polygon[-1]
        for current in polygon:
            if inside(current):
                if not inside(previous):
                    output.append(intersection(previous, current))
                output.append(current)
            elif inside(previous):
                output.append(intersection(previous, current))
            previous = current
        polygon = output
    if len(polygon) < 3:
        return []
    return polygon + [polygon[0]]


def split_world_line(points: list[tuple[float, float]], tile_paths: dict):
    for a, b in zip(points, points[1:]):
        min_tx, max_tx = math.floor(min(a[0], b[0]) / TILE_SIZE), math.floor(max(a[0], b[0]) / TILE_SIZE)
        min_tz, max_tz = math.floor(min(a[1], b[1]) / TILE_SIZE), math.floor(max(a[1], b[1]) / TILE_SIZE)
        for tx in range(min_tx, max_tx + 1):
            for tz in range(min_tz, max_tz + 1):
                cell_bounds = (tx * TILE_SIZE, tz * TILE_SIZE, (tx + 1) * TILE_SIZE, (tz + 1) * TILE_SIZE)
                clipped = clip_segment(a, b, cell_bounds)
                if clipped is None or math.dist(*clipped) < 0.1:
                    continue
                paths = tile_paths[(tx, tz)]
                start, end = clipped
                if paths and math.dist(paths[-1][-1], start) < 0.1:
                    paths[-1].append(end)
                else:
                    paths.append([start, end])


def parse_width(value: str | None, fallback: float, max_width: float) -> float:
    if value:
        match = re.search(r"\d+(?:\.\d+)?", value)
        if match:
            return min(max(float(match.group()), 1.5), max_width)
    return fallback


def build_dem(source_dir: Path, output_dir: Path, byte_budget: int) -> dict:
    grid = np.full((GRID_ROWS, GRID_COLS), -32768, dtype="<i2")
    tile_dir = source_dir / "copernicus"
    for lat0 in (21, 22):
        for lon0 in (91, 92):
            path = tile_dir / DEM_PATTERN.format(lat=lat0, lon=lon0)
            if not path.is_file():
                raise FileNotFoundError(f"Missing approved Copernicus tile: {path}")
            source = np.asarray(Image.open(path), dtype=np.float32)
            if source.shape != (3600, 3600):
                raise ValueError(f"Unexpected DEM dimensions in {path}: {source.shape}")
            dest_x0 = max(0, round((lon0 - WEST) / GRID_STEP))
            dest_x1 = min(GRID_COLS, round((lon0 + 1 - WEST) / GRID_STEP))
            dest_y0 = max(0, round((NORTH - (lat0 + 1)) / GRID_STEP))
            dest_y1 = min(GRID_ROWS, round((NORTH - lat0) / GRID_STEP))
            src_x0 = dest_x0 - round((lon0 - WEST) / GRID_STEP)
            src_y0 = dest_y0 - round((NORTH - (lat0 + 1)) / GRID_STEP)
            crop = source[src_y0 : src_y0 + dest_y1 - dest_y0, src_x0 : src_x0 + dest_x1 - dest_x0]
            encoded = np.rint(crop * 10)
            if np.any(encoded < -32767) or np.any(encoded > 32767):
                raise ValueError(f"Elevation outside decimetre encoding range in {path}")
            grid[dest_y0:dest_y1, dest_x0:dest_x1] = encoded.astype("<i2")

    if np.any(grid == -32768):
        raise ValueError("DEM crop contains missing pixels")
    encoded = gzip.compress(grid.tobytes(order="C"), compresslevel=6, mtime=0)
    metadata = {
        "version": 1,
        "bounds": {"west": WEST, "south": SOUTH, "east": EAST, "north": NORTH},
        "projection": "WGS84 / UTM zone 46N",
        "origin": {"longitude": ORIGIN_LON, "latitude": ORIGIN_LAT, "worldX": ORIGIN_WORLD_X, "worldZ": ORIGIN_WORLD_Z},
        "grid": {"columns": GRID_COLS, "rows": GRID_ROWS, "sampleSpacingDegrees": GRID_STEP, "pixelReference": "cell-center", "encoding": "little-endian signed int16 decimetres", "noData": -32768},
        "dataFile": "elevation.dat",
        "compression": "gzip",
        "compressedBytes": len(encoded),
    }
    metadata_json = json.dumps(metadata, separators=(",", ":")) + "\n"
    if len(encoded) + len(metadata_json.encode()) > byte_budget:
        raise ValueError("Elevation asset would exceed the remaining 1.5 GB temporary/derived-storage budget")
    (output_dir / "elevation.dat").write_bytes(encoded)
    (output_dir / "elevation.json").write_text(metadata_json)
    return metadata


def build_osm(source_dir: Path, output_dir: Path, byte_budget: int) -> dict:
    pbf = source_dir / "Coxs_Bazar_Chattogram_Corridor.osm.pbf"
    if not pbf.is_file():
        raise FileNotFoundError(f"Missing approved corridor OSM extract: {pbf}")
    nodes, ways = parse_pbf(pbf)
    node_count = len(nodes)
    bounds = (WEST, SOUTH, EAST, NORTH)
    chattogram = to_world(91.8344348, 22.333778)
    urban_centers = (
        (91.8344348, 22.333778, 2_500),
        (91.9812464, 21.4420039, 2_000),
        (92.2217498, 22.1972889, 1_800),
        (92.2155989, 22.5001158, 1_500),
    )
    urban_world = [(to_world(lon, lat), radius) for lon, lat, radius in urban_centers]
    chunks: dict[tuple[int, int], dict[str, list]] = defaultdict(lambda: {"roads": [], "rivers": [], "buildings": []})
    counts = {"ways": len(ways), "roads": 0, "riverWays": 0, "buildings": 0, "buildingWaysRejectedOutsideUrbanAreas": 0}

    for tags, refs in ways:
        is_road = "highway" in tags and tags.get("highway") not in ("proposed", "construction", "abandoned")
        waterway = tags.get("waterway", "")
        is_river = waterway in ("river", "stream", "canal", "drain", "ditch", "riverbank") or tags.get("natural") == "water"
        is_building = "building" in tags and tags.get("building") != "no"
        if not (is_road or is_river or is_building):
            continue
        coordinates = [nodes.get(ref) for ref in refs]
        if any(point is None for point in coordinates):
            continue
        geo_points = [(float(lon), float(lat)) for lon, lat in coordinates if lon is not None and lat is not None]
        if len(geo_points) < 2:
            continue

        if is_building and len(geo_points) >= 4 and geo_points[0] == geo_points[-1]:
            clipped = clip_polygon(geo_points, bounds)
            if len(clipped) < 4:
                continue
            world = [to_world(lon, lat) for lon, lat in clipped]
            center_x = sum(point[0] for point in world[:-1]) / (len(world) - 1)
            center_z = sum(point[1] for point in world[:-1]) / (len(world) - 1)
            near_urban_area = any(math.hypot(center_x - center[0], center_z - center[1]) <= radius for center, radius in urban_world)
            if not near_urban_area or math.hypot(center_x - chattogram[0], center_z - chattogram[1]) < CITY_EXCLUSION_RADIUS:
                counts["buildingWaysRejectedOutsideUrbanAreas"] += 1
                continue
            levels = parse_width(tags.get("building:levels"), 2.0, 18.0)
            height = parse_width(tags.get("height"), levels * 3.1, 55.0)
            tx, tz = math.floor(center_x / TILE_SIZE), math.floor(center_z / TILE_SIZE)
            chunks[(tx, tz)]["buildings"].append({"p": [round(v, 1) for point in world for v in point], "h": round(height, 1)})
            counts["buildings"] += 1
            continue

        for clipped_line in clipped_lines(geo_points, bounds):
            if len(clipped_line) < 2:
                continue
            world_line = [to_world(lon, lat) for lon, lat in clipped_line]
            if is_road:
                highway = tags.get("highway", "road")
                width_defaults = {"motorway": 13, "trunk": 11, "primary": 9, "secondary": 7, "tertiary": 6, "residential": 4.5, "unclassified": 4, "service": 3.5, "track": 3, "path": 1.5, "footway": 1.5}
                paths: dict = defaultdict(list)
                split_world_line(world_line, paths)
                for (tx, tz), paths_for_tile in paths.items():
                    for path in paths_for_tile:
                        chunks[(tx, tz)]["roads"].append({"c": highway, "w": width_defaults.get(highway, 4), "p": [round(v, 1) for point in path for v in point]})
                counts["roads"] += 1
            if is_river:
                fallback_width = 16.0 if waterway in ("river", "riverbank") else 5.0
                width = parse_width(tags.get("width"), fallback_width, 60.0)
                paths = defaultdict(list)
                split_world_line(world_line, paths)
                for (tx, tz), paths_for_tile in paths.items():
                    for path in paths_for_tile:
                        chunks[(tx, tz)]["rivers"].append({"w": width, "p": [round(v, 1) for point in path for v in point]})
                counts["riverWays"] += 1

    nodes.clear()
    osm_dir = output_dir / "osm"
    chunk_dir = osm_dir / "chunks"
    chunk_dir.mkdir(parents=True, exist_ok=True)
    tile_names = []
    total_bytes = 0
    for (tx, tz), chunk in sorted(chunks.items()):
        name = f"{tx}_{tz}.dat"
        path = chunk_dir / name
        payload = json.dumps(chunk, separators=(",", ":"), ensure_ascii=True).encode()
        compressed = gzip.compress(payload, compresslevel=6, mtime=0)
        if total_bytes + len(compressed) > byte_budget:
            raise ValueError("OSM chunks would exceed the remaining 1.5 GB temporary/derived-storage budget")
        path.write_bytes(compressed)
        total_bytes += len(compressed)
        tile_names.append(f"{tx}_{tz}")

    index = {
        "version": 1,
        "tileSizeMeters": TILE_SIZE,
        "compression": "gzip",
        "projection": "WGS84 / UTM zone 46N",
        "origin": {"longitude": ORIGIN_LON, "latitude": ORIGIN_LAT, "worldX": ORIGIN_WORLD_X, "worldZ": ORIGIN_WORLD_Z},
        "bounds": {"west": WEST, "south": SOUTH, "east": EAST, "north": NORTH},
        "chunks": tile_names,
        "attribution": "© OpenStreetMap contributors, openstreetmap.org/copyright",
    }
    index_json = json.dumps(index, separators=(",", ":")) + "\n"
    if total_bytes + len(index_json.encode()) > byte_budget:
        raise ValueError("OSM index would exceed the remaining 1.5 GB temporary/derived-storage budget")
    (osm_dir / "index.json").write_text(index_json)
    counts["chunks"] = len(tile_names)
    counts["compressedBytes"] = total_bytes
    counts["nodeCoordinates"] = node_count
    return counts


def main() -> int:
    source_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SOURCE_DIR
    output_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUTPUT_DIR
    source_total = sum(path.stat().st_size for path in source_dir.rglob("*") if path.is_file())
    if source_total > 500_000_000:
        raise ValueError(f"Source data is over the approved 500 MB download limit: {source_total} bytes")
    if output_dir.exists() and any(output_dir.iterdir()):
        raise FileExistsError(f"Refusing to overwrite existing data in {output_dir}")
    prior_derived = 0
    source_root = source_dir.resolve()
    output_root = output_dir.resolve()
    for path in source_root.parent.rglob("*"):
        if not path.is_file():
            continue
        resolved = path.resolve()
        if source_root in resolved.parents or output_root in resolved.parents or resolved == output_root:
            continue
        prior_derived += path.stat().st_size
    byte_budget = 1_500_000_000 - prior_derived
    if byte_budget <= 0:
        raise ValueError(f"Existing temporary/derived data already uses {prior_derived} bytes of the 1.5 GB limit")
    output_dir.mkdir(parents=True, exist_ok=True)
    elevation = build_dem(source_dir, output_dir, byte_budget)
    current_bytes = sum(path.stat().st_size for path in output_dir.rglob("*") if path.is_file())
    osm = build_osm(source_dir, output_dir, byte_budget - current_bytes)
    derived_total = sum(path.stat().st_size for path in output_dir.rglob("*") if path.is_file())
    if prior_derived + derived_total > 1_500_000_000:
        raise ValueError(f"Temporary/derived storage exceeds the approved 1.5 GB limit: {prior_derived + derived_total} bytes")
    print(json.dumps({"sourceBytes": source_total, "priorDerivedBytes": prior_derived, "derivedBytes": derived_total, "temporaryDerivedTotalBytes": prior_derived + derived_total, "elevation": elevation, "osm": osm}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
