import type { AircraftId } from '../aircraft/specs';
import type { CharacterId } from './types';

export interface CharacterDef {
  id: CharacterId;
  name: string;
  callsign: string;
  rank: string;
  initials: string;
  bio: string;
}

export const CHARACTERS: Record<CharacterId, CharacterDef> = {
  Maverick: {
    id: 'Maverick',
    name: 'Captain Pete "Maverick" Mitchell',
    callsign: 'Maverick',
    rank: 'Captain, U.S. Navy',
    initials: 'PM',
    bio: 'Legendary pilot and instructor. He flies by feel, teaches by example, and still believes the aircraft should be flown to the edge.',
  },
  Rooster: {
    id: 'Rooster',
    name: 'Lieutenant Bradley "Rooster" Bradshaw',
    callsign: 'Rooster',
    rank: 'Lieutenant, U.S. Navy',
    initials: 'RB',
    bio: 'Skilled, patient and stubborn. He carries the weight of the past and flies with the steady hands of a natural wingman.',
  },
  Hangman: {
    id: 'Hangman',
    name: 'Lieutenant Jake "Hangman" Seresin',
    callsign: 'Hangman',
    rank: 'Lieutenant, U.S. Navy',
    initials: 'JH',
    bio: 'Confident, fast and loud. He will tell you he is the best pilot in the room, then try to prove it on the next pass.',
  },
  Phoenix: {
    id: 'Phoenix',
    name: 'Lieutenant Natasha "Phoenix" Trace',
    callsign: 'Phoenix',
    rank: 'Lieutenant, U.S. Navy',
    initials: 'NT',
    bio: 'Precise, aggressive and calm under fire. She flies the two-seat Rhino and trusts her back-seater completely.',
  },
  Bob: {
    id: 'Bob',
    name: 'Lieutenant Robert "Bob" Floyd',
    callsign: 'Bob',
    rank: 'Weapons Systems Officer',
    initials: 'BF',
    bio: 'Quiet on the ground, sharp in the air. He reads the radar and the situation before anyone else in the room.',
  },
  Payback: {
    id: 'Payback',
    name: 'Lieutenant Reuben "Payback" Fitch',
    callsign: 'Payback',
    rank: 'Lieutenant, U.S. Navy',
    initials: 'RF',
    bio: 'Reliable and direct. He flies with Fanboy and never misses a chance to call out a bad approach.',
  },
  Fanboy: {
    id: 'Fanboy',
    name: 'Lieutenant Mickey "Fanboy" Garcia',
    callsign: 'Fanboy',
    rank: 'Weapons Systems Officer',
    initials: 'MG',
    bio: 'Quick with a joke and quicker with a radar fix. He keeps the cockpit light when the sky gets heavy.',
  },
  Iceman: {
    id: 'Iceman',
    name: 'Admiral Tom "Iceman" Kazansky',
    callsign: 'Iceman',
    rank: 'Admiral, U.S. Navy',
    initials: 'TK',
    bio: 'Former rival, lifelong friend and now Commander of the Pacific Fleet. He trusts Maverick with the mission nobody else can fly.',
  },
  Cyclone: {
    id: 'Cyclone',
    name: 'Admiral Beau "Cyclone" Simpson',
    callsign: 'Cyclone',
    rank: 'Vice Admiral, U.S. Navy',
    initials: 'BS',
    bio: 'Commander of the carrier strike group. He demands discipline and holds the line on risk, even when the plan is dangerous.',
  },
  Warlock: {
    id: 'Warlock',
    name: 'Solomon "Warlock" Bates',
    callsign: 'Warlock',
    rank: 'Fleet Operations',
    initials: 'SB',
    bio: 'Calm voice on the radio and the admiral who keeps the mission moving. He gives the clearance that sends pilots into the air.',
  },
  Tower: {
    id: 'Tower',
    name: 'Carrier Air Boss / Tower',
    callsign: 'Tower',
    rank: 'Air Department',
    initials: 'AB',
    bio: 'Runs the flight deck: catapults, arresting gear and the clearances that get aircraft off and back aboard.',
  },
};

export const DIFFICULTY_MULT: Record<string, number> = { recruit: 0.8, veteran: 1.0, ace: 1.35 };

export interface BriefLine {
  who: CharacterId;
  text: string;
  role?: 'player' | 'command';
}

export type MissionKind = 'campaign' | 'training' | 'free';

export interface MissionDef {
  id: string;
  kind: MissionKind;
  index: string;
  title: string;
  tagline: string;
  description: string;
  aircraft: AircraftId | 'select';
  env: string;
  location: string;
  timeOfDay: string;
  duration: string;
  brief: BriefLine[];
  objectives: string[];
}

export const FREE_FLIGHT_MISSION: MissionDef = {
  id: 'free',
  kind: 'free',
  index: 'FF',
  title: 'FREE ROAMING',
  tagline: 'No objectives. No script.',
  description: 'One map. Fly anywhere, at your own pace.',
  aircraft: 'select',
  env: 'world',
  location: 'One map: ocean, coast range, canyon river, metro city and salt flats',
  timeOfDay: 'Daylight',
  duration: 'Unlimited',
  brief: [],
  objectives: [],
};

export interface FreeLocation {
  id: string;
  title: string;
  tag: string;
  description: string;
  env: string;
  x: number;
  z: number;
  altAGL: number;
  heading: number;
  airspeed: number;
}

/**
 * The single Free Flight map. It is carrier based: you start beside the USS
 * Theodore Roosevelt, and every region sits in the same world and same sky:
 * open ocean, coast range, ridgeline, valley, the canyon and its river, the
 * metro city with its canal, and the salt flats. No loading, no separate maps.
 */
export const FREE_LOCATIONS: FreeLocation[] = [
  {
    id: 'carrier',
    title: 'CARRIER · ONE MAP',
    tag: 'PACIFIC · GOLDEN HOUR',
    description: 'Start beside the USS Theodore Roosevelt. One map holds it all: ocean, coast range, the canyon and its river, the metro city and the salt flats.',
    env: 'world',
    x: -30000,
    z: 1500,
    altAGL: 420,
    heading: 0,
    airspeed: 150,
  },
];

/** Places inside the one map. They are not separate maps; use them to jump straight to a region. */
export const FREE_SPOTS: FreeLocation[] = [
  {
    id: 'canyon',
    title: 'CANYON RIVER',
    tag: 'CANYON · GOLDEN HOUR',
    description: 'Start at the south entrance of the canyon and follow the river through the gap by choice, not by clock.',
    env: 'world',
    x: 7515,
    z: 4550,
    altAGL: 120,
    heading: 0,
    airspeed: 155,
  },
  {
    id: 'towers',
    title: 'TWIN TOWERS',
    tag: 'METRO CITY · TOWERS',
    description: 'Fly past the twin round towers and their glowing glass bridge over the city canal.',
    env: 'world',
    x: 8500,
    z: 14300,
    altAGL: 120,
    heading: 0,
    airspeed: 150,
  },
  {
    id: 'city',
    title: 'METRO CITY FLYOVER',
    tag: 'METRO CITY · LATE AFTERNOON',
    description: 'Skim the rooftops of a large procedural city with streets, bridges, a canal, rooftops and lit interiors.',
    env: 'world',
    x: 8500,
    z: 15250,
    altAGL: 430,
    heading: 0,
    airspeed: 150,
  },
  {
    id: 'mountains',
    title: 'COAST RANGE',
    tag: 'ALPINE · MORNING',
    description: 'High peaks, snowfields and sharp ridges beside the ocean. Practice energy management and aerobatics.',
    env: 'world',
    x: -5200,
    z: -1500,
    altAGL: 1700,
    heading: 0,
    airspeed: 170,
  },
  {
    id: 'ridge',
    title: 'RIDGELINE',
    tag: 'ALPINE · MORNING',
    description: 'Sun behind the crest, valley in cool shade.',
    env: 'world',
    x: -4200,
    z: -2600,
    altAGL: 900,
    heading: 130,
    airspeed: 160,
  },
  {
    id: 'valley',
    title: 'VALLEY',
    tag: 'ALPINE · MORNING',
    description: 'Low in the valley.',
    env: 'world',
    x: -4800,
    z: -1800,
    altAGL: 200,
    heading: 90,
    airspeed: 150,
  },
  {
    id: 'desert',
    title: 'SALT FLATS',
    tag: 'HIGH DESERT · MIDDAY',
    description: 'A long open salt flat for low passes and high-speed runs. Try the Darkstar here.',
    env: 'world',
    x: 26000,
    z: -3500,
    altAGL: 1200,
    heading: 90,
    airspeed: 190,
  },
  {
    id: 'lake',
    title: 'LAKE RUN',
    tag: 'OPEN WATER · LOW LEVEL',
    description: 'Low and fast over flat water just off the coast. The place for Mach runs, vapour cones and spray walls.',
    env: 'world',
    x: -24500,
    z: 4000,
    altAGL: 112,
    heading: 0,
    airspeed: 288,
  },
  {
    id: 'ocean',
    title: 'OPEN OCEAN',
    tag: 'PACIFIC · MORNING',
    description: 'Nothing but water and horizon. Test top speed, stall recovery and low-level handling.',
    env: 'world',
    x: -29000,
    z: -14000,
    altAGL: 700,
    heading: 80,
    airspeed: 160,
  },
];
