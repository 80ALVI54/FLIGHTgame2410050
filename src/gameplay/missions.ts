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
  location: 'One map: Bengal Bay, Cox’s Bazar, Chattogram, the Halda River and Kaptai hills',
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
 * The single Free Flight map is georeferenced to Chattogram, Bangladesh. The
 * carrier, coast, hills, rivers and cities all share one world and one sky.
 */
export const FREE_LOCATIONS: FreeLocation[] = [
  {
    id: 'carrier',
    title: 'CARRIER · ONE MAP',
    tag: 'BAY OF BENGAL · GOLDEN HOUR',
    description: 'Start beside the USS Theodore Roosevelt in the Bay of Bengal. One map spans Cox’s Bazar, Chattogram, Kaptai and the surrounding hills.',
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
    title: 'KAPTAI HILL COUNTRY',
    tag: 'CHITTAGONG HILL TRACTS · MORNING',
    description: 'Fly the forested ridges above Kaptai and the eastern hill country.',
    env: 'world',
    x: 60826,
    z: -15823,
    altAGL: 900,
    heading: 235,
    airspeed: 170,
  },
  {
    id: 'ridge',
    title: 'SITAKUNDA RIDGELINE',
    tag: 'SITAKUNDA · MORNING',
    description: 'Follow the real coastal ridge north of Chattogram.',
    env: 'world',
    x: -6671,
    z: -19807,
    altAGL: 450,
    heading: 130,
    airspeed: 160,
  },
  {
    id: 'valley',
    title: 'BANDARBAN VALLEY',
    tag: 'BANDARBAN · MORNING',
    description: 'Low over a real river valley in the Chittagong Hill Tracts.',
    env: 'world',
    x: 43973,
    z: 35185,
    altAGL: 200,
    heading: 90,
    airspeed: 150,
  },
  {
    id: 'desert',
    title: 'COX’S BAZAR BEACH',
    tag: 'COASTAL PLAIN · MIDDAY',
    description: 'A long coastal run above the Bay of Bengal near Cox’s Bazar.',
    env: 'world',
    x: 23066,
    z: 114717,
    altAGL: 180,
    heading: 90,
    airspeed: 190,
  },
  {
    id: 'lake',
    title: 'KAPTAI LAKE RUN',
    tag: 'KAPTAI LAKE · LOW LEVEL',
    description: 'Low and fast across the real Kaptai Lake and its surrounding hills.',
    env: 'world',
    x: 39125,
    z: -959,
    altAGL: 112,
    heading: 0,
    airspeed: 288,
  },
  {
    id: 'ocean',
    title: 'OPEN BENGAL BAY',
    tag: 'BENGAL BAY · MORNING',
    description: 'Nothing but water and horizon. Test top speed, stall recovery and low-level handling.',
    env: 'world',
    x: -21358,
    z: 72342,
    altAGL: 700,
    heading: 80,
    airspeed: 160,
  },
];
