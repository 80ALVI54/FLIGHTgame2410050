import { clamp, lerp } from '../core/math';
import type { Settings } from '../core/settings';

export interface EngineAudioState {
  active: boolean;
  engineOn: boolean;
  rpm: number;
  throttle: number;
  ab: number;
  speed: number;
  stalled: boolean;
  onGround: boolean;
  damage: number;
}

const CHORDS: number[][] = [
  [146.83, 174.61, 220.0, 293.66], // D minor
  [116.54, 146.83, 174.61, 233.08], // Bb major
  [130.81, 196.0, 233.08, 261.63], // F major (add 9 colour)
  [130.81, 164.81, 196.0, 261.63], // C major
  [110.0, 146.83, 174.61, 220.0], // A minor / Dm colour
  [116.54, 146.83, 174.61, 220.0], // Bb
  [98.0, 146.83, 196.0, 246.94], // G minor 7
  [110.0, 138.59, 164.81, 220.0], // A major
];
const MELODY: number[] = [
  587.33, 0, 523.25, 440.0, 587.33, 698.46, 659.25, 0, 523.25, 587.33, 440.0, 0, 523.25, 659.25, 587.33, 523.25, 440.0, 0, 587.33, 698.46,
  783.99, 698.46, 587.33, 0, 880.0, 783.99, 698.46, 587.33, 523.25, 0, 587.33, 659.25,
];

/**
 * Fully synthesized aviation audio: jet spool, afterburner roar, wind, warnings,
 * radio blips, missiles, explosions, sonic booms and an original orchestral-style
 * score. No external audio files are used.
 */
export class AudioSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private engineBus: GainNode | null = null;

  private engOsc1: OscillatorNode | null = null;
  private engOsc2: OscillatorNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private engGain: GainNode | null = null;

  private jetSource: AudioBufferSourceNode | null = null;
  private jetFilter: BiquadFilterNode | null = null;
  private jetGain: GainNode | null = null;

  private whine: OscillatorNode | null = null;
  private whineGain: GainNode | null = null;

  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private settings: Settings | null = null;
  private musicMode: 'menu' | 'mission' | 'silent' = 'menu';
  private musicLevel = 0;
  private nextChordTime = 0;
  private chordIndex = 0;
  private melodyStep = 0;
  private started = false;
  private speechVoice: SpeechSynthesisVoice | null = null;

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Call from a user gesture (click/keydown). */
  init(settings: Settings): void {
    this.settings = settings;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch {
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = settings.master;
    this.master.connect(ctx.destination);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = settings.sfx;
    this.sfxBus.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = settings.music;
    this.musicBus.connect(this.master);
    this.engineBus = ctx.createGain();
    this.engineBus.gain.value = 0.85;
    this.engineBus.connect(this.sfxBus);

    // Noise buffer (2 s white noise).
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buf;

    // ---- Engine rumble -----------------------------------------------------
    this.engOsc1 = ctx.createOscillator();
    this.engOsc1.type = 'sawtooth';
    this.engOsc1.frequency.value = 44;
    this.engOsc2 = ctx.createOscillator();
    this.engOsc2.type = 'triangle';
    this.engOsc2.frequency.value = 88;
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.frequency.value = 260;
    this.engFilter.Q.value = 1.2;
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.engOsc1.connect(this.engFilter);
    this.engOsc2.connect(this.engFilter);
    this.engFilter.connect(this.engGain);
    this.engGain.connect(this.engineBus);
    this.engOsc1.start();
    this.engOsc2.start();

    // ---- Jet roar noise ----------------------------------------------------
    this.jetSource = ctx.createBufferSource();
    this.jetSource.buffer = buf;
    this.jetSource.loop = true;
    this.jetFilter = ctx.createBiquadFilter();
    this.jetFilter.type = 'bandpass';
    this.jetFilter.frequency.value = 500;
    this.jetFilter.Q.value = 0.7;
    this.jetGain = ctx.createGain();
    this.jetGain.gain.value = 0;
    this.jetSource.connect(this.jetFilter);
    this.jetFilter.connect(this.jetGain);
    this.jetGain.connect(this.engineBus);
    this.jetSource.start();

    // ---- Turbine whine -----------------------------------------------------
    this.whine = ctx.createOscillator();
    this.whine.type = 'sine';
    this.whine.frequency.value = 900;
    this.whineGain = ctx.createGain();
    this.whineGain.gain.value = 0;
    this.whine.connect(this.whineGain);
    this.whineGain.connect(this.engineBus);
    this.whine.start();

    // ---- Wind / airframe noise --------------------------------------------
    this.windSource = ctx.createBufferSource();
    this.windSource.buffer = buf;
    this.windSource.loop = true;
    this.windSource.playbackRate.value = 1.23;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 500;
    this.windFilter.Q.value = 0.4;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    this.windSource.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.sfxBus);
    this.windSource.start();

    this.nextChordTime = ctx.currentTime + 0.25;
    this.started = true;
    this.pickVoice();
    if (ctx.state === 'suspended') void ctx.resume();
  }

  private pickVoice(): void {
    try {
      if (!('speechSynthesis' in window)) return;
      const voices = window.speechSynthesis.getVoices();
      if (voices.length) {
        this.speechVoice =
          voices.find((v) => /en-(US|GB)/i.test(v.lang) && /male|david|guy|alex|daniel|george|mark/i.test(v.name)) ||
          voices.find((v) => /en-(US|GB)/i.test(v.lang)) ||
          voices[0];
      } else {
        window.speechSynthesis.onvoiceschanged = () => this.pickVoice();
      }
    } catch {
      this.speechVoice = null;
    }
  }

  applySettings(settings: Settings): void {
    this.settings = settings;
    if (!this.ctx || !this.master || !this.sfxBus || !this.musicBus) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(settings.master, t, 0.05);
    this.sfxBus.gain.setTargetAtTime(settings.sfx, t, 0.05);
    this.musicBus.gain.setTargetAtTime(settings.music, t, 0.05);
    if (!settings.voice) {
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* ignore */
      }
    }
  }

  setMusicMode(mode: 'menu' | 'mission' | 'silent'): void {
    this.musicMode = mode;
  }

  private now(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  // ==========================================================================
  // CONTINUOUS LOOPS
  // ==========================================================================

  update(dt: number, state: EngineAudioState): void {
    if (!this.ctx || !this.settings) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = state.active && state.engineOn ? 1 : 0;

    // Engine core.
    const rpm = clamp(state.rpm, 0, 1);
    const baseFreq = 32 + rpm * 36 + state.throttle * 30 + state.ab * 34;
    if (this.engOsc1) this.engOsc1.frequency.setTargetAtTime(baseFreq, t, 0.06);
    if (this.engOsc2) this.engOsc2.frequency.setTargetAtTime(baseFreq * 2.02 + 3, t, 0.06);
    if (this.engFilter) this.engFilter.frequency.setTargetAtTime(140 + state.throttle * 360 + state.ab * 900 + rpm * 120, t, 0.08);
    if (this.engGain) this.engGain.gain.setTargetAtTime(s * (0.06 + rpm * 0.05 + state.throttle * 0.05 + state.ab * 0.11), t, 0.08);

    // Jet noise.
    if (this.jetFilter) this.jetFilter.frequency.setTargetAtTime(380 + rpm * 420 + state.throttle * 500 + state.ab * 1250 + Math.min(1500, state.speed * 2.2), t, 0.08);
    if (this.jetGain) this.jetGain.gain.setTargetAtTime(s * (0.07 + rpm * 0.08 + state.throttle * 0.13 + state.ab * 0.3) * (state.onGround ? 0.75 : 1), t, 0.08);

    // Turbine whine.
    if (this.whine) this.whine.frequency.setTargetAtTime(520 + rpm * 700 + state.throttle * 1500 + state.ab * 1750, t, 0.09);
    if (this.whineGain) this.whineGain.gain.setTargetAtTime(s * (0.004 + rpm * (0.006 + state.throttle * 0.013 + state.ab * 0.018)), t, 0.09);

    // Wind and airframe buffet.
    const wind = state.active ? clamp(Math.pow(state.speed / 280, 2) * 0.26 + state.speed / 900 * state.ab * 0.12 + (state.stalled ? 0.055 : 0), 0, 0.55) : 0;
    if (this.windGain) this.windGain.gain.setTargetAtTime(wind * (state.onGround ? 0.15 : 1), t, 0.1);
    if (this.windFilter) this.windFilter.frequency.setTargetAtTime(280 + Math.min(3200, state.speed * 5.5), t, 0.1);

    this.updateMusicScheduler();
  }

  // ==========================================================================
  // MUSIC
  // ==========================================================================

  private updateMusicScheduler(): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const target = this.musicMode === 'menu' ? 0.72 : this.musicMode === 'mission' ? 0.42 : 0;
    this.musicLevel = lerp(this.musicLevel, target, 0.05);
    this.musicBus.gain.setTargetAtTime((this.settings?.music ?? 0.45) * this.musicLevel, ctx.currentTime, 0.25);
    if (this.nextChordTime < ctx.currentTime) this.nextChordTime = ctx.currentTime + 0.15;
    while (this.nextChordTime < ctx.currentTime + 0.9) {
      this.scheduleChord(this.nextChordTime, this.nextChordTime + 4.8);
      this.nextChordTime += 4.8;
    }
  }

  private scheduleChord(start: number, end: number): void {
    if (!this.ctx || !this.musicBus || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const chord = CHORDS[this.chordIndex % CHORDS.length];
    const dur = end - start;
    // Low strings pad.
    for (let i = 0; i < chord.length; i++) {
      const f = chord[i];
      for (const det of [-4, 4]) {
        const osc = ctx.createOscillator();
        osc.type = i < 2 ? 'sawtooth' : 'triangle';
        osc.frequency.value = f / (i === 0 ? 2 : 1);
        osc.detune.value = det + (Math.random() - 0.5) * 4;
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.value = 520 + i * 160;
        filt.Q.value = 0.6;
        const g = ctx.createGain();
        const peak = i === 0 ? 0.06 : 0.038;
        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(peak, start + 1.3);
        g.gain.setValueAtTime(peak, end - 1.4);
        g.gain.exponentialRampToValueAtTime(0.0001, end + 0.5);
        osc.connect(filt);
        filt.connect(g);
        g.connect(this.musicBus);
        osc.start(start);
        osc.stop(end + 0.7);
      }
    }
    // Low drum / pulse on each bar start.
    this.scheduleThump(start, 0.34, 54);
    this.scheduleThump(start + 2.4, 0.2, 48);
    // Heroic melody motif, one note every 1.2 s (two bars per chord).
    for (let step = 0; step < 4; step++) {
      const note = MELODY[this.melodyStep % MELODY.length];
      this.melodyStep++;
      if (note > 0) this.scheduleBrass(start + step * 1.2 + 0.05, note, 1.0, 0.033);
    }
    // Airy swell at the chord transition.
    const swell = ctx.createBufferSource();
    swell.buffer = this.noiseBuffer;
    swell.loop = true;
    const sf = ctx.createBiquadFilter();
    sf.type = 'bandpass';
    sf.frequency.setValueAtTime(600, end - 1.6);
    sf.frequency.linearRampToValueAtTime(1800, end);
    sf.Q.value = 1.4;
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, end - 1.6);
    sg.gain.linearRampToValueAtTime(0.03, end);
    sg.gain.exponentialRampToValueAtTime(0.0001, end + 0.6);
    swell.connect(sf);
    sf.connect(sg);
    sg.connect(this.musicBus);
    swell.start(end - 1.6);
    swell.stop(end + 0.7);
    this.chordIndex++;
  }

  private scheduleBrass(start: number, freq: number, dur: number, vol: number): void {
    if (!this.ctx || !this.musicBus) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = freq;
    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = freq * 1.004;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(700, start);
    filt.frequency.linearRampToValueAtTime(2600, start + 0.18);
    filt.frequency.linearRampToValueAtTime(1100, start + dur);
    filt.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.12);
    g.gain.setValueAtTime(vol * 0.85, start + dur * 0.65);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur + 0.25);
    osc.connect(filt);
    osc2.connect(filt);
    filt.connect(g);
    g.connect(this.musicBus);
    osc.start(start);
    osc2.start(start);
    osc.stop(start + dur + 0.4);
    osc2.stop(start + dur + 0.4);
  }

  private scheduleThump(start: number, vol: number, freq: number): void {
    if (!this.ctx || !this.musicBus) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 1.8, start);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.7, start + 0.35);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
    osc.connect(g);
    g.connect(this.musicBus);
    osc.start(start);
    osc.stop(start + 0.65);
  }

  // ==========================================================================
  // ONE-SHOT EFFECTS
  // ==========================================================================

  private tone(freq: number, start: number, dur: number, type: OscillatorType, vol: number, sweepTo?: number, pan = 0): void {
    if (!this.ctx || !this.sfxBus) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (sweepTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, sweepTo), start + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + Math.min(0.015, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    let node: AudioNode = g;
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      g.connect(p);
      node = p;
    }
    osc.connect(g);
    node.connect(this.sfxBus);
    osc.start(start);
    osc.stop(start + dur + 0.05);
  }

  private noiseBurst(start: number, dur: number, vol: number, type: BiquadFilterType, f0: number, f1: number, q = 0.8, pan = 0): void {
    if (!this.ctx || !this.sfxBus || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = type;
    filt.frequency.setValueAtTime(f0, start);
    filt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), start + dur);
    filt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + Math.min(0.04, dur * 0.15));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    let node: AudioNode = g;
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      g.connect(p);
      node = p;
    }
    src.connect(filt);
    filt.connect(g);
    node.connect(this.sfxBus);
    src.start(start);
    src.stop(start + dur + 0.05);
  }

  playClick(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.tone(620, t, 0.045, 'square', 0.035, 440);
  }

  playRadioBlip(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.tone(880, t, 0.07, 'sine', 0.055, 880);
    this.tone(1320, t + 0.085, 0.09, 'sine', 0.05, 1320);
    this.tone(660, t + 0.2, 0.05, 'sine', 0.035, 660);
  }

  playWarning(kind: 'missile' | 'stall' | 'pullup' | 'lock' | 'overheat'): void {
    if (!this.ctx) return;
    const t = this.now();
    if (kind === 'missile') {
      this.tone(1750, t, 0.11, 'square', 0.075, 1750);
      this.tone(1400, t + 0.13, 0.1, 'square', 0.065, 1400);
    } else if (kind === 'stall') {
      this.tone(420, t, 0.16, 'sawtooth', 0.06, 360);
    } else if (kind === 'pullup') {
      this.tone(700, t, 0.2, 'square', 0.065, 980);
      this.tone(980, t + 0.22, 0.16, 'square', 0.06, 980);
    } else if (kind === 'lock') {
      this.tone(1100, t, 0.06, 'sine', 0.045, 1100);
    } else {
      this.tone(520, t, 0.2, 'triangle', 0.07, 420);
      this.tone(520, t + 0.26, 0.2, 'triangle', 0.07, 420);
    }
  }

  playGear(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.noiseBurst(t, 0.65, 0.08, 'bandpass', 280, 520, 1.5);
    this.tone(88, t, 0.5, 'sawtooth', 0.04, 64);
  }

  playFlare(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.noiseBurst(t, 0.45, 0.15, 'highpass', 1100, 2600, 0.8);
    this.tone(240, t, 0.25, 'sawtooth', 0.04, 90);
  }

  playMissile(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.noiseBurst(t, 1.6, 0.3, 'bandpass', 320, 1900, 0.7);
    this.noiseBurst(t, 0.25, 0.25, 'highpass', 2000, 900, 0.5);
  }

  playHit(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.noiseBurst(t, 0.35, 0.4, 'lowpass', 900, 140, 0.8);
    this.tone(90, t, 0.3, 'sine', 0.35, 42);
    this.playWarning('missile');
  }

  playExplosion(distance = 500, size = 1): void {
    if (!this.ctx) return;
    const t = this.now();
    const att = clamp(1 / (1 + distance / 700), 0.08, 1) * size;
    this.noiseBurst(t, 1.6 + size * 0.4, 0.42 * att, 'lowpass', 1500, 70, 0.6);
    this.noiseBurst(t + 0.02, 0.35, 0.3 * att, 'highpass', 1800, 500, 0.5);
    this.tone(64, t, 1.1, 'sine', 0.4 * att, 24);
  }

  playSonicBoom(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.noiseBurst(t, 1.0, 0.5, 'lowpass', 700, 45, 0.6);
    this.tone(62, t, 0.8, 'sine', 0.48, 26);
    this.tone(1300, t, 0.1, 'square', 0.02, 1300);
  }

  playFlyby(distance: number): void {
    if (!this.ctx) return;
    const t = this.now();
    const att = clamp(1 / (1 + distance / 450), 0.05, 0.9);
    this.noiseBurst(t, 1.25, 0.32 * att, 'bandpass', 260, 700, 0.7);
    this.noiseBurst(t + 0.45, 1.1, 0.26 * att, 'bandpass', 900, 160, 0.6);
  }

  playCatapultShot(): void {
    if (!this.ctx) return;
    const t = this.now();
    this.noiseBurst(t, 2.2, 0.36, 'bandpass', 180, 2200, 0.6);
    this.tone(55, t, 2.0, 'sawtooth', 0.16, 120);
    this.tone(42, t + 0.1, 0.5, 'sine', 0.4, 60);
  }

  playEngineStart(): void {
    if (!this.ctx) return;
    const t = this.now();
    const ctx = this.ctx;
    // Turbine spool whine and a low ignition thump.
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(1900, t + 3.0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.055, t + 0.8);
    g.gain.linearRampToValueAtTime(0.03, t + 2.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
    osc.connect(g);
    g.connect(this.sfxBus!);
    osc.start(t);
    osc.stop(t + 3.6);
    this.tone(52, t + 0.35, 0.6, 'sine', 0.3, 30);
    this.noiseBurst(t + 0.4, 2.6, 0.15, 'bandpass', 180, 1200, 0.7);
  }

  /** Speak a radio line using the browser's speech engine, if enabled. */
  speak(character: string, text: string): void {
    if (!this.settings || !this.settings.voice) return;
    try {
      if (!('speechSynthesis' in window)) return;
      const synth = window.speechSynthesis;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (this.speechVoice) u.voice = this.speechVoice;
      const style: Record<string, { pitch: number; rate: number }> = {
        Maverick: { pitch: 0.78, rate: 1.02 },
        Rooster: { pitch: 0.92, rate: 0.98 },
        Hangman: { pitch: 1.05, rate: 1.08 },
        Phoenix: { pitch: 1.18, rate: 1.06 },
        Bob: { pitch: 0.82, rate: 0.96 },
        Payback: { pitch: 0.9, rate: 1.0 },
        Fanboy: { pitch: 1.1, rate: 1.1 },
        Iceman: { pitch: 0.7, rate: 0.86 },
        Cyclone: { pitch: 0.72, rate: 0.93 },
        Warlock: { pitch: 0.86, rate: 0.95 },
        Tower: { pitch: 1.02, rate: 1.0 },
      };
      const s = style[character] ?? { pitch: 0.9, rate: 1.0 };
      u.pitch = s.pitch;
      u.rate = s.rate;
      u.volume = clamp((this.settings.master ?? 0.8) * 0.9, 0, 1);
      synth.speak(u);
    } catch {
      /* speech is optional */
    }
  }

  suspendSpeech(): void {
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
  }
}
