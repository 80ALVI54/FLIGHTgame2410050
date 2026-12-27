"""Kit for the five rival jets. Started from kit_base.py (exporter, AO, edge wear, spline helpers);
the car parts are gone and closed-solid aircraft primitives are added below.
Model space: +X right, +Y forward, +Z up. Export turns it into the game space of ASSETS.md."""
import json
import math
import os
import time

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

PI = math.pi
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


class Q:
    """level of detail switch read by every primitive"""
    lod = 0


# ------------------------------------------------------------------ parts
def nrm(a):
    return a / np.maximum(np.linalg.norm(a, axis=-1, keepdims=True), 1e-12)


def rotm(axis, deg):
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return np.array({'X': [[1, 0, 0], [0, c, -s], [0, s, c]],
                     'Y': [[c, 0, s], [0, 1, 0], [-s, 0, c]],
                     'Z': [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis])


def align(d, up=(0, 0, 1)):
    """matrix whose local Z maps to d"""
    d = nrm(np.asarray(d, float))
    up = np.asarray(up, float)
    if abs(d @ up) > 0.98:
        up = np.array([0, 1.0, 0])
    x = nrm(np.cross(up, d))
    return np.stack([x, np.cross(d, x), d], 1)


def pchip(xs, ys):
    xs, ys = np.asarray(xs, float), np.asarray(ys, float)
    if xs[0] > xs[-1]:
        xs, ys = xs[::-1], ys[::-1]
    h = np.diff(xs)
    d = np.diff(ys) / h
    m = np.zeros(len(xs))
    for i in range(1, len(xs) - 1):
        if d[i - 1] * d[i] > 0:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    m[0], m[-1] = d[0], d[-1]

    def f(x):
        x = np.asarray(x, float)
        q = np.clip(x, xs[0], xs[-1])
        i = np.clip(np.searchsorted(xs, q) - 1, 0, len(h) - 1)
        t = (q - xs[i]) / h[i]
        r = (ys[i] * (1 + 2 * t) * (1 - t) ** 2 + m[i] * h[i] * t * (1 - t) ** 2
             + ys[i + 1] * t * t * (3 - 2 * t) + m[i + 1] * h[i] * t * t * (t - 1))
        return r + np.where(x < xs[0], (x - xs[0]) * m[0], 0) + np.where(x > xs[-1], (x - xs[-1]) * m[-1], 0)
    return f


def sstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _dirs(n):
    i = np.arange(n)
    r = np.sqrt((i + 0.5) / n)
    th = i * 2.399963
    return np.stack([r * np.cos(th), r * np.sin(th), np.sqrt(np.maximum(0, 1 - r * r))], 1)


def edge_wear(V, N, T, B, ao, win=0.013):
    """how far the surface turns away (convex) within win metres of every vertex, times exposure"""
    n = len(V)
    c = V[T].mean(1)
    g = np.zeros((n, 3))
    cnt = np.zeros(n)
    for k in range(3):
        np.add.at(g, T[:, k], c - V[T[:, k]])
        np.add.at(cnt, T[:, k], 1)
    g /= np.maximum(cnt, 1)[:, None]
    order = np.argsort(B, kind='stable')
    out = np.zeros(n)
    st = np.flatnonzero(np.r_[True, np.diff(B[order]) != 0, True])
    for a, b in zip(st[:-1], st[1:]):
        ids = order[a:b]
        kd = KDTree(len(ids))
        for q, i in enumerate(ids):
            kd.insert(V[i], q)
        kd.balance()
        vi, ni, gi = V[ids], N[ids], g[ids]
        for q in range(len(ids)):
            near = [x[1] for x in kd.find_range(vi[q], win)]
            if len(near) < 2:
                continue
            m = np.array(near)
            dp = vi[m] - vi[q]
            d = np.linalg.norm(dp, axis=1)
            cs = ni[m] @ ni[q]
            far = d > 2e-5
            conv = np.where(far, ((ni[m] - ni[q]) * dp).sum(1) / np.maximum(d, 1e-9) > .08,
                            gi[m] @ ni[q] < -.08 * np.linalg.norm(gi[m], axis=1))
            if conv.any():
                out[ids[q]] = math.degrees(math.acos(max(-1, min(1, cs[conv].min()))))
    w = sstep(28, 82, out)
    return w * sstep(.12, .5, ao)


def to_game(V):
    return np.stack([V[..., 0], V[..., 2], -V[..., 1]], -1)


def g3(p):
    return [round(float(x), 4) for x in to_game(np.asarray(p, float))]


def export(name, parts, extra):
    """parts: [(name, V, N, T, id, B, ao, wear)] in model space, already relative to their origin"""
    d = os.path.join(ROOT, 'assets', 'models')
    blob, js = b'', []
    for nm, V, N, T, I, B, ao, wear in parts:
        off = len(blob)
        P = to_game(V).astype('<f4')
        Ng = np.clip(np.round(nrm(to_game(N)) * 127), -127, 127).astype(np.int8)
        Ng = np.hstack([Ng, np.zeros((len(Ng), 1), np.int8)])
        C = np.stack([I, np.round(ao * 255), np.round(wear * 255), np.round(B * 255)], 1).clip(0, 255).astype(np.uint8)
        for blk in (P.tobytes(), Ng.tobytes(), C.tobytes(), T.astype('<u4').tobytes()):
            blob += blk + b'\0' * (-len(blk) % 4)
        js.append({'name': nm, 'verts': len(V), 'tris': len(T), 'offset': off, 'uv': False})
    tmp = os.path.join(d, name + '.bin.tmp')
    open(tmp, 'wb').write(blob)
    os.replace(tmp, os.path.join(d, name + '.bin'))
    open(tmp, 'w').write(json.dumps({'parts': js, **extra}, separators=(',', ':')))
    os.replace(tmp, os.path.join(d, name + '.json'))



# ================================================================== aircraft primitives
MAIN, SECOND, ACCENT, METAL, HOLLOW, GLASS, MATT, GLOW, RED, GREEN, WHITE, SEAL = range(12)


class Piece:
    """one closed solid: welded positions, triangles, material and panel number per triangle"""
    def __init__(s, V, T, mat, pan, crease=32, groove=.62):
        k = np.floor((np.asarray(V, float) + .000313717) * 2e4).astype(np.int64)
        _, first, inv = np.unique(k, axis=0, return_index=True, return_inverse=True)
        T = inv.reshape(-1)[np.asarray(T, int)]
        ok = (T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])
        s.V, s.T = np.asarray(V, float)[first], T[ok]
        s.mat = np.broadcast_to(mat, len(ok))[ok].astype(int)
        s.pan = np.broadcast_to(pan, len(ok))[ok].astype(np.int64) * 16 + s.mat
        s.crease, s.groove, s.wear = crease, groove, 1.0
        a, b, c = (s.V[s.T[:, i]] for i in range(3))
        o = s.V.mean(0)
        s.vol = float((np.cross(a - o, b - o) * (c - o)).sum() / 6)
        if s.vol < 0:
            s.T, s.vol = s.T[:, ::-1], -s.vol

    def copy(s):
        q = Piece.__new__(Piece)
        q.__dict__.update({k: (v.copy() if isinstance(v, np.ndarray) else v) for k, v in s.__dict__.items()})
        return q

    def mirx(s):
        q = s.copy()
        q.V = q.V * [-1, 1, 1]
        q.T = q.T[:, ::-1]
        r, g = q.mat == RED, q.mat == GREEN
        q.pan = q.pan - q.mat
        q.mat[r], q.mat[g] = GREEN, RED
        q.pan = q.pan + q.mat
        return q

    def move(s, x=0, y=0, z=0):
        s.V = s.V + np.array([x, y, z], float)
        return s

    def turn(s, axis, deg, at=(0, 0, 0)):
        at = np.asarray(at, float)
        s.V = (s.V - at) @ rotm(axis, deg).T + at
        return s


class Model:
    def __init__(s, seed=1):
        s.p = []
        s.seed = seed

    def add(s, q, mirror=False):
        for e in (q if isinstance(q, (list, tuple)) else [q]):
            s.p.append(e)
            if mirror:
                s.p.append(e.mirx())

    def tris(s):
        return sum(len(q.T) for q in s.p)


def tensor(P, us, vs, lab, crease=32, groove=.62, pin=None):
    """closed sheet over the grid us x vs. lab(u,v) at cell centres -> (material, panel number)"""
    us, vs = np.asarray(us, float), np.asarray(vs, float)
    nu, nv = len(us), len(vs)
    U, W = np.meshgrid(us, vs, indexing='ij')
    V = P(U.ravel(), W.ravel())
    i, j = (a.ravel() for a in np.meshgrid(np.arange(nu - 1), np.arange(nv - 1), indexing='ij'))
    a, b, c, d = i * nv + j, (i + 1) * nv + j, (i + 1) * nv + j + 1, i * nv + j + 1
    mat, pan = lab((us[i] + us[i + 1]) / 2, (vs[j] + vs[j + 1]) / 2)
    mat, pan = np.broadcast_to(mat, len(i)), np.broadcast_to(pan, len(i))
    s = (np.linalg.norm(V[a] - V[c], axis=1) <= np.linalg.norm(V[b] - V[d], axis=1) + 1e-6)[:, None]
    if pin is not None:                     # these corners must sit on the diagonal
        k = pin(U.ravel(), W.ravel())
        s = np.where((k[a] | k[c])[:, None], True, np.where((k[b] | k[d])[:, None], False, s))
    T1 = np.where(s, np.stack([a, b, c], 1), np.stack([a, b, d], 1))
    T2 = np.where(s, np.stack([a, c, d], 1), np.stack([b, c, d], 1))
    return Piece(V, np.vstack([T1, T2]), np.tile(mat, 2), np.tile(pan, 2), crease, groove)


def mesh_lines(base, borders=(), hold=0.0, keep=()):
    """grid lines: base lines, panel borders with a holding line each side, exact lines"""
    out = list(borders) + list(keep)
    if hold > 0:
        for b in borders:
            out += [b - hold, b + hold]
    out = sorted(set(round(float(x), 6) for x in out))
    lim = max(hold * .9, 1e-5)
    lo, hi = min(base), max(base)
    out = [x for x in out if lo <= x <= hi]
    for x in base:
        if all(abs(x - o) > lim for o in out) or x in (lo, hi):
            out.append(round(float(x), 6))
    out = sorted(set(out))
    return [x for k, x in enumerate(out) if k == 0 or x - out[k - 1] > 2e-6]


def foil(c, nose=1.0):
    """half thickness of a wing section with max 0.5, rounded front, closed sharp back"""
    c = np.clip(c, 0, 1)
    y = 5 * (.2969 * nose * np.sqrt(c) - .126 * c - .3516 * c ** 2 + .2843 * c ** 3 - .1036 * c ** 4)
    return y - 5 * .2969 * (nose - 1) * c


FQ = [0, .0025, .01, .025, .055, .11, .2, .32, .46, .6, .74, .87, .955, 1]
LQ = [0, .05, .34, 1]


def wing(sta, nd=(0, 0, 1), cmap=None, tb=(), qb=(), kt=(), kq=(), surfs=(), paint=None, step=.8, tip=1.4, nose=1.0,
         crease=30, hold=.035, lq=None, lt=(), seed=0, bump=None, camber=0.0, fq=None, section=None, root_open=False):
    """flying surface. sta rows: t, LEx,LEy,LEz, TEx,TEy,TEz, thickness (m). nd = thickness direction.
    cmap [(q, fn(t)->chord fraction)] bends the chord lines. tb,qb = panel borders in t and q,
    kt,kq = colour borders (kept in the lod too), surfs = [(t0,t1,qh)] control surfaces with real gaps."""
    S = np.asarray(sta, float)
    nd = nrm(np.asarray(nd, float))
    t0, t1 = S[0, 0], S[-1, 0]
    f = lambda t, k: np.interp(t, S[:, 0], S[:, k])
    chord = np.linalg.norm(S[:, 4:7] - S[:, 1:4], axis=1).mean()
    hq, wt, wq = hold / chord, .05, .05 / chord
    tr = max(.02, S[-1, 7] * tip * .5)
    sec = section or (lambda c, t: foil(c, nose))

    def cm(t, q):
        if cmap is None:
            return q
        ks = [k for k, _ in cmap]
        cs = np.stack([np.broadcast_to(g(t), t.shape) for _, g in cmap])
        i = np.clip(np.searchsorted(ks, q, side='right') - 1, 0, len(ks) - 2)
        ks = np.array(ks)
        r = np.clip((q - ks[i]) / (ks[i + 1] - ks[i]), 0, 1)
        n = np.arange(len(t))
        return cs[i, n] * (1 - r) + cs[i + 1, n] * r

    sf = [] if Q.lod else list(surfs)

    def P(t, s):
        q, sd = np.abs(s), np.where(s < 0, -1.0, 1.0)
        tc = np.clip(t, t0, t1)
        LE = np.stack([f(tc, k) for k in (1, 2, 3)], 1)
        TE = np.stack([f(tc, k) for k in (4, 5, 6)], 1)
        c = cm(tc, q)
        h = sec(c, tc) * f(tc, 7)
        r = np.clip((tc - (t1 - tr)) / tr, 0, 1)
        h = h * np.sqrt(np.maximum(0, 1 - r * r)) * (t >= t0 - 1e-9)
        for a, b, qh in sf:
            g = ((np.abs(q - qh) < 1e-5) & (tc > a - 1e-5) & (tc < b + 1e-5)) | (
                ((np.abs(tc - a) < 1e-5) | (np.abs(tc - b) < 1e-5)) & (q > qh - 1e-5))
            h = np.where(g, h - np.minimum(.035, h * .55), h)
        p = LE + (TE - LE) * c[:, None] + nd * (h * sd)[:, None]
        if camber:
            p = p + nd * (camber * f(tc, 7) * 4 * c * (1 - c))[:, None]
        if bump is not None:
            p = p + bump(tc, c, sd, p)
        return p

    end = [t1 - tr + tr * math.sin(math.radians(a)) for a in ((0, 90) if Q.lod else (0, 35, 60, 80, 90))]
    if Q.lod:
        ts = sorted(set([t0 - .001] + [float(x) for x in S[:-1, 0]] + list(kt) + list(lt) + end))
        qs = sorted(set((lq or LQ) + list(kq)))
    else:
        n = max(1, int(round((t1 - tr - t0) / step)))
        base = list(np.linspace(t0, t1 - tr, n + 1))
        tl = list(S[:, 0]) + list(kt)
        ql = list(kq)
        for a, b, qh in sf:
            tl += [a - wt / 2, a, a + wt / 2, b - wt / 2, b, b + wt / 2]
            ql += [qh - wq / 2, qh, qh + wq / 2]
        ts = mesh_lines(base, tb, hold, [x for x in tl if x <= t1 - tr]) + end[1:]
        ts = [t0 - .001] + ts
        qs = mesh_lines(fq or FQ, qb, hq, ql)
    ts = [x for k, x in enumerate(ts) if k == 0 or x - ts[k - 1] > 1e-6]
    ss = [-q for q in qs[::-1]] + [q for q in qs if q > 0]

    def lab(t, s):
        q, sd = np.abs(s), (s > 0).astype(int)
        mat = np.full(len(t), MAIN) if paint is None else np.asarray(paint(t, q, sd))
        if Q.lod:
            return mat, seed
        iq = np.searchsorted(sorted(qb), q)
        B = sorted(tb)
        it = np.searchsorted(B, t)
        odd = iq % 2 == 1                                   # stagger: every other row merges panels in pairs
        it = np.where(odd, (it + 1) // 2 * 2, it)
        pan = seed + 1000 * np.where(iq == 0, 0, sd) + 50 * iq + it
        for k, (a, b, qh) in enumerate(sf):
            m = (q > qh) & (t > a) & (t < b)
            pan = np.where(m, seed + 5000 + 100 * k + sd, pan)
        for a, b, qh in sf:
            m = ((np.abs(q - qh) < wq / 2) & (t > a - wt / 2) & (t < b + wt / 2)) | (
                ((np.abs(t - a) < wt / 2) | (np.abs(t - b) < wt / 2)) & (q > qh - wq / 2))
            mat = np.where(m, SEAL, mat)
            pan = np.where(m, 0, pan)
        return mat, pan
    pc = tensor(P, ts, ss, lab, crease)
    pc.P = P
    return pc


def K(keys):
    """constant, or smooth monotone curve through (y, value) keys"""
    if np.isscalar(keys):
        return lambda y: np.full(np.shape(y), float(keys))
    k = sorted(keys)
    return pchip([a for a, _ in k], [b for _, b in k])


def TH(n):
    return list(np.linspace(-90, 270, n + 1))


def se(th, w, t, b, nt, nb):
    a = np.radians(th)
    c, s = np.cos(a), np.sin(a)
    n = np.where(s >= 0, nt, nb)
    x = w * np.sign(c) * np.abs(c) ** (2 / n)
    z = np.where(s >= 0, t, b) * np.sign(s) * np.abs(s) ** (2 / n)
    return np.where(np.abs(c) < 1e-9, 0, x), np.where(np.abs(s) < 1e-9, 0, z)


def hull(w, t, b, zc=0.0, nt=2.0, nb=2.0, xc=0.0, y=None, n=24, step=.4, yb=(), thb=(), ky=(), kth=(), lys=(), ln=8, paint=None,
         crease=34, hold=.035, seed=0, post=None, rake0=0.0):
    """closed fuselage-like solid along y = (back, front). Section: superellipse with half width w,
    height t above and b below the widest line zc."""
    f = [K(k) for k in (w, t, b, zc, nt, nb, xc)]
    y0, y1 = y
    wm = max(float(np.max(f[0](np.linspace(y0, y1, 40)))), .05)

    def P(th, v):
        vc = np.clip(v, y0, y1)
        W, Tt, Bb, Z, A, B, X = (g(vc) for g in f)
        x, z = se(th, W, Tt, Bb, A, B)
        e = (v < y0 - 1e-9) | (v > y1 + 1e-9)
        p = np.stack([np.where(e, 0, x) + X, vc, np.where(e, (Tt - Bb) / 2, z) + Z], 1)
        if post is not None:
            p = post(p, th, vc)
        return p
    if Q.lod:
        ys = sorted(set([y0, y1] + list(lys) + list(ky)))
        ths = sorted(set(TH(ln) + list(kth)))
    else:
        m = max(2, int(round((y1 - y0) / step)))
        ys = mesh_lines(list(np.linspace(y0, y1, m + 1)), yb, hold, list(ky))
        ths = mesh_lines(TH(n), thb, math.degrees(hold / wm), list(kth))
    ys = [y0 - .001] + ys + [y1 + .001]

    def lab(th, v):
        mat = np.full(len(th), MAIN) if paint is None else np.asarray(paint(th, v))
        if Q.lod:
            return mat, seed
        iy = np.searchsorted(sorted(yb), v)
        it = np.searchsorted(sorted(thb), th)
        it = np.where(iy % 2 == 1, (it + 1) // 2 * 2, it)
        return mat, seed + 50 * iy + it
    pc = tensor(P, ths, ys, lab, crease)
    pc.P = P
    return pc


def strips(rows, mats, pans=None, crease=32, groove=.62, cols=None):
    """closed solid through loops of equal length (first point repeated at the end). mats[k] colours the
    strip between loop k and k+1. Both ends are capped to their centre."""
    R = [np.asarray(r, float) for r in rows]
    R = [np.tile(R[0][:-1].mean(0), (len(R[0]), 1))] + R + [np.tile(R[-1][:-1].mean(0), (len(R[0]), 1))]
    A = np.stack(R)
    mats = [mats[0]] + list(mats) + [mats[-1]]
    pans = list(range(len(mats))) if pans is None else [pans[0]] + list(pans) + [pans[-1]]
    mats, pans = np.array(mats), np.array(pans)

    def lab(k, j):
        k, j = np.floor(k).astype(int), np.floor(j).astype(int)
        m, p = mats[k], pans[k]
        if cols is not None:
            m, p = cols(k - 1, j, m, p)
        return m, p
    return tensor(lambda k, j: A[np.round(k).astype(int), np.round(j).astype(int)],
                  np.arange(len(R)), np.arange(len(R[0])), lab, crease, groove)


def loop(y, xc, zc, w, t, b, n, ths, rake=0.0, slant=0.0):
    ths = np.asarray(ths, float)
    x, z = se(ths, w, t, b, np.full(len(ths), n), np.full(len(ths), n))
    return np.stack([x + xc, y + rake * z + slant * x, z + zc], 1)


def nozzle(c, r, rb, L, petals=14, depth=1.1, seed=0, base=MAIN, band=METAL, sq=1.0):
    """round exhaust, exit centre c on the back plane (opening towards -y). r = opening radius, rb = radius
    where it leaves the body, L = petal length. sq squashes the height."""
    cx, cy, cz = c
    lipt = max(.028, r * .07)
    if Q.lod:
        ths = np.array(TH(8))
        prof = [(L + .1, rb * .9), (L, rb), (0, r + lipt), (0, r), (depth * r, r * .82)]
        rows = [loop(cy + a, cx, cz, q, q * sq, q * sq, 2, ths) for a, q in prof]
        return strips(rows, [band, METAL, METAL, HOLLOW], crease=40,
                      cols=lambda k, j, m, p: (np.where(k >= len(rows) - 1, GLOW, m), p * 0))
    d = 360 / petals
    dl = math.degrees(.022 / r)
    ths = []
    for i in range(petals):
        a = -90 + i * d
        ths += [a, a + dl, a + d / 2, a + d - dl]
    ths = np.array(ths + [270.0])
    m = len(ths)
    g = np.array([1.0 if i % 4 == 0 else 0.0 for i in range(m)])          # groove line between petals
    mid = np.array([1.0 if i % 4 == 2 else 0.0 for i in range(m)])
    bulge = lambda u: rb + (r + lipt - rb) * u ** 1.6                        # boat tail
    prof = [  # axial, radius, material of the strip that starts here, groove depth
        (L + .25, rb * .86, SEAL, 0), (L + .02, rb * .90, SEAL, 0), (L, rb * .985, band, 0), (L - .03, rb * 1.0, band, 0),
        (L * .90, rb * 1.0, band, 0), (L * .88, rb * .975, SEAL, 0), (L * .86, bulge(.14) * 1.004, METAL, 1), (L * .62, bulge(.38), METAL, 1),
        (L * .36, bulge(.64), METAL, 1), (L * .12, bulge(.88), METAL, 1), (.02, bulge(.985), METAL, 1),
        (0, r + lipt * .55, METAL, 1), (.012, r + lipt * .1, METAL, 1), (.05, r, HOLLOW, .4), (depth * r * .45, r * .95, HOLLOW, .3),
        (depth * r * .5, r * .91, HOLLOW, 0), (depth * r * .8, r * .90, HOLLOW, 0), (depth * r * .82, r * .86, HOLLOW, 0),
        (depth * r, r * .85, GLOW, 0), (depth * r * 1.02, r * .5, GLOW, 0)]
    rows = []
    for a, q, _, gd in prof:
        near = max(0.0, 1 - a / (L * .5)) if gd == 1 else 0
        rr = q - g * gd * min(.03, q * .05) + mid * gd * q * .006
        rows.append(loop(0, cx, cz, rr, rr * sq, rr * sq, 2, ths) + np.stack([0 * g, cy + a + g * near * .045 * (gd == 1), 0 * g], 1))
    mats = [p[2] for p in prof][:-1]
    met = [i for i, p in enumerate(prof) if p[3] == 1]

    def cols(k, j, mt, p):
        pet = j // 4
        e = np.isin(k, met)
        gr = e & (j % 4 != 1) & (j % 4 != 2)
        return np.where(gr, SEAL, mt), np.where(e, seed + 100 + pet, seed + np.where(mt == GLOW, 7, np.where(mt == HOLLOW, 5, p)))
    return strips(rows, mats, crease=34, cols=cols)


def pod(c, rx, rz, l, mat, n=10, fine=6, pan=0):
    """teardrop or lamp"""
    if Q.lod:
        n, fine = 4, 2
    ths = TH(n)
    rows = []
    for a in np.linspace(12, 168, fine):
        s, k = math.sin(math.radians(a)), -math.cos(math.radians(a))
        rows.append(loop(c[1] + k * l, c[0], c[2], rx * s, rz * s, rz * s, 2, ths))
    return strips(rows, [mat] * (len(rows) - 1), pans=[pan] * (len(rows) - 1), crease=70)


def patch(P, u0, u1, v0, v1, lift=.012, mat=MAIN, sink=.02, nu=3, nv=3, du=1e-2, dv=1e-2, seed=0, edge=.02):
    """access door: a thin plate that follows the surface P(u,v)"""
    c = np.array([(u0 + u1) / 2]), np.array([(v0 + v1) / 2])
    su = np.linalg.norm(P(c[0] + du, c[1]) - P(c[0] - du, c[1])) / (2 * du)
    sv = np.linalg.norm(P(c[0], c[1] + dv) - P(c[0], c[1] - dv)) / (2 * dv)
    eu, ev = edge / su, edge / sv
    out = np.cross(P(c[0] + du, c[1]) - P(c[0] - du, c[1]), P(c[0], c[1] + dv) - P(c[0], c[1] - dv))[0]
    return P, eu, ev, (u0, u1, v0, v1), lift, sink, mat, nu, nv, du, dv, seed, out


def door(P, u0, u1, v0, v1, ref, lift=.012, mat=MAIN, sink=.02, nu=3, nv=3, du=1e-2, dv=1e-2, pan=0, edge=.018):
    """access door with a small step; ref = a point on the inside, to find the outward side"""
    P_, eu, ev, *_ = patch(P, u0, u1, v0, v1, du=du, dv=dv, edge=edge)
    ref = np.asarray(ref, float)
    us = [u0, u0 + eu] + list(np.linspace(u0, u1, nu + 1)[1:-1]) + [u1 - eu, u1]
    vs = [v0, v0 + ev] + list(np.linspace(v0, v1, nv + 1)[1:-1]) + [v1 - ev, v1]
    ss = [-(k + 1) for k in range(len(vs))][::-1] + [k + 1 for k in range(len(vs))]

    def F(u, s):
        k = np.abs(np.round(s)).astype(int) - 1
        v = np.array(vs)[k]
        p = P(u, v)
        N = nrm(np.cross(P(u + du, v) - P(u - du, v), P(u, v + dv) - P(u, v - dv)))
        N = N * np.where(((p - ref) * N).sum(1) < 0, -1, 1)[:, None]
        r = (np.abs(u - u0) > 1e-7) & (np.abs(u - u1) > 1e-7) & (k > 0) & (k < len(vs) - 1)
        return p + N * np.where(r, np.where(s > 0, lift, -sink), 0)[:, None]
    q = tensor(F, us, ss, lambda a, b: (mat, pan), 24, 1.0,
               pin=lambda u, s: ((np.abs(u - u0) < 1e-7) | (np.abs(u - u1) < 1e-7)) & np.isin(np.abs(np.round(s)), (1, len(vs))))
    q.wear = .25
    return q


def nacelle(x, z, prof, y=None, sq=1.0, n=28, step=.45, yb=(), thb=(), ky=(), lys=(), paint=None, throat=.86, deep=.9,
            lip=SECOND, hold=.035, seed=0, ln=8, rake=0.0):
    """engine or boom body: outer skin along y from the back to a rounded intake lip, then a dark duct"""
    R = K(prof)
    y0, y1 = y
    if Q.lod:
        ys, ths = sorted(set([y0, y1] + list(lys) + list(ky))), np.array(TH(ln))
    else:
        ys = mesh_lines(list(np.linspace(y0, y1, max(2, int(round((y1 - y0) / step))) + 1)), yb, hold, list(ky))
        rm = max(b for _, b in prof)
        ths = np.array(mesh_lines(TH(n), thb, math.degrees(hold / rm)))
    q = lambda yy, r: loop(yy, x, z, r, r * sq, r * sq, 2, ths, rake if yy > y1 - .3 else 0)
    rows = [q(a, float(R(a))) for a in ys]
    r1 = float(R(y1))
    if Q.lod:
        rows += [q(y1, r1 * throat), q(y1 - deep, r1 * throat * .8)]
    else:
        g = r1 * (1 - throat)
        rows += [q(y1 + g * .35, r1 - g * .12), q(y1 + g * .5, r1 - g * .45), q(y1 + g * .3, r1 - g * .85), q(y1 - g * .4, r1 * throat),
                 q(y1 - deep * .5, r1 * throat * .93), q(y1 - deep, r1 * throat * .85)]
    k0 = len(ys) - 1
    ym = np.array([(a + b) / 2 for a, b in zip(ys[:-1], ys[1:])] + [y1] * 12)
    tm = (ths[1:] + ths[:-1]) / 2

    def cols(k, j, m, p):
        k = np.clip(k, 0, len(ym) - 1)
        v, th = ym[k], tm[j]
        mat = np.full(len(k), MAIN) if paint is None else np.asarray(paint(th, v))
        nl = 1 if Q.lod else 4
        mat = np.where(k >= k0, lip, mat)
        mat = np.where(k >= k0 + nl, HOLLOW, mat)
        if Q.lod:
            return mat, seed
        iy = np.searchsorted(sorted(yb), v)
        it = np.searchsorted(sorted(thb), th)
        it = np.where(iy % 2 == 1, (it + 1) // 2 * 2, it)
        return mat, seed + np.where(k >= k0, 3000, 50 * iy + it)
    return strips(rows, [MAIN] * (len(rows) - 1), cols=cols, crease=34)


def intake(x, z, w, t, b, n, ylip, yback, back, rake=0.0, slant=0.0, wall=.05, deep=1.3, mat=MAIN, lip=SECOND, m=32, seed=0,
           steps=5, ease=1.0):
    """box intake: outer skin from the lip back into the body, a thin rounded lip and a dark duct.
    back = (x, z, w, t, b) of the section where it has sunk into the body"""
    ths = np.array(TH(8 if Q.lod else m))
    if Q.lod:
        steps = 1
    rows = []
    a0, a1 = np.array(back, float), np.array([x, z, w, t, b], float)
    for k in range(steps + 1):
        f = (k / steps)
        g = 1 - (1 - f) ** (1 + ease)
        X, Z, W, Tt, B = a0 + (a1 - a0) * g
        rows.append(loop(yback + (ylip - yback) * f, X, Z, W, Tt, B, n, ths, rake * f, slant * f))
    d = wall
    if not Q.lod:
        rows.append(loop(ylip + d * .45, x, z, w - d * .25, t - d * .25, b - d * .25, n, ths, rake, slant))
        rows.append(loop(ylip + d * .45, x, z, w - d * .7, t - d * .7, b - d * .7, n, ths, rake, slant))
    rows.append(loop(ylip, x, z, w - d, t - d, b - d, n, ths, rake, slant))
    rows.append(loop(ylip - deep, x * .97, z, (w - d) * .85, (t - d) * .85, (b - d) * .85, n, ths, 0, 0))
    ms = [mat] * steps + ([lip] if Q.lod else [lip, lip, lip]) + [HOLLOW]
    return strips(rows, ms, pans=[seed + min(i // 2, 5) for i in range(len(ms))], crease=36)


def blade(M, x, y, z, h=.22, c=.28, th=.03, nd=(1, 0, 0), up=(0, 0, 1), mat=MATT):
    """aerial blade"""
    if Q.lod:
        return
    u = np.asarray(up, float)
    p = np.array([x, y, z], float)
    s = [[0, *(p - u * .03 + [0, c / 2, 0]), *(p - u * .03 - [0, c / 2, 0]), th],
         [h, *(p + u * h + [0, -c * .05, 0]), *(p + u * h - [0, c * .5, 0]), th * .7]]
    M.add(wing(s, nd, step=9, fq=[0, .03, .12, .35, .7, 1], paint=lambda t, q, d: np.full(len(t), mat)))


# ================================================================== normals, baking, files
def shade(q):
    """corner normals by crease angle, then split between normals, materials and panels.
    -> V,N,T,mat,pan,border(bool: vertex on a panel joint with a holding line close by)"""
    V, T = q.V, q.T
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
    fn = np.cross(b - a, c - a)
    un = nrm(fn)

    def ang(p, x, y):
        return np.arccos(np.clip((nrm(x - p) * nrm(y - p)).sum(1), -1, 1))
    w = np.stack([ang(a, b, c), ang(b, c, a), ang(c, a, b)], 1)
    w[np.linalg.norm(fn, axis=1) < 1e-10] = 1e-9
    cos = math.cos(math.radians(q.crease))
    cv, cf = T.ravel(), np.repeat(np.arange(len(T)), 3)
    cw = w.ravel()
    o = np.argsort(cv, kind='stable')
    st = np.flatnonzero(np.r_[True, np.diff(cv[o]) != 0, True])
    ln = np.diff(st)
    CN = np.zeros((len(cv), 3))
    for m in np.unique(ln):
        ids = o[st[:-1][ln == m][:, None] + np.arange(m)]           # (vertices, m) corner numbers
        U, W = un[cf[ids]], cw[ids]
        near = np.einsum('nik,njk->nij', U, U) > cos
        near |= np.eye(m, dtype=bool)[None]
        # a gap is shaded with the direction of the skin beside it, so its walls never flash in the sun
        G = q.mat[cf[ids]] == SEAL
        dt = np.einsum('nik,njk->nij', U, U)
        skin = G[:, :, None] & ~G[:, None, :] & (dt > .17)
        own = G[:, :, None] & G[:, None, :] & (dt > -.35)
        near = np.where(G[:, :, None], np.where(skin.any(2)[:, :, None], skin, own), near)
        CN[ids.ravel()] = np.einsum('nij,nj,njk->nik', near, W, U).reshape(-1, 3)
    bad = np.linalg.norm(CN, axis=1) < 1e-12
    CN[bad] = un[cf[bad]]
    CN = nrm(CN)
    # panel joints
    pv = np.unique(np.stack([cv, q.pan[cf]], 1), axis=0)
    cnt = np.bincount(pv[:, 0], minlength=len(V))
    border = cnt > 1
    E = np.vstack([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    E = np.vstack([E, E[:, ::-1]])
    L = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1)
    far = np.zeros(len(V))
    s = ~border[E[:, 1]]
    np.maximum.at(far, E[s, 0], L[s])
    border &= (far < .4)
    short = np.full(len(V), 9.0)
    np.minimum.at(short, E[s, 0], L[s])
    border &= short < .09
    key = np.hstack([cv[:, None], np.round(CN * 60).astype(int), q.pan[cf][:, None]])
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    return V[cv[first]], CN[first], inv.reshape(-1, 3), q.mat[cf[first]], q.pan[cf[first]], border[cv[first]]


def soup(M):
    rng = np.random.default_rng(M.seed)
    out = [[] for _ in range(7)]
    n = 0
    for i, q in enumerate(M.p):
        V, N, T, m, pan, bd = shade(q)
        u, inv = np.unique(pan, return_inverse=True)
        r = rng.random(len(u))[inv.reshape(-1)]
        for l, x in zip(out, (V, N, T + n, m, r, np.full(len(V), i), np.where(bd, q.groove, 1.0))):
            l.append(x)
        n += len(V)
    return [np.concatenate(l) for l in out]


def bake(V, N, T, I, n=48, maxd=2.2, floor=.04):
    """ambient occlusion against the whole jet. Vertices buried in another solid take their neighbours' value"""
    bvh = BVHTree.FromPolygons(V.tolist(), T.tolist(), all_triangles=True)
    D = _dirs(n)
    rng = np.random.default_rng(3)
    key = np.round(np.hstack([V * 1000, N * 10])).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    res, hid = np.ones(len(first)), np.zeros(len(first), bool)
    cast = bvh.ray_cast
    for q, i in enumerate(first):
        nn = N[i]
        a = np.array([1.0, 0, 0]) if abs(nn[0]) < .8 else np.array([0, 1.0, 0])
        x = np.cross(a, nn)
        x /= np.linalg.norm(x)
        y = np.cross(nn, x)
        t = rng.random() * 6.283
        c, s = math.cos(t), math.sin(t)
        dirs = D @ np.stack([x * c + y * s, y * c - x * s, nn], 0)
        pv = Vector(V[i] + nn * .004)
        acc, back = 0.0, 0
        for d in dirs.tolist():
            _, hn, _, h = cast(pv, d, 30.0)
            if h is not None:
                if hn[0] * d[0] + hn[1] * d[1] + hn[2] * d[2] > 0:
                    back += 1
                if h < maxd:
                    acc += 1 - .85 * (h / maxd) ** 1.2
        res[q] = 1 - acc / n
        hid[q] = back > n * .5
    ao, hid = res[inv.reshape(-1)], hid[inv.reshape(-1)]
    pk = np.unique(np.round(V * 2e4).astype(np.int64), axis=0, return_inverse=True)[1].reshape(-1)
    m = pk.max() + 1
    E = np.vstack([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    E = pk[np.vstack([E, E[:, ::-1]])]
    ok = ~hid
    for _ in range(3):
        s, k = np.zeros(m), np.zeros(m)
        np.add.at(s, pk[ok], ao[ok])
        np.add.at(k, pk[ok], 1)
        val, has = s / np.maximum(k, 1), k > 0
        s2, k2 = np.zeros(m), np.zeros(m)
        e = E[has[E[:, 1]]]
        np.add.at(s2, e[:, 0], val[e[:, 1]])
        np.add.at(k2, e[:, 0], 1)
        fill = (~ok) & (k2[pk] > 0)
        ao[fill] = np.minimum((s2 / np.maximum(k2, 1))[pk[fill]] * .72, .8)
        ok |= fill
    return np.clip(floor + (1 - floor) * ao, 0, 1), hid


def narrow(V, T, w, a=.07, b=.20):
    """1 where wear fades out within a few cm, 0 where it would bleed over a whole facet"""
    P, on = V[T], w[T] > .3
    A2 = np.linalg.norm(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), axis=1)
    L = np.stack([np.linalg.norm(P[:, (i + 1) % 3] - P[:, (i + 2) % 3], axis=1) for i in range(3)], 1)     # side facing each corner
    H = A2[:, None] / np.maximum(L, 1e-9)
    n = on.sum(1)
    h = np.where(n == 1, (H * on).sum(1), np.where(n == 2, (H * ~on).sum(1), H.min(1)))
    r = np.zeros(len(V))
    for k in range(3):
        np.maximum.at(r, T[:, k], np.where(on[:, k], h, 0))
    return 1 - sstep(a, b, r)


def to_blend(name, parts):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    names = ['main', 'second', 'accent', 'metal', 'hollow', 'glass', 'matt', 'glow', 'red', 'green', 'white', 'seal']
    cols = [(.6, .6, .6), (.2, .2, .22), (.8, .3, .1), (.3, .27, .25), (.02, .02, .02), (.03, .05, .06), (.04, .04, .04),
            (.6, .5, 1), (.8, .02, .02), (.02, .7, .1), (1, 1, 1), (.015, .015, .015)]
    mats = []
    for c, nm in zip(cols, names):
        m = bpy.data.materials.new(nm)
        m.diffuse_color = (*c, 1)
        mats.append(m)
    for (nm, V, N, T, I, B, ao, wear) in parts:
        me = bpy.data.meshes.new(nm)
        me.from_pydata(V.tolist(), [], T.tolist())
        used = sorted(set(I.tolist()))
        for u in used:
            me.materials.append(mats[u])
        me.polygons.foreach_set('material_index', np.array([used.index(i) for i in I[T[:, 0]]], np.int32))
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
        ca = me.color_attributes.new('ao_wear_rand', 'FLOAT_COLOR', 'POINT')
        ca.data.foreach_set('color', np.stack([ao, wear, B, np.ones(len(B))], 1).astype(np.float32).ravel())
        me.normals_split_custom_set_from_vertices(N.tolist())
        ob = bpy.data.objects.new(name + '_' + nm, me)
        bpy.context.scene.collection.objects.link(ob)
        if nm == 'lod':
            ob.hide_set(True)
            ob.hide_render = True
    p = os.path.join(HERE, 'out', name + '.blend')
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=p, compress=True)


def finish(name, build, nozzles, tips, seed=1, quick=False, extra=None):
    """build(M) is called twice, full and lod. nozzles [(centre, radius)], tips (left, right) in model space"""
    t0 = time.time()
    parts, half = [], None
    for lod, nm in ((0, 'body'), (1, 'lod')):
        Q.lod = lod
        M = Model(seed)
        build(M)
        V, N, T, I, B, G, gr = soup(M)
        if half is None:
            half = [float(np.abs(V[:, 0]).max()), float(np.ptp(V[:, 2]) / 2), float(np.ptp(V[:, 1]) / 2)]
            box = V.min(0).round(2).tolist(), V.max(0).round(2).tolist()
        if quick:
            ao, w = gr.copy(), np.zeros(len(V))
        else:
            ao, hid = bake(V, N, T, I, 48 if not lod else 64)
            w = np.zeros(len(V)) if lod else edge_wear(V, N, T, G, ao, .05)
            w[np.isin(I, (HOLLOW, GLASS, GLOW, RED, GREEN, WHITE, SEAL))] = 0
            w *= narrow(V, T, w) * np.array([q.wear for q in M.p])[G]
            ao = ao * (1 - (1 - gr) * (1 - np.clip(w * 2, 0, 1)))
            ao[I == GLOW] = 1
            ao[I == SEAL] *= .45
        parts.append((nm, V, N, T, I, B, ao, w))
    Q.lod = 0
    ex = {'half': [round(x, 3) for x in half], 'nozzles': [{'p': g3(p), 'r': round(r, 3)} for p, r in nozzles],
          'tips': [g3(tips[0]), g3(tips[1])], **(extra or {})}
    export(name, parts, ex)
    print('EXPORT', name, 'body %d tris %d verts, lod %d tris' % (len(parts[0][3]), len(parts[0][1]), len(parts[1][3])),
          'box', box, json.dumps(ex), 'in %.1fs' % (time.time() - t0), flush=True)
    if not quick:
        to_blend(name, parts)


def quick():
    import sys
    return 'quick' in sys.argv
