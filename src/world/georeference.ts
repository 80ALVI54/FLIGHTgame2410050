export const CORRIDOR_BOUNDS = { west: 91.4, south: 21.1, east: 92.5, north: 22.7 };
export const GEOGRAPHIC_ORIGIN = {
  longitude: 91.8344348,
  latitude: 22.333778,
  worldX: 8500,
  worldZ: 13500,
};

export interface GeographicCoordinate {
  longitude: number;
  latitude: number;
}

interface UtmCoordinate {
  east: number;
  north: number;
}

const SEMI_MAJOR = 6378137;
const FLATTENING = 1 / 298.257223563;
const ECCENTRICITY_SQUARED = FLATTENING * (2 - FLATTENING);
const SECOND_ECCENTRICITY_SQUARED = ECCENTRICITY_SQUARED / (1 - ECCENTRICITY_SQUARED);
const SCALE = 0.9996;
const CENTRAL_MERIDIAN = 93;
const E1 = (1 - Math.sqrt(1 - ECCENTRICITY_SQUARED)) / (1 + Math.sqrt(1 - ECCENTRICITY_SQUARED));
const MERIDIAN_A0 = 1 - ECCENTRICITY_SQUARED / 4 - (3 * ECCENTRICITY_SQUARED ** 2) / 64 - (5 * ECCENTRICITY_SQUARED ** 3) / 256;
const MERIDIAN_A2 = (3 * ECCENTRICITY_SQUARED) / 8 + (3 * ECCENTRICITY_SQUARED ** 2) / 32 + (45 * ECCENTRICITY_SQUARED ** 3) / 1024;
const MERIDIAN_A4 = (15 * ECCENTRICITY_SQUARED ** 2) / 256 + (45 * ECCENTRICITY_SQUARED ** 3) / 1024;
const MERIDIAN_A6 = (35 * ECCENTRICITY_SQUARED ** 3) / 3072;

function projectUtm(longitude: number, latitude: number): UtmCoordinate {
  const phi = (latitude * Math.PI) / 180;
  const lambda = ((longitude - CENTRAL_MERIDIAN) * Math.PI) / 180;
  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const tanPhi = Math.tan(phi);
  const radius = SEMI_MAJOR / Math.sqrt(1 - ECCENTRICITY_SQUARED * sinPhi * sinPhi);
  const tangentSquared = tanPhi * tanPhi;
  const cosSquared = SECOND_ECCENTRICITY_SQUARED * cosPhi * cosPhi;
  const a = cosPhi * lambda;
  const meridian =
    SEMI_MAJOR *
    (MERIDIAN_A0 * phi -
      MERIDIAN_A2 * Math.sin(2 * phi) +
      MERIDIAN_A4 * Math.sin(4 * phi) -
      MERIDIAN_A6 * Math.sin(6 * phi));
  return {
    east:
      500000 +
      SCALE *
        radius *
        (a +
          ((1 - tangentSquared + cosSquared) * a ** 3) / 6 +
          ((5 - 18 * tangentSquared + tangentSquared ** 2 + 72 * cosSquared - 58 * SECOND_ECCENTRICITY_SQUARED) * a ** 5) / 120),
    north:
      SCALE *
      (meridian +
        radius *
          tanPhi *
          (a ** 2 / 2 +
            ((5 - tangentSquared + 9 * cosSquared + 4 * cosSquared ** 2) * a ** 4) / 24 +
            ((61 - 58 * tangentSquared + tangentSquared ** 2 + 600 * cosSquared - 330 * SECOND_ECCENTRICITY_SQUARED) * a ** 6) / 720)),
  };
}

const ORIGIN_UTM = projectUtm(GEOGRAPHIC_ORIGIN.longitude, GEOGRAPHIC_ORIGIN.latitude);

export function geographicToWorld(longitude: number, latitude: number): { x: number; z: number } {
  const point = projectUtm(longitude, latitude);
  return {
    x: GEOGRAPHIC_ORIGIN.worldX + point.east - ORIGIN_UTM.east,
    z: GEOGRAPHIC_ORIGIN.worldZ - (point.north - ORIGIN_UTM.north),
  };
}

export function worldToGeographic(x: number, z: number): GeographicCoordinate {
  const east = ORIGIN_UTM.east + x - GEOGRAPHIC_ORIGIN.worldX - 500000;
  const north = (ORIGIN_UTM.north + GEOGRAPHIC_ORIGIN.worldZ - z) / SCALE;
  const mu = north / (SEMI_MAJOR * MERIDIAN_A0);
  const e1Squared = E1 * E1;
  const footpoint =
    mu +
    (3 * E1 / 2 - 27 * E1 ** 3 / 32) * Math.sin(2 * mu) +
    (21 * e1Squared / 16 - 55 * E1 ** 4 / 32) * Math.sin(4 * mu) +
    (151 * E1 ** 3 / 96) * Math.sin(6 * mu) +
    (1097 * E1 ** 4 / 512) * Math.sin(8 * mu);
  const sin = Math.sin(footpoint);
  const cos = Math.cos(footpoint);
  const tan = Math.tan(footpoint);
  const c1 = SECOND_ECCENTRICITY_SQUARED * cos * cos;
  const t1 = tan * tan;
  const n1 = SEMI_MAJOR / Math.sqrt(1 - ECCENTRICITY_SQUARED * sin * sin);
  const r1 = (SEMI_MAJOR * (1 - ECCENTRICITY_SQUARED)) / (1 - ECCENTRICITY_SQUARED * sin * sin) ** 1.5;
  const d = east / (n1 * SCALE);
  const latitude =
    footpoint -
    ((n1 * tan) / r1) *
      (d ** 2 / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * SECOND_ECCENTRICITY_SQUARED) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 ** 2 - 252 * SECOND_ECCENTRICITY_SQUARED - 3 * c1 ** 2) * d ** 6) / 720);
  const longitude =
    (CENTRAL_MERIDIAN * Math.PI) / 180 +
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * SECOND_ECCENTRICITY_SQUARED + 24 * t1 ** 2) * d ** 5) / 120) /
      cos;
  return { longitude: (longitude * 180) / Math.PI, latitude: (latitude * 180) / Math.PI };
}
