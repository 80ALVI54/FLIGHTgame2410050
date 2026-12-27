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

export const DIFFICULTY_NOTES: Record<string, string> = {
  recruit: 'Wide gates, slower enemies and generous missile warnings. Wingmen finish fights quickly.',
  veteran: 'Standard flight envelope. Responsive enemies and fair gate sizes. The intended experience.',
  ace: 'Tight gates, aggressive missiles and faster enemies. Wingmen take longer to help. No margin for sloppy flying.',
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

export const CAMPAIGN: MissionDef[] = [
  {
    id: 'carrier',
    kind: 'campaign',
    index: '01',
    title: 'THE CARRIER',
    tagline: 'Cold steel. Hot engines. One way off the boat.',
    description: 'Walk the hangar, strap into the Rhino and ride the catapult into a dawn patrol over the Pacific.',
    aircraft: 'fa18e',
    env: 'carrier',
    location: 'USS Theodore Roosevelt · Western Pacific',
    timeOfDay: '05:52 · Dawn launch',
    duration: '6–9 min',
    brief: [
      { who: 'Warlock', text: 'Maverick, Warlock. The boat is yours this morning. Hangar bay is hot, the catapult crew is standing by, and the weather is honest for once.' },
      { who: 'Maverick', text: 'Copy, Warlock. I will walk the jet myself. She likes a preflight where I can put my hands on her.' },
      { who: 'Rooster', text: 'The hangar is aft, Maverick. Follow the yellow line out to the bow cat. Your Rhino is parked on Cat One.' },
      { who: 'Cyclone', text: 'This is a shakedown patrol, not a air show. Fly the route, stay clear of the water, and bring the aircraft back in one piece.' },
      { who: 'Maverick', text: 'One piece. Copy. No promises about the paint.' },
    ],
    objectives: [
      'Walk through the hangar bay to your aircraft',
      'Climb in and start the engines',
      'Hold afterburner for the catapult launch',
      'Fly the five ocean waypoints',
      'Return, lower the hook, and trap on the carrier',
    ],
  },
  {
    id: 'training',
    kind: 'campaign',
    index: '02',
    title: 'TRAINING DAY',
    tagline: 'The clock is running. The results are on the board.',
    description: 'Fly Maverick’s gauntlet above the coast range: close formation, five gates, and a high-G turning test.',
    aircraft: 'fa18e',
    env: 'training',
    location: 'Coastal Range · Training Area Alpha',
    timeOfDay: '09:10 · Morning sun',
    duration: '5–8 min',
    brief: [
      { who: 'Maverick', text: 'Good morning. Today we find out who can fly the jet and who is only along for the ride.' },
      { who: 'Hangman', text: 'Save the speech, teach. Put the gates up and I will show everyone how it is done.' },
      { who: 'Phoenix', text: 'Bob and I are on your wing, Maverick. Ignore the noise from the cheap seats.' },
      { who: 'Rooster', text: 'I am with Maverick. Nobody has to prove anything out here.' },
      { who: 'Maverick', text: 'Wrong, Rooster. Everybody has something to prove. First up: close formation on me, then the gates. Finish with a five-G pull.' },
    ],
    objectives: [
      'Join close formation on Maverick for 4 seconds',
      'Fly through all five training gates',
      'Sustain more than 4.5 G for 1.5 seconds',
    ],
  },
  {
    id: 'canyon',
    kind: 'campaign',
    index: '03',
    title: 'CANYON RUN',
    tagline: 'The mountain does not move. You do.',
    description: 'Thread the Rhino through a river-carved canyon, stay beneath the radar and squeeze through the narrow gap.',
    aircraft: 'fa18e',
    env: 'canyon',
    location: 'Sierra Madre Range · Canyon System',
    timeOfDay: '17:40 · Late golden hour',
    duration: '4–7 min',
    brief: [
      { who: 'Maverick', text: 'The canyon was cut by water over a million years. You have about ninety seconds. Try not to leave a mark on either one.' },
      { who: 'Rooster', text: 'The navigation gates are low, right on the canyon floor. The gap is the fifth gate. It is… narrower than the briefing drawing.' },
      { who: 'Warlock', text: 'Radar coverage sits on the rim. Stay low, stay inside the walls, and they will never see you.' },
      { who: 'Hangman', text: 'Narrow is relative. Some of us have better spatial awareness than others.' },
      { who: 'Maverick', text: 'Center the aircraft, trust the roll, and do not flinch. The mountain wins every argument.' },
    ],
    objectives: [
      'Pass the entry gate and enter the canyon',
      'Thread all canyon gates at low altitude',
      'Pass through the Tight Gap',
      'Reach the target basin at the far end',
    ],
  },
  {
    id: 'darkstar',
    kind: 'campaign',
    index: '04',
    title: 'DARKSTAR',
    tagline: 'Push past the edge of the map.',
    description: 'Take the experimental hypersonic demonstrator through Mach 1, Mach 3 and on to Mach 6 over the salt flats.',
    aircraft: 'darkstar',
    env: 'darkstar',
    location: 'High Desert Test Range · Runway 27',
    timeOfDay: '13:20 · High sun',
    duration: '3–5 min',
    brief: [
      { who: 'Cyclone', text: 'The Darkstar program is already over budget and nearly out of time. Today you either prove the airframe or we shut the hangar.' },
      { who: 'Maverick', text: 'She is a needle with two engines. I have never flown anything that wanted to go faster.' },
      { who: 'Rooster', text: 'Telemetry says the intakes are happy above Mach two and the airframe is good to about Mach six. About.' },
      { who: 'Hangman', text: 'About. I love a plan that comes with a disclaimer.' },
      { who: 'Maverick', text: 'Hold the afterburner, keep the nose steady and watch the engine temperature. Let her run.' },
    ],
    objectives: [
      'Accelerate through Mach 1.0',
      'Accelerate through Mach 3.0',
      'Accelerate through Mach 5.0',
      'Push through Mach 6.0 and hold it',
    ],
  },
  {
    id: 'strike',
    kind: 'campaign',
    index: '05',
    title: 'THE FINAL STRIKE',
    tagline: 'One pass. One target. No second chances.',
    description: 'Lead Rooster and Hangman down a defended mountain corridor, release the precision weapon and fight your way home.',
    aircraft: 'fa18e',
    env: 'strike',
    location: 'Northern Range · Objective “ANVIL”',
    timeOfDay: '19:46 · Last light',
    duration: '5–8 min',
    brief: [
      { who: 'Iceman', text: 'Maverick. You have flown this sort of mission before. The target is a hardened facility at the end of a canyon, surrounded by mountains and surface-to-air threats.' },
      { who: 'Maverick', text: 'Low, fast and one pass. That is the only way the radar will lose us in the terrain.' },
      { who: 'Rooster', text: 'Rooster is on your left wing. Hangman takes the right. We keep the fighters off you while you put the weapon on target.' },
      { who: 'Hangman', text: 'Try to leave some of them for the rest of us, Maverick.' },
      { who: 'Cyclone', text: 'The corridor is narrow and the target area is hot. If you are not locked, do not release. We cannot afford a second pass.' },
      { who: 'Maverick', text: 'Copy. Corridor, target, then home. Let us go to work.' },
    ],
    objectives: [
      'Thread the defended corridor gates, including the gap',
      'Acquire the target and release the precision weapon',
      'Survive the fighter pursuit',
      'Egress through the exit gate',
    ],
  },
  {
    id: 'dogfight',
    kind: 'campaign',
    index: '06',
    title: 'THE DOGFIGHT',
    tagline: 'Lose the fight and the sky belongs to someone else.',
    description: 'Three aggressor fighters are waiting over the coastal range. Lead Phoenix into a turning fight and return to base.',
    aircraft: 'select',
    env: 'dogfight',
    location: 'Coastal Range · Sector Golf',
    timeOfDay: '14:05 · Broken cloud',
    duration: '5–10 min',
    brief: [
      { who: 'Phoenix', text: 'Three aggressors just popped up on the scope, twelve miles north. They know we are here.' },
      { who: 'Bob', text: 'They are flying in loose line abreast. If we turn into them now, we can fight them one at a time.' },
      { who: 'Maverick', text: 'Do not fly into the middle of a fight you have not read yet. Pick your target, get your lock tone, and trust your wingman.' },
      { who: 'Hangman', text: 'Aggressors. They paint their jets like the bad guys so nobody feels bad when they lose.' },
      { who: 'Phoenix', text: 'Stay off my nose, Maverick. Or don’t. I could use the bait.' },
    ],
    objectives: [
      'Destroy all three aggressor aircraft',
      'Fly through the Return-to-Base gate',
    ],
  },
];

export const TRAINING: MissionDef[] = [
  {
    id: 't_formation',
    kind: 'training',
    index: 'T1',
    title: 'FORMATION FLYING',
    tagline: 'Two jets. One set of wings.',
    description: 'Hold close formation on Maverick, then follow him through four wide gates above the coast range.',
    aircraft: 'select',
    env: 'training',
    location: 'Coastal Range · Training Area Alpha',
    timeOfDay: '09:10 · Morning sun',
    duration: '4–6 min',
    brief: [
      { who: 'Maverick', text: 'Formation is not about how close you can get. It is about how little you have to move to stay there.' },
      { who: 'Rooster', text: 'Watch his wingtip, not his tail. Make small corrections early.' },
    ],
    objectives: ['Join close formation on Maverick for 4 seconds', 'Fly through four formation gates'],
  },
  {
    id: 't_gap',
    kind: 'training',
    index: 'T2',
    title: 'THE TIGHT GAP',
    tagline: 'Measure the wingspan. Trust the roll.',
    description: 'Approach the narrow gap at speed, center the aircraft, and pass through without touching the walls.',
    aircraft: 'select',
    env: 'canyon',
    location: 'Sierra Madre Range · The Gap',
    timeOfDay: '17:40 · Late golden hour',
    duration: '2–4 min',
    brief: [
      { who: 'Maverick', text: 'The gap is about one hundred and forty metres wide at the floor. Your wingspan is less than fourteen. The margin is not the problem. Your hands are.' },
      { who: 'Rooster', text: 'The HUD shows left and right clearance in metres. Keep both numbers green and fly the ring.' },
      { who: 'Hangman', text: 'If it gets tight, roll, do not yank. Pulling will just make you wider.' },
    ],
    objectives: ['Pass through the gap approach gate', 'Center up and pass the Tight Gap', 'Recover through the exit gate'],
  },
  {
    id: 't_landing',
    kind: 'training',
    index: 'T3',
    title: 'CARRIER LANDING',
    tagline: 'Three wires. One chance.',
    description: 'Configure the jet, fly a stable approach to the carrier and catch an arresting wire. Gear down, hook down.',
    aircraft: 'select',
    env: 'carrier',
    location: 'USS Theodore Roosevelt · Approach Course',
    timeOfDay: '07:15 · Early light',
    duration: '2–4 min',
    brief: [
      { who: 'Tower', text: 'Rhino, Tower. You are cleared for the approach, Case One. Check gear down, hook down. Call the ball when you have the deck in sight.' },
      { who: 'Maverick', text: 'Gear down. Hook down. Keep seventy to ninety knots on the ball and do not chase the deck. Fly the ball all the way to the wires.' },
      { who: 'Rooster', text: 'If you are high or fast, go around. The boat will still be there in two minutes.' },
    ],
    objectives: ['Lower the landing gear (G)', 'Lower the tail hook (H)', 'Land inside the wires and come to a stop on the deck'],
  },
];

export const ALL_MISSIONS: MissionDef[] = [...CAMPAIGN, ...TRAINING];

export function getMission(id: string): MissionDef | undefined {
  return ALL_MISSIONS.find((m) => m.id === id);
}

export const FREE_FLIGHT_MISSION: MissionDef = {
  id: 'free',
  kind: 'free',
  index: 'FF',
  title: 'FREE FLIGHT',
  tagline: 'No objectives. No script.',
  description: 'Explore the world at your own pace.',
  aircraft: 'select',
  env: 'canyon',
  location: 'Various',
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
 * open ocean, coast range, ridgeline, valley, the gap canyon, the city and
 * the salt flats. No loading, no separate maps.
 */
export const FREE_LOCATIONS: FreeLocation[] = [
  {
    id: 'carrier',
    title: 'CARRIER · ONE MAP',
    tag: 'PACIFIC · GOLDEN HOUR',
    description: 'Start beside the USS Theodore Roosevelt. One map holds it all: ocean, coast range, ridgeline, valley, the gap canyon, the city and the salt flats.',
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
    title: 'CANYON ENTRY',
    tag: 'MOUNTAINS · GOLDEN HOUR',
    description: 'Start at the south entrance of the eroded canyon and fly the gap by choice, not by clock.',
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
    tag: 'PROCEDURAL CITY · TOWERS',
    description: 'Fly past the twin round towers and their glowing glass bridge.',
    env: 'world',
    x: 8500,
    z: 14300,
    altAGL: 310,
    heading: 0,
    airspeed: 150,
  },
  {
    id: 'city',
    title: 'METRO FLYOVER',
    tag: 'PROCEDURAL CITY · LATE AFTERNOON',
    description: 'Skim the rooftops of a fully procedural city with streets, bridges, rooftops and lit interiors.',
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
