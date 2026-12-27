"""Modelling kit for the player and coupe (own copy of saltgrass props_lib, extended).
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


class RR(Surf):
    """Rounded-rectangle loft. For every v: half width W, front Yf, rear Yr, corner
    radii Rf/Rr, bows bf/br (how far the ends sag back at x=W). u = signed arc
    length from the front centre at reference v0, +u towards +x."""
    sg = -1.0

    def __init__(s, W, Yf, Yr, Rf, Rr, Z, v0, bf=0.0, br=0.0, post=None):
        c = lambda a: a if callable(a) else (lambda v, a=a: np.full(np.shape(v), float(a)))
        s.W, s.Yf, s.Yr, s.Rf, s.Rr, s.Z = c(W), c(Yf), c(Yr), c(Rf), c(Rr), c(Z)
        s.bf, s.br = c(bf), c(br)
        s.post = post
        W, F, R, a, b = [float(f(np.float64(v0))) for f in (s.W, s.Yf, s.Yr, s.Rf, s.Rr)]
        seg = [W - a, a * PI / 2, F - a - (R + b), b * PI / 2, W - b]
        s.K = np.concatenate([[0], np.cumsum(seg)])
        s.L = s.K[-1]

    def P(s, u, v):
        u, v = np.broadcast_arrays(np.asarray(u, float), np.asarray(v, float))
        u = (u + s.L) % (2 * s.L) - s.L
        sg = np.where(u < 0, -1.0, 1.0)
        q = np.abs(u)
        W, F, R, a, b = s.W(v), s.Yf(v), s.Yr(v), s.Rf(v), s.Rr(v)
        bf, br = s.bf(v), s.br(v)
        K = s.K
        i = np.clip(np.searchsorted(K, q, side='right') - 1, 0, 4)
        k = (q - K[i]) / (K[i + 1] - K[i])
        th = k * PI / 2
        x = np.select([i == 0, i == 1, i == 2, i == 3],
                      [k * (W - a), W - a + a * np.sin(th), W, W - b + b * np.cos(th)], (1 - k) * (W - b))
        y0, y1 = F - a - bf, R + b + br
        y = np.select([i == 0, i == 1, i == 2, i == 3],
                      [F - bf * (x / W) ** 2, F - a + a * np.cos(th) - bf * (x / W) ** 2,
                       y0 + (y1 - y0) * k, R + b - b * np.sin(th) + br * (x / W) ** 2],
                      R + br * (x / W) ** 2)
        P = np.stack([x * sg, y, s.Z(v)], -1)
        return s.post(P) if s.post else P

    # inverse maps used to draw outlines in side / front / rear view
    def side(s, y, v):
        W, F, R, a, b = [float(f(np.float64(v))) for f in (s.W, s.Yf, s.Yr, s.Rf, s.Rr)]
        bf, br = float(s.bf(np.float64(v))), float(s.br(np.float64(v)))
        y0, y1 = F - a - bf, R + b + br
        K = s.K
        if y > y0:
            lo, hi = 0.0, 1.0
            for _ in range(30):
                m = (lo + hi) / 2
                th = m * PI / 2
                yy = F - a + a * math.cos(th) - bf * ((W - a + a * math.sin(th)) / W) ** 2
                lo, hi = (m, hi) if yy > y else (lo, m)
            return K[1] + lo * (K[2] - K[1])
        if y < y1:
            lo, hi = 0.0, 1.0
            for _ in range(30):
                m = (lo + hi) / 2
                th = m * PI / 2
                yy = R + b - b * math.sin(th) + br * ((W - b + b * math.cos(th)) / W) ** 2
                lo, hi = (m, hi) if yy > y else (lo, m)
            return K[3] + lo * (K[4] - K[3])
        return K[2] + (y - y0) / (y1 - y0) * (K[3] - K[2])

    def front(s, x, v):
        W, a = float(s.W(np.float64(v))), float(s.Rf(np.float64(v)))
        g, x = (-1 if x < 0 else 1), abs(x)
        if x <= W - a:
            return g * x / (W - a) * s.K[1]
        t = math.asin(min(1, (x - W + a) / a)) / (PI / 2)
        return g * (s.K[1] + t * (s.K[2] - s.K[1]))

    def rear(s, x, v):
        """x>=0 -> +u side below L, x<0 -> wraps past L"""
        W, b = float(s.W(np.float64(v))), float(s.Rr(np.float64(v)))
        g, x = (-1 if x < 0 else 1), abs(x)
        if x <= W - b:
            q = s.L - x / (W - b) * (s.K[5] - s.K[4])
        else:
            t = math.acos(min(1, (x - W + b) / b)) / (PI / 2)
            q = s.K[3] + t * (s.K[4] - s.K[3])
        return q if g > 0 else 2 * s.L - q

    def S(s, pts):
        return np.array([(s.side(p[0], p[1]), p[1]) for p in pts])

    def F(s, pts):
        return np.array([(s.front(p[0], p[1]), p[1]) for p in pts])

    def B(s, pts):
        return np.array([(s.rear(p[0], p[1]), p[1]) for p in pts])

    def corner_lines(s, n=5, front=True, rear=True):
        r = []
        if front:
            c = np.linspace(s.K[1], s.K[2], n + 1)
            r += list(c) + list(-c)
        if rear:
            c = np.linspace(s.K[3], s.K[4], n + 1)
            r += list(c) + list(2 * s.L - c)
        return r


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


def panel(M, surf, outer, holes=(), ul=(), vl=(), mat='paint', r=0.003, fl=0.012, lift=0.0,
          mirror=False, regions=(), clear=0.012, back=False, hole_rings=True, outer_ring=True,
          uvf=None, b=None, extra=(), hole_fl=None, slim=True, one=False):
    """curved sheet with rolled edges. outer/holes are uv outlines."""
    outer = refine(np.asarray(outer, float), ul, vl)
    holes = [refine(np.asarray(h, float), ul, vl) for h in holes]
    if slim:
        outer = thin(surf, outer, True)
        holes = [thin(surf, h, True) for h in holes]
    P2 = grid_pts(outer, holes, ul, vl, clear)
    ex = [(thin(surf, refine(np.asarray(g[0], float), ul, vl), True) if slim else refine(np.asarray(g[0], float), ul, vl), True) for g in regions] + list(extra)
    if ex and len(P2):
        for e, c in ex:
            P2 = P2[segdist(e, P2, c) > clear * 0.7] if len(P2) else P2
    V2, F = cdt(outer, holes, P2, ex)
    V, N = surf.PN(V2, lift)
    F2 = F if surf.sg > 0 and not getattr(surf, 'down', False) else F[:, ::-1]
    if back:
        F2 = F2[:, ::-1]
        N = -N
    uv = V2 if uvf is None else uvf(V2, V)
    c = V2[F].mean(1)
    lab = np.zeros(len(F), int)
    for i, g in enumerate(regions):
        lab[inside(np.asarray(g[0], float), c)] = i + 1
    for i in range(len(regions) + 1):
        sel = F2[lab == i]
        if len(sel) == 0:
            continue
        used, inv = np.unique(sel, return_inverse=True)
        M.add(Part(V[used], inv.reshape(-1, 3), N[used], uv[used]), mat if i == 0 else regions[i - 1][1],
              mirror, b=b)
    if r > 0 and not back:
        if outer_ring:
            M.add(rolled(surf, outer, lift, r, fl, one=one), mat, mirror, b=b)
        if hole_rings:
            for h in holes:
                M.add(rolled(surf, h, lift, r, fl if hole_fl is None else hole_fl, True, one=one), mat, mirror, b=b)
    return outer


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


def plate(outline, thick, bev=0.0, holes=(), smooth=32, back=True):
    """flat outline in XY extruded from z=0 to z=thick, top edge bevelled"""
    o = np.asarray(outline, float)
    if area2(o) < 0:
        o = o[::-1]
    flat = Fn(lambda u, v: np.stack([u, v, np.full(np.shape(u), thick)], -1))
    M = Mesh()
    panel(M, flat, o, holes, mat='x', r=bev if bev > 0 else 0.0, fl=thick - bev if bev > 0 else 0)
    parts = [p for p, _, _ in M.parts]
    if bev <= 0:
        for lp, hole in [(o, False)] + [(np.asarray(h, float), True) for h in holes]:
            P = np.hstack([lp, np.full((len(lp), 1), thick)])
            Q0 = P * [1, 1, 0]
            n = len(P)
            T = []
            sgn = (area2(lp) > 0) != hole
            for i in range(n):
                j = (i + 1) % n
                t = [(i, n + i, n + j), (i, n + j, j)]
                T += t if sgn else [x[::-1] for x in t]
            parts.append(Part(np.vstack([P, Q0]), T, None, None, smooth))
    if back:
        p = parts[0].copy()
        p.V[:, 2] = 0
        parts.append(p.flip())
    return parts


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
PAINT, RUST, CHROME, DARK, RUBBER, GLASS, RED, LAMP, CLOTH, STEEL, BLACK, PAINT2 = range(12)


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


class Loft(Surf):
    """Car skin. Cross-section at y = polygon of vertices (x,z) with rounded corners
    (parabolic blends, setback in metres), u = running length of the reference section,
    negative on the left. Ends roll in by rho and follow the end shapes Ty / Fy."""
    sg = 1.0

    def __init__(s, verts, setb, yref, y0, y1, rho0=0.02, rho1=0.03, Ty=None, Fy=None, blend=0.55, post=None):
        s.v, s.sb = verts, setb
        s.y0, s.y1, s.r0, s.r1 = y0, y1, rho0, rho1
        s.Ty, s.Fy, s.bl = Ty, Fy, blend
        s.post = post
        q = np.array([[float(f(yref)) for f in p] for p in verts])
        L = np.linalg.norm(np.diff(q, axis=0), axis=1)
        s.U = np.concatenate([[q[0, 0]], q[0, 0] + np.cumsum(L)])   # u of every vertex
        s.K = np.concatenate([[0.0], s.U])

    def sec(s, q, v):
        """q>=0"""
        n = len(s.v)
        X = [np.zeros_like(v)] + [np.broadcast_to(a(v), v.shape) for a, _ in s.v]
        Z = [np.broadcast_to(s.v[0][1](v), v.shape)] + [np.broadcast_to(b(v), v.shape) for _, b in s.v]
        X, Z = np.stack(X), np.stack(Z)
        B = np.stack([np.zeros_like(v)] + [np.broadcast_to(f(v), v.shape) for f in s.sb] + [np.zeros_like(v)])
        i = np.clip(np.searchsorted(s.K, q, side='right') - 1, 0, n - 1)
        t = (q - s.K[i]) / (s.K[i + 1] - s.K[i])
        c = np.arange(len(v))
        ax, az, bx, bz = X[i, c], Z[i, c], X[i + 1, c], Z[i + 1, c]
        L = np.hypot(bx - ax, bz - az)
        lim = np.where(i == 0, 0.98, 0.49)
        fa = np.where(i == 0, 0.0, np.minimum(B[i, c] / L, 0.49))
        fb = np.where(i + 1 == n, 0.0, np.minimum(B[i + 1, c] / L, lim))
        px, pz = ax + (bx - ax) * t, az + (bz - az) * t
        # corner blends
        for side in (0, 1):
            m = (t < fa) if side == 0 else (t > 1 - fb)
            if not m.any():
                continue
            j = i[m] + side                       # vertex index in padded arrays
            cc = c[m]
            vx, vz = X[j, cc], Z[j, cc]
            px0, pz0, px1, pz1 = X[j - 1, cc], Z[j - 1, cc], X[j + 1, cc], Z[j + 1, cc]
            l0, l1 = np.hypot(vx - px0, vz - pz0), np.hypot(px1 - vx, pz1 - vz)
            f0 = np.minimum(B[j, cc] / l0, np.where(j == 1, 0.98, 0.49))
            f1 = np.minimum(B[j, cc] / l1, 0.49)
            Ax, Az = vx + (px0 - vx) * f0, vz + (pz0 - vz) * f0
            Bx, Bz = vx + (px1 - vx) * f1, vz + (pz1 - vz) * f1
            h = 0.5 + 0.5 * t[m] / fa[m] if side == 0 else 0.5 - 0.5 * (1 - t[m]) / fb[m]
            px[m] = Ax * (1 - h) ** 2 + 2 * vx * h * (1 - h) + Bx * h * h
            pz[m] = Az * (1 - h) ** 2 + 2 * vz * h * (1 - h) + Bz * h * h
        return px, pz

    def P(s, u, v):
        u, v = np.broadcast_arrays(np.asarray(u, float), np.asarray(v, float))
        sh = u.shape
        u, v = u.ravel(), v.ravel()
        sg = np.where(u < 0, -1.0, 1.0)
        q = np.minimum(np.abs(u), s.K[-1] - 1e-6)
        vc = np.clip(v, s.y0, s.y1)
        x, z = s.sec(q, vc)
        d = np.zeros_like(v)
        for r, dist in ((s.r0, vc - s.y0), (s.r1, s.y1 - vc)):
            if r > 0:
                m = dist < r
                d[m] = r - np.sqrt(np.maximum(r * r - (r - dist[m]) ** 2, 0))
        m = d > 0
        if m.any():
            e = 2e-4
            xa, za = s.sec(np.minimum(q[m] + e, s.K[-1] - 1e-6), vc[m])
            xb, zb = s.sec(np.abs(q[m] - e), vc[m])
            xb = np.where(q[m] < e, -xb, xb)
            tx, tz = xa - xb, za - zb
            l = np.hypot(tx, tz) + 1e-12
            x[m] += tz / l * d[m]          # section normal is (-tz, tx) : move against it
            z[m] -= tx / l * d[m]
        y = v.copy()
        if s.Ty:
            y = y + (1 - sstep(s.y0, s.y0 + s.bl, vc)) * (s.Ty(x, z) - s.y0)
        if s.Fy:
            y = y + sstep(s.y1 - s.bl, s.y1, vc) * (s.Fy(x, z) - s.y1)
        P = np.stack([x * sg, y, z], -1)
        if s.post:
            P = s.post(P, sg)
        return P.reshape(sh + (3,))

    # ---- inverse maps
    def side(s, y, z, a=None, b=None):
        """u,v of the skin at side-view position (y,z), searching between u=a and b"""
        y, z = np.atleast_1d(np.asarray(y, float)), np.atleast_1d(np.asarray(z, float))
        v = y.copy()
        a0 = s.U[3] if a is None else a
        b0 = s.U[-2] if b is None else b
        for _ in range(3):
            lo, hi = np.full(len(y), a0), np.full(len(y), b0)
            for _ in range(32):
                m = (lo + hi) / 2
                up = s.P(m, v)[:, 2] > z
                lo, hi = np.where(up, m, lo), np.where(up, hi, m)
            u = (lo + hi) / 2
            v = v - (s.P(u, v)[:, 1] - y)
        return np.stack([u, v], 1)

    def top(s, x, y, b=None):
        """u,v of the skin at plan position (x,y)"""
        x, y = np.atleast_1d(np.asarray(x, float)), np.atleast_1d(np.asarray(y, float))
        x, y = np.broadcast_arrays(x, y)
        g, ax, v = np.where(x < 0, -1.0, 1.0), np.abs(x), y.astype(float).copy()
        b0 = s.U[3] if b is None else b
        for _ in range(3):
            lo, hi = np.zeros(len(x)), np.full(len(x), b0)
            for _ in range(32):
                m = (lo + hi) / 2
                up = s.P(m, v)[:, 0] < ax
                lo, hi = np.where(up, m, lo), np.where(up, hi, m)
            u = (lo + hi) / 2
            v = v - (s.P(u, v)[:, 1] - y)
        return np.stack([u * g, v], 1)

    def at(s, u, v, lift=0.0):
        p, n = s.PN(np.array([[u, v]], float), lift)
        return p[0], n[0]


def autolines(surf, a0, a1, others, axis, ang=9.0, step=0.10, fine=900, lo=0.35):
    """grid lines along one parameter: closer together where the surface bends"""
    t = np.linspace(a0, a1, fine)
    dens = np.zeros(fine - 1)
    for o in others:
        uv = np.stack([t, np.full(fine, o)], 1) if axis == 0 else np.stack([np.full(fine, o), t], 1)
        P, N = surf.PN(uv)
        L = np.linalg.norm(np.diff(P, axis=0), axis=1)
        A = np.degrees(np.arccos(np.clip((N[1:] * N[:-1]).sum(1), -1, 1)))
        dens = np.maximum(dens, A / ang + L / step)
    c = np.concatenate([[0], np.cumsum(dens)])
    n = max(1, int(round(c[-1])))
    return list(np.interp(np.linspace(0, c[-1], n + 1), c, t))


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


def hexbolt(r=0.011, h=0.008, washer=True):
    """hex head on a round washer, +Z out, seat at z=0"""
    out = [lathe([(0 if washer else -.002, r), (h * .72, r), (h, r * .72), (h, 0)], 6, 'Z', 25, conv=False)]
    if washer:
        out.append(lathe([(-0.002, r * 1.52), (.0024, r * 1.40), (.0026, r * .8)], 7, 'Z', 30))
    return out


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


def helix(p0, p1, R, wire, turns, seg=12, sides=6, flat=0.6):
    """coil spring between two points with closed ends"""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    A = align(p1 - p0)
    H = np.linalg.norm(p1 - p0)
    n = int(turns * seg)
    t = np.linspace(0, turns, n + 1)
    # ends lie flat: pitch eases in and out
    z = np.interp(t, [0, flat, turns - flat, turns], [wire, wire * 2.2, H - wire * 2.2, H - wire])
    a = 2 * PI * t
    P = np.stack([R * np.cos(a), R * np.sin(a), z], 1) @ A.T + p0
    return tube(P, wire, sides)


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


def arch_line(S, yc, zc, R, a0, a1, n=30):
    """wheel arch outline from the rear end over the top to the front end, degrees from +Y"""
    a = np.radians(np.linspace(a0, a1, n + 1))
    return S.side(yc + R * np.cos(a), zc + R * np.sin(a), S.U[2] + .02, S.U[6])


def arch_guides(S, path, ds=(.055, .125)):
    """lines parallel to an arch, measured on the surface: they hold the mesh even where baked shade changes fast"""
    return [offset_s(S, path, d)[2:-2] for d in ds]


def lod_skin(M, S, arches, regions, us, vs):
    """the whole skin as one light sheet with true wheel arches; regions = [(uv outline, material)]"""
    lo = S.U[6] + .01
    r = [(lo, S.y0)]
    for a in arches:
        r += [(lo, a[0][1])] + [tuple(p) for p in a] + [(lo, a[-1][1])]
    r += [(lo, S.y1)]
    o = np.array([(-p[0], p[1]) for p in r[::-1]] + r)
    o = o[::-1] if area2(o) < 0 else o
    skin(M, S, o, (), sorted(set([-u for u in us] + list(us))), vs, PAINT, gap=0, r=0, hold=0, raw=True, regions=regions, tol=.004, clear=.02, b=.5)


def wheel_well(M, S, yc, zc, R, xi, a0, a1, xmid=.90, n=18, mat=BLACK):
    """dark housing: barrel from the arch edge inwards plus the inner wall"""
    an = np.radians(np.linspace(a0, a1, n + 1))
    Y, Z = yc + R * np.cos(an), zc + R * np.sin(an)
    uo = S.side(Y, np.maximum(Z, .02 + zc - R * .2), S.U[2] + .02, S.U[6])
    xo = S.PN(uo, -.012)[0][:, 0]
    ring = lambda x, d: np.stack([np.full(n + 1, x), yc + (R - d) * np.cos(an), zc + (R - d) * np.sin(an)], 1)
    rows = [np.stack([xo, Y, Z], 1), ring(xmid, .030), ring(xi + .03, .045), ring(xi, .075)]
    V = np.vstack(rows)
    T = []
    w = n + 1
    for k in range(3):
        for i in range(n):
            T += [(k * w + i, k * w + i + 1, (k + 1) * w + i + 1), (k * w + i, (k + 1) * w + i + 1, (k + 1) * w + i)]
    p = Part(V, T, None, None, 60)
    if ((p.V - [0, yc, zc]) * p.N * [0, 1, 1]).sum() > 0:
        p.flip()
    M.add(p, mat, True)
    q = Part(np.vstack([rows[3], [(xi, yc, zc - .06)]]), [(i, i + 1, w) for i in range(n)], None, None, 60)
    if q.N[:, 0].mean() < 0:
        q.flip()
    M.add(q, mat, True)


def liner(M, S, wells, depth=.034, deep=None, skip=None, st=(-1.7, -.2, 1.4), ang=26, step=.25):
    """dark sheet under the skin so that shut lines never look through"""
    U7 = S.U[6]
    us = autolines(S, 0, U7 - .01, st, 0, ang, step)
    us = np.array([-a for a in us[:0:-1]] + us)
    vs = np.array(autolines(S, S.y0 + .05, S.y1 - .07, (.2, S.U[3]), 1, 18, .20))
    A, B_ = np.meshgrid(us, vs, indexing='ij')
    uv = np.stack([A.ravel(), B_.ravel()], 1)
    P, N = S.PN(uv)
    d = np.full(len(P), depth)
    if deep:
        d = d + deep(P, uv)
    Q_ = P - N * d[:, None]
    nw = len(vs)
    T = []
    for i in range(len(us) - 1):
        for j in range(nw - 1):
            q = (i * nw + j, (i + 1) * nw + j, (i + 1) * nw + j + 1, i * nw + j + 1)
            cc = Q_[list(q)].mean(0)
            if abs(cc[0]) > .60 and any(math.hypot(cc[1] - y, cc[2] - z) < R + .09 for y, z, R in wells):
                continue
            if skip and skip(cc):
                continue
            T += [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
    M.add(Part(Q_, T, None, None, 70), BLACK)


def seal_strip(M, S, hole, ul, vl, lift=-.012, w=.020, mirror=False, mat=BLACK):
    h = thin(S, refine(fillet(hole, 3), ul, vl), True)
    h = offset_s(S, h, -.004)
    M.add(sweep(S, h, [(-w * .6, lift), (-w * .35, .003), (w * .25, .0035), (w * .5, -.004)], True), mat, mirror)


def end_rim(S, y, n0=40, n1=90, extra=.02):
    """(x,z) of the skin's end edge, centre top first"""
    U3, U7 = S.U[2], S.U[6]
    uu = np.concatenate([np.linspace(0, U3, n0), np.linspace(U3, U7 + extra, n1)[1:]])
    return S.P(uu, np.full(len(uu), y))[:, [0, 2]]


# ------------------------------------------------------------------ tyres
def tyre(M, R, W, rim, N=22, depth=0.024, seed=3, seg=36, lite=False):
    """off-road tyre round the X axis, outer face +X. Tread blocks are separate solids."""
    h = W / 2
    b = M.rng.random()
    Rb = R - depth
    # carcass half profile (x, r) centre -> bead, outside of the casing under the blocks
    pr = np.array([(0, Rb), (h * .38, Rb - .003), (h * .68, Rb - .013), (h * .86, Rb - .033), (h * .955, Rb - .066),
                   (h * .985, Rb - .105), (h * .965, rim + (Rb - rim) * .42), (h * .90, rim + .030), (h * .86, rim + .012), (h * .80, rim - .004)])
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pr, axis=0), axis=1))])
    fx, fr = pchip(s, pr[:, 0]), pchip(s, pr[:, 1])

    def C(q, lift):
        g = np.where(q < 0, -1.0, 1.0)
        a = np.abs(q)
        e = 1e-3
        x, r = fx(a), fr(a)
        tx, tr = fx(a + e) - fx(np.maximum(a - e, 0)), fr(a + e) - fr(np.maximum(a - e, 0))
        l = np.hypot(tx, tr)
        nx, nr = -tr / l, tx / l
        lift = lift * (1 - .72 * sstep(s[3], s[4] + .03, a))        # lugs thin out down the sidewall
        return (x + nx * lift) * g, r + nr * lift
    ss = np.array([0, .45, .75, .90, 1.0]) * s[4]
    ss = np.concatenate([ss, s[5:]])
    x, r = C(ss, 0.0)
    prof = [(-a, c) for a, c in zip(x[::-1], r[::-1])][:-1] + list(zip(x, r))
    M.add(lathe(prof[::-1], seg, 'X', 50), RUBBER, b=b)
    # raised rib on each sidewall
    rr = rim + (Rb - rim) * .50
    for g in (1,) if lite else (1, -1):
        q = lathe([(0, rr - .012), (.005, rr - .008), (.005, rr + .008), (0, rr + .012)], seg, 'X', 30, conv=True)
        q.V[:, 0] += h * .974
        if g < 0:
            q = q.mirx()
        M.add(q, RUBBER, b=b)

    def block(poly, a0, dep, bev=0.0055, cuts=()):
        """poly in (profile length, arc length at R)"""
        poly = np.asarray(poly, float)
        if area2(poly) < 0:
            poly = poly[::-1]
        full = refine(poly, list(cuts), [], True, .004)
        top = offset(full, -bev)

        def ring(p, lift):
            xx, r = C(p[:, 0], lift)
            th = a0 + p[:, 1] / R
            return np.stack([xx, -r * np.sin(th), r * np.cos(th)], 1)
        n = len(full)
        lp = [ring(top, dep), ring(full, dep - bev), ring(offset(full, .003), -.002)]
        V = np.vstack(lp)
        T = []
        for k in range(2):
            for i in range(n):
                j = (i + 1) % n
                A, B, C_, D = k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i
                T += [(A, B, C_), (A, C_, D)]
        V2, F = cdt(top, [], np.zeros((0, 2)))
        idx = [int(np.argmin(np.linalg.norm(top - q, axis=1))) for q in V2]
        T += [tuple(idx[i] for i in f[::-1]) for f in F]
        M.add(Part(V, T, None, None, 30), RUBBER, b=b)
    pitch = 2 * PI / N
    L = pitch * R
    rg = np.random.default_rng(seed)
    g = .034 * R / .48                                            # groove between rows
    for k in range(N):
        a = k * pitch
        j = lambda q=.0025: rg.uniform(-q, q)
        # centre blocks: chunky, skewed, one corner cut; left and right run half a pitch apart
        c0, c1 = h * .055, h * .535
        for sd, off in ((1, 0.0), (-1, .5)):
            o = off * L
            sk = .007
            p = [(c0, o + g / 2 - sk), (c1, o + g / 2 + sk), (c1, o + L - g / 2 - .012 + sk), (c1 - .020, o + L - g / 2 + sk * .6), (c0, o + L - g / 2 - sk)]
            block([(sd * (q[0] + j()), q[1] + j()) for q in p], a, depth, .006)
        # shoulder lugs wrap on to the sidewall, long and short in turn
        for sd, off in ((1, .5), (-1, 0.0)):
            o = off * L
            s0 = h * .665
            long = (k % 2 == 0)
            s1 = s[4] + (.040 if long else .010)
            w = .5 * (L - g * (.95 if long else 1.15))
            m = o + L / 2
            p = [(s0, m - w), (s1 * .86, m - w * 1.04), (s1, m - w * .70), (s1, m + w * .70), (s1 * .86, m + w * 1.04), (s0, m + w)]
            block([(sd * (q[0]), q[1] + j(.0015)) for q in p], a, depth, .006, cuts=[] if lite else [sd * (s[3] * .85 + s[4] * .15)])


# ------------------------------------------------------------------ finish: AO, wear, export
def tri_cast_ao(V, N, bvh, n=64, maxd=0.8, floor=0.03, seed=3):
    D = _dirs(n)
    rng = np.random.default_rng(seed)
    ao = np.ones(len(V))
    cast = bvh.ray_cast
    key = np.round(np.hstack([V * 2000, N * 12])).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    res = np.ones(len(first))
    for q, i in enumerate(first):
        nn = N[i]
        a = np.array([1.0, 0, 0]) if abs(nn[0]) < 0.8 else np.array([0, 1.0, 0])
        x = np.cross(a, nn)
        x /= np.linalg.norm(x)
        y = np.cross(nn, x)
        t = rng.random() * 6.283
        c, s = math.cos(t), math.sin(t)
        dirs = D @ np.stack([x * c + y * s, y * c - x * s, nn], 0)
        pv = Vector(V[i] + nn * 0.0018)
        acc = 0.0
        for d in dirs.tolist():
            h = cast(pv, d, maxd)[3]
            if h is not None:
                acc += 1 - 0.8 * (h / maxd) ** 1.3
        res[q] = 1 - acc / n
    ao = np.clip(res, 0, 1)[inv]
    return floor + (1 - floor) * ao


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


def to_blend(name, parts, origins):
    """editable .blend with one object per part and its colour channels"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    cols = [(.05, .42, .40), (.30, .12, .05), (.8, .8, .8), (.08, .08, .085), (.03, .03, .03), (.01, .012, .015), (.8, .02, .01),
            (.9, .85, .7), (.4, .05, .04), (.35, .34, .33), (.015, .015, .015), (.5, .4, .2)]
    names = ['paint', 'rust', 'chrome', 'darksteel', 'rubber', 'glass', 'red', 'lamp', 'cloth', 'steel', 'black', 'paint2']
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
        ob = bpy.data.objects.new(nm, me)
        ob.location = origins.get(nm, (0, 0, 0))
        bpy.context.scene.collection.objects.link(ob)
        if nm.endswith('lod'):
            ob.hide_set(True)
            ob.hide_render = True
    p = os.path.join(HERE, 'out', name + '.blend')
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=p, compress=True)


def finish(name, body, axle, wf, wr, blod, wlod, yf, yr, zf, zr, xf, xr, extra, rays=64, quick=False):
    """bake AO and wear for every part, export, save the .blend"""
    t0 = time.time()
    S = {k: soup(m) for k, m in dict(body=body, axle=axle, wheel_f=wf, wheel_r=wr, body_lod=blod, wheel_lod=wlod).items()}
    of = {'axle': np.array([0, yr, zr]), 'wheel_f': np.array([xf, yf, zf]), 'wheel_r': np.array([xr, yr, zr])}
    wheels = []
    for k in ('wheel_f', 'wheel_r'):
        wheels += [shift(S[k], of[k]), shift(S[k], of[k] * [-1, 1, 1], True)]
    occ = {'body': [shift(S['body'], 0), shift(S['axle'], of['axle'])] + wheels}
    occ['axle'] = occ['body']
    occ['wheel_f'], occ['wheel_r'] = [shift(S['wheel_f'], 0)], [shift(S['wheel_r'], 0)]
    occ['body_lod'] = [shift(S['body_lod'], 0)] + wheels
    occ['wheel_lod'] = [shift(S['wheel_lod'], 0)]
    tree = {}
    parts = []
    for k, (V, N, T, I, B) in S.items():
        o = of['axle'] if k == 'axle' else np.zeros(3)
        if quick:
            ao, w = np.ones(len(V)), np.zeros(len(V))
        else:
            q = id(occ[k])
            if q not in tree:
                tree[q] = bvh_of(occ[k])
            wh = k.startswith('wheel')
            ao = tri_cast_ao(V + o, N, tree[q], 48 if wh else rays, .30 if wh else .8)
            w = edge_wear(V, N, T, B, ao)
        parts.append((k, V, N, T, I, B, ao, w))
    export(name, parts, extra)
    cnt = {k: len(S[k][2]) for k in S}
    tot = cnt['body'] + cnt['axle'] + 2 * cnt['wheel_f'] + 2 * cnt['wheel_r']
    print('EXPORT', name, cnt, 'total', tot, 'in %.1fs' % (time.time() - t0))
    if not quick:
        to_blend(name, parts, {**of, 'body_lod': (0, 0, 0), 'wheel_lod': of['wheel_r']})
