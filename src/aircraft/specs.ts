export type AircraftId = 'fa18e' | 'fa18f' | 'f14' | 'mig29' | 'darkstar';

export interface AircraftSpec {
  id: AircraftId;
  name: string;
  shortName: string;
  nickname: string;
  role: string;
  description: string;
  mass: number; // kg, full internal fuel
  milThrust: number; // N
  abThrust: number; // N
  wingArea: number; // m²
  cl0: number;
  clAlpha: number; // per rad
  clMax: number;
  cd0: number;
  oswald: number;
  maxG: number;
  pitchRate: number; // rad/s at reference q
  rollRate: number;
  yawRate: number;
  stallAlpha: number; // rad
  machDragStart: number;
  machDragFull: number;
  machCd: number;
  gearDrag: number;
  brakeDrag: number;
  fuelBurnMil: number; // %/s
  fuelBurnAB: number;
  wingspan: number;
  length: number;
  height: number;
  gearClearance: number; // metres from origin to wheel bottom
  vne: number; // m/s
  cockpit: { x: number; y: number; z: number };
  chase: { x: number; y: number; z: number };
  weaponType: 'missile' | 'none';
  weaponCount: number;
  maxFlares: number;
  stats: { speed: number; agility: number; acceleration: number; stability: number };
  color: number;
  accent: number;
}

export const AIRCRAFT_SPECS: Record<AircraftId, AircraftSpec> = {
  fa18e: {
    id: 'fa18e',
    name: 'F/A-18E Super Hornet',
    shortName: 'F/A-18E',
    nickname: 'Rhino',
    role: 'Carrier-based multirole strike fighter',
    description:
      'The workhorse of the carrier air wing. Single seat, twin engines, forgiving at low speed and lethal in a turning fight. The aircraft Maverick flies for the final strike.',
    mass: 14800,
    milThrust: 128000,
    abThrust: 204000,
    wingArea: 38.5,
    cl0: 0.05,
    clAlpha: 4.3,
    clMax: 1.48,
    cd0: 0.021,
    oswald: 0.76,
    maxG: 7.5,
    pitchRate: 1.12,
    rollRate: 3.1,
    yawRate: 0.52,
    stallAlpha: 0.29,
    machDragStart: 0.74,
    machDragFull: 1.12,
    machCd: 0.09,
    gearDrag: 0.026,
    brakeDrag: 0.06,
    fuelBurnMil: 0.2,
    fuelBurnAB: 1.25,
    wingspan: 13.62,
    length: 18.31,
    height: 4.88,
    gearClearance: 1.55,
    vne: 610,
    cockpit: { x: 0, y: 0.98, z: -3.35 },
    chase: { x: 0, y: 4.8, z: 24 },
    weaponType: 'missile',
    weaponCount: 6,
    maxFlares: 8,
    stats: { speed: 74, agility: 84, acceleration: 82, stability: 88 },
    color: 0x9ba5ae,
    accent: 0xff6a1a,
  },
  fa18f: {
    id: 'fa18f',
    name: 'F/A-18F Super Hornet',
    shortName: 'F/A-18F',
    nickname: 'Two-seat Rhino',
    role: 'Tandem-seat strike fighter',
    description:
      'Two seats, two engines and two sets of eyes. A little heavier than the Echo, with the same carrier manners. Phoenix and Bob fly from the front and back of this jet.',
    mass: 15400,
    milThrust: 128000,
    abThrust: 204000,
    wingArea: 38.5,
    cl0: 0.05,
    clAlpha: 4.25,
    clMax: 1.46,
    cd0: 0.022,
    oswald: 0.76,
    maxG: 7.3,
    pitchRate: 1.08,
    rollRate: 3.0,
    yawRate: 0.5,
    stallAlpha: 0.29,
    machDragStart: 0.74,
    machDragFull: 1.12,
    machCd: 0.09,
    gearDrag: 0.027,
    brakeDrag: 0.06,
    fuelBurnMil: 0.22,
    fuelBurnAB: 1.3,
    wingspan: 13.62,
    length: 18.31,
    height: 4.88,
    gearClearance: 1.55,
    vne: 600,
    cockpit: { x: 0, y: 0.98, z: -3.25 },
    chase: { x: 0, y: 4.9, z: 24.5 },
    weaponType: 'missile',
    weaponCount: 6,
    maxFlares: 8,
    stats: { speed: 72, agility: 80, acceleration: 80, stability: 91 },
    color: 0x8f9aa5,
    accent: 0x62d8ff,
  },
  f14: {
    id: 'f14',
    name: 'F-14 Tomcat',
    shortName: 'F-14',
    nickname: 'Turkey',
    role: 'Variable-sweep air superiority fighter',
    description:
      'A legend with a long nose and a wider turning circle. Heavy, fast and unforgettable. Best flown with energy discipline: trade speed for altitude, not for hope.',
    mass: 20500,
    milThrust: 142000,
    abThrust: 254000,
    wingArea: 54.5,
    cl0: 0.04,
    clAlpha: 3.9,
    clMax: 1.52,
    cd0: 0.023,
    oswald: 0.72,
    maxG: 7.0,
    pitchRate: 0.94,
    rollRate: 2.25,
    yawRate: 0.42,
    stallAlpha: 0.27,
    machDragStart: 0.78,
    machDragFull: 1.25,
    machCd: 0.088,
    gearDrag: 0.028,
    brakeDrag: 0.055,
    fuelBurnMil: 0.24,
    fuelBurnAB: 1.45,
    wingspan: 19.55,
    length: 19.1,
    height: 4.88,
    gearClearance: 1.7,
    vne: 690,
    cockpit: { x: 0, y: 1.1, z: -3.7 },
    chase: { x: 0, y: 5.6, z: 27 },
    weaponType: 'missile',
    weaponCount: 6,
    maxFlares: 8,
    stats: { speed: 88, agility: 68, acceleration: 84, stability: 74 },
    color: 0x7f8d99,
    accent: 0xe0b23a,
  },
  mig29: {
    id: 'mig29',
    name: 'MiG-29 Fulcrum',
    shortName: 'MiG-29',
    nickname: 'Fulcrum',
    role: 'Twin-engine air superiority fighter',
    description:
      'A twin-tail, twin-engine fighter in blue splinter camouflage. Fast, light on its feet and happy to pull hard into a turn. Keep energy in the fight and watch the fuel.',
    mass: 15200,
    milThrust: 100000,
    abThrust: 162800,
    wingArea: 38,
    cl0: 0.05,
    clAlpha: 4.2,
    clMax: 1.5,
    cd0: 0.022,
    oswald: 0.76,
    maxG: 7.5,
    pitchRate: 1.1,
    rollRate: 3.0,
    yawRate: 0.5,
    stallAlpha: 0.3,
    machDragStart: 0.76,
    machDragFull: 1.15,
    machCd: 0.09,
    gearDrag: 0.026,
    brakeDrag: 0.06,
    fuelBurnMil: 0.18,
    fuelBurnAB: 1.1,
    wingspan: 11.36,
    length: 17.32,
    height: 4.73,
    gearClearance: 1.5,
    vne: 620,
    cockpit: { x: 0, y: 0.98, z: -3.55 },
    chase: { x: 0, y: 4.6, z: 22 },
    weaponType: 'missile',
    weaponCount: 6,
    maxFlares: 6,
    stats: { speed: 78, agility: 88, acceleration: 80, stability: 80 },
    color: 0xffffff,
    accent: 0x4fb2cf,
  },
  darkstar: {
    id: 'darkstar',
    name: 'Darkstar Experimental',
    shortName: 'DARKSTAR',
    nickname: 'Hypersonic demonstrator',
    role: 'Experimental hypersonic aircraft',
    description:
      'A needle built around two enormous engines. Subsonic handling is heavy and deliberate. Light the afterburner, hold the line and she will show you the edge of the envelope.',
    mass: 27000,
    milThrust: 190000,
    abThrust: 2400000,
    wingArea: 110,
    cl0: 0.045,
    clAlpha: 3.15,
    clMax: 1.25,
    cd0: 0.0105,
    oswald: 0.82,
    maxG: 4.5,
    pitchRate: 0.58,
    rollRate: 1.35,
    yawRate: 0.26,
    stallAlpha: 0.25,
    machDragStart: 5.25,
    machDragFull: 6.45,
    machCd: 0.022,
    gearDrag: 0.03,
    brakeDrag: 0.05,
    fuelBurnMil: 0.45,
    fuelBurnAB: 1.28,
    wingspan: 16.0,
    length: 29.0,
    height: 5.5,
    gearClearance: 1.9,
    vne: 2050,
    cockpit: { x: 0, y: 1.05, z: -7.2 },
    chase: { x: 0, y: 6.2, z: 38 },
    weaponType: 'none',
    weaponCount: 0,
    maxFlares: 0,
    stats: { speed: 100, agility: 36, acceleration: 98, stability: 66 },
    color: 0x1c2026,
    accent: 0x5e7f9a,
  },
};

export const AIRCRAFT_LIST: AircraftSpec[] = [AIRCRAFT_SPECS.fa18e, AIRCRAFT_SPECS.fa18f, AIRCRAFT_SPECS.f14, AIRCRAFT_SPECS.mig29, AIRCRAFT_SPECS.darkstar];

export function isAircraftId(v: string): v is AircraftId {
  return v in AIRCRAFT_SPECS;
}
