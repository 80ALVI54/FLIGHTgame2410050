import type * as THREE from 'three';
import type { AircraftModel } from '../aircraft/models';
import type { CharacterId } from './types';

/** A wingman or enemy pilot: kinematic flight with a simple combat brain. */
export interface AIJet {
  id: string;
  callsign: string;
  character: CharacterId;
  role: 'wingman' | 'enemy';
  model: AircraftModel;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  speed: number;
  alive: boolean;
  hp: number;
  /** Formation slot in the player's body frame (wingmen only). */
  slot: THREE.Vector3 | null;
  stateTimer: number;
  maneuverSign: number;
  verticalBias: number;
  fireCooldown: number;
  autoTimer: number;
  autoNext: number;
  autoInit: number;
}
