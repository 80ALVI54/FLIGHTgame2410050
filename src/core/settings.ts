export type Quality = 'low' | 'medium' | 'high' | 'ultra' | 'cinematic';

export interface Settings {
  master: number;
  music: number;
  sfx: number;
  voice: boolean;
  sensitivity: number;
  invertPitch: boolean;
  shake: number;
  quality: Quality;
  aircraft: string;
}

const KEY = 'tgm-settings-v1';

const DEFAULTS: Settings = {
  master: 0.8,
  music: 0.45,
  sfx: 0.8,
  voice: true,
  sensitivity: 1.0,
  invertPitch: false,
  shake: 0.7,
  quality: 'medium',
  aircraft: 'fa18e',
};

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage may be unavailable in private mode */
  }
}

const SCORE_KEY = 'tgm-best-scores-v1';

export function loadBestScores(): Record<string, number> {
  try {
    const raw = localStorage.getItem(SCORE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function saveBestScore(missionId: string, score: number): void {
  try {
    const all = loadBestScores();
    if (!all[missionId] || score > all[missionId]) {
      all[missionId] = score;
      localStorage.setItem(SCORE_KEY, JSON.stringify(all));
    }
  } catch {
    /* ignore */
  }
}

export function qualityParams(q: Quality): {
  pixelRatio: number;
  antialias: boolean;
  shadow: number;
  baseSpacing: number;
  levels: number;
  clouds: number;
  cityGrid: number;
  budget: number;
} {
  const dpr = window.devicePixelRatio || 1;
  if (q === 'low') return { pixelRatio: 0.8, antialias: false, shadow: 0, baseSpacing: 20, levels: 9, clouds: 50, cityGrid: 31, budget: 8 };
  if (q === 'high') return { pixelRatio: Math.min(dpr, 1.6), antialias: true, shadow: 2048, baseSpacing: 12, levels: 10, clouds: 120, cityGrid: 47, budget: 18 };
  if (q === 'ultra') return { pixelRatio: Math.min(dpr, 2), antialias: true, shadow: 2048, baseSpacing: 10, levels: 10, clouds: 150, cityGrid: 53, budget: 24 };
  if (q === 'cinematic') return { pixelRatio: Math.min(dpr, 2.5), antialias: true, shadow: 4096, baseSpacing: 8, levels: 10, clouds: 190, cityGrid: 59, budget: 30 };
  return { pixelRatio: Math.min(dpr, 1.2), antialias: true, shadow: 1024, baseSpacing: 14, levels: 9, clouds: 84, cityGrid: 41, budget: 12 };
}
