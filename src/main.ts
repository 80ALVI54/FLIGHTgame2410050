import './styles.css';
import { AIRCRAFT_LIST, AIRCRAFT_SPECS, isAircraftId, type AircraftId } from './aircraft/specs';
import { AudioSystem } from './audio/audio';
import { Game } from './game';
import { loadSettings, qualityParams, saveSettings, type Quality } from './core/settings';
import { FREE_LOCATIONS, FREE_SPOTS, type FreeLocation } from './gameplay/missions';
import { HUD } from './ui/hud';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

const settings = loadSettings();
const FREE_PLACES: FreeLocation[] = [...FREE_LOCATIONS, ...FREE_SPOTS];
let freeLocation: FreeLocation = FREE_PLACES.find((l) => l.id === 'city') ?? FREE_LOCATIONS[0];
let aircraftChoice: AircraftId = isAircraftId(settings.aircraft) ? settings.aircraft : 'fa18e';
let currentScreen = 'main';
let toastTimer = 0;

const canvas = $<HTMLCanvasElement>('game-canvas');
const hud = new HUD();
const audio = new AudioSystem();
const game = new Game(canvas, hud, audio);

const SCREENS = ['main', 'freeflight', 'aircraft', 'settings'];

function toast(text: string): void {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2400);
}

function hideOverlays(): void {
  $('screen-pause').classList.add('hidden');
}

function hideAllScreens(): void {
  for (const s of SCREENS) $('screen-' + s).classList.remove('active');
  currentScreen = '';
}

function showPauseOverlay(): void {
  fillPauseStats();
  $('screen-pause').classList.remove('hidden');
  hideAllScreens();
}

function fillPauseStats(): void {
  const p = game.player;
  const runner = game.runner;
  if (!p || !runner) return;
  const stat = (label: string, val: string) => `<div><span>${label}</span><b>${val}</b></div>`;
  $('pause-stats').innerHTML = [
    stat('ELAPSED', fmtTime(runner.missionTime)),
    stat('MACH', p.mach.toFixed(2)),
    stat('G-LOAD', `${p.gForce.toFixed(1)} G`),
    stat('HULL', `${Math.round(p.health)}%`),
  ].join('');
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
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
  if (id === 'freeflight') renderFreeFlight();
  if (id === 'settings') syncSettingsUI();
  const sc = $('screen-' + id);
  if (sc) sc.scrollTop = 0;
}

function launch(opts: { aircraft?: string; freeLocation?: FreeLocation } = {}): void {
  audio.init(settings);
  audio.playClick();
  hideOverlays();
  hideAllScreens();
  game.startMission('free', {
    aircraft: opts.aircraft ?? aircraftChoice,
    freeLocation: opts.freeLocation ?? freeLocation,
  });
}

// ============================================================================
// FREE ROAMING MAP
// ============================================================================

function renderFreeFlight(): void {
  const grid = $('freeflight-grid');
  grid.innerHTML = '';
  for (const loc of FREE_PLACES) {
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
  if (spec.id === 'darkstar') note = '<p class="fine-note" style="margin-top:12px">Darkstar is a hypersonic test aircraft. It has no weapons or carrier gear. Use it for high-speed coastal runs.</p>';
  else if (spec.id === 'f14') note = '<p class="fine-note" style="margin-top:12px">Carrier capable with landing gear and tailhook. Heavier handling: use afterburner to recover energy in turns.</p>';
  else if (spec.id === 'mig29') note = '<p class="fine-note" style="margin-top:12px">Twin-tail, twin-engine fighter in blue splinter camouflage. Light and agile: it turns fast and climbs hard. Landing gear and tailhook fitted.</p>';
  else note = '<p class="fine-note" style="margin-top:12px">Carrier capable with landing gear, tailhook, cannon-armed missiles and flares.</p>';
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
}

// ============================================================================
// SETTINGS UI
// ============================================================================

function qualityNote(q: Quality): string {
  const p = qualityParams(q);
  return `${q.toUpperCase()} · ${p.shadow ? `${p.shadow} PX SHADOWS` : 'NO SHADOWS'} · ${p.levels} CLIPMAP LEVELS · HIGH CIRRUS STREAKS · ${p.cityGrid}×${p.cityGrid} CITY GRID · RENDER SCALE ${p.pixelRatio.toFixed(2)}×`;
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
// EVENT WIRING
// ============================================================================

function wireUI(): void {
  // Navigation buttons.
  document.querySelectorAll<HTMLButtonElement>('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.init(settings);
      audio.playClick();
      const to = btn.dataset.goto!;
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
    if (!b.closest('#screen-pause')) audio.playClick();
  });

  $('freeflight-launch').addEventListener('click', () => {
    launch({ aircraft: aircraftChoice, freeLocation });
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
    hideOverlays();
    launch({ aircraft: aircraftChoice, freeLocation });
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
    onFail: () => {
      hideOverlays();
      game.enterMenu();
      showScreen('main');
    },
  };

  wireUI();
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
    debugStart: (id: string, opts: { aircraft?: string; freeLocation?: FreeLocation } = {}) => launch(opts),
    debugSetPlayer: (pos: { x: number; y: number; z: number }, headingDeg: number, speed: number) => game.debugSetPlayer(pos, headingDeg, speed),
    debugPause: () => game.pause(),
    debugResume: () => game.resume(),
    debugOpenOverlay: (which: 'pause' | 'complete' | 'fail' | 'none') => {
      if (which === 'pause') showPauseOverlay();
      else hideOverlays();
    },
    debugLocations: [...FREE_LOCATIONS, ...FREE_SPOTS],
    debugGetState: () => ({ state: game.state, stage: game.stage, screen: currentScreen, mission: game.runner?.def.id }),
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
