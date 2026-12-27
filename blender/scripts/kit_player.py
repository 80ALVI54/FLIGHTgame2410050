"""Modelling kit for the player jet (own copy of kit_base.py, car parts removed, jet parts at the end).
Model space: +X right, +Y forward, +Z up. Export turns it into the game space of ASSETS.md."""
import math
import numpy as np
import bpy
from mathutils import Vector, geometry
from mathutils.bvhtree import BVHTree

PI = math.pi


class Q:
    """level of detail switch read by every primitive"""
    lod = 0


# ------------------------------------------------------------------ parts
def nrm(a):
    return a / np.maximum(np.linalg.norm(a, axis=-1, keepdims=True), 1e-12)


class Part:
    def __init__(s, V, T, N=None, uv=None, smooth=38):
        s.V = np.asarray(V, float).reshape(-1, 3)
        s.T = np.asarray(T, int).reshape(-1, 3)
        s.uv = None if uv is None else np.asarray(uv, float)
        if N is None:
            s._auto(smooth)
        else:
            s.N = np.asarray(N, float)

    def _auto(s, ang):
        V, T = s.V, s.T
        # weld identical positions so that shading is continuous
        key = np.round(V * 2e5).astype(np.int64)
        if s.uv is not None:
            key = np.hstack([key, np.round(s.uv * 1e5).astype(np.int64)])
        _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
        inv = inv.reshape(-1)
        T = inv[T]
        V = V[first]
        uv = None if s.uv is None else s.uv[first]
        ok = (T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])
        T = T[ok]
        # positions only, for the smoothing neighbourhood
        pk = np.unique(np.round(V * 2e5).astype(np.int64), axis=0, return_inverse=True)[1].reshape(-1)
        a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
        fn = np.cross(b - a, c - a)
        ar = np.linalg.norm(fn, axis=1)
        ok = ar > 1e-14
        T, fn, ar = T[ok], fn[ok], ar[ok]
        a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
        un = fn / ar[:, None]

        def angle(p, q, r):
            return np.arccos(np.clip((nrm(q - p) * nrm(r - p)).sum(1), -1, 1))
        w = np.stack([angle(a, b, c), angle(b, c, a), angle(c, a, b)], 1)
        cosA = math.cos(math.radians(ang))
        byv = {}
        PT = pk[T]
        for f in range(len(T)):
            for k in range(3):
                byv.setdefault(PT[f, k], []).append((f, w[f, k]))
        out = {}
        nV, nN, nU, nT = [], [], [], []
        for f in range(len(T)):
            tri = []
            for k in range(3):
                n = np.zeros(3)
                for g, wt in byv[PT[f, k]]:
                    if g == f or un[g] @ un[f] > cosA:
                        n += un[g] * wt
                n /= max(np.linalg.norm(n), 1e-12)
                kk = (T[f, k], round(n[0], 2), round(n[1], 2), round(n[2], 2))
                i = out.get(kk)
                if i is None:
                    i = out[kk] = len(nV)
                    nV.append(V[T[f, k]])
                    nN.append(n)
                    if uv is not None:
                        nU.append(uv[T[f, k]])
                tri.append(i)
            nT.append(tri)
        s.V = np.array(nV).reshape(-1, 3)
        s.N = np.array(nN).reshape(-1, 3)
        s.T = np.array(nT, int).reshape(-1, 3)
        s.uv = np.array(nU) if uv is not None else None

    def copy(s):
        p = Part.__new__(Part)
        p.V, p.N, p.T = s.V.copy(), s.N.copy(), s.T.copy()
        p.uv = None if s.uv is None else s.uv.copy()
        return p

    def move(s, x=0, y=0, z=0):
        s.V = s.V + np.array([x, y, z], float)
        return s

    def mat(s, M):
        M = np.asarray(M, float)
        s.V = s.V @ M.T
        s.N = nrm(s.N @ np.linalg.inv(M))
        if np.linalg.det(M) < 0:
            s.T = s.T[:, ::-1]
        return s

    def rot(s, axis, deg):
        return s.mat(rotm(axis, deg))

    def scale(s, x, y, z):
        return s.mat(np.diag([x, y, z]))

    def mirx(s):
        return s.copy().mat(np.diag([-1.0, 1, 1]))

    def flip(s):
        s.T = s.T[:, ::-1]
        s.N = -s.N
        return s

    def deform(s, f, eps=1e-4):
        """push through f(V)->V, normals through the inverse transpose Jacobian"""
        V = s.V
        P = f(V)
        J = np.stack([(f(V + np.eye(3)[k] * eps) - P) / eps for k in range(3)], 2)
        s.N = nrm(np.einsum('nij,nj->ni', np.transpose(np.linalg.inv(J), (0, 2, 1)), s.N))
        s.V = P
        return s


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


class Mesh:
    def __init__(s, seed=1):
        s.parts = []
        s.rng = np.random.default_rng(seed)
        s.tally = None

    def add(s, p, mat, mirror=False, b=None):
        if p is None:
            return
        if isinstance(p, (list, tuple)):
            b0 = s.rng.random() if b is None else b      # one id per piece: caps and sides belong together
            for q in p:
                s.add(q, mat, False, b0)
            if mirror:
                b1 = s.rng.random() if b is None else b
                for q in p:
                    s.add(q.mirx(), mat, False, b1)
            return
        if len(p.T) == 0:
            return
        if s.tally is not None:
            import sys
            f, k = sys._getframe(1), None
            while f:
                if 'car_' in f.f_code.co_filename and f.f_code.co_name not in ('add', 'foot', 'collar', 'seal', 'skin'):
                    k = '%s:%d' % (f.f_code.co_name, f.f_lineno)
                    break
                f = f.f_back
            s.tally[k] = s.tally.get(k, 0) + len(p.T) * (2 if mirror else 1)
        s.parts.append((p, mat, s.rng.random() if b is None else b))
        if mirror:
            s.parts.append((p.mirx(), mat, s.rng.random() if b is None else b))

    def deform(s, f, start=0):
        for p, _, _ in s.parts[start:]:
            p.deform(f)

    def tris(s):
        return sum(len(p.T) for p, _, _ in s.parts)

    def report(s):
        d = {}
        for p, m, _ in s.parts:
            d[m] = d.get(m, 0) + len(p.T)
        return d

    def arrays(s):
        V, N, U, T, M, B = [], [], [], [], [], []
        mats = []
        n = 0
        for p, m, b in s.parts:
            if m not in mats:
                mats.append(m)
            V.append(p.V)
            N.append(p.N)
            U.append(p.uv if p.uv is not None else boxuv(p.V, p.N))
            T.append(p.T + n)
            M.append(np.full(len(p.T), mats.index(m)))
            B.append(np.full(len(p.V), b) if np.isscalar(b) else np.asarray(b))
            n += len(p.V)
        return (np.vstack(V), np.vstack(N), np.vstack(U), np.vstack(T),
                np.concatenate(M), np.concatenate(B), mats)


def boxuv(V, N):
    a = np.abs(N)
    ax = np.argmax(a, 1)
    uv = np.empty((len(V), 2))
    for k, (i, j) in enumerate([(1, 2), (0, 2), (0, 1)]):
        m = ax == k
        uv[m] = V[m][:, [i, j]]
    return uv


# ------------------------------------------------------------------ curves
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


def fillet(pts, n=None):
    """closed 2D outline; points may carry a radius (a, b, r)"""
    n = n or (3 if Q.lod == 0 else 1)
    out = []
    m = len(pts)
    for i in range(m):
        p = pts[i]
        r = p[2] if len(p) > 2 else 0
        a = np.array(p[:2], float)
        if r <= 0:
            out.append(a)
            continue
        u = np.array(pts[i - 1][:2], float) - a
        v = np.array(pts[(i + 1) % m][:2], float) - a
        lu, lv = np.linalg.norm(u), np.linalg.norm(v)
        u, v = u / lu, v / lv
        th = math.acos(max(-1, min(1, u @ v)))
        d = min(r / math.tan(th / 2), 0.49 * lu, 0.49 * lv)
        r = d * math.tan(th / 2)
        c = a + nrm(u + v) * (r / math.sin(th / 2))
        p0, p1 = a + u * d, a + v * d
        a0 = math.atan2(*(p0 - c)[::-1])
        a1 = math.atan2(*(p1 - c)[::-1])
        da = (a1 - a0 + PI) % (2 * PI) - PI
        for k in range(n + 1):
            t = a0 + da * k / n
            out.append(c + r * np.array([math.cos(t), math.sin(t)]))
    return np.array(out)


def arc(cx, cy, r, a0, a1, n, ry=None):
    ry = ry or r
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * k / n)),
             cy + ry * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]


def inside(poly, P):
    P = np.asarray(P, float)
    x, y = P[:, 0], P[:, 1]
    res = np.zeros(len(P), bool)
    a = poly
    b = np.roll(poly, -1, 0)
    for (x0, y0), (x1, y1) in zip(a, b):
        c = (y0 > y) != (y1 > y)
        if not c.any():
            continue
        xi = (x1 - x0) * (y - y0) / ((y1 - y0) if y1 != y0 else 1e-12) + x0
        res ^= c & (x < xi)
    return res


def segdist(poly, P, closed=True):
    P = np.asarray(P, float)
    a = poly if closed else poly[:-1]
    b = np.roll(poly, -1, 0) if closed else poly[1:]
    best = np.full(len(P), 1e9)
    for p, q in zip(a, b):
        d = q - p
        L = d @ d
        t = np.clip(((P - p) @ d) / max(L, 1e-18), 0, 1)
        best = np.minimum(best, np.linalg.norm(P - p - t[:, None] * d, axis=1))
    return best


def area2(p):
    q = np.roll(p, -1, 0)
    return 0.5 * np.sum(p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1])


def refine(poly, ul, vl, closed=True, mind=0.0015):
    """insert the crossings of a polyline with the grid lines"""
    out = []
    n = len(poly)
    for i in range(n if closed else n - 1):
        p, q = poly[i], poly[(i + 1) % n]
        ts = [0.0]
        for k, L in ((0, ul), (1, vl)):
            d = q[k] - p[k]
            if abs(d) > 1e-9:
                t = (np.asarray(L) - p[k]) / d
                ts += list(t[(t > 1e-6) & (t < 1 - 1e-6)])
        ts = sorted(ts)
        ln = np.linalg.norm(q - p)
        last = -1
        for t in ts:
            if t == 0 or ((t - last) * ln > mind and (1 - t) * ln > mind):
                out.append(p + (q - p) * t)
                last = t
    if not closed:
        out.append(poly[-1])
    return np.array(out)


def offset(poly, d):
    """grow (d>0) / shrink a closed 2D outline"""
    p = np.asarray(poly, float)[:, :2]
    keep = np.linalg.norm(p - np.roll(p, 1, 0), axis=1) > 1e-6
    p = p[keep]
    s = 1 if area2(p) > 0 else -1
    a, b = nrm(p - np.roll(p, 1, 0)), nrm(np.roll(p, -1, 0) - p)
    na, nb = np.stack([a[:, 1], -a[:, 0]], 1) * s, np.stack([b[:, 1], -b[:, 0]], 1) * s
    n = nrm(na + nb)
    return p + n * (d / np.clip((n * nb).sum(1), 0.4, 1))[:, None]


def clip_path(path, outline, closed=False, shrink=0.003):
    """pieces of a polyline that run inside a closed outline"""
    p = np.asarray(path, float)[:, :2]
    if closed:
        p = np.vstack([p, p[:1]])
    A, B = outline, np.roll(outline, -1, 0)
    runs, cur = [], []
    for i in range(len(p) - 1):
        a, b = p[i], p[i + 1]
        d, e = b - a, B - A
        den = d[0] * e[:, 1] - d[1] * e[:, 0]
        w = A - a
        with np.errstate(divide='ignore', invalid='ignore'):
            t = (w[:, 0] * e[:, 1] - w[:, 1] * e[:, 0]) / den
            q = (w[:, 0] * d[1] - w[:, 1] * d[0]) / den
        ts = [0.0] + sorted(t[(np.abs(den) > 1e-12) & (t > 1e-6) & (t < 1 - 1e-6) & (q >= 0) & (q <= 1)].tolist()) + [1.0]
        for t0, t1 in zip(ts[:-1], ts[1:]):
            if t1 - t0 < 1e-7:
                continue
            if inside(outline, [(a + d * (t0 + t1) / 2)])[0]:
                if not cur:
                    cur = [a + d * t0]
                cur.append(a + d * t1)
            elif cur:
                runs.append(np.array(cur))
                cur = []
    if cur:
        runs.append(np.array(cur))
    if closed and len(runs) > 1 and np.allclose(runs[0][0], runs[-1][-1]):
        runs[0] = np.vstack([runs[-1], runs[0][1:]])
        runs.pop()
    out = []
    for r in runs:
        keep = np.r_[True, np.linalg.norm(np.diff(r, axis=0), axis=1) > 1e-5]
        r = r[keep]
        if len(r) < 2:
            continue
        if not np.allclose(r[0], r[-1]):
            for e, f in ((0, 1), (-1, -2)):
                v = r[f] - r[e]
                L = np.linalg.norm(v)
                r[e] = r[e] + v / L * min(shrink, L * .4)
        if np.linalg.norm(np.diff(r, axis=0), axis=1).sum() > 0.02:
            out.append(r)
    return out


def thin(surf, path, closed, tol=None, ang=None):
    """drop path points that neither bend the 3D line nor turn its normal"""
    tol = tol or (0.00045 if Q.lod == 0 else 0.004)
    ang = math.cos(math.radians(ang or (9 if Q.lod == 0 else 32)))
    P, N = surf.PN(path)
    n = len(path)
    keep = np.zeros(n, bool)

    def rec(a, b):
        if b - a < 2:
            return
        i = np.arange(a + 1, b)
        d = P[b % n] - P[a]
        L = np.linalg.norm(d)
        w = P[i] - P[a]
        t = np.clip(w @ d / max(L * L, 1e-12), 0, 1)
        e = np.linalg.norm(w - t[:, None] * d, axis=1)
        j = int(np.argmax(e))
        if e[j] > tol or N[a] @ N[b % n] < ang:
            m = i[j] if e[j] > tol else (a + b) // 2
            keep[m] = True
            rec(a, m)
            rec(m, b)
    if closed:
        far = int(np.argmax(np.linalg.norm(P - P[0], axis=1)))
        keep[[0, far]] = True
        rec(0, far)
        rec(far, n)
    else:
        keep[[0, n - 1]] = True
        rec(0, n - 1)
    return path[keep]


# ------------------------------------------------------------------ surfaces
class Surf:
    """P(u,v)->xyz ; sg makes N = sg * dPdu x dPdv point outward"""
    sg = 1.0
    eu = 1e-3

    def P(s, u, v):
        raise NotImplementedError

    def PN(s, uv, lift=0.0):
        u, v = uv[:, 0], uv[:, 1]
        e = s.eu
        p = s.P(u, v)
        du = s.P(u + e, v) - s.P(u - e, v)
        dv = s.P(u, v + e) - s.P(u, v - e)
        n = nrm(np.cross(du, dv)) * s.sg
        return p + n * lift, n


class HF(Surf):
    """height field z=f(x,y)"""
    def __init__(s, f, down=False, post=None):
        s.f = f
        s.down = down
        s.post = post

    def P(s, u, v):
        P = np.stack([u, v, s.f(u, v)], -1)
        return s.post(P) if s.post else P

    def PN(s, uv, lift=0.0):
        p, n = Surf.PN(s, uv, 0)
        if s.down:
            n = -n
        return p + n * lift, n


class Fn(Surf):
    def __init__(s, f, sg=1.0):
        s.f = f
        s.sg = sg

    def P(s, u, v):
        return s.f(np.asarray(u, float), np.asarray(v, float))


def lines(a, b, step):
    if Q.lod:
        step *= 2.6
    n = max(1, int(round(abs(b - a) / step)))
    return list(np.linspace(a, b, n + 1))


def cdt(outer, holes, inner_pts, extra=()):
    """constrained Delaunay inside outer minus holes -> (verts2d, tris ccw)"""
    vs, es = [], []

    def loop(p, closed=True):
        n0 = len(vs)
        vs.extend(Vector((float(a), float(b))) for a, b in p)
        n = len(p)
        es.extend((n0 + i, n0 + (i + 1) % n) for i in range(n if closed else n - 1))
    loop(outer)
    for h in holes:
        loop(h)
    for e, closed in extra:
        loop(e, closed)
    vs.extend(Vector((float(a), float(b))) for a, b in inner_pts)
    V, _, F, _, _, _ = geometry.delaunay_2d_cdt(vs, es, [], 0, 1e-7)
    V = np.array([(v.x, v.y) for v in V])
    F = np.array([f for f in F if len(f) == 3], int)
    c = V[F].mean(1)
    ok = inside(outer, c)
    for h in holes:
        ok &= ~inside(h, c)
    F = F[ok]
    a = V[F]
    ar = np.cross(a[:, 1] - a[:, 0], a[:, 2] - a[:, 0])
    F = F[np.abs(ar) > 1e-10]
    ar = ar[np.abs(ar) > 1e-10]
    F[ar < 0] = F[ar < 0][:, ::-1]
    return V, F


def grid_pts(outer, holes, ul, vl, clear):
    U, W = np.meshgrid(sorted(set(np.round(ul, 5))), sorted(set(np.round(vl, 5))))
    P = np.stack([U.ravel(), W.ravel()], 1)
    lo, hi = outer.min(0), outer.max(0)
    P = P[((P > lo) & (P < hi)).all(1)]
    if len(P) == 0:
        return P
    ok = inside(outer, P) & (segdist(outer, P) > clear)
    for h in holes:
        ok &= ~inside(h, P) & (segdist(h, P) > clear)
    return P[ok]


def loop_frame(surf, loop, lift, hole=False):
    P, N = surf.PN(loop, lift)
    # outward from the panel: for ccw (in uv) outer loops
    ccw = area2(loop) > 0
    d0 = nrm(P - np.roll(P, 1, 0))
    d1 = nrm(np.roll(P, -1, 0) - P)
    s = (1 if ccw else -1) * (-1 if hole else 1) * surf.sg * (-1 if getattr(surf, 'down', False) else 1)
    o0, o1 = nrm(np.cross(d0, N)) * s, nrm(np.cross(d1, N)) * s
    o = nrm(o0 + o1)
    m = 1 / np.clip((o * o1).sum(1), 0.45, 1)
    return P, N, o * m[:, None], nrm(o)


def ring_strip(rows, closed=True, flip=False):
    """rows: list of (V,N) with equal length -> Part"""
    n = len(rows[0][0])
    V = np.vstack([r[0] for r in rows])
    N = np.vstack([r[1] for r in rows])
    T = []
    for k in range(len(rows) - 1):
        for i in range(n if closed else n - 1):
            j = (i + 1) % n
            a, b, c, d = k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i
            T += [(a, b, c), (a, c, d)] if not flip else [(a, c, b), (a, d, c)]
    p = Part(V, T, N)
    # fix winding from the normals
    t = p.T
    fn = np.cross(p.V[t[:, 1]] - p.V[t[:, 0]], p.V[t[:, 2]] - p.V[t[:, 0]])
    bad = (fn * p.N[t].mean(1)).sum(1) < 0
    p.T[bad] = p.T[bad][:, ::-1]
    ok = np.linalg.norm(fn, axis=1) > 1e-12
    p.T = p.T[ok]
    return p


def rolled(surf, loop, lift, r, fl, hole=False, steps=None, one=False):
    P, N, O, On = loop_frame(surf, loop, lift, hole)
    if one:         # body gaps are 5 mm wide: one strip that turns away reads as a rolled edge
        return ring_strip([(P, N), (P + O * r - N * (r + fl), On)])
    steps = steps or 1
    rows = []
    for k in range(steps + 1):
        a = k / steps * PI / 2
        rows.append((P + O * r * math.sin(a) - N * r * (1 - math.cos(a)), nrm(N * math.cos(a) + On * math.sin(a))))
    if fl > 0:
        rows.append((P + O * r - N * (r + fl), On))
    return ring_strip(rows)


def sweep(surf, path, prof, closed=False, lift=0.0, caps=True, smooth=40, hole=False):
    """profile [(across, height)] run along a uv path lying on surf"""
    path = np.asarray(path, float)
    if len(path) > 4:
        path = thin(surf, path, closed)
    P, N = surf.PN(path, lift)
    return sweep3(P, N, prof, closed, caps, smooth, ccw=(area2(path) > 0) if closed else True)


def sweep3(P, N, prof, closed=False, caps=True, smooth=40, ccw=True):
    P, N = np.asarray(P, float), np.asarray(N, float)
    n = len(P)
    if closed:
        d0, d1 = nrm(P - np.roll(P, 1, 0)), nrm(np.roll(P, -1, 0) - P)
    else:
        d = nrm(np.diff(P, axis=0))
        d0, d1 = np.vstack([d[:1], d]), np.vstack([d, d[-1:]])
    o0, o1 = nrm(np.cross(d0, N)), nrm(np.cross(d1, N))
    o = nrm(o0 + o1)
    o = o / np.clip((o * o1).sum(1), 0.5, 1)[:, None]
    if not ccw:
        o = -o
    m = len(prof)
    ln = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    V, uv = [], []
    acr = 0
    for k, (a, h) in enumerate(prof):
        if k:
            acr += math.hypot(a - prof[k - 1][0], h - prof[k - 1][1])
        V.append(P + o * a + N * h)
        uv.append(np.stack([np.full(n, acr), ln], 1))
    V = np.vstack(V)
    uv = np.vstack(uv)
    T = []
    for k in range(m - 1):
        for i in range(n if closed else n - 1):
            j = (i + 1) % n
            a, b, c, d = k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i
            T += [(a, b, c), (a, c, d)]
    T = np.array(T)
    # orientation: outward = away from the profile's centre line
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    # measured from below the profile's lowest edge, so recessed strips face outwards too
    low = np.tile(P + N * (min(h for _, h in prof) - 2e-3) + o * np.mean([a for a, _ in prof]), (m, 1))
    flip = (fn * (V[T].mean(1) - low[T].mean(1))).sum() < 0
    if flip:
        T = T[:, ::-1]
    parts = [Part(V, T, None, None, smooth)]
    if caps and not closed and m > 2:
        for e in (0, n - 1):
            idx = [k * n + e for k in range(m)]
            c = [(idx[0], idx[k], idx[k + 1]) for k in range(1, m - 1)]
            p = Part(V[:], c, None, None, 5)
            want = -d0[0] if e == 0 else d1[-1]
            if (p.N[0] @ want) < 0:
                p.flip()
            parts.append(p)
    return parts


def halfround(w, h, n=4):
    if Q.lod:
        return [(-w / 2, h * 0.8), (w / 2, h * 0.8)]
    return [(-w / 2 * math.cos(PI * k / n), h * math.sin(PI * k / n)) for k in range(n + 1)]


def flatstrip(w, h, c=None):
    if Q.lod:
        return [(-w / 2, h), (w / 2, h)]
    return [(-w / 2, 0), (-w * .36, h), (w * .36, h), (w / 2, 0)]


# ------------------------------------------------------------------ solids
def tube(path, r, seg=8, closed=False, caps=True, smooth=50, ry=None, up=None):
    P = np.asarray(path, float)
    n = len(P)
    if Q.lod:
        seg = max(3, seg // 2)
    if closed:
        t = nrm(np.roll(P, -1, 0) - np.roll(P, 1, 0))
    else:
        t = np.empty_like(P)
        t[1:-1] = nrm(nrm(P[2:] - P[1:-1]) + nrm(P[1:-1] - P[:-2]))
        t[0], t[-1] = nrm(P[1] - P[0]), nrm(P[-1] - P[-2])
    rs = np.broadcast_to(np.asarray(r, float), (n,))
    a = np.array(up if up is not None else ([0, 0, 1.0] if abs(t[0][2]) < 0.9 else [1.0, 0, 0]))
    X = nrm(np.cross(a, t[0]))
    V, N, uv = [], [], []
    ln = 0
    for i in range(n):
        X = nrm(X - t[i] * (X @ t[i]))
        Y = np.cross(t[i], X)
        if i:
            ln += np.linalg.norm(P[i] - P[i - 1])
        for k in range(seg + 1):
            th = 2 * PI * k / seg
            d = X * math.cos(th) + Y * math.sin(th) * ((ry / rs[i]) if ry else 1)
            V.append(P[i] + d * rs[i])
            N.append(nrm(X * math.cos(th) + Y * math.sin(th)))
            uv.append((th * rs[i], ln))
    T = []
    w = seg + 1
    for i in range(n if closed else n - 1):
        for k in range(seg):
            a, b = i * w + k, i * w + k + 1
            c, d = ((i + 1) % n) * w + k + 1, ((i + 1) % n) * w + k
            T += [(a, b, c), (a, c, d)]
    out = [Part(V, T, N, uv)]
    V = np.array(V)
    if caps and not closed:
        for i, s in ((0, -1), (n - 1, 1)):
            q = V[[i * w + k for k in range(seg)]]
            T = [(0, k, k + 1) if s > 0 else (0, k + 1, k) for k in range(1, seg - 1)]
            out.append(Part(q, T, np.tile(s * _dirn(P, i), (seg, 1))))
    return out


def _dirn(P, i):
    return nrm(P[1] - P[0]) if i == 0 else nrm(P[-1] - P[-2])


def rod(p0, p1, r, seg=12, step=.22, end=.035, caps=True):
    """straight tube with extra rings, so baked shade stays near its ends"""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    L = np.linalg.norm(p1 - p0)
    t = [0.0]
    if L > 3 * end:
        t += [end] + list(np.linspace(end, L - end, max(1, int(round((L - 2 * end) / step))) + 1)[1:-1]) + [L - end]
    t = np.array(t + [L]) / L
    return tube(p0 + (p1 - p0) * t[:, None], r, seg, caps=caps)


def cyl(p0, p1, r, seg=12, smooth=50, r1=None):
    return tube([p0, p1], [r, r1 if r1 is not None else r], seg)


def lathe(prof, seg=28, axis='X', smooth=38, a0=0.0, a1=360.0, conv=False):
    """profile [(axial, radius)] revolved; ordered so the outside is on the left/any,
    winding fixed by construction (profile goes from +axial inner round to -axial)"""
    prof = np.asarray(prof, float)
    if Q.lod:
        seg = max(6, int(seg * 0.45))
    # outside = away from the axis centre; conv: walking inner->outer radius faces +axial
    d = np.diff(prof, axis=0)
    mid = (prof[1:] + prof[:-1]) / 2
    w = mid - [prof[:, 0].mean(), 0]
    sc = ((d[:, 1] * w[:, 0] - d[:, 0] * w[:, 1]) * mid[:, 1]).sum()
    if not conv and sc < 0:
        prof = prof[::-1]
    m = len(prof)
    full = abs(a1 - a0 - 360) < 1e-6
    V, uv = [], []
    arcl = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(prof, axis=0), axis=1))])
    rm = prof[:, 1].max()
    for k in range(seg + 1):
        th = math.radians(a0 + (a1 - a0) * k / seg)
        c, s = math.cos(th), math.sin(th)
        for i, (ax, r) in enumerate(prof):
            V.append((ax, r * c, r * s))
            uv.append((th * rm, arcl[i]))
    if full:  # exact closure
        V[-m:] = V[:m]
    T = []
    for k in range(seg):
        for i in range(m - 1):
            a, b, c, d = k * m + i, k * m + i + 1, (k + 1) * m + i + 1, (k + 1) * m + i
            T += [(a, b, c), (a, c, d)]
    p = Part(V, T, None, uv, smooth)
    if axis == 'Z':
        p.mat(np.array([[0, 1, 0], [0, 0, 1], [1, 0, 0]], float))
    elif axis == 'Y':
        p.mat(np.array([[0, 0, 1], [1, 0, 0], [0, 1, 0]], float))
    return p


def rbox(sx, sy, sz, r, seg=None):
    """rounded box centred on the origin with exact normals"""
    seg = seg if seg is not None else 1
    if Q.lod:
        seg = 0
    h = np.array([sx, sy, sz]) / 2
    r = min(r, *(h * 0.999))
    if seg == 0:
        return box(sx, sy, sz)
    V, N, T = [], [], []
    for ax in range(3):
        for s in (-1, 1):
            i, j = (ax + 1) % 3, (ax + 2) % 3

            def ticks(H):
                lo = [-(H - r) - r * math.tan(PI / 4 * (1 - k / seg)) for k in range(seg + 1)]
                return lo + [-x for x in lo[::-1]]
            A, B = ticks(h[i]), ticks(h[j])
            n0 = len(V)
            for a in A:
                for b in B:
                    p = np.zeros(3)
                    p[ax] = s * h[ax]
                    p[i], p[j] = a, b
                    q = np.clip(p, -(h - r), h - r)
                    d = p - q
                    n = d / np.linalg.norm(d)
                    V.append(q + n * r)
                    N.append(n)
            w = len(B)
            for a in range(len(A) - 1):
                for b in range(w - 1):
                    c = [n0 + a * w + b, n0 + (a + 1) * w + b, n0 + (a + 1) * w + b + 1, n0 + a * w + b + 1]
                    if s < 0:
                        c = c[::-1]
                    T += [(c[0], c[1], c[2]), (c[0], c[2], c[3])]
    return Part(V, T, N)


def box(sx, sy, sz):
    V = np.array([(x, y, z) for x in (-.5, .5) for y in (-.5, .5) for z in (-.5, .5)]) * [sx, sy, sz]
    F = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    T = []
    for f in F:
        T += [(f[0], f[1], f[2]), (f[0], f[2], f[3])]
    return Part(V, T, None, None, 20)


def multi(parts, f):
    for p in parts:
        f(p)
    return parts


def surf_grid(fn, nu, nv, flip=False, smooth=60, uv=None):
    """fn(a,b) with a,b in 0..1 -> xyz array ; quick lofted sheet"""
    a, b = np.meshgrid(np.linspace(0, 1, nu + 1), np.linspace(0, 1, nv + 1), indexing='ij')
    V = fn(a.ravel(), b.ravel())
    T = []
    w = nv + 1
    for i in range(nu):
        for j in range(nv):
            p, q, r, s = i * w + j, (i + 1) * w + j, (i + 1) * w + j + 1, i * w + j + 1
            T += [(p, q, r), (p, r, s)]
    T = np.array(T)
    if flip:
        T = T[:, ::-1]
    return Part(V, T, None, None if uv is None else uv(a.ravel(), b.ravel()), smooth)


# ================================================================== car bodies
import json
import os
import sys
import time
from mathutils.kdtree import KDTree

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MAIN, SECOND, ACCENT, METAL, HOLLOW, GLASS, MATT, DISC, LRED, LGREEN, LWHITE, SEAL = range(12)
PAINT = MAIN


def curve(keys, sigma=0.05):
    """smooth curve from straight-line keys: linear interpolation convolved with a gaussian"""
    k = sorted(keys)
    xs, ys = np.array([a for a, _ in k], float), np.array([b for _, b in k], float)
    h = 0.004
    pad = 4 * sigma + 0.02
    g = np.arange(xs[0] - pad - 0.3, xs[-1] + pad + 0.3, h)
    y = np.interp(g, xs, ys)
    lo, hi = g < xs[0], g > xs[-1]
    y[lo] = ys[0] + (g[lo] - xs[0]) * (ys[1] - ys[0]) / (xs[1] - xs[0])
    y[hi] = ys[-1] + (g[hi] - xs[-1]) * (ys[-1] - ys[-2]) / (xs[-1] - xs[-2])
    n = int(4 * sigma / h) + 1
    w = np.exp(-0.5 * (np.arange(-n, n + 1) * h / sigma) ** 2)
    ys2 = np.convolve(np.pad(y, n, mode='reflect', reflect_type='odd'), w / w.sum(), 'valid')
    return lambda v: np.interp(v, g, ys2)


def offset_s(surf, loop, d):
    """grow (d>0) / shrink a uv loop by d metres measured on the surface"""
    loop = np.asarray(loop, float)
    keep = np.linalg.norm(loop - np.roll(loop, 1, 0), axis=1) > 1e-6
    loop = loop[keep]
    P, N, O, On = loop_frame(surf, loop, 0.0)
    e = surf.eu
    u, v = loop[:, 0], loop[:, 1]
    Su = (surf.P(u + e, v) - surf.P(u - e, v)) / (2 * e)
    Sv = (surf.P(u, v + e) - surf.P(u, v - e)) / (2 * e)
    a, b, c = (Su * Su).sum(1), (Su * Sv).sum(1), (Sv * Sv).sum(1)
    p, q = (Su * O).sum(1) * d, (Sv * O).sum(1) * d
    det = np.maximum(a * c - b * b, 1e-9)
    return loop + np.stack([(c * p - b * q) / det, (a * q - b * p) / det], 1)


def skin(M, S, outer, holes=(), ul=(), vl=(), mat=PAINT, gap=0.0035, r=0.0045, fl=0.018, steps=2, hold=0.014,
         lift=0.0, mirror=False, regions=(), n=4, b=None, hr=None, hfl=None, clear=0.022, hold_h=True, raw=False,
         tol=0.0006, hsteps=None, extra=()):
    """sheet-metal panel: outline shrunk by the shut-line gap, rolled edge, holding loop inside the edge.
    Returns the final outline"""
    b = M.rng.random() if b is None else b
    hr = r if hr is None else hr
    o = refine(np.asarray(outer, float) if raw else fillet(outer, n), ul, vl)
    o = thin(S, o, True, tol)
    if gap + r > 0:
        o = offset_s(S, o, -(gap + r))
    hs = []
    for h in holes:
        h = thin(S, refine(np.asarray(h, float) if raw else fillet(h, n), ul, vl), True, tol)
        hs.append(offset_s(S, h, hr) if hr > 0 else h)
    ex = []
    if hold > 0:
        ex.append((offset_s(S, o, -hold), True))
        if hold_h:
            ex += [(offset_s(S, h, hold), True) for h in hs]
    for e in extra:                 # open guide lines: keep the mesh even where baked shade changes fast
        for q in clip_path(e, o, shrink=.012):
            ex.append((q, False))
    P2 = grid_pts(o, hs, ul, vl, clear)
    for e, c in ex + [(np.asarray(g[0], float), True) for g in regions]:
        if len(P2):
            P2 = P2[segdist(e, P2, c) > clear * 0.6]
    V2, F = cdt(o, hs, P2, ex + [(np.asarray(g[0], float), True) for g in regions])
    V, N = S.PN(V2, lift)
    F2 = F if S.sg > 0 else F[:, ::-1]
    c = V2[F].mean(1)
    lab = np.zeros(len(F), int)
    for i, g in enumerate(regions):
        lab[inside(np.asarray(g[0], float), c)] = i + 1
    b2 = M.rng.random() if mirror else b
    for i in range(len(regions) + 1):
        sel = F2[lab == i]
        if len(sel) == 0:
            continue
        used, inv = np.unique(sel, return_inverse=True)
        p = Part(V[used], inv.reshape(-1, 3), N[used], V2[used])
        mt = mat if i == 0 else regions[i - 1][1]
        M.add(p, mt, b=b)
        if mirror:
            M.add(p.mirx(), mt, b=b2)
    rings = []
    if r > 0:
        rings.append(rolled(S, o, lift, r, fl, steps=steps))
    if hr > 0:
        rings += [rolled(S, h, lift, hr, fl if hfl is None else hfl, True, steps=hsteps or steps) for h in hs]
    for p in rings:
        M.add(p, mat, b=b)
        if mirror:
            M.add(p.mirx(), mat, b=b2)
    return o


def put(p, P, N, up=(0, 0, 1)):
    """place parts modelled with +Z as their outward axis onto point P with normal N"""
    R = align(N, up)
    for q in (p if isinstance(p, (list, tuple)) else [p]):
        q.mat(R).move(*P)
    return p


def rivet(r=0.009, h=0.005):
    return [lathe([(-0.001, r), (h * .6, r * .78), (h, 0)], 7, 'Z', 80)]


def bend3(pts, rad, n=5):
    """polyline with rounded corners; rad per interior point or one number"""
    P = [np.asarray(p, float) for p in pts]
    out = [P[0]]
    for i in range(1, len(P) - 1):
        r = rad[i - 1] if isinstance(rad, (list, tuple)) else rad
        a, b, c = P[i - 1], P[i], P[i + 1]
        u, w = nrm(a - b), nrm(c - b)
        th = math.acos(max(-1, min(1, u @ w)))
        if r <= 0 or th > PI - 0.02:
            out.append(b)
            continue
        d = min(r / math.tan(th / 2), .48 * np.linalg.norm(a - b), .48 * np.linalg.norm(c - b))
        r2 = d * math.tan(th / 2)
        ctr = b + nrm(u + w) * (r2 / math.sin(th / 2))
        s, e = b + u * d - ctr, b + w * d - ctr
        an = math.acos(max(-1, min(1, nrm(s) @ nrm(e))))
        k = max(2, int(math.ceil(n * an / (PI / 2))))
        for j in range(k + 1):
            t = j / k
            out.append(ctr + (s * math.sin((1 - t) * an) + e * math.sin(t * an)) / math.sin(an))
    out.append(P[-1])
    return np.array(out)


def pipe(path, r, wall, seg=20, depth=0.3, lip=0.0, inner=None):
    """open tube: outside, rounded end lip and the dark inside. Exit is the LAST point.
    Returns (outer parts, inner parts)"""
    P = np.asarray(path, float)
    out = tube(P, r, seg, caps=False)
    d = nrm(P[-1] - P[-2])
    A = align(d)
    ri = r - wall
    e = wall * .45
    ring = lathe([(-.002, r), (0.0, r + lip * .0), (e, r - e), (e, ri + e), (0, ri)], seg, 'Z', 60)
    for q in [ring]:
        q.mat(A).move(*P[-1])
    ins = lathe([(0, ri), (-depth, ri * .97), (-depth, 0)], seg, 'Z', 40)
    # inside faces look at the axis
    c = ins.V[ins.T].mean(1)
    if (ins.N[ins.T].mean(1)[:, :2] * c[:, :2]).sum() > 0:
        ins.flip()
    ins.mat(A).move(*P[-1])
    return out + [ring], [ins]


# ------------------------------------------------------------------ pieces every car needs
def sheet(V, closed_a=False, smooth=44):
    """grid (a,b,3) -> part, facing away from its own centre line (b runs along it)"""
    na, nb = V.shape[:2]
    T = []
    for i in range(na if closed_a else na - 1):
        j = (i + 1) % na
        for k in range(nb - 1):
            a, b, c_, d = i * nb + k, j * nb + k, j * nb + k + 1, i * nb + k + 1
            T += [(a, b, c_), (a, c_, d)]
    T = np.array(T)
    P = V.reshape(-1, 3)
    ctr = np.tile(V.mean(0), (na, 1))
    fn = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
    if (fn * (P[T].mean(1) - ctr[T].mean(1))).sum() < 0:
        T = T[:, ::-1]
    return Part(P, T, None, None, smooth)


# ------------------------------------------------------------------ tyres


# ------------------------------------------------------------------ finish: AO, wear, export


def _dirs(n):
    i = np.arange(n)
    r = np.sqrt((i + 0.5) / n)
    th = i * 2.399963
    return np.stack([r * np.cos(th), r * np.sin(th), np.sqrt(np.maximum(0, 1 - r * r))], 1)


def soup(M):
    """arrays of a Mesh: V,N,T, id per vertex, random per vertex"""
    V, N, T, I, B = [], [], [], [], []
    n = 0
    for p, m, b in M.parts:
        V.append(p.V)
        N.append(p.N)
        T.append(p.T + n)
        I.append(np.full(len(p.V), m))
        B.append(np.full(len(p.V), b))
        n += len(p.V)
    V, N, T, I, B = np.vstack(V), nrm(np.vstack(N)), np.vstack(T), np.concatenate(I), np.concatenate(B)
    # drop slivers and unused vertices
    a = np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
    T = T[a > 1e-9]
    bad = np.flatnonzero(~(np.linalg.norm(N, axis=1) > .5))
    if len(bad):
        fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
        for i in bad:
            N[i] = nrm(fn[(T == i).any(1)].sum(0)) if (T == i).any() else (0, 0, 1)
    used, inv = np.unique(T, return_inverse=True)
    return V[used], N[used], inv.reshape(-1, 3), I[used], B[used]


def shift(M, o, flipx=False):
    """copy of the soup moved to o, used as an occluder"""
    V, N, T, I, B = M
    if flipx:
        V = V * [-1, 1, 1]
        T = T[:, ::-1]
    return V + np.asarray(o, float), T


def bvh_of(items):
    V, T, k = [], [], 0
    for v, t in items:
        V.append(v)
        T.append(t + k)
        k += len(v)
    return BVHTree.FromPolygons(np.vstack(V).tolist(), np.vstack(T).tolist(), all_triangles=True)


def to_game(V):
    return np.stack([V[..., 0], V[..., 2], -V[..., 1]], -1)


def g3(p):
    return [round(float(x), 4) for x in to_game(np.asarray(p, float))]




# ================================================================== jet surfaces
def keys(*p):
    """smooth curve through (y, value) pairs"""
    return pchip([a for a, _ in p], [b for _, b in p])


def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * .25


def dens(pts, step=.12, closed=True):
    """polyline with extra points so that a curved map keeps its edges true"""
    p = np.asarray(pts, float)
    q = np.vstack([p, p[:1]]) if closed else p
    out = []
    for a, b in zip(q[:-1], q[1:]):
        n = max(1, int(math.ceil(np.linalg.norm(b - a) / step)))
        out += [a + (b - a) * k / n for k in range(n)]
    if not closed:
        out.append(q[-1])
    return np.array(out)


class FieldLoft(Surf):
    """Half of a symmetric body cut from a distance field F(x,y,z) (negative inside).
    v = y, u runs round the section from the top centre line (0) over the right side to the
    belly centre line (s.U[-1]). Named corners sit at fixed u, so panel lines stay on them."""
    sg = 1.0

    def __init__(s, F, y0, y1, feats, U, near, dy=.05, h=.01, ztop=2.2):
        s.F, s.U = F, np.asarray(U, float)
        n = int(round((y1 - y0) / dy)) + 1
        s.ys = ys = np.linspace(y0, y1, n)
        # first hit from above on the centre line
        zz = np.linspace(ztop, -1.6, 1200)
        f = np.stack([F(np.zeros(n), ys, np.full(n, z)) for z in zz])
        k = np.argmax(f < 0, 0)
        z = zz[k]
        p = np.stack([np.zeros(n), z], 1)
        p = s._new(p, ys, 5)
        p[:, 0] = 0
        path = [p]
        for it in range(3000):
            g = s._g2(p, ys)
            m = p + np.stack([g[:, 1], -g[:, 0]], 1) * h * .5
            g = s._g2(m, ys)
            p = s._new(p + np.stack([g[:, 1], -g[:, 0]], 1) * h, ys, 1)
            path.append(p)
            if it > 30 and (np.stack(path[30:])[:, :, 0] < 0).any(0).all():
                break
        W = np.stack(path, 1)                                      # station, step, (x,z)
        du = .01
        s.ug = np.linspace(0, s.U[-1], int(round(s.U[-1] / du)) + 1)
        S_f = np.zeros((n, len(U)))
        pf = np.zeros((n, len(feats), 2))
        polys = []
        for i in range(n):
            w = W[i]
            e = 10 + int(np.argmax(w[10:, 0] < 0))
            a, b = w[e - 1], w[e]
            w = np.vstack([w[:e], a + (b - a) * (a[0] / (a[0] - b[0]))])
            al = np.r_[0, np.cumsum(np.linalg.norm(np.diff(w, axis=0), axis=1))]
            polys.append((w, al))
            S_f[i, -1] = al[-1]
            last = 0
            for j, ft in enumerate(feats):
                q = ft(w, last, ys[i])
                last = q
                pf[i, j] = w[q]
        ker = np.exp(-.5 * (np.arange(-6, 7) / 2.2) ** 2)
        ker /= ker.sum()
        # corners are smoothed as points in space, then put back on the section
        for j in range(len(feats)):
            c = np.stack([np.convolve(np.pad(pf[:, j, m], 6, mode='reflect', reflect_type='odd'), ker, 'valid') for m in (0, 1)], 1)
            for i, (w, al) in enumerate(polys):
                a, b = w[:-1], w[1:]
                d = b - a
                L2 = np.maximum((d * d).sum(1), 1e-14)
                t = np.clip(((c[i] - a) * d).sum(1) / L2, 0, 1)
                e = np.linalg.norm(a + d * t[:, None] - c[i], axis=1)
                e[al[:-1] < S_f[i, j] + (.05 if j else 0)] = 9          # corners stay in order
                q = int(np.argmin(e))
                S_f[i, j + 1] = al[q] + t[q] * math.sqrt(L2[q])
        s.Sf = S_f
        s.X, s.Z = np.zeros((n, len(s.ug))), np.zeros((n, len(s.ug)))
        for i, (w, al) in enumerate(polys):
            ku, ks = [], []
            for j in range(len(U) - 1):
                a, b, ua, ub = S_f[i, j], S_f[i, j + 1], U[j], U[j + 1]
                na, nb = near[j]
                r = min(1.0, .8 * (b - a) / max(na + nb, 1e-6))
                na, nb = na * r, nb * r
                ku += [ua, ua + na, ub - nb]
                ks += [a, a + na, b - nb]
            ku.append(U[-1])
            ks.append(S_f[i, -1])
            ku, ks = np.array(ku), np.array(ks)
            keep = np.r_[True, np.diff(ku) > 1e-6]
            t = np.interp(s.ug, ku[keep], ks[keep])
            s.X[i], s.Z[i] = np.interp(t, al, w[:, 0]), np.interp(t, al, w[:, 1])

    def _g2(s, p, y, e=4e-4):
        F = s.F
        x, z = p[:, 0], p[:, 1]
        gx = F(x + e, y, z) - F(x - e, y, z)
        gz = F(x, y, z + e) - F(x, y, z - e)
        return nrm(np.stack([gx, gz], 1))

    def _new(s, p, y, n=2, e=4e-4):
        F = s.F
        for _ in range(n):
            x, z = p[:, 0], p[:, 1]
            f = F(x, y, z)
            gx = (F(x + e, y, z) - F(x - e, y, z)) / (2 * e)
            gz = (F(x, y, z + e) - F(x, y, z - e)) / (2 * e)
            k = np.clip(f / np.maximum(gx * gx + gz * gz, .05), -.03, .03)
            p = p - np.stack([gx, gz], 1) * k[:, None]
        return p

    def _tab(s, T, u, v):
        ys, ug = s.ys, s.ug
        a = np.clip((v - ys[0]) / (ys[1] - ys[0]), 0, len(ys) - 1 - 1e-9)
        b = np.clip(u / ug[1], 0, len(ug) - 1 - 1e-9)
        i, j = a.astype(int), b.astype(int)
        a, b = a - i, b - j
        return (T[i, j] * (1 - a) * (1 - b) + T[i + 1, j] * a * (1 - b) + T[i, j + 1] * (1 - a) * b + T[i + 1, j + 1] * a * b)

    def P(s, u, v):
        u, v = np.broadcast_arrays(np.asarray(u, float), np.asarray(v, float))
        sh = u.shape
        u, v = u.ravel(), np.clip(v.ravel(), s.ys[0], s.ys[-1])
        E = s.U[-1]
        sgn = np.where((u < 0) | (u > E), -1.0, 1.0)
        q = np.abs(u)
        q = np.where(q > E, 2 * E - q, q)
        p = np.stack([s._tab(s.X, q, v), s._tab(s.Z, q, v)], 1)
        c = p[:, 0] < 1e-6
        p = s._new(p, v, 2)
        p[c, 0] = 0
        return np.stack([p[:, 0] * sgn, v, p[:, 1]], 1).reshape(sh + (3,))

    def N(s, p, e=5e-4):
        x, y, z = p[:, 0], p[:, 1], p[:, 2]
        F = lambda a, b, c: s.F(np.abs(a), b, c)
        return nrm(np.stack([F(x + e, y, z) - F(x - e, y, z), F(x, y + e, z) - F(x, y - e, z), F(x, y, z + e) - F(x, y, z - e)], 1))

    def PN(s, uv, lift=0.0):
        p = s.P(uv[:, 0], uv[:, 1])
        n = s.N(p)
        return p + n * lift, n

    # inverse maps: outline points given in plan or side view -> (u, y)
    def _inv(s, T, val, y, j0, j1, down=False):
        val, y = np.broadcast_arrays(np.asarray(val, float), np.asarray(y, float))
        out = np.empty(len(val))
        ys = s.ys
        for k in range(len(val)):
            a = min(max((y[k] - ys[0]) / (ys[1] - ys[0]), 0), len(ys) - 1 - 1e-9)
            i = int(a)
            r = T[i, j0:j1 + 1] * (1 - a + i) + T[i + 1, j0:j1 + 1] * (a - i)
            r = np.maximum.accumulate(-r if down else r)
            r = r + np.arange(len(r)) * 1e-9
            out[k] = np.interp(-val[k] if down else val[k], r, s.ug[j0:j1 + 1])
        return out

    def top(s, pts):
        """(x,y) seen from above -> (u,y); negative x allowed"""
        p = np.asarray(pts, float)
        j = int(round(s.U[1] / s.ug[1]))
        u = s._inv(s.X, np.abs(p[:, 0]), p[:, 1], 0, j)
        return np.stack([np.where(p[:, 0] < 0, -u, u), p[:, 1]], 1)

    def side(s, pts, k=1):
        """(y,z) seen from the right -> (u,y) on corner segment k"""
        p = np.asarray(pts, float)
        j0, j1 = int(round(s.U[k] / s.ug[1])), int(round(s.U[k + 1] / s.ug[1]))
        return np.stack([s._inv(s.Z, p[:, 1], p[:, 0], j0, j1, True), p[:, 0]], 1)

    def belly(s, pts, k=None):
        """(x,y) seen from below -> (u,y) on the last segment"""
        p = np.asarray(pts, float)
        j0 = int(round(s.U[-2 if k is None else k] / s.ug[1]))
        u = s._inv(s.X, np.abs(p[:, 0]), p[:, 1], j0, len(s.ug) - 1, True)
        return np.stack([np.where(p[:, 0] < 0, 2 * s.U[-1] - u, u), p[:, 1]], 1)


class Foil(Surf):
    """wing, fin or tailplane. u = distance along the span, v = signed root of the chord
    fraction (v>0 upper side, v<0 lower side, 0 = leading edge, +-1 = trailing edge)."""
    eu = 5e-4

    def __init__(s, le, te, tc, frame, s0, s1, tip=.12, camber=0.0, tefat=.006, fat=1.0, drop=None):
        s.le, s.te, s.tc, s.frame, s.s0, s.s1, s.tip, s.camber, s.tefat, s.fat = le, te, tc, frame, s0, s1, tip, camber, tefat, fat
        s.drop = drop or (lambda u: 0 * u)
        a = s.P(np.array([.5 * (s0 + s1)] * 3), np.array([.6, .61, -.6]))
        b = s.P(np.array([.5 * (s0 + s1) + .01]), np.array([.6]))[0]
        n = np.cross(b - a[0], a[1] - a[0])
        s.sg = 1.0 if n @ (a[0] - a[2]) > 0 else -1.0

    def P(s, u, v):
        u, v = np.broadcast_arrays(np.asarray(u, float), np.asarray(v, float))
        c = np.clip(v * v, 0, 1)
        sd = np.sign(v)
        L, E = s.le(u), s.te(u)
        ch = L - E
        r = np.sqrt(c)
        half = 5 * (.2969 * r - .126 * c - .3516 * c ** 2 + .2843 * c ** 3 - .1036 * c ** 4)
        w = np.clip((u - (s.s1 - s.tip)) / s.tip, 0, 1)
        shut = np.maximum(np.sqrt(np.maximum(1 - w * w, 0)), .18)
        t = (half * s.tc(u) * ch + s.tefat * c) * shut * s.fat
        n = s.camber * ch * 4 * c * (1 - c) * (1 - .35 * c) + sd * t + s.drop(u)
        return s.frame(u, L - c * ch, n)

    def grid(s, us, vs):
        A, B = np.meshgrid(us, vs, indexing='ij')
        uv = np.stack([A.ravel(), B.ravel()], 1)
        P, N = s.PN(uv)
        w = len(vs)
        T = []
        for i in range(len(us) - 1):
            for j in range(w - 1):
                a, b, c, d = i * w + j, (i + 1) * w + j, (i + 1) * w + j + 1, i * w + j + 1
                T += [(a, b, c), (a, c, d)] if s.sg > 0 else [(a, c, b), (a, d, c)]
        return Part(P, T, N)


def sheet_uv(S, us, vs, lift=0.0, ok=None):
    """regular grid of any surface; ok(P,N) masks vertices"""
    A, B = np.meshgrid(us, vs, indexing='ij')
    uv = np.stack([A.ravel(), B.ravel()], 1)
    P, N = S.PN(uv, lift)
    m = np.ones(len(P), bool) if ok is None else ok(P, N, uv)
    w = len(vs)
    T = []
    for i in range(len(us) - 1):
        for j in range(w - 1):
            a, b, c, d = i * w + j, (i + 1) * w + j, (i + 1) * w + j + 1, i * w + j + 1
            if m[a] and m[b] and m[c] and m[d]:
                T += [(a, b, c), (a, c, d)] if S.sg > 0 else [(a, c, b), (a, d, c)]
    return Part(P, T, N) if T else None


def under_sheet(M, S, F, us, vs, depth, mat, clear=.012, mirror=True, b=.4, skip=None):
    """dark sheet under the shut lines. Where a square would come through the skin in a tight corner its
    points go deeper until it fits, so the sheet has no holes"""
    A, B = np.meshgrid(us, vs, indexing='ij')
    P0, N = S.PN(np.stack([A.ravel(), B.ravel()], 1))
    w = len(vs)
    G = lambda p: F(np.abs(p[:, 0]), p[:, 1], p[:, 2])
    i, j = [x.ravel() for x in np.meshgrid(np.arange(len(us) - 1), np.arange(w - 1), indexing='ij')]
    q = np.stack([i * w + j, (i + 1) * w + j, (i + 1) * w + j + 1, i * w + j + 1], 1)
    dp = np.full(len(P0), float(depth))
    for it in range(9):
        P = P0 - N * dp[:, None]
        m = np.ones(len(q), bool)
        for a, c in ((0, 1), (1, 2), (2, 3), (3, 0), (0, 2)):
            for t in (0, .25, .5, .75):
                m &= G(P[q[:, a]] * (1 - t) + P[q[:, c]] * t) < -clear
        bad = np.unique(q[~m])
        if len(bad) == 0 or it == 8:
            break
        # only go deeper where there is still room
        deeper = P0[bad] - N[bad] * (dp[bad, None] * 1.35)
        ok = G(deeper) < G(P[bad]) - .002
        dp[bad[ok]] *= 1.35
    if skip is not None:
        m &= ~skip(P)[q].any(1)
    q = q[m]
    T = np.vstack([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    if S.sg < 0:
        T = T[:, ::-1]
    M.add(Part(P, T, N), mat, mirror, b)


def pskin(M, S, outer, holes=(), ul=(), vl=(), mat=MAIN, gap=.009, r=.007, fl=.030, hold=.045, lift=0.0, mirror=True,
          b=None, regions=(), clear=.055, tol=.0012, steps=1, keep=None, hold_h=True, rim=None):
    """skin panel in uv: shrunk by the shut line, rolled edge, one holding loop. keep(uv0, uv1) may put edge points back.
    regions = [(uv outline, material, own random or None)]"""
    b = M.rng.random() if b is None else b
    b2 = M.rng.random() if mirror else b
    o = refine(np.asarray(outer, float), ul, vl)
    o = thin(S, o, True, tol, 14)
    if area2(o) < 0:
        o = o[::-1]
    k = np.linalg.norm(o - np.roll(o, 1, 0), axis=1) > 1e-6
    o0 = o[k]
    o = offset_s(S, o0, -(gap + r)) if gap + r > 0 else o0
    fixed = np.zeros(len(o), bool)
    if keep is not None:
        o1, o = o, keep(o0, o)
        fixed = np.abs(o1 - o).max(1) > 1e-7
    hs = []
    for h in holes:
        h = thin(S, refine(np.asarray(h, float), ul, vl), True, tol, 14)
        h = h[::-1] if area2(h) < 0 else h
        hs.append(offset_s(S, h, r))
    ex = []
    if hold > 0:
        ex.append((offset_s(S, o, -hold), True))
        if hold_h:
            ex += [(offset_s(S, h, hold * .7), True) for h in hs]
    P2 = grid_pts(o, hs, ul, vl, clear)
    rg = [(refine(np.asarray(g[0], float), ul, vl), True) for g in regions]
    for e, c in ex + rg:
        if len(P2):
            P2 = P2[segdist(e, P2, c) > clear * .55]
    V2, F = cdt(o, hs, P2, ex + rg)
    if len(F) == 0:
        return o
    V, N = S.PN(V2, lift)
    F2 = F if S.sg > 0 else F[:, ::-1]
    c = V2[F].mean(1)
    lab = np.zeros(len(F), int)
    for i, g in enumerate(regions):
        lab[inside(np.asarray(g[0], float), c)] = i + 1
    for i in range(len(regions) + 1):
        sel = F2[lab == i]
        if len(sel) == 0:
            continue
        used, inv = np.unique(sel, return_inverse=True)
        p = Part(V[used], inv.reshape(-1, 3), N[used])
        mt = mat if i == 0 else regions[i - 1][1]
        rb = None if i == 0 or len(regions[i - 1]) < 3 else regions[i - 1][2]
        M.add(p, mt, b=b if rb is None else rb)
        if mirror:
            M.add(p.mirx(), mt, b=b2 if rb is None else rb)
    if r > 0:
        for lp, hole in [(o, False)] + [(h, True) for h in hs]:
            p = rolled(S, lp, lift, r, fl, hole, steps=steps)
            if not hole and fixed.any():                # edges that were put back meet something else: no rolled edge there
                n = len(lp)
                p.T = p.T[~fixed[p.T % n].all(1)]
                if len(p.T) == 0:
                    continue
            if regions and not hole:
                # the rolled edge takes the paint of the region it runs through
                n = len(lp)
                mid = (lp + np.roll(lp, -1, 0)) / 2
                lb = np.zeros(n, int)
                for i, g in enumerate(regions):
                    lb[inside(np.asarray(g[0], float), mid * .999 + c.mean(0) * .001)] = i + 1
                near = p.T[:, 0] % n
                j2 = p.T % n
                seg = np.where((j2.max(1) - j2.min(1)) > 1, n - 1, j2.min(1))
                for i in range(len(regions) + 1):
                    sel = p.T[lb[seg] == i]
                    if len(sel):
                        used, inv = np.unique(sel, return_inverse=True)
                        q = Part(p.V[used], inv.reshape(-1, 3), p.N[used])
                        mt = (rim or mat) if i == 0 else regions[i - 1][1]
                        M.add(q, mt, b=b)
                        if mirror:
                            M.add(q.mirx(), mt, b=b2)
            else:
                M.add(p, rim or mat, b=b)
                if mirror:
                    M.add(p.mirx(), rim or mat, b=b2)
    return o


# ------------------------------------------------------------------ bake and export
def bake_ao(V, N, bvh, n=56, far=1.9, near=.30, floor=.05, seed=5):
    """soft large-scale shade with an extra small-scale term for roots and gaps"""
    D = _dirs(n)
    rng = np.random.default_rng(seed)
    key = np.round(np.hstack([V * 1000, N * 10])).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    a, b = np.ones(len(first)), np.ones(len(first))
    cast = bvh.ray_cast
    X = np.where(np.abs(N[:, :1]) < .8, [[1.0, 0, 0]], [[0, 1.0, 0]])
    X = nrm(np.cross(X, N))
    Y = np.cross(N, X)
    for q, i in enumerate(first):
        t = rng.random() * 6.283
        c, s = math.cos(t), math.sin(t)
        dirs = D @ np.stack([X[i] * c + Y[i] * s, Y[i] * c - X[i] * s, N[i]], 0)
        pv = Vector(V[i] + N[i] * .004)
        fa = na = 0.0
        for d in dirs.tolist():
            h = cast(pv, d, far)[3]
            if h is not None:
                fa += 1 - (h / far) ** .9
                if h < near:
                    na += 1 - h / near
        a[q], b[q] = 1 - fa / n, 1 - na / n
    ao = np.clip(a, 0, 1) ** 1.15 * (.45 + .55 * np.clip(b, 0, 1))
    return (floor + (1 - floor) * ao)[inv]


def edge_wear(V, N, T, B, ao, win=.022):
    """how far the surface turns away (convex) within win metres of every vertex, times exposure"""
    n = len(V)
    c = V[T].mean(1)
    g, cnt = np.zeros((n, 3)), np.zeros(n)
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
            m = np.array([x[1] for x in kd.find_range(vi[q], win)])
            if len(m) < 2:
                continue
            dp = vi[m] - vi[q]
            d = np.linalg.norm(dp, axis=1)
            cs = ni[m] @ ni[q]
            conv = np.where(d > 2e-5, ((ni[m] - ni[q]) * dp).sum(1) / np.maximum(d, 1e-9) > .08,
                            gi[m] @ ni[q] < -.08 * np.linalg.norm(gi[m], axis=1))
            if conv.any():
                out[ids[q]] = math.degrees(math.acos(max(-1, min(1, cs[conv].min()))))
    return sstep(28, 82, out) * sstep(.12, .5, ao)


def export(name, parts, extra):
    """parts: [(name, V, N, T, id, B, ao, wear)] in model space, already relative to their origin"""
    d = os.environ.get('PLAYER_OUT') or os.path.join(ROOT, 'assets', 'models')      # test builds go elsewhere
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
    tmp = os.path.join(d, name + '.json.tmp')
    open(tmp, 'w').write(json.dumps({'parts': js, **extra}, separators=(',', ':')))
    os.replace(tmp, os.path.join(d, name + '.json'))


PREVIEW = {MAIN: (.50, .51, .52), SECOND: (.018, .018, .02), ACCENT: (.42, .012, .025), METAL: (.17, .155, .15), HOLLOW: (.02, .02, .022),
           GLASS: (.03, .035, .04), MATT: (.045, .046, .05), DISC: (.5, .4, 1), LRED: (.8, .02, .01), LGREEN: (.02, .6, .1),
           LWHITE: (.9, .9, .9), SEAL: (.03, .03, .032)}
NAMES = ['main', 'second', 'accent', 'metal', 'hollow', 'glass', 'matt', 'disc', 'red', 'green', 'white', 'seal']


def to_blend(name, parts, origins):
    """editable .blend with one object per part and its colour channels"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mats = []
    for i, nm in enumerate(NAMES):
        m = bpy.data.materials.new(nm)
        m.diffuse_color = (*PREVIEW[i], 1)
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
        ob = bpy.data.objects.new(nm, me)
        ob.location = origins.get(nm, (0, 0, 0))
        bpy.context.scene.collection.objects.link(ob)
        if nm == 'lod':
            ob.hide_set(True)
            ob.hide_render = True
    p = os.path.join(HERE, 'out', name + '.blend')
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=p, compress=True)
