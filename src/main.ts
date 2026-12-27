import './styles.css';
import { AIRCRAFT_LIST, AIRCRAFT_SPECS, isAircraftId, type AircraftId } from './aircraft/specs';
import { AudioSystem } from './audio/audio';
import { Game } from './game';
import { loadBestScores, loadSettings, qualityParams, saveBestScore, saveSettings, type Quality } from './core/settings';
import {
  CAMPAIGN,
  CHARACTERS,
  DIFFICULTY_NOTES,
  FREE_LOCATIONS,
  FREE_SPOTS,
  TRAINING,
  getMission,
  type FreeLocation,
  type MissionDef,
} from './gameplay/missions';
import type { Difficulty, MissionResult } from './gameplay/types';
import { HUD } from './ui/hud';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const settings = loadSettings();
let bestScores = loadBestScores();
let selectedDifficulty: Difficulty = 'veteran';
let briefMission: MissionDef | null = null;
let freeLocation: FreeLocation = FREE_LOCATIONS[0];
let aircraftChoice: AircraftId = isAircraftId(settings.aircraft) ? settings.aircraft : 'fa18e';
let currentScreen = 'main';
let lastResult: MissionResult | null = null;
let nextMissionId: string | null = null;
let toastTimer = 0;

const canvas = $<HTMLCanvasElement>('game-canvas');
const hud = new HUD();
const audio = new AudioSystem();
const game = new Game(canvas, hud, audio);

const SCREENS = ['main', 'campaign', 'freeflight', 'training', 'aircraft', 'settings', 'briefing'];

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function toast(text: string): void {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2400);
}

function difficultyLabel(d: string): string {
  return d.charAt(0).toUpperCase() + d.slice(1);
}

function hideOverlays(): void {
  $('screen-pause').classList.add('hidden');
  $('screen-result').classList.add('hidden');
}

function hideAllScreens(): void {
  for (const s of SCREENS) $('screen-' + s).classList.remove('active');
  currentScreen = '';
}

function showPauseOverlay(): void {
  fillPauseStats();
  const cp = $<HTMLButtonElement>('pause-checkpoint');
  cp.classList.toggle('is-disabled', !game.runner?.checkpointAvailable);
  $('screen-pause').classList.remove('hidden');
  hideAllScreens();
}

function fillPauseStats(): void {
  const p = game.player;
  const runner = game.runner;
  if (!p || !runner) return;
  const stat = (label: string, val: string) => `<div><span>${label}</span><b>${val}</b></div>`;
  $('pause-stats').innerHTML = [
    stat('SCORE', String(Math.round(runner.score))),
    stat('ELAPSED', fmtTime(runner.missionTime)),
    stat('DIFFICULTY', difficultyLabel(game.difficulty).toUpperCase()),
    stat('MACH', p.mach.toFixed(2)),
    stat('G-LOAD', `${p.gForce.toFixed(1)} G`),
    stat('HULL', `${Math.round(p.health)}%`),
  ].join('');
}

function showScreen(id: string): void {
  for (const s of SCREENS) $('screen-' + s).classList.toggle('active', s === id);
  currentScreen = id;
  if (id === 'aircraft') {
    renderAircraft();
    game.setMenuMode('aircraft');
  } else if (game.state === 'menu') {
    game.setMenuMode('attract');
  }
  if (id === 'campaign') renderCampaign();
  if (id === 'training') renderTraining();
  if (id === 'freeflight') renderFreeFlight();
  if (id === 'settings') syncSettingsUI();
  const sc = $('screen-' + id);
  if (sc) sc.scrollTop = 0;
}

function launch(missionId: string, opts: { difficulty?: Difficulty; aircraft?: string; freeLocation?: FreeLocation } = {}): void {
  audio.init(settings);
  audio.playClick();
  hideOverlays();
  hideAllScreens();
  game.startMission(missionId, {
    difficulty: opts.difficulty ?? selectedDifficulty,
    aircraft: opts.aircraft ?? aircraftChoice,
    freeLocation: opts.freeLocation ?? freeLocation,
  });
}

function selectedSpecLabel(def: MissionDef): string {
  if (def.aircraft === 'select') return `YOUR AIRFRAME · ${AIRCRAFT_SPECS[aircraftChoice].shortName}`;
  return AIRCRAFT_SPECS[def.aircraft].shortName;
}

// ============================================================================
// CARDS AND BRIEFINGS
// ============================================================================

function makeMissionCard(def: MissionDef): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.className = 'mission-card';
  btn.dataset.index = def.index;
  const best = bestScores[def.id];
  const top = def.kind === 'campaign' ? `MISSION ${def.index}` : `TRAINING ${def.index}`;
  const kindLabel = def.kind === 'campaign' ? 'CAMPAIGN' : 'TRAINING WING';
  btn.innerHTML = `
    <div class="mc-top"><span>${top} · ${kindLabel}</span><span class="tag">${selectedSpecLabel(def)}</span></div>
    <h3>${esc(def.title)}</h3>
    <p>${esc(def.description)}</p>
    <div class="mc-foot">
      <span>${esc(def.duration)} · ${esc(def.timeOfDay.split('·')[0].trim().toUpperCase())}</span>
      ${best ? `<span class="mc-best">BEST ${String(Math.round(best)).padStart(6, '0')}</span>` : '<span class="mc-best">UNFLOWN</span>'}
    </div>`;
  btn.addEventListener('click', () => openBriefing(def));
  return btn;
}

function renderCampaign(): void {
  const grid = $('campaign-grid');
  grid.innerHTML = '';
  for (const def of CAMPAIGN) grid.appendChild(makeMissionCard(def));
}

function renderTraining(): void {
  const grid = $('training-grid');
  grid.innerHTML = '';
  for (const def of TRAINING) grid.appendChild(makeMissionCard(def));
  const spec = AIRCRAFT_SPECS[aircraftChoice];
  const note = spec.id === 'darkstar' ? 'Darkstar has no weapons or carrier gear: combat training flights substitute the F/A-18E.' : '';
  $('training-aircraft').innerHTML = `CURRENT AIRFRAME: <b>${esc(spec.name)}</b> · <span>${esc(spec.nickname)}</span><br><span>Change it in AIRCRAFT SELECTION.</span>${note ? `<br><span>${note}</span>` : ''}`;
}

function renderFreeFlight(): void {
  const grid = $('freeflight-grid');
  grid.innerHTML = '';
  for (const loc of FREE_LOCATIONS) {
    const btn = document.createElement('button');
    btn.className = 'mission-card' + (loc.id === freeLocation.id ? ' selected' : '');
    btn.dataset.index = loc.tag.split('·')[0].trim();
    btn.innerHTML = `
      <div class="mc-top"><span>${esc(loc.tag)}</span><span class="tag">${AIRCRAFT_SPECS[aircraftChoice].shortName}</span></div>
      <h3>${esc(loc.title)}</h3>
      <p>${esc(loc.description)}</p>
      <div class="mc-foot"><span>START ${loc.altAGL} M AGL · ${loc.airspeed} M/S</span><span>${loc.id === freeLocation.id ? 'SELECTED ✓' : 'SELECT'}</span></div>`;
    btn.addEventListener('click', () => {
      freeLocation = loc;
      audio.playClick();
      renderFreeFlight();
    });
    grid.appendChild(btn);
  }
  const spec = AIRCRAFT_SPECS[aircraftChoice];
  const note = spec.id === 'darkstar' ? 'Hypersonic experimental · best used at the Salt Flats. No weapons or carrier gear.' : `${spec.role}.`;
  $('freeflight-aircraft').innerHTML = `SELECTED AIRFRAME: <b>${esc(spec.name)}</b> · <span>${esc(spec.nickname)}</span><br>${esc(note)} <span>Change it in AIRCRAFT SELECTION.</span>`;
}

function openBriefing(def: MissionDef): void {
  briefMission = def;
  const back = document.querySelector('#screen-briefing .back-btn') as HTMLButtonElement;
  const backTarget = def.kind === 'training' ? 'training' : 'campaign';
  back.dataset.goto = backTarget;
  back.textContent = def.kind === 'training' ? '← TRAINING WING' : '← MISSION BOARD';
  $('brief-kicker').textContent = def.kind === 'training' ? `TRAINING ${def.index} · ${def.kind.toUpperCase()}` : `MISSION ${def.index} · CAMPAIGN`;
  $('brief-title').textContent = def.title;
  $('brief-tagline').textContent = def.tagline;
  const spec = AIRCRAFT_SPECS[def.aircraft === 'select' ? aircraftChoice : def.aircraft];
  const pill = (label: string, value: string) => `<div class="meta-pill">${label}<b>${esc(value)}</b></div>`;
  const acText = def.aircraft === 'select' ? `YOUR CHOICE · ${spec.shortName}` : spec.name;
  $('brief-meta').innerHTML = [
    pill('AIRCRAFT', acText),
    pill('LOCATION', def.location),
    pill('TIME', def.timeOfDay),
    pill('DURATION', def.duration),
  ].join('');

  const dlg = $('brief-dialogue');
  dlg.innerHTML = '';
  for (const line of def.brief) {
    const c = CHARACTERS[line.who];
    const div = document.createElement('div');
    div.className = 'dialogue-line';
    if (line.role === 'player' || line.who === 'Maverick') div.dataset.role = 'player';
    div.innerHTML = `
      <div class="dialogue-avatar">${esc(c ? c.initials : '??')}</div>
      <div>
        <div class="dialogue-who">${esc(c ? `${c.callsign.toUpperCase()} · ${c.rank.replace(', U.S. Navy', '').toUpperCase()}` : line.who)}</div>
        <div class="dialogue-what">${esc(line.text)}</div>
      </div>`;
    dlg.appendChild(div);
  }

  const ol = $('brief-objectives');
  ol.innerHTML = def.objectives.map((o) => `<li>${esc(o)}</li>`).join('');
  refreshBriefingControls();
  showScreen('briefing');
}

function refreshBriefingControls(): void {
  if (!briefMission) return;
  const def = briefMission;
  document.querySelectorAll<HTMLButtonElement>('#difficulty-seg button').forEach((b) => {
    b.classList.toggle('active', b.dataset.difficulty === selectedDifficulty);
  });
  $('difficulty-note').textContent = DIFFICULTY_NOTES[selectedDifficulty];
  const launchSpan = document.querySelector('#brief-launch span');
  if (launchSpan) launchSpan.textContent = def.kind === 'training' ? 'BEGIN TRAINING' : 'LAUNCH MISSION';
  const best = bestScores[def.id];
  $('brief-best').textContent = best ? `BEST SCORE ON THIS DEVICE · ${String(Math.round(best)).padStart(6, '0')}` : 'NO SCORE LOGGED FOR THIS FLIGHT YET';
  const spec = AIRCRAFT_SPECS[def.aircraft === 'select' ? aircraftChoice : def.aircraft];
  const dlgRole = document.querySelector('#brief-meta .meta-pill b');
  if (dlgRole) dlgRole.textContent = def.aircraft === 'select' ? `YOUR CHOICE · ${spec.shortName}` : spec.name;
}

// ============================================================================
// AIRCRAFT VIEWER
// ============================================================================

function renderAircraft(): void {
  aircraftChoice = isAircraftId(settings.aircraft) ? settings.aircraft : 'fa18e';
  const list = $('aircraft-list');
  list.innerHTML = '';
  for (const spec of AIRCRAFT_LIST) {
    const btn = document.createElement('button');
    btn.className = 'ac-btn' + (spec.id === aircraftChoice ? ' active' : '');
    btn.innerHTML = `<b>${esc(spec.name)}</b><span>${esc(spec.role.toUpperCase())}</span>`;
    btn.addEventListener('click', () => selectAircraft(spec.id));
    list.appendChild(btn);
  }
  const spec = AIRCRAFT_SPECS[aircraftChoice];
  const row = (label: string, value: number) => `<div class="stat-row"><span>${label}</span><div class="stat-track"><i style="width:${value}%"></i></div><b>${value}</b></div>`;
  let note = '';
  if (spec.id === 'darkstar') note = '<p class="fine-note" style="margin-top:12px">Darkstar is a hypersonic test aircraft. It has no weapons or carrier gear: Free Flight and Mission 04 let you fly it. Dogfight, carrier and combat training substitute the F/A-18E.</p>';
  else if (spec.id === 'f14') note = '<p class="fine-note" style="margin-top:12px">Carrier capable with landing gear and tailhook. Heavier handling: use afterburner to recover energy in turns.</p>';
  else note = '<p class="fine-note" style="margin-top:12px">Carrier capable with landing gear, tailhook, cannon-armed missiles and flares. Flown in Campaign missions 1, 2, 3 and 5.</p>';
  $('aircraft-stats').innerHTML = `
    <p class="ac-desc"><b>${esc(spec.name)}</b> — ${esc(spec.role)}. ${esc(spec.description)}</p>
    ${row('TOP SPEED', spec.stats.speed)}
    ${row('AGILITY', spec.stats.agility)}
    ${row('ACCELERATION', spec.stats.acceleration)}
    ${row('STABILITY', spec.stats.stability)}
    ${note}`;
}

function selectAircraft(id: AircraftId): void {
  aircraftChoice = id;
  settings.aircraft = id;
  saveSettings(settings);
  audio.playClick();
  game.onSettingsChanged(settings);
  game.setMenuMode('aircraft');
  renderAircraft();
  renderFreeFlight();
  renderTraining();
  renderCampaign();
  if (briefMission) refreshBriefingControls();
}

// ============================================================================
// SETTINGS UI
// ============================================================================

function qualityNote(q: Quality): string {
  const p = qualityParams(q);
  return `${q.toUpperCase()} · ${p.shadow ? `${p.shadow} PX SHADOWS` : 'NO SHADOWS'} · ${p.levels} CLIPMAP LEVELS · ${p.clouds} CLOUD PUFFS · ${p.cityGrid}×${p.cityGrid} CITY GRID · RENDER SCALE ${p.pixelRatio.toFixed(2)}×`;
}

function syncSettingsUI(): void {
  const setRange = (id: string, val: number) => {
    ($(id) as HTMLInputElement).value = String(val);
  };
  setRange('set-master', settings.master);
  setRange('set-music', settings.music);
  setRange('set-sfx', settings.sfx);
  setRange('set-sensitivity', settings.sensitivity);
  setRange('set-shake', settings.shake);
  ($('set-voice') as HTMLInputElement).checked = settings.voice;
  ($('set-invert') as HTMLInputElement).checked = settings.invertPitch;
  refreshSettingLabels();
  document.querySelectorAll<HTMLButtonElement>('#quality-seg button').forEach((b) => b.classList.toggle('active', b.dataset.quality === settings.quality));
  $('quality-note').textContent = qualityNote(settings.quality);
}

function refreshSettingLabels(): void {
  $('val-master').textContent = `${Math.round(settings.master * 100)}%`;
  $('val-music').textContent = `${Math.round(settings.music * 100)}%`;
  $('val-sfx').textContent = `${Math.round(settings.sfx * 100)}%`;
  $('val-sensitivity').textContent = settings.sensitivity.toFixed(2);
  $('val-shake').textContent = settings.shake.toFixed(2);
}

function readSettingsFromUI(apply = true): void {
  settings.master = clamp01(parseFloat(($('set-master') as HTMLInputElement).value));
  settings.music = clamp01(parseFloat(($('set-music') as HTMLInputElement).value));
  settings.sfx = clamp01(parseFloat(($('set-sfx') as HTMLInputElement).value));
  settings.voice = ($('set-voice') as HTMLInputElement).checked;
  settings.sensitivity = Math.min(2.5, Math.max(0.3, parseFloat(($('set-sensitivity') as HTMLInputElement).value) || 1));
  settings.invertPitch = ($('set-invert') as HTMLInputElement).checked;
  settings.shake = Math.min(1.5, Math.max(0, parseFloat(($('set-shake') as HTMLInputElement).value) || 0));
  refreshSettingLabels();
  saveSettings(settings);
  if (apply) game.onSettingsChanged(settings);
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
}

function wireSettings(): void {
  for (const id of ['set-master', 'set-music', 'set-sfx', 'set-sensitivity', 'set-shake']) {
    $(id).addEventListener('input', () => readSettingsFromUI(true));
  }
  for (const id of ['set-voice', 'set-invert']) {
    $(id).addEventListener('change', () => readSettingsFromUI(true));
  }
  document.querySelectorAll<HTMLButtonElement>('#quality-seg button').forEach((b) => {
    b.addEventListener('click', () => {
      const q = b.dataset.quality as Quality;
      if (q === settings.quality) return;
      settings.quality = q;
      saveSettings(settings);
      syncSettingsUI();
      toast(`GRAPHICS: ${q.toUpperCase()} · REBUILDING WORLD`);
      // Let the toast paint before the world rebuild blocks the main thread.
      window.setTimeout(() => game.onSettingsChanged(settings), 30);
    });
  });
}

// ============================================================================
// RESULT OVERLAY
// ============================================================================

function gradeFor(result: MissionResult): string {
  if (!result.success) return 'F';
  const t = result.difficulty === 'ace' ? [800, 400] : result.difficulty === 'recruit' ? [1500, 750] : [1100, 550];
  return result.score >= t[0] ? 'A' : result.score >= t[1] ? 'B' : 'C';
}

function showResult(result: MissionResult): void {
  lastResult = result;
  const prevBest = bestScores[result.missionId] ?? 0;
  let newBest = false;
  if (result.success) {
    saveBestScore(result.missionId, result.score);
    bestScores = loadBestScores();
    newBest = result.score > prevBest;
  }
  const card = document.querySelector('#screen-result .overlay-card') as HTMLDivElement;
  card.classList.toggle('failed', !result.success);
  $('result-kicker').textContent = result.success ? `MISSION COMPLETE · ${difficultyLabel(result.difficulty).toUpperCase()}` : 'MISSION FAILED';
  $('result-title').textContent = result.success ? 'MISSION ACCOMPLISHED' : 'MISSION FAILED';
  $('result-subtitle').textContent = result.success
    ? `${result.title} — cleared in ${fmtTime(result.time)} flying the ${AIRCRAFT_SPECS[isAircraftId(result.aircraftId) ? result.aircraftId : 'fa18e'].name}.${newBest ? ' NEW BEST SCORE.' : ''}`
    : `${result.title} — ${result.reason ?? 'The flight was lost.'} Check the objective list and try the last checkpoint or fly it again.`;
  $('result-grade').textContent = gradeFor(result);
  const stat = (label: string, val: string, gold = false) => `<div class="result-stat ${gold ? 'gold' : ''}"><span>${label}</span><b>${val}</b></div>`;
  $('result-stats').innerHTML = [
    stat('SCORE', String(Math.round(result.score)).padStart(6, '0'), true),
    stat('FLIGHT TIME', fmtTime(result.time)),
    stat('MAX G', `${result.maxG.toFixed(1)} G`),
    stat('MAX MACH', result.maxMach.toFixed(2)),
    stat('DIFFICULTY', difficultyLabel(result.difficulty).toUpperCase()),
    stat('AIRCRAFT', AIRCRAFT_SPECS[isAircraftId(result.aircraftId) ? result.aircraftId : 'fa18e'].shortName),
    stat('BEST SCORE', String(Math.round(bestScores[result.missionId] ?? 0)).padStart(6, '0')),
  ].join('');
  // Next mission.
  nextMissionId = null;
  if (result.success) {
    const list = result.missionId.startsWith('t_') ? TRAINING : CAMPAIGN;
    const idx = list.findIndex((m) => m.id === result.missionId);
    if (idx >= 0 && idx < list.length - 1) nextMissionId = list[idx + 1].id;
  }
  const nextBtn = $<HTMLButtonElement>('result-next');
  nextBtn.classList.toggle('hidden', !nextMissionId);
  if (nextMissionId) {
    const nd = getMission(nextMissionId);
    const span = nextBtn.querySelector('span');
    if (span) span.textContent = `NEXT: ${nd ? nd.title : 'MISSION'}`;
  }
  const cpBtn = $<HTMLButtonElement>('result-checkpoint');
  cpBtn.classList.toggle('hidden', !(result.checkpointAvailable && !!game.runner));
  $('screen-pause').classList.add('hidden');
  $('screen-result').classList.remove('hidden');
  renderCampaign();
  renderTraining();
}

// ============================================================================
// EVENT WIRING
// ============================================================================

function wireUI(): void {
  // Navigation buttons.
  document.querySelectorAll<HTMLButtonElement>('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.init(settings);
      audio.playClick();
      const to = btn.dataset.goto!;
      if (to === 'dogfight') {
        launch('dogfight', { aircraft: aircraftChoice });
        return;
      }
      if (to === 'main' && game.state === 'paused') {
        // Returning from settings opened inside the pause menu.
        hideAllScreens();
        showPauseOverlay();
        return;
      }
      showScreen(to);
    });
  });

  // Click sound + audio unlock for all buttons.
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement | null)?.closest('button');
    if (!b) return;
    audio.init(settings);
    if (!b.closest('#screen-pause') && !b.closest('#screen-result')) audio.playClick();
  });

  document.querySelectorAll<HTMLButtonElement>('#difficulty-seg button').forEach((b) => {
    b.addEventListener('click', () => {
      selectedDifficulty = b.dataset.difficulty as Difficulty;
      refreshBriefingControls();
    });
  });

  $('brief-launch').addEventListener('click', () => {
    if (!briefMission) return;
    launch(briefMission.id, { difficulty: selectedDifficulty });
  });

  $('freeflight-launch').addEventListener('click', () => {
    launch('free', { aircraft: aircraftChoice, freeLocation });
  });

  $('aircraft-confirm').addEventListener('click', () => {
    settings.aircraft = aircraftChoice;
    saveSettings(settings);
    toast(`AIRFRAME CONFIRMED · ${AIRCRAFT_SPECS[aircraftChoice].name}`);
    showScreen('main');
  });

  // Pause overlay.
  $('pause-resume').addEventListener('click', () => game.resume());
  $('pause-restart').addEventListener('click', () => {
    const id = game.runner?.def.id ?? game.missionDef.id;
    hideOverlays();
    launch(id, { difficulty: game.difficulty });
  });
  $('pause-checkpoint').addEventListener('click', () => {
    if (!game.runner?.checkpointAvailable) {
      toast('NO CHECKPOINT SAVED YET');
      return;
    }
    hideOverlays();
    if (!game.loadCheckpoint()) toast('CHECKPOINT UNAVAILABLE');
  });
  $('pause-settings').addEventListener('click', () => {
    $('screen-pause').classList.add('hidden');
    showScreen('settings');
  });
  $('pause-quit').addEventListener('click', () => {
    hideOverlays();
    game.enterMenu();
    showScreen('main');
  });

  // Result overlay.
  $('result-next').addEventListener('click', () => {
    if (!nextMissionId) return;
    const id = nextMissionId;
    hideOverlays();
    launch(id, { difficulty: lastResult?.difficulty ?? selectedDifficulty });
  });
  $('result-retry').addEventListener('click', () => {
    if (!lastResult) return;
    hideOverlays();
    launch(lastResult.missionId, { difficulty: lastResult.difficulty, aircraft: lastResult.aircraftId, freeLocation });
  });
  $('result-checkpoint').addEventListener('click', () => {
    hideOverlays();
    if (!game.loadCheckpoint()) {
      toast('CHECKPOINT UNAVAILABLE');
      $('screen-result').classList.remove('hidden');
    }
  });
  $('result-menu').addEventListener('click', () => {
    hideOverlays();
    game.enterMenu();
    showScreen('main');
  });

  wireSettings();
}

// ============================================================================
// BOOT
// ============================================================================

async function boot(): Promise<void> {
  game.callbacks = {
    onMissionStart: () => {
      hideAllScreens();
      hideOverlays();
    },
    onPause: (paused: boolean) => {
      if (paused) showPauseOverlay();
      else $('screen-pause').classList.add('hidden');
    },
    onComplete: (result) => showResult(result),
    onFail: (result) => showResult(result),
  };

  wireUI();
  renderCampaign();
  renderTraining();
  renderFreeFlight();
  renderAircraft();
  syncSettingsUI();

  const loading = $('loading');
  const statusEl = $('loading-status');
  const fill = $('loading-fill');
  const setStatus = (text: string, pct: number) => {
    statusEl.textContent = text;
    fill.style.width = `${pct}%`;
  };
  setStatus('STARTING SYSTEMS…', 5);
  try {
    await game.initWorld(setStatus);
  } catch (err) {
    console.error('World initialization failed', err);
    statusEl.textContent = `INITIALIZATION ERROR: ${(err as Error).message}`;
    return;
  }

  // Debug / test API (read-mostly helpers; also used by automated checks).
  const api = {
    game,
    hud,
    audio,
    debugInfo: () => game.debugInfo(),
    debugOpen: (id: string) => showScreen(id),
    debugStart: (id: string, opts: { difficulty?: Difficulty; aircraft?: string; freeLocation?: FreeLocation } = {}) => launch(id, opts),
    debugSetPlayer: (pos: { x: number; y: number; z: number }, headingDeg: number, speed: number) => game.debugSetPlayer(pos, headingDeg, speed),
    debugPause: () => game.pause(),
    debugResume: () => game.resume(),
    debugCheckpoint: () => game.loadCheckpoint(),
    debugOpenOverlay: (which: 'pause' | 'complete' | 'fail' | 'none') => {
      if (which === 'pause') showPauseOverlay();
      else if (which === 'complete' || which === 'fail') {
        if (lastResult) {
          lastResult.success = which === 'complete';
          showResult(lastResult);
        }
      } else hideOverlays();
    },
    debugMissions: CAMPAIGN,
    debugLocations: [...FREE_LOCATIONS, ...FREE_SPOTS],
    debugGetState: () => ({ state: game.state, stage: game.stage, screen: currentScreen, mission: game.runner?.def.id, difficulty: game.difficulty }),
  };
  (window as unknown as Record<string, unknown>).__MAVERICK__ = api;

  showScreen('main');
  loading.classList.add('done');
  window.setTimeout(() => {
    loading.style.display = 'none';
  }, 700);
  console.log('[TOP GUN: MAVERICK] world ready', game.debugInfo());
}

void boot();
