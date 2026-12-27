"""The one to beat: a flat black flying wing made of facets, with a deep sawtooth back edge, two flat slot
nozzles and no fins. Built from a control net, so every crease sits on a grid line."""
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit_rivals import *

W = lambda c, a, b: np.where(c, a, b)
HX, HW = 1.92, .86                 # slot nozzle: centre and half width
EXIT = -3.05                       # where the slots end
SLOT_Z = (.44, .82)                # floor and roof of the slot
#        x      LE     TE    crest1 (y, top, bottom)   crest2 (y, top, bottom)  hinge y top bot   gull  back edge drop
NET = [[0.00, 7.00, -6.00, (2.70, .88, -.62), (-1.30, .90, -.58), (-3.55, .40, -.26), .00, -.02],
       [0.90, 5.55, -5.12, (2.10, .80, -.58), (-1.40, .84, -.54), (-3.45, .34, -.24), .01, .00],
       [1.92, 3.93, -4.12, (1.50, .60, -.48), (-1.50, .62, -.46), (-3.28, .26, -.20), .03, .08],
       [2.80, 2.60, -4.98, (1.00, .47, -.36), (-1.55, .47, -.35), (-3.25, .22, -.16), .06, -.02],
       [3.70, 1.66, -5.85, (0.40, .37, -.25), (-1.60, .38, -.25), (-3.25, .20, -.12), .10, -.13],
       [5.45, -.17, -3.95, (-.85, .25, -.13), (-2.00, .25, -.13), (-3.05, .15, -.07), .15, .10],
       [7.05, -1.84, -5.20, (-2.25, .155, -.07), (-2.95, .15, -.07), (-3.75, .10, -.05), .02, -.12],
       [8.20, -3.05, -4.12, (-3.22, .08, -.04), (-3.45, .08, -.04), (-3.75, .05, -.03), -.13, .05],
       [9.00, -3.88, -4.62, (-3.98, .035, -.025), (-4.12, .035, -.025), (-4.32, .025, -.02), -.30, .0]]
X = np.array([r[0] for r in NET])
#   q of the net columns:  edge  bevel  strip   crest1  crest2  hinge  back strip  bevel  back edge
QN = np.array([0, .02, .10, .34, .56, .76, .93, .985, 1.0])
STRIP = .30


def _net():
    Y, T, B = [], [], []
    for x, le, te, c1, c2, h, g, dr in NET:
        s = min(STRIP, (le - c1[0]) * .5)
        ts = min(.26, (h[0] - te) * .35)
        f = s / max(le - c1[0], 1e-6)
        Y.append([le, le - .02, le - s, c1[0], c2[0], h[0], te + ts, te + .03, te])
        a = [0, .018, max(c1[1] * f * .8, .022), c1[1], c2[1], h[1], .030, .010, 0]
        b = [0, -.018, min(c1[2] * f * .8, -.022), c1[2], c2[2], h[2], -.022, -.008, 0]
        k = np.array([0, 0, 0, 0, 0, 0, .75, 1, 1]) * dr + g
        T.append(np.array(a) + k)
        B.append(np.array(b) + k)
    return np.array(Y), np.array(T), np.array(B)


NY, NT, NB = _net()


def bil(A, x, q):
    i = np.clip(np.searchsorted(X, x, side='right') - 1, 0, len(X) - 2)
    j = np.clip(np.searchsorted(QN, q, side='right') - 1, 0, len(QN) - 2)
    u, v = (x - X[i]) / (X[i + 1] - X[i]), (q - QN[j]) / (QN[j + 1] - QN[j])
    return (A[i, j] * (1 - u) + A[i + 1, j] * u) * (1 - v) + (A[i, j + 1] * (1 - u) + A[i + 1, j + 1] * u) * v


SURF = [(2.95, 4.72), (5.62, 6.95), (7.12, 8.62)]     # moving parts of the back edge
QH = .76


def wing_surface(gaps=True):
    wt, wq = .06, .012

    def P(xx, s):
        x, q, top = np.minimum(np.abs(xx), 9.0), np.abs(s), s > 0
        z = np.where(top, bil(NT, x, q), bil(NB, x, q))
        mid = (bil(NT, x, q) + bil(NB, x, q)) / 2
        z = np.where(np.abs(xx) > 9.0 + 1e-6, mid, z)
        if gaps:
            g = np.zeros(len(x), bool)
            for a, b in SURF:
                g |= (np.abs(q - QH) < 1e-6) & (x > a - 1e-6) & (x < b + 1e-6)
                g |= ((np.abs(x - a) < 1e-6) | (np.abs(x - b) < 1e-6)) & (q > QH - 1e-6) & (q < .9999)
            z = np.where(g, z + (mid - z) * np.minimum(.5, .035 / np.maximum(np.abs(z - mid), 1e-6)), z)
        return np.stack([np.where(xx < 0, -x, x), bil(NY, x, q), z], 1)
    return P, wt, wq


def build(M):
    P, wt, wq = wing_surface(not Q.lod)
    pb = [.90, 2.80, 3.70, 4.60, 5.45, 6.25, 7.05, 8.20]
    if Q.lod:
        xs = sorted(set([round(s * v, 4) for v in list(X) for s in (-1, 1)] + [-9.001, 9.001]))
        qs = [0, .10, .34, .56, .76, 1]
    else:
        base = list(np.linspace(0, 9, 13))
        g = [v + d for a, b in SURF for v in (a, b) for d in (-wt / 2, 0, wt / 2)]
        half = mesh_lines(base, pb, .035, list(X) + g + [8.93])
        xs = sorted(set([-v for v in half] + half)) + [9.001]
        xs = [-9.001] + xs
        qs = mesh_lines([0, .02, .05, .10, .18, .26, .34, .42, .49, .56, .63, .70, .76, .82, .88, .93, .985, 1], [.10, .34, .56], .006,
                        list(QN) + [QH - wq / 2, QH, QH + wq / 2])
    ss = [-v for v in qs[::-1]] + [v for v in qs if v > 0]

    def lab(xx, s):
        x, q, top = np.abs(xx), np.abs(s), s > 0
        m = np.full(len(x), MAIN)
        m = W((q < .10) | (q > .93), SECOND, m)
        m = W((q > .70) & (q < QH) & (x > .90) & (x < 2.80) & top, METAL, m)           # hot deck behind the slots
        m = W((q > .10) & (q < .34) & (x > 4.60) & (x < 5.45) & top, ACCENT, m)
        if Q.lod:
            return m, 0
        iq = np.searchsorted([.10, .34, .56, .76, .93], q)
        ix = np.searchsorted(pb, x)
        ix = np.where(iq % 2 == 1, ix // 2 * 2, ix)
        pan = 2000 * (xx < 0) + 1000 * top * (iq > 0) + 40 * iq + ix
        for k, (a, b) in enumerate(SURF):
            pan = np.where((x > a) & (x < b) & (q > QH), 6000 + 2000 * (xx < 0) + 10 * k + top, pan)
        for a, b in SURF:
            e = ((np.abs(q - QH) < wq / 2) & (x > a - wt / 2) & (x < b + wt / 2)) | (((np.abs(x - a) < wt / 2) | (np.abs(x - b) < wt / 2)) & (q > QH - wq / 2))
            m, pan = W(e, SEAL, m), W(e, 0, pan)
        return m, pan
    M.add(tensor(P, xs, ss, lab, crease=3.5 if not Q.lod else 7))

    # ---- faceted cockpit
    def ring(y, w1, w2, z0, z1, n):
        """trapezoid section with frame points beside each corner"""
        e = .035
        top = [(-w1, z0), (-w1 + (w1 - w2) * .12, z0 + (z1 - z0) * .12), (-w2 - (w1 - w2) * .08, z1 - (z1 - z0) * .08), (-w2 + min(e, w2 * .3), z1), (0, z1 + .05 * (z1 - z0)),
               (w2 - min(e, w2 * .3), z1), (w2 + (w1 - w2) * .08, z1 - (z1 - z0) * .08), (w1 - (w1 - w2) * .12, z0 + (z1 - z0) * .12), (w1, z0)]
        pts = top + [(w1 * .6, z0 - .25), (-w1 * .6, z0 - .25)]
        pts = [(a, y, b) for a, b in pts]
        return np.array(pts + pts[:1])
    rows = [ring(5.05, .10, .05, .40, .44, 0), ring(4.95, .15, .06, .42, .49, 0), ring(3.55, .78, .30, .66, 1.13, 0), ring(3.47, .80, .31, .67, 1.14, 0),
            ring(2.45, .95, .34, .80, 1.24, 0), ring(2.37, .95, .34, .80, 1.24, 0), ring(1.15, .97, .32, .84, 1.14, 0), ring(1.05, .97, .32, .84, 1.13, 0),
            ring(-.6, .80, .24, .82, 1.02, 0), ring(-2.9, .22, .08, .42, .52, 0)]
    if Q.lod:
        rows = [rows[1], rows[3], rows[5], rows[9]]
        M.add(strips(rows, [GLASS, GLASS, MAIN], crease=8, cols=lambda k, j, m, p: (W((k >= 0) & (k < 2) & (j > 0) & (j < 7), GLASS, MAIN), p * 0)))
    else:
        M.add(strips(rows, [MAIN] * 9, crease=8, cols=lambda k, j, m, p: (
            W(((k == 1) | (k == 3) | (k == 5)) & np.isin(j, (1, 3, 4, 6)), GLASS, MAIN), np.clip(k, 0, 9) * 10 + (j > 3) * 1)))

    # ---- slot nozzle housings: a wedge with sloping flanks that rises from the deck and ends in a flat slot with a
    # saw edge. The flanks carry the line from the cockpit down to the wing, so the rolled jet stays one clean blade.
    N = 2 if Q.lod else 8

    def quad(y, x0, x1, xt0, xt1, z0, z1, saw=0.0, sawb=0.0, dz=0.0):
        """loop: roof left to right in N steps (dz = outer edge lower), then the floor back"""
        r = [(xt0 + (xt1 - xt0) * k / N, y + (saw if k % 2 else 0), z1 - dz * k / N) for k in range(N + 1)]
        f = [(x1 + (x0 - x1) * k / N, y + (sawb if k % 2 else 0), z0) for k in range(N + 1)]
        pts = r + f
        return np.array(pts + pts[:1])
    a, b = HX - HW, HX + HW
    zb, zt, t = SLOT_Z[0], SLOT_Z[1], .04
    ex = EXIT
    pk = -.45                                                             # where the housing is tallest

    def shell(y, sink=0.0):
        """outer skin between the intake and the exit"""
        f = np.clip((y - ex) / (pk - ex), 0, 1) if y < pk else 1 - np.clip((y - pk) / (2.2 - pk), 0, 1) ** 1.3
        lo = (zt + t, 0.0, a - t, b + t) if y < pk else (.60, .10, a + .10, b - .25)
        z, d, x0, x1 = (p + (q - p) * f for p, q in zip(lo, (1.00, .10, a - .02, b - .10)))
        w = .62 if y < pk else .30 + .32 * f
        return quad(y, x0 - .42, x1 + w, x0, x1, .28 if y < pk else .36, z - sink, dz=d)
    if Q.lod:
        rows = [shell(2.0), shell(pk), shell(ex), quad(ex, a, b, a, b, zb, zt), quad(ex + .75, a + .06, b - .06, a + .06, b - .06, zb + .03, zt - .03)]
        M.add(strips(rows, [MAIN, MAIN, METAL, HOLLOW], crease=8, cols=lambda k, j, m, p: (W(k >= 4, GLOW, m), p * 0)), mirror=True)
    else:
        rows, tag = [shell(2.2), shell(1.3), shell(1.25, .02), shell(1.2), shell(.45), shell(pk)], [0, 90, 90, 1, 1, 2]
        for y in (-.80, -1.02, -1.24, -1.46):                             # cooling louvres
            rows += [shell(y), shell(y - .05, .03), shell(y - .10)]
            tag += [91, 91, 2]
        rows += [shell(-2.30), shell(-2.34, .02), shell(-2.38)]
        tag += [90, 90, 5]
        k0 = len(rows)
        lip = shell(ex)
        lip[:N + 1, 1] += [-.15 if k % 2 else 0 for k in range(N + 1)]
        rows += [lip, quad(ex + .004, a - .012, b + .012, a - .012, b + .012, zb - .012, zt + .012, -.15), quad(ex + .06, a, b, a, b, zb, zt, -.13),
                 quad(ex + .35, a + .02, b - .02, a + .02, b - .02, zb + .01, zt - .01), quad(ex + .38, a + .04, b - .04, a + .04, b - .04, zb + .025, zt - .025),
                 quad(ex + .72, a + .05, b - .05, a + .05, b - .05, zb + .03, zt - .03), quad(ex + .74, a + .2, b - .2, a + .2, b - .2, zb + .08, zt - .08)]
        tag += [6, 7, 8, 8, 9, 10, 10]
        tg = np.array(tag)

        def cols(k, j, m, p):
            g = tg[np.clip(k, 0, len(tg) - 1)]
            roof = j < N
            inner = roof & (j > 0) & (j < N - 1)
            m = np.full(len(k), MAIN)
            m = W((g == 90) | ((g == 91) & inner), SEAL, m)
            m = W((g == 5) & roof, METAL, m)
            m = W((g == 6), W(j == N, MAIN, METAL), m)
            m = W(g == 7, METAL, m)
            m = W((g == 8) | (g == 9), HOLLOW, m)
            m = W(g == 10, GLOW, m)
            g2 = W(g == 91, W(inner, 91, 2), g)
            pan = W((g == 5) & roof, 300 + j // 2, 20 * g2 + W(roof, W(np.isin(g2, (0, 1, 2)), j // (N // 2), 0), W(j == N, 5, 6)))
            return m, pan
        M.add(strips(rows, [MAIN] * (len(rows) - 1), crease=12, cols=cols), mirror=True)
        for x in (a + 2 * HW * f for f in (.25, .5, .75)):                # vanes in the slot
            v = [np.array([(x - h, y, zb - .01), (x + h, y, zb - .01), (x + h, y, zt + .01), (x - h, y, zt + .01), (x - h, y, zb - .01)])
                 for y, h in ((ex + .80, .022), (ex + .22, .022), (ex + .16, .008))]
            M.add(strips(v, [METAL, METAL], pans=[1, 1], crease=20), mirror=True)
        # intake mouth in front of each housing
        i0, i1 = a + .20, b - .42
        q = lambda y, g, z0, z1, **kw: quad(y, i0 - .16 - g, i1 + .24 + g, i0 - g, i1 + g, z0, z1, dz=.05, **kw)
        rr = [q(.9, -.04, .42, .74), q(2.30, .02, .40, .80), q(2.62, .03, .37, .815, saw=.12), q(2.65, 0, .39, .80, saw=.12), q(2.62, -.02, .41, .78, saw=.12),
              q(1.7, -.08, .45, .73)]
        M.add(strips(rr, [MAIN, MAIN, SECOND, SECOND, HOLLOW], crease=12, pans=[1, 1, 2, 2, 3]), mirror=True)

    # ---- lights and small doors
    M.add(pod((8.99, -4.25, -.30), .05, .035, .22, GREEN), mirror=True)
    M.add(pod((0, -5.98, -.015), .07, .035, .13, WHITE))
    if not Q.lod:
        for u0, u1, v0, v1, k in ((.12, .52, .665, .72, 1), (3.0, 3.5, .38, .45, 2), (4.0, 4.5, .60, .68, 3)):
            M.add(door(P, u0, u1, v0, v1, (0, 0, 0), lift=.012, du=.02, dv=.004, pan=k, nu=2, nv=2), mirror=True)
        for u0, u1, v0, v1, k in ((.12, .70, -.55, -.34, 4), (2.0, 2.6, -.54, -.36, 5)):
            M.add(door(P, u0, u1, v0, v1, (0, 0, .2), lift=.012, du=.02, dv=.004, pan=k, nu=2, nv=3), mirror=True)


def soft(M):
    build(M)
    for q in M.p:                       # a radar-black skin does not chip to bright metal
        q.wear *= .5


zc, hh = sum(SLOT_Z) / 2, (SLOT_Z[1] - SLOT_Z[0]) / 2
finish('leader', soft, [((-HX, EXIT, zc), .42), ((HX, EXIT, zc), .42)], ((-9.0, -4.62, -.30), (9.0, -4.62, -.30)), seed=55, quick=quick(),
       extra={'slot': [HW, round(hh, 3)]})
