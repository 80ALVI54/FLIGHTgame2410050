// ============================================================================
// GENERIC WAVE FUNCTION COLLAPSE SOLVER
// ============================================================================
// Deterministic WFC: each cell holds a bitmask of allowed tile indices.
// Propagation removes tiles from neighbours that no longer fit. The cell with
// the fewest remaining options collapses first. When a cell runs out of options
// the solver restores the previous state and tries the next option (backtrack).

export interface WFCTile {
  name: string;
  // Socket id for each side: N, E, S, W. Two tiles may be neighbours when
  // their facing sockets are equal.
  sockets: [number, number, number, number];
  weight: number;
}

const N = 0, E = 1, S = 2, W = 3;
const OPP = [S, W, N, E];
const DX = [0, 1, 0, -1];
const DZ = [-1, 0, 1, 0];

function mulberry32(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function popcount(m: number): number {
  let c = 0;
  while (m) { m &= m - 1; c++; }
  return c;
}

export interface WFCOptions {
  pins?: { x: number; z: number; mask: number }[];
  maxBacktracks?: number;
  weightFn?: (x: number, z: number, tile: number) => number;
}

export function solveWFC(
  gridN: number,
  tiles: WFCTile[],
  seed: number,
  opts: WFCOptions = {},
): number[] | null {
  const T = tiles.length;
  const fullMask = (1 << T) - 1;
  const maxBacktracks = opts.maxBacktracks ?? 5000;

  // Compatibility tables.
  const compat: number[][] = [];
  for (let dir = 0; dir < 4; dir++) {
    const arr: number[] = [];
    for (let a = 0; a < T; a++) {
      let mask = 0;
      for (let b = 0; b < T; b++) {
        if (tiles[a].sockets[dir] === tiles[b].sockets[OPP[dir]]) mask |= 1 << b;
      }
      arr.push(mask);
    }
    compat.push(arr);
  }

  const rng = mulberry32(seed);
  let backtracks = 0;

  // Initial masks with boundary constraints.
  const initCells = (): number[] => {
    const cells = new Array(gridN * gridN).fill(fullMask);
    for (let z = 0; z < gridN; z++) {
      for (let x = 0; x < gridN; x++) {
        const idx = z * gridN + x;
        let m = fullMask;
        for (let t = 0; t < T; t++) {
          if (x === 0 && tiles[t].sockets[W] !== 0) m &= ~(1 << t);
          if (x === gridN - 1 && tiles[t].sockets[E] !== 0) m &= ~(1 << t);
          if (z === 0 && tiles[t].sockets[N] !== 0) m &= ~(1 << t);
          if (z === gridN - 1 && tiles[t].sockets[S] !== 0) m &= ~(1 << t);
        }
        cells[idx] = m;
      }
    }
    // Pins.
    if (opts.pins) {
      for (const p of opts.pins) {
        const idx = p.z * gridN + p.x;
        cells[idx] &= p.mask;
      }
    }
    return cells;
  };

  const propagate = (cells: number[], queue: number[]): boolean => {
    while (queue.length) {
      const idx = queue.shift()!;
      const x = idx % gridN;
      const z = (idx / gridN) | 0;
      const mask = cells[idx];
      if (mask === 0) return false;
      for (let dir = 0; dir < 4; dir++) {
        const nx = x + DX[dir];
        const nz = z + DZ[dir];
        if (nx < 0 || nz < 0 || nx >= gridN || nz >= gridN) continue;
        let allowed = 0;
        let m = mask;
        while (m) {
          const bit = m & -m;
          const t = 31 - Math.clz32(bit);
          allowed |= compat[dir][t];
          m ^= bit;
        }
        const nIdx = nz * gridN + nx;
        const next = cells[nIdx] & allowed;
        if (next === 0) return false;
        if (next !== cells[nIdx]) {
          cells[nIdx] = next;
          queue.push(nIdx);
        }
      }
    }
    return true;
  };

  // Initial propagation from pins.
  const initialCells = initCells();
  const initQueue: number[] = [];
  if (opts.pins) for (const p of opts.pins) initQueue.push(p.z * gridN + p.x);
  else for (let i = 0; i < gridN * gridN; i++) initQueue.push(i);
  if (!propagate(initialCells, initQueue)) return null;

  // Recursive solver.
  const solve = (cells: number[]): number[] | null => {
    // Check completion.
    let open = 0;
    let bestIdx = -1;
    let bestCount = T + 1;
    for (let idx = 0; idx < gridN * gridN; idx++) {
      const c = popcount(cells[idx]);
      if (c === 0) return null;
      if (c > 1) {
        open++;
        if (c < bestCount) { bestCount = c; bestIdx = idx; }
      }
    }
    if (open === 0) {
      return cells.map((m) => 31 - Math.clz32(m));
    }
    // Tie-break: reservoir among lowest entropy.
    let ties = 0;
    let chosen = -1;
    for (let idx = 0; idx < gridN * gridN; idx++) {
      if (popcount(cells[idx]) === bestCount) {
        ties++;
        if (rng() < 1 / ties) chosen = idx;
      }
    }
    if (chosen < 0) return null;
    const mask = cells[chosen];
    const cx = chosen % gridN;
    const cz = (chosen / gridN) | 0;
    // Weighted candidate list.
    const opts2: { t: number; w: number }[] = [];
    let m = mask;
    let total = 0;
    while (m) {
      const bit = m & -m;
      const t = 31 - Math.clz32(bit);
      const w = opts.weightFn ? opts.weightFn(cx, cz, t) : tiles[t].weight;
      opts2.push({ t, w });
      total += w;
      m ^= bit;
    }
    // Sort by weight desc for nicer results? Keep rng order by sampling.
    // Try each candidate in order of decreasing weight (deterministic).
    opts2.sort((a, b) => b.w - a.w);

    for (const o of opts2) {
      if (backtracks >= maxBacktracks) return null;
      const next = cells.slice();
      next[chosen] = 1 << o.t;
      const q = [chosen];
      if (propagate(next, q)) {
        const res = solve(next);
        if (res) return res;
      }
      backtracks++;
    }
    return null;
  };

  return solve(initialCells);
}
