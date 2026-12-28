#!/usr/bin/env python3
"""Download a bounded Sentinel-2 tile set and build a UTM-aligned terrain atlas."""

from __future__ import annotations

import concurrent.futures
import json
import math
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image

sys.dont_write_bytecode = True

from prepare_corridor_data import EAST, NORTH, SOUTH, WEST, ORIGIN_LAT, ORIGIN_LON, ORIGIN_WORLD_X, ORIGIN_WORLD_Z, project_utm, to_world


ZOOM = 13
TILE_SIZE = 256
MAX_TILE_BYTES = 256 * 1024
MAX_DOWNLOAD_BYTES = 300_000_000
MAX_DERIVED_IMAGE_BYTES = 200_000_000
STORAGE_LIMIT_BYTES = 1_500_000_000
LAYER = "s2cloudless-2025_3857"
CAPABILITIES_URL = "https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml"
TILE_URL = f"https://tiles.maps.eox.at/wmts/1.0.0/{LAYER}/default/g/{ZOOM}/{{y}}/{{x}}.jpg"
LICENSE = "CC BY-NC-SA 4.0"
LICENSE_URL = "https://creativecommons.org/licenses/by-nc-sa/4.0/"
SOURCE_NAME = "EOX Sentinel-2 cloudless 2025 (modified Copernicus Sentinel data)"
TMP_ROOT = Path("/tmp/flightgame-phase1-corridor")
TILE_CACHE = TMP_ROOT / "satellite-2025-z13"
OUTPUT_DIR = Path("public/data/corridor")
OUTPUT_IMAGE = OUTPUT_DIR / "satellite.jpg"
OUTPUT_METADATA = OUTPUT_DIR / "satellite.json"

NS = {"ows": "http://www.opengis.net/ows/1.1", "wmts": "http://www.opengis.net/wmts/1.0"}


def run_curl(url: str, output: Path, max_bytes: int) -> tuple[int, str, int]:
    result = subprocess.run(
        [
            "curl",
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--max-time",
            "45",
            "--max-filesize",
            str(max_bytes),
            "--output",
            str(output),
            "--write-out",
            "%{http_code}\\n%{content_type}\\n%{size_download}\\n",
            url,
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        output.unlink(missing_ok=True)
        raise RuntimeError(f"Download failed ({result.returncode}) for {url}: {result.stderr.strip()}")
    try:
        status, content_type, size = result.stdout.strip().splitlines()
        return int(status), content_type, int(float(size))
    except (ValueError, TypeError) as error:
        output.unlink(missing_ok=True)
        raise RuntimeError(f"Could not validate response metadata for {url}: {result.stdout!r}") from error


def storage_bytes() -> int:
    roots = (TMP_ROOT, OUTPUT_DIR, Path("dist/data/corridor"))
    files: set[Path] = set()
    for root in roots:
        if root.is_file():
            files.add(root)
        elif root.is_dir():
            files.update(path for path in root.rglob("*") if path.is_file())
    return sum(path.stat().st_size for path in files)


def verify_provider_metadata() -> int:
    metadata_path = TMP_ROOT / "eox-wmts-capabilities.xml"
    status, content_type, size = run_curl(CAPABILITIES_URL, metadata_path, 1_000_000)
    if status != 200 or "xml" not in content_type.lower():
        raise RuntimeError(f"Unexpected EOX capabilities response: {status} {content_type}")
    root = ET.parse(metadata_path).getroot()
    layer = next(
        (
            item
            for item in root.findall(".//wmts:Layer", NS)
            if item.findtext("ows:Identifier", namespaces=NS) == LAYER
        ),
        None,
    )
    if layer is None:
        raise RuntimeError(f"EOX WMTS does not advertise the requested {LAYER} layer.")
    layer_xml = ET.tostring(layer, encoding="unicode").lower()
    if "creativecommons.org/licenses/by-nc-sa/4.0" not in layer_xml:
        raise RuntimeError("EOX imagery license metadata changed; refusing to download imagery.")
    tile_format = layer.findtext("wmts:Format", namespaces=NS)
    if tile_format != "image/jpeg":
        raise RuntimeError(f"Unexpected EOX imagery tile format: {tile_format}")
    return size


def tile_index(longitude: float, latitude: float) -> tuple[int, int]:
    count = 1 << ZOOM
    x = math.floor((longitude + 180.0) / 360.0 * count)
    lat_radians = math.radians(latitude)
    y = math.floor((1.0 - math.asinh(math.tan(lat_radians)) / math.pi) * 0.5 * count)
    return x, y


def download_tile(x: int, y: int) -> tuple[Path, int, bool]:
    path = TILE_CACHE / f"{x}_{y}.jpg"
    if path.is_file():
        size = path.stat().st_size
        with Image.open(path) as image:
            if image.size == (TILE_SIZE, TILE_SIZE) and size <= MAX_TILE_BYTES:
                return path, size, False
        raise RuntimeError(f"Invalid cached imagery tile: {path}")

    temporary = path.with_suffix(".part")
    url = TILE_URL.format(x=x, y=y)
    status, content_type, size = run_curl(url, temporary, MAX_TILE_BYTES)
    if status != 200 or content_type.lower().split(";")[0] != "image/jpeg" or size <= 0:
        temporary.unlink(missing_ok=True)
        raise RuntimeError(f"Unexpected EOX tile response: {status} {content_type} {url}")
    with Image.open(temporary) as image:
        if image.size != (TILE_SIZE, TILE_SIZE):
            temporary.unlink(missing_ok=True)
            raise RuntimeError(f"Unexpected tile dimensions {image.size} for {url}")
        image.verify()
    temporary.replace(path)
    return path, size, True


def project_world_to_geographic(x: float, z: float) -> tuple[float, float]:
    semi_major = 6378137.0
    flattening = 1 / 298.257223563
    eccentricity_squared = flattening * (2 - flattening)
    second_eccentricity_squared = eccentricity_squared / (1 - eccentricity_squared)
    scale = 0.9996
    eccentricity = math.sqrt(eccentricity_squared)
    e1 = (1 - math.sqrt(1 - eccentricity_squared)) / (1 + math.sqrt(1 - eccentricity_squared))
    meridian_a0 = 1 - eccentricity_squared / 4 - 3 * eccentricity_squared**2 / 64 - 5 * eccentricity_squared**3 / 256
    origin_east, origin_north = project_utm(ORIGIN_LON, ORIGIN_LAT)
    east = origin_east + x - ORIGIN_WORLD_X - 500000
    north = (origin_north + ORIGIN_WORLD_Z - z) / scale
    mu = north / (semi_major * meridian_a0)
    e1_squared = e1 * e1
    footpoint = (
        mu
        + (3 * e1 / 2 - 27 * e1**3 / 32) * math.sin(2 * mu)
        + (21 * e1_squared / 16 - 55 * e1**4 / 32) * math.sin(4 * mu)
        + (151 * e1**3 / 96) * math.sin(6 * mu)
        + (1097 * e1**4 / 512) * math.sin(8 * mu)
    )
    sin_phi, cos_phi, tan_phi = math.sin(footpoint), math.cos(footpoint), math.tan(footpoint)
    c1 = second_eccentricity_squared * cos_phi * cos_phi
    t1 = tan_phi * tan_phi
    n1 = semi_major / math.sqrt(1 - eccentricity_squared * sin_phi * sin_phi)
    r1 = semi_major * (1 - eccentricity_squared) / (1 - eccentricity_squared * sin_phi * sin_phi) ** 1.5
    d = east / (n1 * scale)
    latitude = footpoint - (n1 * tan_phi / r1) * (
        d**2 / 2
        - (5 + 3 * t1 + 10 * c1 - 4 * c1**2 - 9 * second_eccentricity_squared) * d**4 / 24
        + (61 + 90 * t1 + 298 * c1 + 45 * t1**2 - 252 * second_eccentricity_squared - 3 * c1**2) * d**6 / 720
    )
    longitude = math.radians(93) + (
        d
        - (1 + 2 * t1 + c1) * d**3 / 6
        + (5 - 2 * c1 + 28 * t1 - 3 * c1**2 + 8 * second_eccentricity_squared + 24 * t1**2) * d**5 / 120
    ) / cos_phi
    return math.degrees(longitude), math.degrees(latitude)


def source_pixel(longitude: float, latitude: float, tile_min_x: int, tile_min_y: int) -> tuple[float, float]:
    count = 1 << ZOOM
    x = (longitude + 180.0) / 360.0 * count * TILE_SIZE - tile_min_x * TILE_SIZE
    lat_radians = math.radians(latitude)
    y = (1.0 - math.asinh(math.tan(lat_radians)) / math.pi) * 0.5 * count * TILE_SIZE - tile_min_y * TILE_SIZE
    return x, y


def make_mesh(tile_min_x: int, tile_min_y: int, min_x: float, min_z: float, max_x: float, max_z: float, width: int, height: int) -> list:
    mesh = []
    columns = 96
    rows = 96

    def map_point(px: int, py: int) -> tuple[float, float]:
        world_x = min_x + (px / width) * (max_x - min_x)
        world_z = min_z + (py / height) * (max_z - min_z)
        longitude, latitude = project_world_to_geographic(world_x, world_z)
        return source_pixel(longitude, latitude, tile_min_x, tile_min_y)

    for row in range(rows):
        y0 = row * height // rows
        y1 = (row + 1) * height // rows
        for column in range(columns):
            x0 = column * width // columns
            x1 = (column + 1) * width // columns
            upper_left = map_point(x0, y0)
            upper_right = map_point(x1, y0)
            lower_left = map_point(x0, y1)
            lower_right = map_point(x1, y1)
            # Pillow's mesh quad points are ordered upper-left, lower-left,
            # lower-right, upper-right (not row-major).
            mesh.append(
                (
                    (x0, y0, x1, y1),
                    (
                        upper_left[0],
                        upper_left[1],
                        lower_left[0],
                        lower_left[1],
                        lower_right[0],
                        lower_right[1],
                        upper_right[0],
                        upper_right[1],
                    ),
                )
            )
    return mesh


def main() -> int:
    rebuild = len(sys.argv) == 2 and sys.argv[1] == "--rebuild-atlas"
    if len(sys.argv) > 1 and not rebuild:
        raise ValueError("The only supported option is --rebuild-atlas.")
    if (OUTPUT_IMAGE.exists() or OUTPUT_METADATA.exists()) and not rebuild:
        raise FileExistsError("Refusing to overwrite an existing corridor imagery asset.")
    initial_storage = storage_bytes()
    if initial_storage + MAX_DOWNLOAD_BYTES + MAX_DERIVED_IMAGE_BYTES > STORAGE_LIMIT_BYTES:
        raise ValueError(f"Imagery acquisition could exceed the 1.5 GB storage limit ({initial_storage} bytes already present).")
    TMP_ROOT.mkdir(parents=True, exist_ok=True)
    TILE_CACHE.mkdir(parents=True, exist_ok=True)
    capabilities_bytes = verify_provider_metadata()

    min_x, min_y = tile_index(WEST, NORTH)
    max_x, max_y = tile_index(EAST, SOUTH)
    tile_jobs = [(x, y) for y in range(min_y, max_y + 1) for x in range(min_x, max_x + 1)]
    worst_case = len(tile_jobs) * MAX_TILE_BYTES
    if worst_case > MAX_DOWNLOAD_BYTES:
        raise ValueError(f"Tile count could exceed the download guard: {len(tile_jobs)} tiles, {worst_case} bytes.")
    if len(tile_jobs) != 1040:
        raise ValueError(f"Corridor tile coverage changed unexpectedly: {len(tile_jobs)} tiles.")

    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(download_tile, x, y) for x, y in tile_jobs]
        for future in concurrent.futures.as_completed(futures):
            results.append(future.result())
    tile_bytes = sum(size for _, size, _ in results)
    downloaded_tile_bytes = sum(size for _, size, downloaded in results if downloaded)
    if downloaded_tile_bytes + capabilities_bytes > MAX_DOWNLOAD_BYTES:
        raise ValueError(f"Imagery download exceeded its 300 MB budget: {downloaded_tile_bytes + capabilities_bytes} bytes.")
    current_storage = storage_bytes()
    if current_storage + MAX_DERIVED_IMAGE_BYTES > STORAGE_LIMIT_BYTES:
        raise ValueError(f"Downloaded imagery leaves insufficient room under the 1.5 GB storage limit ({current_storage} bytes).")

    mosaic = Image.new("RGB", ((max_x - min_x + 1) * TILE_SIZE, (max_y - min_y + 1) * TILE_SIZE))
    for x, y in tile_jobs:
        with Image.open(TILE_CACHE / f"{x}_{y}.jpg") as tile:
            mosaic.paste(tile.convert("RGB"), ((x - min_x) * TILE_SIZE, (y - min_y) * TILE_SIZE))

    corners = [to_world(WEST, NORTH), to_world(EAST, NORTH), to_world(WEST, SOUTH), to_world(EAST, SOUTH)]
    min_world_x = min(point[0] for point in corners)
    max_world_x = max(point[0] for point in corners)
    min_world_z = min(point[1] for point in corners)
    max_world_z = max(point[1] for point in corners)
    width = 4096
    height = round(width * (max_world_z - min_world_z) / (max_world_x - min_world_x))
    atlas = mosaic.transform(
        (width, height),
        Image.Transform.MESH,
        make_mesh(min_x, min_y, min_world_x, min_world_z, max_world_x, max_world_z, width, height),
        resample=Image.Resampling.BICUBIC,
    )
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    image_temp = OUTPUT_IMAGE.with_suffix(".jpg.part")
    atlas.save(image_temp, "JPEG", quality=91, subsampling=0, optimize=True)
    image_bytes = image_temp.stat().st_size
    if image_bytes > MAX_DERIVED_IMAGE_BYTES:
        image_temp.unlink(missing_ok=True)
        raise ValueError(f"Derived satellite atlas exceeded its storage budget: {image_bytes} bytes.")
    image_temp.replace(OUTPUT_IMAGE)

    metadata = {
        "version": 1,
        "source": SOURCE_NAME,
        "sourceLayer": LAYER,
        "sourceUrl": "https://cloudless.eox.at/",
        "capabilitiesUrl": CAPABILITIES_URL,
        "license": LICENSE,
        "licenseUrl": LICENSE_URL,
        "attribution": "Sentinel-2 cloudless 2025 by EOX IT Services GmbH; contains modified Copernicus Sentinel data 2025; CC BY-NC-SA 4.0.",
        "projection": "WGS84 / UTM zone 46N",
        "tileZoom": ZOOM,
        "tileCount": len(tile_jobs),
        "tileBytes": tile_bytes,
        "capabilitiesBytes": capabilities_bytes,
        "image": OUTPUT_IMAGE.name,
        "imageBytes": image_bytes,
        "imageWidth": width,
        "imageHeight": height,
        "worldRect": {
            "minX": min_world_x,
            "minZ": min_world_z,
            "width": max_world_x - min_world_x,
            "height": max_world_z - min_world_z,
        },
    }
    metadata_temp = OUTPUT_METADATA.with_suffix(".json.part")
    metadata_temp.write_text(json.dumps(metadata, indent=2) + "\n")
    metadata_temp.replace(OUTPUT_METADATA)
    final_storage = storage_bytes()
    if final_storage > STORAGE_LIMIT_BYTES:
        raise ValueError(f"Temporary/derived storage exceeded 1.5 GB: {final_storage} bytes.")
    print(
        json.dumps(
            {
                "tileCount": len(tile_jobs),
                "capabilitiesBytes": capabilities_bytes,
                "tileBytes": tile_bytes,
                "downloadedTileBytes": downloaded_tile_bytes,
                "downloadBytes": capabilities_bytes + downloaded_tile_bytes,
                "derivedImageBytes": image_bytes,
                "imageDimensions": [width, height],
                "storageBytes": final_storage,
                "license": LICENSE,
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
