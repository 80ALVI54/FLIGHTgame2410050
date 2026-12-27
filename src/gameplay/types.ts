import type * as THREE from 'three';
import type { AircraftModel } from '../aircraft/models';
import type { FlightModel } from '../aircraft/physics';
import type { AudioSystem } from '../audio/audio';
import type { Effects } from '../effects/effects';
import type { Carrier } from '../world/carrier';

export type Difficulty = 'recruit' | 'veteran' | 'ace';

export type CharacterId = 'Maverick' | 'Rooster' | 'Hangman' | 'Phoenix' | 'Bob' | 'Payback' | 'Fanboy' | 'Iceman' | 'Cyclone' | 'Warlock' | 'Tower';

export type ObjectiveStatus = 'pending' | 'active' | 'done' | 'failed';

export interface Objective {
  id: string;
  text: string;
  status: ObjectiveStatus;
  optional?: boolean;
  progress?: string;
}

export interface RadioLine {
  who: CharacterId;
  text: string;
}

export interface MissionResult {
  missionId: string;
  title: string;
  success: boolean;
  reason?: string;
  score: number;
  time: number;
  maxG: number;
  maxMach: number;
  difficulty: Difficulty;
  aircraftId: string;
  checkpointAvailable: boolean;
}

/** Interface the mission logic uses to talk to the Game shell. */
export interface MissionHost {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  player: FlightModel;
  playerModel: AircraftModel;
  carrier: Carrier;
  effects: Effects;
  audio: AudioSystem;
  difficulty: Difficulty;
  radio(who: CharacterId, text: string): void;
  notify(text: string): void;
  addScore(points: number, label?: string): void;
  completeMission(): void;
  failMission(reason: string): void;
  requestCameraShake(amount: number): void;
  currentMissionId(): string;
}
