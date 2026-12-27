import * as THREE from 'three';
import { CHARACTERS } from '../gameplay/missions';
import type { CharacterId, Objective } from '../gameplay/types';
import type { Game } from '../game';

interface TargetBoxEl {
  root: HTMLDivElement;
  label: HTMLDivElement;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/**
 * DOM + canvas flight HUD: airspeed/altitude/G tapes, compass, radar, target
 * designators, navigation marker, lock status, gap meter, warnings and radio.
 */
export class HUD {
  private root = $('hud');
  private elMission = $('hud-mission');
  private elObjectives = $('hud-objectives');
  private elScore = $('hud-score');
  private elSpeed = $('hud-speed');
  private elMach = $('hud-mach');
  private elAlt = $('hud-alt');
  private elAgl = $('hud-agl');
  private elVs = $('hud-vs');
  private elG = $('hud-g');
  private elAoa = $('hud-aoa');
  private elThrottle = $('hud-throttle');
  private elEngine = $('hud-engine');
  private elWeapon = $('hud-weapon');
  private elFuel = $('hud-fuel');
  private elHull = $('hud-hull');
  private elAircraft = $('hud-aircraft');
  private elStatus = $('hud-status');
  private elWarnings = $('hud-warnings');
  private elHeading = $('heading-readout');
  private barThrottle = $('bar-throttle');
  private barAb = $('bar-ab');
  private barAoa = $('bar-aoa');
  private barRpm = $('bar-rpm');
  private gDot = $('g-dot');
  private compass = $<HTMLCanvasElement>('compass-canvas');
  private radar = $<HTMLCanvasElement>('radar-canvas');
  private radarRange = $('radar-range');
  private gapMeter = $('gap-meter');
  private gapLeft = $('gap-left');
  private gapRight = $('gap-right');
  private gapHint = $('gap-hint');
  private lockBox = $('lock-box');
  private lockText = $('lock-text');
  private radioPanel = $('radio-panel');
  private radioSpeaker = $('radio-speaker');
  private radioText = $('radio-text');
  private speedVignette = $('speed-vignette');
  private cloudWhiteout = $('cloud-whiteout');
  private targetLayer = $('target-layer');
  private navMarker: HTMLDivElement;
  private navDiamond: HTMLDivElement;
  private navLabel: HTMLSpanElement;
  private targetPool: TargetBoxEl[] = [];

  private objectiveKey = '';
  private statusKey = '';
  private warningKey = '';
  private radioTimer = 0;
  private radarTimer = 0;
  private sweep = 0;
  private navKey = '';
  private vw = window.innerWidth;
  private vh = window.innerHeight;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();

  constructor() {
    this.navMarker = document.createElement('div');
    this.navMarker.id = 'nav-marker';
    this.navMarker.className = 'hidden';
    this.navDiamond = document.createElement('div');
    this.navDiamond.className = 'nm-diamond';
    this.navLabel = document.createElement('span');
    this.navLabel.className = 'nm-label';
    this.navMarker.append(this.navDiamond, this.navLabel);
    this.root.appendChild(this.navMarker);
    for (let i = 0; i < 8; i++) {
      const root = document.createElement('div');
      root.className = 'target-box';
      root.style.display = 'none';
      const sq = document.createElement('div');
      sq.className = 'tb-square';
      const label = document.createElement('div');
      label.className = 'tb-label';
      root.append(sq, label);
      this.targetLayer.appendChild(root);
      this.targetPool.push({ root, label });
    }
    window.addEventListener('resize', () => {
      this.vw = window.innerWidth;
      this.vh = window.innerHeight;
    });
  }

  show(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (!visible) this.root.classList.remove('show-cockpit');
  }

  setWalk(visible: boolean, objective?: string, promptHtml?: string): void {
    const w = $('walk-hud');
    w.classList.toggle('hidden', !visible);
    if (objective !== undefined) $('walk-objective').textContent = objective;
    if (promptHtml !== undefined) $('walk-prompt').innerHTML = promptHtml;
  }

  setCockpit(active: boolean): void {
    this.root.classList.toggle('show-cockpit', active);
  }

  setMissionTitle(title: string, score = 0): void {
    this.elMission.textContent = title;
    this.elScore.textContent = `SCORE ${String(Math.max(0, Math.round(score))).padStart(6, '0')}`;
  }

  radio(who: CharacterId, text: string): void {
    const c = CHARACTERS[who];
    this.radioSpeaker.textContent = c ? `${c.callsign.toUpperCase()} · ${c.rank.replace(', U.S. Navy', '').toUpperCase()}` : who.toUpperCase();
    this.radioText.textContent = text;
    this.radioPanel.classList.add('show');
    this.radioTimer = Math.max(5.0, 2.6 + text.length * 0.055);
  }

  clearRadio(): void {
    this.radioTimer = 0;
    this.radioPanel.classList.remove('show');
    this.radioText.textContent = '';
    this.radioSpeaker.textContent = '';
  }

  tick(dt: number): void {
    if (this.radioTimer > 0) {
      this.radioTimer -= dt;
      if (this.radioTimer <= 0) this.radioPanel.classList.remove('show');
    }
  }

  private renderObjectives(objectives: Objective[], key: string): void {
    if (key === this.objectiveKey) return;
    this.objectiveKey = key;
    this.elObjectives.innerHTML = '';
    for (const o of objectives) {
      const div = document.createElement('div');
      div.className = `hud-obj ${o.status}`;
      const box = document.createElement('span');
      box.className = 'box';
      box.textContent = o.status === 'done' ? '✓' : '';
      const txt = document.createElement('span');
      txt.textContent = o.text;
      if (o.progress) {
        const prog = document.createElement('span');
        prog.className = 'prog';
        prog.textContent = ` ${o.progress}`;
        txt.appendChild(prog);
      }
      div.append(box, txt);
      this.elObjectives.appendChild(div);
    }
  }

  update(dt: number, game: Game): void {
    this.tick(dt);
    const p = game.player;
    const runner = game.runner;
    if (!runner) return;
    const cam = game.camera;

    // ---- Objectives / score ------------------------------------------------
    const objKey = runner.objectives.map((o) => `${o.id}:${o.status}:${o.progress ?? ''}`).join('|') + `#${runner.def.id}`;
    if (objKey !== this.objectiveKey) this.setMissionTitle(`${runner.def.index} · ${runner.def.title}`, runner.score);
    this.renderObjectives(runner.objectives, objKey);
    this.elScore.textContent = `SCORE ${String(Math.max(0, Math.round(runner.score))).padStart(6, '0')}`;

    // ---- Flight tapes ------------------------------------------------------
    const knots = p.speed * 1.94384;
    const ft = p.position.y * 3.28084;
    const vsFpm = p.velocity.y * 196.85;
    const agl = game.agl;
    this.elSpeed.textContent = String(Math.round(Math.max(0, knots))).padStart(3, '0');
    this.elMach.textContent = `M ${p.mach.toFixed(2)}`;
    this.elAlt.textContent = String(Math.round(Math.max(0, ft))).padStart(5, '0');
    this.elAgl.textContent = `AGL ${Math.round(Math.max(0, agl) * 3.28084)} FT`;
    this.elVs.textContent = `${vsFpm >= 0 ? '+' : ''}${Math.round(vsFpm / 10) * 10}`;
    this.elG.textContent = `${p.gForce.toFixed(1)} G`;
    this.elAoa.textContent = `${(p.alpha * 57.2958).toFixed(1)}°`;
    this.elThrottle.textContent = `${Math.round(p.throttle * 100)}%`;
    this.barThrottle.style.width = `${Math.round(p.throttle * 100)}%`;
    this.barAb.style.width = `${Math.round(p.afterburnerLevel * 100)}%`;
    this.barAoa.style.width = `${Math.min(100, Math.abs(p.alpha) / 0.32 * 100)}%`;
    this.barRpm.style.width = `${Math.round(p.engineRPM * 100)}%`;
    const gPos = Math.min(100, Math.max(0, ((p.gForce + 2) / 12) * 100));
    this.gDot.style.left = `${gPos}%`;
    this.elEngine.textContent = `${p.engineOn ? (p.afterburnerLevel > 0.2 ? 'AB' : 'MIL') : 'OFF'} ${Math.round(p.throttle * 100)}% · RPM ${Math.round(p.engineRPM * 100)}%`;
    this.elFuel.textContent = `${Math.round(p.fuel)}%`;
    this.elHull.textContent = `${Math.round(p.health)}%`;
    this.elHull.style.color = p.health < 40 ? '#ff6a5a' : '';
    this.elFuel.style.color = p.fuel < 15 ? '#ffc24a' : '';
    this.elAircraft.textContent = p.spec.shortName;
    if (p.spec.weaponType === 'none') this.elWeapon.textContent = 'NONE';
    else if (runner.def.id === 'strike' && !runner.targetDestroyed) this.elWeapon.textContent = `JDAM · MSL ${p.weapons}`;
    else this.elWeapon.textContent = `MSL ${p.weapons}`;

    const chips: [string, string][] = [];
    if (p.gearDown) chips.push(['GEAR', p.speed > 150 ? 'warn' : '']);
    if (p.hookDown) chips.push(['HOOK', '']);
    if (p.afterburnerLevel > 0.25) chips.push(['AB', 'hot']);
    if (p.airbrakeDeployed) chips.push(['BRAKE', 'warn']);
    if (p.onDeck) chips.push(['DECK', '']);
    const chipKey = chips.map((c) => c.join(':')).join('|');
    if (chipKey !== this.statusKey) {
      this.statusKey = chipKey;
      this.elStatus.innerHTML = chips.map(([t, cls]) => `<span class="hud-chip ${cls}">${t}</span>`).join('');
    }

    // ---- Compass -----------------------------------------------------------
    this.drawCompass(p.headingDeg);
    this.elHeading.textContent = `HDG ${String(Math.round(p.headingDeg) % 360).padStart(3, '0')}`;

    // ---- Radar -------------------------------------------------------------
    this.radarTimer -= dt;
    if (this.radarTimer <= 0) {
      this.radarTimer = 0.045;
      this.sweep += 0.08;
      this.drawRadar(game);
    }

    // ---- Speed vignette and cloud whiteout --------------------------------
    const speedFx = Math.max(0, Math.min(0.58, (p.speed - 165) / 700 + p.afterburnerLevel * 0.14 + (p.spec.id === 'darkstar' ? Math.max(0, p.mach - 1) * 0.06 : 0)));
    this.speedVignette.style.opacity = speedFx.toFixed(3);
    this.speedVignette.style.transform = `scale(${(1.02 + speedFx * 0.22).toFixed(3)}) rotate(${(game.elapsed * 18) % 360}deg)`;
    const immersion = game.sky.cloudImmersion;
    this.cloudWhiteout.style.opacity = String(Math.max(0, Math.min(0.94, immersion * 1.12)));

    // ---- Gap meter ---------------------------------------------------------
    const gs = runner.gapState;
    this.gapMeter.classList.toggle('hidden', !gs.active);
    if (gs.active) {
      const l = Math.max(0, Math.round(gs.left));
      const r = Math.max(0, Math.round(gs.right));
      this.gapLeft.textContent = `${l} m`;
      this.gapRight.textContent = `${r} m`;
      this.gapLeft.style.color = l < 12 ? '#ff5a3c' : l < 35 ? '#ffc24a' : '#9dffe6';
      this.gapRight.style.color = r < 12 ? '#ff5a3c' : r < 35 ? '#ffc24a' : '#9dffe6';
      this.gapHint.textContent = gs.hint;
      this.gapHint.style.color = gs.hint.startsWith('ROLL') ? '#ff5a3c' : gs.hint.startsWith('ON') ? '#9dffe6' : '#ffc24a';
    }

    // ---- Lock box ----------------------------------------------------------
    const ls = runner.lockState;
    if (ls.kind === 'none') {
      this.lockBox.classList.add('hidden');
    } else {
      this.lockBox.classList.remove('hidden');
      this.lockBox.classList.toggle('locked', ls.locked);
      const km = (ls.range / 1000).toFixed(1);
      if (ls.locked) {
        this.lockText.textContent = ls.kind === 'ground' ? `LOCKED · ${ls.name} · ENTER TO RELEASE` : `LOCKED · ${ls.name} · ${km} km · ENTER TO FIRE`;
      } else {
        this.lockText.textContent = `ACQUIRING ${Math.round(ls.progress * 100)}% · ${ls.name} · ${km} km`;
      }
    }

    // ---- Target boxes ------------------------------------------------------
    const camPos = cam.position;
    let ti = 0;
    for (const e of runner.enemies) {
      if (!e.alive || ti >= this.targetPool.length) continue;
      this.tmp.copy(e.pos).project(cam);
      const dist = e.pos.distanceTo(camPos);
      if (this.tmp.z < -1 || this.tmp.z > 1 || Math.abs(this.tmp.x) > 1.15 || Math.abs(this.tmp.y) > 1.15) continue;
      const box = this.targetPool[ti++];
      box.root.style.display = 'block';
      const x = (this.tmp.x * 0.5 + 0.5) * this.vw;
      const y = (-this.tmp.y * 0.5 + 0.5) * this.vh;
      box.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      box.label.textContent = `${e.callsign.toUpperCase()} · ${dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(1)} km`}`;
      const locked = runner.lockState.lockTargetName === e.callsign;
      box.root.style.opacity = dist > 6500 ? '0.45' : '1';
      box.root.classList.toggle('locked', locked);
    }
    for (let i = ti; i < this.targetPool.length; i++) this.targetPool[i].root.style.display = 'none';

    // ---- Navigation marker -------------------------------------------------
    const nav = runner.navTarget;
    if (!nav) {
      this.navMarker.classList.add('hidden');
    } else {
      this.navMarker.classList.remove('hidden');
      const camSpace = this.tmp.copy(nav.pos).applyMatrix4(cam.matrixWorldInverse);
      const dist = nav.pos.distanceTo(p.position);
      let x = 0;
      let y = 0;
      let onScreen = false;
      let arrowRot = 0;
      if (camSpace.z < -0.1) {
        this.tmp2.copy(nav.pos).project(cam);
        onScreen = Math.abs(this.tmp2.x) < 0.92 && Math.abs(this.tmp2.y) < 0.86;
        if (onScreen) {
          x = (this.tmp2.x * 0.5 + 0.5) * this.vw;
          y = (-this.tmp2.y * 0.5 + 0.5) * this.vh;
        } else {
          const dx = this.tmp2.x;
          const dy = this.tmp2.y;
          const ang = Math.atan2(dy, dx);
          const m = Math.max(Math.abs(dx) / 0.86, Math.abs(dy) / 0.8) || 1;
          x = ((dx / m) * 0.5 + 0.5) * this.vw;
          y = (-(dy / m) * 0.5 + 0.5) * this.vh;
          arrowRot = Math.atan2(-dy, dx);
        }
      } else {
        // Target is behind the camera: park the marker at the bottom centre.
        x = this.vw * 0.5;
        y = this.vh * 0.66;
        arrowRot = Math.PI * 0.5;
      }
      this.navMarker.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      this.navMarker.classList.toggle('offscreen', !onScreen);
      this.navDiamond.style.transform = `rotate(45deg) rotate(${arrowRot}rad)`;
      const navKey = `${nav.label}|${Math.round(dist)}|${onScreen}|${nav.kind}`;
      if (navKey !== this.navKey) {
        this.navKey = navKey;
        this.navLabel.textContent = `${nav.label} · ${(dist / 1000).toFixed(2)} km`;
        this.navMarker.dataset.kind = nav.kind;
      }
    }

    // ---- Warnings ----------------------------------------------------------
    const warnings: [string, string][] = [];
    if (p.stalled) warnings.push(['STALL — NOSE DOWN, THROTTLE UP', '']);
    if (runner.missileWarning) warnings.push(['MISSILE INBOUND — BREAK & PRESS F FOR FLARES', '']);
    if (p.health < 35) warnings.push(['HULL CRITICAL', '']);
    if (!p.engineOn && !p.onDeck) warnings.push(['ENGINE FLAMEOUT', '']);
    if (p.heat > 95 && !p.onDeck) warnings.push(['ENGINE OVERHEAT — RELEASE AFTERBURNER', 'amber']);
    if (p.fuel < 12 && p.fuel > 0) warnings.push(['LOW FUEL', 'amber']);
    if (p.gearDown && p.speed > 155) warnings.push(['GEAR OVERSPEED', 'amber']);
    if (game.slowmo) warnings.push(['SLOW-MOTION REPLAY · PRESS T TO EXIT', 'info']);
    const lowLimit = runner.def.id === 'canyon' || runner.def.id === 'strike' || runner.def.id === 't_gap' ? 58 : 30;
    if (agl < lowLimit && p.velocity.y < -4 && p.speed > 45 && game.stage === 'flight') warnings.push(['TERRAIN — PULL UP', '']);
    if (runner.def.id === 't_landing' || (runner.def.id === 'carrier' && runner.objectives[3]?.status === 'done')) {
      const inRange = runner.def.id === 't_landing' || p.position.distanceTo(game.carrier.position) < 5000;
      if (inRange && (!p.gearDown || !p.hookDown)) warnings.push([`${!p.gearDown ? 'GEAR UP (G)  ' : ''}${!p.hookDown ? 'HOOK UP (H)' : ''}`, 'amber']);
    }
    if (ls.kind === 'ground' && ls.locked) warnings.push(['TARGET LOCKED — PRESS ENTER TO RELEASE', 'amber']);
    if (ls.kind === 'ground' && !ls.locked && ls.range > 0 && ls.progress > 0) warnings.push([`TARGET ACQUIRING ${Math.round(ls.progress * 100)}%`, 'info']);
    const warnKey = warnings.map((w) => w.join(':')).join('|');
    if (warnKey !== this.warningKey) {
      this.warningKey = warnKey;
      this.elWarnings.innerHTML = warnings.map(([text, cls]) => `<div class="warning-chip ${cls}">${text}</div>`).join('');
    }
  }

  private drawCompass(heading: number): void {
    const c = this.compass;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.width;
    const h = c.height;
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2;
    const pxPerDeg = 5.0;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const labels: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
    for (let offset = -52; offset <= 52; offset += 5) {
      const deg = Math.round(heading / 5) * 5 + offset;
      const x = cx + (deg - heading) * pxPerDeg;
      if (x < 12 || x > w - 12) continue;
      const norm = ((deg % 360) + 360) % 360;
      const major = norm % 30 === 0;
      const mid = norm % 10 === 0;
      ctx.strokeStyle = major ? 'rgba(157,255,230,.95)' : mid ? 'rgba(157,255,230,.55)' : 'rgba(157,255,230,.28)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, h - 2);
      ctx.lineTo(x, h - (major ? 17 : mid ? 11 : 6));
      ctx.stroke();
      if (major) {
        const lbl = labels[norm] ?? String(norm / 10).padStart(2, '0');
        ctx.fillStyle = labels[norm] ? '#ffb347' : 'rgba(157,255,230,.86)';
        ctx.font = labels[norm] ? '700 13px Consolas, monospace' : '600 10px Consolas, monospace';
        ctx.fillText(lbl, x, 3);
      }
    }
    // Centre lubber line.
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx, h - 1);
    ctx.lineTo(cx - 5, h - 10);
    ctx.lineTo(cx + 5, h - 10);
    ctx.closePath();
    ctx.fill();
  }

  private drawRadar(game: Game): void {
    const c = this.radar;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.width;
    const h = c.height;
    const cx = w / 2;
    const cy = h / 2 + 2;
    const R = 82;
    const range = 6000;
    const runner = game.runner!;
    const p = game.player;
    const heading = (p.headingDeg * Math.PI) / 180;
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);
    ctx.clearRect(0, 0, w, h);
    this.radarRange.textContent = `${range / 1000} KM`;

    // Background scope.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(4, 26, 24, 0.5)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(157,255,230,.26)';
    ctx.lineWidth = 1;
    for (const frac of [0.33, 0.66, 1]) {
      ctx.beginPath();
      ctx.arc(cx, cy, R * frac, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - R, cy);
    ctx.lineTo(cx + R, cy);
    ctx.moveTo(cx, cy - R);
    ctx.lineTo(cx, cy + R);
    ctx.stroke();

    // Sweep.
    const a = this.sweep;
    const grad = ctx.createConicGradient ? ctx.createConicGradient(a, cx, cy) : null;
    if (grad) {
      grad.addColorStop(0, 'rgba(157,255,230,0)');
      grad.addColorStop(0.86, 'rgba(157,255,230,0)');
      grad.addColorStop(1, 'rgba(157,255,230,.22)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(157,255,230,.6)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.stroke();

    const toRadar = (wx: number, wz: number): [number, number, number] => {
      const dx = wx - p.position.x;
      const dz = wz - p.position.z;
      const fwd = dx * sinH - dz * cosH;
      const right = dx * cosH + dz * sinH;
      return [cx + (right / range) * R, cy - (fwd / range) * R, Math.hypot(dx, dz)];
    };

    // Enemies.
    for (const e of runner.enemies) {
      if (!e.alive) continue;
      const [x, y, d] = toRadar(e.pos.x, e.pos.z);
      if (d > range * 1.25) continue;
      const locked = runner.lockState.lockTargetName === e.callsign;
      ctx.fillStyle = locked ? '#ffb347' : '#ff5a4a';
      ctx.beginPath();
      ctx.moveTo(x, y - 4.5);
      ctx.lineTo(x + 4, y + 3.5);
      ctx.lineTo(x - 4, y + 3.5);
      ctx.closePath();
      ctx.fill();
    }
    // Wingmen.
    for (const wi of runner.wingmen) {
      const [x, y, d] = toRadar(wi.pos.x, wi.pos.z);
      if (d > range) continue;
      ctx.fillStyle = '#7dffb0';
      ctx.beginPath();
      ctx.arc(x, y, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
    // Navigation target.
    if (runner.navTarget) {
      const [x, y, d] = toRadar(runner.navTarget.pos.x, runner.navTarget.pos.z);
      if (d <= range * 1.25) {
        const clampedX = Math.max(cx - R + 5, Math.min(cx + R - 5, x));
        const clampedY = Math.max(cy - R + 5, Math.min(cy + R - 5, y));
        ctx.strokeStyle = '#ffb347';
        ctx.lineWidth = 1.6;
        ctx.save();
        ctx.translate(clampedX, clampedY);
        ctx.rotate(Math.PI / 4);
        ctx.strokeRect(-4, -4, 8, 8);
        ctx.restore();
      }
    }
    // Carrier is always shown when within range.
    const [kx, ky, kd] = toRadar(game.carrier.position.x, game.carrier.position.z);
    if (kd < range) {
      ctx.fillStyle = '#ffe08a';
      ctx.fillRect(kx - 3, ky - 3, 6, 6);
    }
    ctx.restore();

    // Player marker at centre.
    ctx.fillStyle = '#eafff9';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 6);
    ctx.lineTo(cx + 4.5, cy + 5);
    ctx.lineTo(cx, cy + 2.5);
    ctx.lineTo(cx - 4.5, cy + 5);
    ctx.closePath();
    ctx.fill();
    // North tick on the rim.
    const nx = cx + Math.sin(-heading) * (R + 8);
    const ny = cy + Math.cos(-heading) * (R + 8);
    ctx.fillStyle = '#ffb347';
    ctx.font = '700 10px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny);
  }
}
