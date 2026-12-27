import * as THREE from 'three';
import type { AircraftSpec } from './specs';
import { clamp, damp, DEG, RAD, smoothstep } from '../core/math';
import type { FlightControls } from '../core/input';

const G0 = 9.81;
const RHO0 = 1.225;

export interface FlightSnapshot {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  velocity: THREE.Vector3;
  omega: THREE.Vector3;
  throttle: number;
  fuel: number;
  health: number;
  gearDown: boolean;
  hookDown: boolean;
  engineOn: boolean;
  engineRPM: number;
  afterburnerLevel: number;
  heat: number;
  flares: number;
  weapons: number;
}

export function airDensity(altitude: number): number {
  return RHO0 * Math.exp(-Math.max(0, altitude) / 8500);
}

export function speedOfSound(altitude: number): number {
  return Math.max(292, 340.3 - altitude * 0.0036);
}

/**
 * Six-degree-of-freedom style flight model.
 *
 * Position is integrated from lift, drag, thrust and gravity. Orientation is a
 * pure quaternion integrated from body angular velocity — no Euler angles are
 * used in the flight path, so loops, rolls and inverted flight never gimbal-lock.
 */
export class FlightModel {
  spec: AircraftSpec;
  position = new THREE.Vector3();
  quaternion = new THREE.Quaternion();
  velocity = new THREE.Vector3();
  /** Body angular velocity, rad/s: x = pitch up, y = yaw left, z = roll left. */
  omega = new THREE.Vector3();

  throttle = 0.8;
  fuel = 100;
  health = 100;
  gearDown = false;
  hookDown = false;
  engineOn = true;
  engineRPM = 1;
  afterburnerLevel = 0;
  heat = 0;
  flares = 8;
  weapons = 6;

  alpha = 0;
  beta = 0;
  speed = 0;
  forwardSpeed = 0;
  mach = 0;
  agl = 0;
  gForce = 1;
  maxG = 1;
  maxMach = 0;
  stalled = false;
  stallSeverity = 0;
  onDeck = false;
  deckY = 0;
  airbrakeDeployed = false;
  overGTime = 0;
  damageSmoke = 0;
  autopilot = false;
  invulnerable = false;

  private clock = 0;
  private lastAccel = new THREE.Vector3();
  private tmpF = new THREE.Vector3();
  private tmpR = new THREE.Vector3();
  private tmpU = new THREE.Vector3();
  private tmpV = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private tmpQ2 = new THREE.Quaternion();
  private tmpV2 = new THREE.Vector3();

  constructor(spec: AircraftSpec) {
    this.spec = spec;
    this.flares = spec.maxFlares;
    this.weapons = spec.weaponCount;
  }

  reset(position: THREE.Vector3, headingDeg: number, speed: number, options: { gearDown?: boolean; hookDown?: boolean; fuel?: number } = {}): void {
    this.position.copy(position);
    this.quaternion.setFromEuler(new THREE.Euler(0, -headingDeg * DEG, 0, 'YXZ'));
    this.velocity.set(0, 0, -speed).applyQuaternion(this.quaternion);
    this.omega.set(0, 0, 0);
    this.throttle = speed > 0 ? 0.85 : 0.0;
    this.fuel = options.fuel ?? 100;
    this.health = 100;
    this.gearDown = options.gearDown ?? false;
    this.hookDown = options.hookDown ?? false;
    this.engineOn = true;
    this.engineRPM = 1;
    this.afterburnerLevel = 0;
    this.heat = 0;
    this.flares = this.spec.maxFlares;
    this.weapons = this.spec.weaponCount;
    this.alpha = 0;
    this.beta = 0;
    this.speed = speed;
    this.forwardSpeed = speed;
    this.mach = 0;
    this.gForce = 1;
    this.maxG = 1;
    this.maxMach = 0;
    this.stalled = false;
    this.stallSeverity = 0;
    this.onDeck = false;
    this.overGTime = 0;
    this.damageSmoke = 0;
    this.airbrakeDeployed = false;
    this.clock = 0;
  }

  getForward(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(0, 0, -1).applyQuaternion(this.quaternion);
  }
  getUp(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(0, 1, 0).applyQuaternion(this.quaternion);
  }
  getRight(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(1, 0, 0).applyQuaternion(this.quaternion);
  }

  get headingDeg(): number {
    const f = this.getForward(this.tmpF);
    return ((Math.atan2(f.x, -f.z) * RAD) % 360 + 360) % 360;
  }

  get pitchDeg(): number {
    const f = this.getForward(this.tmpF);
    return Math.asin(clamp(f.y, -1, 1)) * RAD;
  }

  get rollDeg(): number {
    const r = this.getRight(this.tmpR);
    const u = this.getUp(this.tmpU);
    return Math.atan2(-r.y, u.y) * RAD;
  }

  get verticalSpeed(): number {
    return this.velocity.y;
  }

  snapshot(): FlightSnapshot {
    return {
      position: this.position.clone(),
      quaternion: this.quaternion.clone(),
      velocity: this.velocity.clone(),
      omega: this.omega.clone(),
      throttle: this.throttle,
      fuel: this.fuel,
      health: this.health,
      gearDown: this.gearDown,
      hookDown: this.hookDown,
      engineOn: this.engineOn,
      engineRPM: this.engineRPM,
      afterburnerLevel: this.afterburnerLevel,
      heat: this.heat,
      flares: this.flares,
      weapons: this.weapons,
    };
  }

  restore(s: FlightSnapshot): void {
    this.position.copy(s.position);
    this.quaternion.copy(s.quaternion);
    this.velocity.copy(s.velocity);
    this.omega.copy(s.omega);
    this.throttle = s.throttle;
    this.fuel = s.fuel;
    this.health = s.health;
    this.gearDown = s.gearDown;
    this.hookDown = s.hookDown;
    this.engineOn = s.engineOn;
    this.engineRPM = s.engineRPM;
    this.afterburnerLevel = s.afterburnerLevel;
    this.heat = s.heat;
    this.flares = s.flares;
    this.weapons = s.weapons;
    this.onDeck = false;
    this.stalled = false;
    this.stallSeverity = 0;
    this.gForce = 1;
    this.overGTime = 0;
    this.damageSmoke = 0;
    this.clock = 0;
  }

  /** Apply damage; returns true when the airframe is destroyed. */
  applyDamage(amount: number): boolean {
    if (this.invulnerable) return false;
    this.health = Math.max(0, this.health - amount);
    if (this.health < 45) this.damageSmoke = 1;
    return this.health <= 0;
  }

  step(dt: number, c: FlightControls): void {
    dt = Math.min(dt, 0.05);
    this.clock += dt;
    const spec = this.spec;

    // ---- throttle / engine -------------------------------------------------
    if (this.engineOn) {
      if (c.throttleUp) this.throttle += 0.6 * dt;
      if (c.throttleDown) this.throttle -= 0.75 * dt;
      if (c.afterburner && this.fuel > 0.5) this.throttle += 1.8 * dt;
      this.throttle = clamp(this.throttle, 0, 1);
    }
    this.airbrakeDeployed = c.brake;
    const abWanted = c.afterburner && this.engineOn && this.fuel > 0.5 && this.throttle > 0.8 && this.heat < (spec.id === 'darkstar' ? 116 : 110) && !c.brake;
    this.afterburnerLevel = damp(this.afterburnerLevel, abWanted ? 1 : 0, abWanted ? 4.5 : 3.0, dt);

    const mass = spec.mass * (0.72 + 0.28 * (this.fuel / 100));
    const weight = mass * G0;

    if (this.engineOn) {
      const burn = spec.fuelBurnMil * (0.2 + 0.8 * this.throttle) + spec.fuelBurnAB * this.afterburnerLevel;
      this.fuel = Math.max(0, this.fuel - burn * dt);
      if (this.fuel <= 0) {
        this.engineOn = false;
        this.afterburnerLevel = 0;
      }
    }

    const airspeed = this.velocity.length();
    const alt = Math.max(0, this.position.y);
    const rho = airDensity(alt);
    const a = speedOfSound(alt);
    const mach = airspeed / a;
    const qbar = 0.5 * rho * airspeed * airspeed;

    // ---- carrier deck / ground handling -----------------------------------
    if (this.onDeck) {
      this.engineRPM = damp(this.engineRPM, this.engineOn ? 1 : 0, 0.7, dt);
      const fwd = this.getForward(this.tmpF).setY(0);
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      fwd.normalize();
      const right = this.tmpR.set(-fwd.z, 0, fwd.x);
      let vFwd = this.velocity.dot(fwd);
      let vSide = this.velocity.dot(right);
      const lapse = 0.65 + 0.35 * Math.pow(rho / RHO0, 0.3);
      const thrust = this.engineOn ? (spec.milThrust * this.throttle + spec.abThrust * 0.9 * this.afterburnerLevel) * lapse : 0;
      vFwd += (thrust / mass) * dt;
      vFwd -= vFwd * (c.brake ? 0.55 : 0.04) * dt;
      vSide *= Math.exp(-4 * dt);
      this.velocity.copy(fwd).multiplyScalar(Math.max(0, vFwd)).addScaledVector(right, vSide);
      this.velocity.y = 0;
      // Nose-wheel steering and attitude settle.
      const steer = clamp(this.omega.y + c.yaw * 0.35 + c.roll * 0.25, -0.35, 0.35);
      this.tmpQ2.setFromAxisAngle(this.tmpU.set(0, 1, 0), -steer * dt);
      this.quaternion.premultiply(this.tmpQ2);
      // Keep the aircraft level on deck.
      const f = this.getForward(this.tmpF);
      const heading = Math.atan2(f.x, -f.z);
      this.tmpQ.setFromEuler(new THREE.Euler(0, -heading, 0, 'YXZ'));
      this.quaternion.slerp(this.tmpQ, 1 - Math.exp(-5 * dt));
      this.omega.multiplyScalar(Math.exp(-8 * dt));
      this.position.addScaledVector(this.velocity, dt);
      this.position.y = this.deckY;
      this.speed = this.velocity.length();
      this.forwardSpeed = this.velocity.dot(fwd);
      this.alpha = 0;
      this.beta = 0;
      this.mach = this.speed / a;
      this.stalled = false;
      this.stallSeverity = 0;
      this.gForce = damp(this.gForce, 1, 8, dt);
      this.lastAccel.set(0, 0, 0);
      return;
    }

    // ---- attitude basis ----------------------------------------------------
    this.getForward(this.tmpF);
    this.getRight(this.tmpR);
    this.getUp(this.tmpU);

    // Local velocity components (for alpha / beta).
    this.tmpQ.copy(this.quaternion).invert();
    this.tmpV.copy(this.velocity).applyQuaternion(this.tmpQ);
    const forwardComp = -this.tmpV.z;
    const alphaRaw = forwardComp > 8 ? Math.atan2(-this.tmpV.y, forwardComp) : 0;
    const alpha = clamp(alphaRaw, -0.9, 0.95);
    const beta = forwardComp > 8 ? Math.atan2(this.tmpV.x, forwardComp) : 0;
    this.alpha = alpha;
    this.beta = beta;

    // ---- aerodynamics ------------------------------------------------------
    const stallPos = smoothstep(spec.stallAlpha * 0.86, spec.stallAlpha * 1.18, alpha);
    const stallNeg = smoothstep(spec.stallAlpha * 0.95, spec.stallAlpha * 1.3, -alpha) * 0.8;
    const stallSeverity = clamp(Math.max(stallPos, stallNeg), 0, 1);
    this.stallSeverity = damp(this.stallSeverity, stallSeverity, 9, dt);
    this.stalled = stallSeverity > 0.2 && airspeed > 12;

    let cl = spec.cl0 + spec.clAlpha * alpha * (alpha >= 0 ? 1 : 0.82);
    cl = clamp(cl, -1.25, spec.clMax);
    if (stallSeverity > 0) {
      cl = cl * (1 - 0.42 * stallSeverity) + 0.34 * stallSeverity * Math.sin(2 * alpha);
    }
    const liftMag = cl * qbar * spec.wingArea;

    const aspect = (spec.wingspan * spec.wingspan) / spec.wingArea;
    let cd = spec.cd0 + (cl * cl) / (Math.PI * aspect * spec.oswald);
    cd += spec.machCd * smoothstep(spec.machDragStart, spec.machDragFull, mach);
    cd += 0.085 * stallSeverity + Math.abs(beta) * 0.022;
    cd += Math.min(0.05, Math.pow(Math.max(0, mach - spec.machDragFull) * 0.3, 2)) * 0.35;
    if (this.gearDown) cd += spec.gearDrag;
    if (c.brake) cd += spec.brakeDrag;
    if (this.hookDown) cd += 0.004;
    const dragMag = cd * qbar * spec.wingArea;

    const lapse = 0.65 + 0.35 * Math.pow(rho / RHO0, 0.3);
    const thrustMag = this.engineOn ? (spec.milThrust * this.throttle + spec.abThrust * this.afterburnerLevel) * lapse : 0;

    // Lift direction: perpendicular to the velocity, in the aircraft's plane of symmetry.
    const velDir = this.tmpV2.copy(this.velocity);
    if (airspeed > 0.5) velDir.multiplyScalar(1 / airspeed);
    else velDir.copy(this.tmpF);

    const accel = new THREE.Vector3(0, -G0, 0);
    let liftDirX = 0;
    let liftDirY = 0;
    let liftDirZ = 0;
    // liftDir = normalize(cross(right, velDir))
    let lx = this.tmpR.y * velDir.z - this.tmpR.z * velDir.y;
    let ly = this.tmpR.z * velDir.x - this.tmpR.x * velDir.z;
    let lz = this.tmpR.x * velDir.y - this.tmpR.y * velDir.x;
    const ll = Math.hypot(lx, ly, lz);
    if (ll > 1e-5) {
      lx /= ll;
      ly /= ll;
      lz /= ll;
      liftDirX = lx;
      liftDirY = ly;
      liftDirZ = lz;
    }
    // When flying straight up/down the cross product degenerates; fall back to aircraft up.
    if (ll <= 1e-5) {
      liftDirX = this.tmpU.x;
      liftDirY = this.tmpU.y;
      liftDirZ = this.tmpU.z;
    }

    const invM = 1 / mass;
    accel.x += (liftDirX * liftMag - velDir.x * dragMag + this.tmpF.x * thrustMag) * invM;
    accel.y += (liftDirY * liftMag - velDir.y * dragMag + this.tmpF.y * thrustMag) * invM;
    accel.z += (liftDirZ * liftMag - velDir.z * dragMag + this.tmpF.z * thrustMag) * invM;
    // Side force from sideslip (so the aircraft does not skid forever).
    accel.addScaledVector(this.tmpR, -beta * qbar * spec.wingArea * 0.55 * invM);

    this.lastAccel.copy(accel);

    this.velocity.addScaledVector(accel, dt);
    this.position.addScaledVector(this.velocity, dt);

    // ---- load factor and G limits -----------------------------------------
    const loadFactor = (liftMag * (liftDirX * this.tmpU.x + liftDirY * this.tmpU.y + liftDirZ * this.tmpU.z)) / weight;
    this.gForce = damp(this.gForce, loadFactor, 9, dt);
    if (this.gForce > this.maxG) this.maxG = this.gForce;
    if (this.gForce > spec.maxG * 1.08) {
      this.overGTime += dt * (this.gForce - spec.maxG);
      if (this.overGTime > 5) {
        this.health = Math.max(1, this.health - dt * 2.5);
      }
    } else {
      this.overGTime = Math.max(0, this.overGTime - dt * 0.5);
    }
    const gLimitFactor = clamp(1 - Math.max(0, this.gForce - spec.maxG * 0.97) * 0.7, 0.15, 1);

    // ---- angular motion ----------------------------------------------------
    const qRef = 0.5 * RHO0 * 110 * 110;
    const controlAuth = clamp(Math.sqrt(qbar / qRef), 0.06, 1.0) * (1 - 0.55 * this.stallSeverity);
    const targetX = (c.pitch * gLimitFactor * spec.pitchRate - this.stallSeverity * 0.34) * controlAuth;
    const targetY = (-c.yaw * spec.yawRate * controlAuth) + (-beta * 0.85 * clamp(qbar / qRef, 0.05, 1.6));

    // Roll is a bank-angle command, like the reference jet: holding A / D rolls
    // the jet onto its side (90 degrees) in about a third of a second with a
    // small overshoot, and letting go levels the wings again. This runs on the
    // quaternion attitude (bank angle about the nose), so the jet keeps full
    // freedom in pitch and yaw.
    const targetBank = clamp(c.roll, -1, 1) * (Math.PI / 2);
    const bank = Math.atan2(-this.tmpR.y, this.tmpU.y);
    const rollErr = Math.atan2(Math.sin(targetBank - bank), Math.cos(targetBank - bank));
    const rollSpring = 9;
    // Positive omega.z turns the jet left, so bank rate (right positive) is -omega.z.
    const bankRate = -this.omega.z;
    const rollAcc = clamp(
      rollSpring * rollSpring * rollErr - 1.5 * rollSpring * bankRate,
      -95,
      95,
    ) * controlAuth + Math.sin(this.clock * 8.5) * 0.3 * this.stallSeverity;

    // Auto-trim: with no pitch input the nose slowly follows the current flight path.
    // This is deliberately gentle; it keeps cruising stable without hiding the physics.
    const alphaTrimTarget = clamp((weight / Math.max(qbar * spec.wingArea, 1) - spec.cl0) / spec.clAlpha, -0.03, 0.2);
    // Hands-off trim holds the alpha that balances lift and weight, so a
    // trimmed jet cruises level instead of sinking. Any pilot pitch input
    // overrides the trim completely.
    const trimPitch = this.autopilot ? clamp((alphaTrimTarget - alpha) * 2.2, -0.6, 0.6) : (c.pitch === 0 ? clamp((alphaTrimTarget - alpha) * 1.15, -0.22, 0.22) : 0);
    const trimOmega = trimPitch * spec.pitchRate * controlAuth;

    const pitchResp = 4.2;
    const yawResp = 3.2;
    this.omega.x = damp(this.omega.x, targetX + trimOmega, pitchResp, dt);
    this.omega.y = damp(this.omega.y, targetY, yawResp, dt);
    this.omega.z -= rollAcc * dt;

    const wLen = this.omega.length();
    if (wLen > 1e-6) {
      this.tmpV.copy(this.omega).multiplyScalar(1 / wLen);
      this.tmpQ.setFromAxisAngle(this.tmpV, wLen * dt);
      this.quaternion.multiply(this.tmpQ).normalize();
    }

    // ---- heat, fuel, state bookkeeping ------------------------------------
    // Thermal model: the Darkstar has a larger heat sink and ram-air cooling,
    // so it can hold afterburner long enough to reach its Mach 6 test point.
    let heatRate: number;
    if (spec.id === 'darkstar') {
      heatRate = this.afterburnerLevel > 0.15 ? 0.6 + mach * 0.16 + Math.max(0, mach - 3) * 0.12 : -1.8;
    } else {
      heatRate = this.afterburnerLevel > 0.15 ? 1.5 + mach * 0.52 : -1.8;
    }
    this.heat = clamp(this.heat + heatRate * dt + (mach > 3 && spec.id !== 'darkstar' ? (mach - 3) * 0.32 * dt : 0), 0, 120);
    if (this.heat > (spec.id === 'darkstar' ? 108 : 100) && this.afterburnerLevel > 0.2) {
      this.health = Math.max(1, this.health - dt * 3.5);
    }
    this.engineRPM = damp(this.engineRPM, this.engineOn ? 1 : 0, 2.2, dt);

    this.speed = this.velocity.length();
    this.forwardSpeed = forwardComp;
    this.mach = this.speed / a;
    if (this.mach > this.maxMach) this.maxMach = this.mach;
    if (this.damageSmoke > 0 && this.health <= 0) this.damageSmoke = 1;
    if (this.health > 45) this.damageSmoke = 0;

    // Emergency altitude floor safety for the physics core is handled by Game.
  }
}
