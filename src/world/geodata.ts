import * as THREE from 'three';
import { CORRIDOR_BOUNDS, GEOGRAPHIC_ORIGIN, worldToGeographic } from './georeference';

interface ElevationMetadata {
  version: number;
  bounds: typeof CORRIDOR_BOUNDS;
  projection: string;
  origin: typeof GEOGRAPHIC_ORIGIN;
  grid: {
    columns: number;
    rows: number;
    sampleSpacingDegrees: number;
    pixelReference: string;
    encoding: string;
    noData: number;
  };
  dataFile: string;
  compression: string;
}

interface SatelliteMapMetadata {
  version: number;
  sourceLayer: string;
  license: string;
  image: string;
  imageWidth: number;
  imageHeight: number;
  worldRect: {
    minX: number;
    minZ: number;
    width: number;
    height: number;
  };
}

let metadata: ElevationMetadata | null = null;
let heights: Int16Array | null = null;
let loading: Promise<void> | null = null;
let satelliteMapLoading: Promise<{ texture: THREE.Texture; worldRect: THREE.Vector4 }> | null = null;

export function corridorAssetUrl(path: string): string {
  return `${import.meta.env.BASE_URL}data/corridor/${path}`;
}

export async function fetchGzip(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load map data (${response.status} ${response.statusText}): ${url}`);
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser does not support gzip map-data decompression.');
  const compressed = await response.arrayBuffer();
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

export function loadGeographicTerrain(): Promise<void> {
  if (heights) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    const response = await fetch(corridorAssetUrl('elevation.json'));
    if (!response.ok) throw new Error(`Failed to load corridor elevation metadata (${response.status} ${response.statusText}).`);
    const data = (await response.json()) as ElevationMetadata;
    if (
      data.version !== 1 ||
      data.projection !== 'WGS84 / UTM zone 46N' ||
      data.compression !== 'gzip' ||
      data.grid.encoding !== 'little-endian signed int16 decimetres' ||
      data.grid.pixelReference !== 'cell-center' ||
      data.grid.columns !== 3960 ||
      data.grid.rows !== 5760 ||
      data.grid.noData !== -32768 ||
      data.origin.longitude !== GEOGRAPHIC_ORIGIN.longitude ||
      data.origin.latitude !== GEOGRAPHIC_ORIGIN.latitude ||
      data.origin.worldX !== GEOGRAPHIC_ORIGIN.worldX ||
      data.origin.worldZ !== GEOGRAPHIC_ORIGIN.worldZ
    ) {
      throw new Error('Corridor elevation metadata is incompatible with this game build.');
    }
    const buffer = await fetchGzip(corridorAssetUrl(data.dataFile));
    const expectedBytes = data.grid.columns * data.grid.rows * Int16Array.BYTES_PER_ELEMENT;
    if (buffer.byteLength !== expectedBytes) {
      throw new Error(`Corridor elevation grid has ${buffer.byteLength} bytes; expected ${expectedBytes}.`);
    }
    metadata = data;
    heights = new Int16Array(buffer);
  })().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function loadSatelliteMap(maxTextureSize = 8192): Promise<{ texture: THREE.Texture; worldRect: THREE.Vector4 }> {
  if (satelliteMapLoading) return satelliteMapLoading;
  satelliteMapLoading = (async () => {
    if (!Number.isInteger(maxTextureSize) || maxTextureSize < 1) {
      throw new RangeError(`Invalid GPU maximum texture size: ${maxTextureSize}.`);
    }
    const response = await fetch(corridorAssetUrl('satellite.json'));
    if (!response.ok) throw new Error(`Failed to load satellite imagery metadata (${response.status} ${response.statusText}).`);
    const data = (await response.json()) as SatelliteMapMetadata;
    const { minX, minZ, width, height } = data.worldRect;
    if (
      data.version !== 1 ||
      data.sourceLayer !== 's2cloudless-2025_3857' ||
      data.license !== 'CC BY-NC-SA 4.0' ||
      data.image !== 'satellite.jpg' ||
      !Number.isInteger(data.imageWidth) ||
      !Number.isInteger(data.imageHeight) ||
      data.imageWidth <= 0 ||
      data.imageHeight <= 0 ||
      ![minX, minZ, width, height].every(Number.isFinite) ||
      width <= 0 ||
      height <= 0
    ) {
      throw new Error('Satellite imagery metadata is incompatible with this game build.');
    }
    let texture = await new THREE.TextureLoader().loadAsync(corridorAssetUrl(data.image));
    if (texture.image.width !== data.imageWidth || texture.image.height !== data.imageHeight) {
      texture.dispose();
      throw new Error('Satellite imagery dimensions do not match the corridor metadata.');
    }
    if (texture.image.width > maxTextureSize || texture.image.height > maxTextureSize) {
      const scale = maxTextureSize / Math.max(texture.image.width, texture.image.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(texture.image.width * scale));
      canvas.height = Math.max(1, Math.floor(texture.image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        texture.dispose();
        throw new Error('Could not create a canvas to fit satellite imagery to this GPU.');
      }
      context.drawImage(texture.image, 0, 0, canvas.width, canvas.height);
      texture.dispose();
      texture = new THREE.CanvasTexture(canvas);
    }
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = 8;
    texture.needsUpdate = true;
    return { texture, worldRect: new THREE.Vector4(minX, minZ, width, height) };
  })().catch((error: unknown) => {
    satelliteMapLoading = null;
    throw error;
  });
  return satelliteMapLoading;
}

export function sampleGeographicHeight(x: number, z: number): number | null {
  if (!metadata || !heights) return null;
  const coordinate = worldToGeographic(x, z);
  const { west, south, east, north } = metadata.bounds;
  if (coordinate.longitude < west || coordinate.longitude > east || coordinate.latitude < south || coordinate.latitude > north) return null;

  const { columns, rows, sampleSpacingDegrees, noData } = metadata.grid;
  const fx = Math.max(0, Math.min(columns - 1, (coordinate.longitude - west) / sampleSpacingDegrees - 0.5));
  const fy = Math.max(0, Math.min(rows - 1, (north - coordinate.latitude) / sampleSpacingDegrees - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(columns - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = heights[y0 * columns + x0];
  const b = heights[y0 * columns + x1];
  const c = heights[y1 * columns + x0];
  const d = heights[y1 * columns + x1];
  if (a === noData || b === noData || c === noData || d === noData) return null;
  const top = a + (b - a) * tx;
  const bottom = c + (d - c) * tx;
  return (top + (bottom - top) * ty) * 0.1;
}
