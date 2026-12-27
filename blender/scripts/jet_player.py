"""The player's jet: twin-tailed swing-wing naval fighter, built from formulas only.
Run: Blender -b --factory-startup -P blender/jet_player.py -- [rough]
Model space: +X right, +Y forward, +Z up, origin on the centre line at the middle of the wing."""
import os
import sys
import time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit_player import *

ROUGH = 'rough' in sys.argv
NOAO = 'noao' in sys.argv
T0 = time.time()

# ------------------------------------------------------------------ main dimensions
PIV = np.array([2.72, -.55, .34])       # wing pivot
D = .62                                 # leading edge passes this far from the pivot, spread and swept
SWEEP = 48.0
XN, ZN, RN = 1.58, -.20, .86            # engine centre line and nacelle radius at the back
YB = -7.25                              # back edge of the nacelles
HINGE = np.array([2.60, -6.70, -.13])   # tailplane hinge
t20, t68 = math.tan(math.radians(20)), math.radians(22)
n68 = np.array([math.cos(t68), math.sin(t68)])   # outward normal of the 68 degree glove edge

# ------------------------------------------------------------------ body field
FA = keys((10.12, .02), (9.95, .085), (9.5, .20), (8.7, .345), (7.7, .485), (6.6, .625), (5.5, .73), (4.5, .77), (3.5, .775), (2.4, .75),
          (1.0, .66), (-1.0, .57), (-3.0, .50), (-5.0, .45), (-7.3, .38), (-8.4, .32))
FT = keys((10.12, -.10), (9.95, -.03), (9.5, .085), (8.7, .235), (7.7, .385), (6.6, .52), (5.5, .63), (4.5, .72), (3.5, .84), (2.4, .985),
          (1.0, .965), (-1.0, .885), (-3.0, .785), (-5.0, .60), (-6.4, .385), (-7.3, .24), (-8.4, .06))
FB = keys((10.12, -.14), (9.95, -.20), (9.5, -.31), (8.7, -.45), (7.7, -.58), (6.6, -.69), (5.5, -.76), (4.5, -.80), (3.5, -.80), (2.4, -.76),
          (1.0, -.62), (-1.0, -.44), (-3.0, -.33), (-5.0, -.25), (-7.3, -.17), (-8.4, -.08))
FN = keys((10.12, 2.0), (8.2, 2.1), (6.6, 2.5), (5.0, 2.85), (3.5, 2.9), (1.0, 3.0), (-3.0, 4.2), (-8.4, 4.0))


def fus(x, y, z):
    a, zt, zb, n = FA(y), FT(y), FB(y), FN(y)
    zc = zb + (zt - zb) * .47
    h = np.where(z > zc, zt - zc, zc - zb)
    p, q = np.abs(x) / a + 1e-9, np.abs(z - zc) / h + 1e-9
    g = (p ** n + q ** n) ** (1 / n)
    gx, gz = (p / g) ** (n - 1) / a, (q / g) ** (n - 1) / h
    return (g - 1) / np.sqrt(gx * gx + gz * gz)


NX = keys((3.6, 1.49), (2, 1.51), (0, 1.555), (-4, 1.58), (-7.3, 1.58))
NW = keys((3.6, .46), (2, .52), (0, .63), (-2, .74), (-4, .82), (-5.6, .86), (-7.3, .85))
NH = keys((3.6, .60), (2, .62), (0, .68), (-2, .75), (-4, .81), (-5.6, .85), (-7.3, .85))
NR = keys((3.6, .09), (2, .13), (0, .24), (-2, .46), (-4, .69), (-5.6, .848), (-7.3, .849))
NZ = keys((3.6, -.17), (2, -.19), (0, -.23), (-2, -.23), (-4, -.21), (-5.6, -.20), (-7.3, -.20))


def rbx(dx, dz, r):
    qx, qz = np.abs(dx), np.abs(dz)
    return qx, qz, r


def boxf(x, z, w, h, r):
    qx, qz = np.abs(x) - w + r, np.abs(z) - h + r
    return np.hypot(np.maximum(qx, 0), np.maximum(qz, 0)) + np.minimum(np.maximum(qx, qz), 0) - r


DT = keys((3.6, .47), (2.4, .53), (1, .56), (-3.2, .565), (-5, .42), (-6.3, .235), (-7.3, .13), (-8.4, .035))
DB = keys((3.6, .30), (2.9, .20), (2.2, -.08), (1.5, -.36), (0, -.40), (-3, -.31), (-5, -.24), (-7.3, -.17), (-8.4, -.075))
DW = keys((3.6, 1.60), (2.4, 1.80), (1.0, 2.15), (0, 2.30), (-3.2, 2.25), (-4.2, 1.95), (-5, 1.75), (-7.3, 1.5), (-8.4, 1.5))


def deck(x, y, z):
    """flat 'pancake' between and over the engines; its top meets the glove skin without a step"""
    t, b = DT(y), DB(y)
    t = t - np.maximum(t - .505, 0) * sstep(1.45, 2.05, x)
    b = b + np.maximum(.24 - b, 0) * sstep(1.05, 1.55, x) * (y > -4.3)      # over the engines it is only a lid
    h = (t - b) / 2
    return boxf(x, z - (t + b) / 2, DW(y), h, np.minimum(.06, h * .8))


XE_back = keys((-.55, D + .03 + PIV[0]), (-.80, 3.33), (-1.5, 3.22), (-2.4, 3.03), (-3.3, 2.81), (-4.2, 2.65), (-5.2, 2.575), (-7.3, 2.565))
_tan = PIV[:2] + (D + .03) * n68


def edge_x(y):
    line = _tan[0] - (y - _tan[1]) * math.tan(t68)
    arc_ = PIV[0] + np.sqrt(np.maximum((D + .03) ** 2 - (np.minimum(y, _tan[1]) - PIV[1]) ** 2, 0))
    return np.where(y > _tan[1], line, np.where(y > PIV[1], arc_, XE_back(y)))


GL = keys((3.6, .85), (.45, .85), (-.35, .055), (-7.4, .055))           # how far in from the edge the section reaches full thickness
GT = keys((3.6, .125), (1.5, .16), (.3, .172), (-4.2, .172), (-5.5, .135), (-7.4, .125))
GZ = keys((3.6, .335), (1.5, .34), (-4.0, .34), (-4.6, .25), (-5.1, .04), (-5.7, -.11), (-7.4, -.13))


def slab(x, y, z):
    xe = edge_x(y)
    d = (xe - x) * np.interp(y, [PIV[1], _tan[1]], [1.0, math.cos(t68)])
    L = GL(y)
    q = np.clip(d / L, 0, 1)
    tau = GT(y) * np.sqrt(np.maximum(1 - (1 - q) ** 2, 1e-6))
    zz = np.abs(z - GZ(y))
    inside_ = zz - tau
    # true-ish distance near the rounded edge
    e = np.hypot(np.maximum(1 - d / L, 0) / 1.0, zz / GT(y))
    ell = (e - 1) / np.maximum(np.hypot(np.maximum(1 - d / L, 0) / L, zz / GT(y) ** 2) / np.maximum(e, 1e-6), 1e-6)
    return np.where(d < L, ell, inside_)


def nacelle(x, y, z):
    return boxf(x - NX(y), z - NZ(y), NW(y), NH(y), NR(y))


def F_front(x, y, z):
    return fus(np.abs(x), y, z)


def F_body(x, y, z):
    x = np.abs(x)
    k1 = np.interp(y, [-4, 0, 2.6, 3.5], [.13, .18, .22, .05])
    a = smin(fus(x, y, z), deck(x, y, z), k1)
    b = smin(nacelle(x, y, z), slab(x, y, z), np.interp(y, [-5.2, -4.0, 0, 3.5], [.26, .16, .16, .05]))
    return smin(a, b, np.interp(y, [-7.3, -5, 2.6, 3.5], [.10, .16, .16, .04]))


def F_beaver(x, y, z):
    """flat tail between the nozzles"""
    x = np.abs(x)
    w = np.interp(y, [-8.45, -7.9, -7.2, -6.0], [.40, .575, .635, .66])
    end = np.interp(y, [-8.40, -8.3, -8.1, -7.7], [.012, .03, .05, .07])
    a = smin(fus(x, y, z), boxf(x, z - (DT(y) + DB(y)) / 2, w, (DT(y) - DB(y)) / 2 - .012, np.minimum(end, (DT(y) - DB(y)) / 2 * .85)), .14)
    return a + .014                       # a little lower than the body skin it slides under


def f_dir(dx, dz, lo=None, hi=None):
    """corner = farthest point in a direction, after the previous corner"""
    def f(w, last, y):
        s_ = w[:, 0] * dx + w[:, 1] * dz
        s_[:last] = -9
        if lo is not None:
            s_[w[:, 0] < lo] = -9
        return int(np.argmax(s_))
    return f


def f_crease(w, last, y):
    """just under the inner corner where the glove's underside meets the engine box"""
    z = float(GZ(y)) - float(GT(y)) - .045
    k = np.flatnonzero(w[last + 8:, 1] < z)
    return last + 8 + int(k[0])


def f_roof(w, last, y):
    """inner corner between the engine box and the flat body, inside the tunnel"""
    v = w.sum(1)
    v[:last] = -9
    return int(np.argmax(v))


UA, UK, UB_, UC_, UD, UE = 3.0, 3.75, 5.0, 6.0, 7.0, 8.4
Y0F = 3.45                               # front fuselage ends, main body starts


def lofts():
    body = FieldLoft(F_body, YB - .05, 3.55, [f_dir(.94, .342), f_crease, f_dir(.5, -.87, .95), f_dir(-.5, -.87, .95), f_roof],
                     [0, UA, UK, UB_, UC_, UD, UE], [(.3, .7), (.42, .1), (.1, .2), (.1, .1), (.1, .1), (.1, .1)])
    front = FieldLoft(F_front, Y0F - .1, 10.10, [f_dir(1, 0)], [0, 1.15, 2.3], [(0, 0), (0, 0)], h=.006)
    beaver = FieldLoft(F_beaver, -8.40, -6.9, [f_dir(.94, .342), f_dir(.94, -.342)], [0, .75, .95, 1.7], [(.1, .2), (.05, .05), (.2, .1)], h=.006)
    return body, front, beaver


# ------------------------------------------------------------------ wing, fins, tailplane
def w_le(x):
    x = np.asarray(x, float)
    xt = PIV[0] + D * math.sin(math.radians(20))
    yt = PIV[1] + D * math.cos(math.radians(20))
    circ = PIV[1] + np.sqrt(np.maximum(D * D - (np.minimum(x, xt) - PIV[0]) ** 2, 1e-6))
    y = np.where(x > xt, yt - (x - xt) * t20, circ)
    t = np.clip((x - 9.22) / .55, 0, 1)
    return y - .62 * (1 - np.sqrt(np.maximum(1 - t * t, 0)))


def w_te(x):
    x = np.asarray(x, float)
    t = np.clip((x - 9.45) / .315, 0, 1)
    return -3.12 - (x - 3.2) * .062 + .10 * (1 - np.sqrt(np.maximum(1 - t * t, 0)))


WX0, WX1 = 2.34, 9.75
AN = math.tan(math.radians(1.0))


def wing_foil(fat=1.0):
    def frame(u, y, n):
        return np.stack([u - PIV[0], y - PIV[1], n - (u - PIV[0]) * AN], -1)
    return Foil(w_le, w_te, keys((2.3, .083), (6, .078), (9.75, .066)), frame, WX0, WX1, .13, .012, .006, fat,
                drop=lambda u: 0 * u)


FIN_X, FIN_Z, FIN_H, CANT = 1.62, .52, 3.10, 8.0
fin_le = lambda s: -3.25 - s * 1.06 - .22 * np.maximum(0, (s - 2.82) / .3) ** 2
fin_te = lambda s: -6.92 - s * .315


def fin_foil(fat=1.0):
    c, s_ = math.cos(math.radians(CANT)), math.sin(math.radians(CANT))

    def frame(u, y, n):
        return np.stack([FIN_X + u * s_ + n * c, y, FIN_Z + u * c - n * s_], -1)
    return Foil(fin_le, fin_te, keys((0, .064), (3.2, .054)), frame, 0.0, FIN_H, .07, 0, .006, fat)


def st_le(u):
    return -5.05 - u * 1.17 - .30 * np.maximum(0, (u - 2.18) / .30) ** 2


def st_te(u):
    return -8.18 - u * .285 + .12 * np.maximum(0, (u - 2.28) / .20) ** 2


def stab_foil(fat=1.0):
    def frame(u, y, n):
        return np.stack([u, y - HINGE[1], n], -1)
    return Foil(st_le, st_te, keys((0, .052), (2.5, .038)), frame, .02, 2.45, .06, 0, .006, fat)


def ventral_foil(fat=1.0):
    c, s_ = math.cos(math.radians(14)), math.sin(math.radians(14))

    def frame(u, y, n):
        return np.stack([1.78 + u * s_ + n * c, y, -.90 - u * c + n * s_], -1)
    return Foil(lambda u: -4.75 - u * 1.25, lambda u: -6.75 - u * .10, keys((0, .045), (1, .04)), frame, 0.0, .50, .05, 0, .006, fat)


# ------------------------------------------------------------------ canopy
CW = keys((6.95, .10), (6.75, .28), (6.3, .47), (5.7, .585), (4.8, .645), (3.9, .645), (3.1, .60), (2.3, .505), (1.5, .43), (.8, .37), (0, .30), (-.75, .22))
CH = keys((6.95, .015), (6.75, .13), (6.3, .39), (5.7, .68), (5.2, .81), (4.5, .87), (3.8, .83), (3.1, .69), (2.3, .475), (1.5, .35), (.8, .275), (0, .215), (-.75, .15))
CZ = keys((6.95, .49), (6.3, .53), (5.7, .575), (4.8, .635), (3.9, .70), (3.1, .74), (2.3, .76), (1.5, .755), (.8, .745), (0, .73), (-.75, .71))


class Canopy(Surf):
    """u -1..1 from the left sill over the top to the right sill"""
    sg = 1.0

    def P(s, u, v):
        u, v = np.broadcast_arrays(np.asarray(u, float), np.asarray(v, float))
        a = u * PI / 2
        sn, cs = np.sin(a), np.cos(a)
        e = 2 / 2.25
        x = CW(v) * np.sign(sn) * np.abs(sn) ** e * (1 + .05 * np.sin(np.abs(a) * 2) ** 2)
        z = CZ(v) + CH(v) * np.maximum(cs, 0) ** e + np.minimum(cs, 0)
        return np.stack([x, v, z], -1)


# ------------------------------------------------------------------ nozzles
AX = 1.27                                # how far the petals reach behind the nacelle


def nz(p):
    """(aft, radius, angle) parts are built round +Z and turned to point backwards at the right engine"""
    for q in (p if isinstance(p, (list, tuple)) else [p]):
        q.mat(np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)).move(XN, YB, ZN)
    return p


def petal(a0, a1, prof, w0, w1, th, flat, na, nw, both=True, ridge=0.0):
    """curved flap: prof(a)=outer radius, half widths in degrees at both ends, flat = how much each flap is a straight chord"""
    aa = np.linspace(a0, a1, na + 1)
    ww = np.linspace(-1, 1, nw + 1)

    def lay(off):
        A, B = np.meshgrid(aa, ww, indexing='ij')
        h = np.radians(w0 + (w1 - w0) * (A - a0) / (a1 - a0))
        an = B * h
        r = prof(A) - off
        r = r * (1 - flat + flat * np.cos(h) / np.cos(an)) + ridge * (1 - B * B)
        return np.stack([r * np.sin(an), r * np.cos(an), A], -1)
    O, I = lay(0), lay(th)
    w = nw + 1

    def grid(G, flip):
        T = []
        for i in range(na):
            for j in range(nw):
                a, b, c, d = i * w + j, (i + 1) * w + j, (i + 1) * w + j + 1, i * w + j + 1
                T += [(a, b, c), (a, c, d)] if not flip else [(a, c, b), (a, d, c)]
        return G.reshape(-1, 3), np.array(T)
    V, T = grid(O, False)
    fn = np.cross(V[T[0, 1]] - V[T[0, 0]], V[T[0, 2]] - V[T[0, 0]])
    fl = fn @ (V[T[0]].mean(0) * [1, 1, 0]) < 0
    V1, T1 = grid(O, fl)
    V2, T2 = grid(I, not fl)
    # rim: both sides and the far end
    path = [(i, 0) for i in range(na + 1)] + [(na, j) for j in range(1, nw + 1)] + [(i, nw) for i in range(na - 1, -1, -1)]
    Ro = np.array([O[i, j] for i, j in path])
    Ri = np.array([I[i, j] for i, j in path])
    n = len(path)
    V3 = np.vstack([Ro, Ri])
    T3 = []
    ctr = O.reshape(-1, 3).mean(0)
    for i in range(n - 1):
        q = [(i, i + 1, n + i + 1), (i, n + i + 1, n + i)]
        f = np.cross(V3[q[0][1]] - V3[q[0][0]], V3[q[0][2]] - V3[q[0][0]])
        if f @ (V3[list(q[0])].mean(0) - ctr) < 0:
            q = [x[::-1] for x in q]
        T3 += q
    if both == 'in':                      # only the face that looks at the engine axis
        return Part(np.vstack([V2, V3]), np.vstack([T2, np.array(T3) + len(V2)]), None, None, 35)
    V = np.vstack([V1, V3] + ([V2] if both else []))
    T = np.vstack([T1, np.array(T3) + len(V1)] + ([T2 + len(V1) + len(V3)] if both else []))
    return Part(V, T, None, None, 35)


def ringz(prof, seg, outward=True, smooth=40):
    """surface of revolution round +Z; prof = [(z, r)]"""
    n = len(prof)
    V = [(r * math.sin(2 * PI * k / seg), r * math.cos(2 * PI * k / seg), z) for k in range(seg) for z, r in prof]
    T = []
    for k in range(seg):
        for i in range(n - 1):
            a, b, c, d = k * n + i, ((k + 1) % seg) * n + i, ((k + 1) % seg) * n + i + 1, k * n + i + 1
            T += [(a, b, c), (a, c, d)]
    p = Part(V, T, None, None, smooth)
    s_ = (p.N[:, :2] * p.V[:, :2]).sum()
    if (s_ > 0) != outward:
        p.flip()
    return p


def nozzle(M, lod=False):
    o_prof = keys((0, .800), (.10, .818), (.32, .826), (.70, .800), (1.0, .762), (AX, .712))
    n = 12
    if lod:
        M.add(nz(ringz([(0, .82), (.4, .826), (AX, .712)], 10)), METAL, True, .5)
        M.add(nz(ringz([(AX, .712), (.2, .60)], 10, False)), HOLLOW, True, .5)
        d = lathe([(.21, .60), (.21, 0)], 10, 'Z', 40)
        M.add(nz(d if d.N[:, 2].mean() > 0 else d.flip()), DISC, True, .5)
        return
    for k in range(n):
        q = petal(.0, AX, o_prof, 14.0, 12.6, .040, .75, 7, 4, ridge=.004)
        M.add(nz(q.rot('Z', k * 360 / n)), METAL, True)
        # seal petal under every joint
        q = petal(.02, AX - .045, lambda a: o_prof(a) - .034, 5.0, 4.6, .016, .3, 5, 2)
        M.add(nz(q.rot('Z', (k + .5) * 360 / n)), METAL, True)
    # hinge collar at the root of the petals, with one small actuator fairing per joint
    M.add(nz(ringz([(-.10, .800), (-.02, .836), (.045, .840), (.075, .832), (.080, .806)], 48)), METAL, True)
    for k in range(n):
        q = rbox(.055, .030, .17, .010)
        M.add(nz(q.move(0, .842, .10).rot('Z', (k + .5) * 360 / n)), METAL, True)
    # inside: diverging flaps, throat, duct
    i_prof = keys((.30, .560), (.45, .570), (.8, .622), (1.1, .660), (AX - .012, .677))
    for k in range(n):
        q = petal(.32, AX - .012, lambda a: i_prof(a) + .012, 15.2, 15.2, .012, .85, 6, 4, both='in')
        M.add(nz(q.rot('Z', (k + .5) * 360 / n)), METAL, True)
        q = petal(.34, AX - .10, lambda a: i_prof(a) - .014, 4.2, 4.0, .012, .2, 5, 2, both='in')
        M.add(nz(q.rot('Z', k * 360 / n)), METAL, True)
    M.add(nz(ringz([(.36, .567), (.30, .552), (.22, .560), (.12, .61), (0, .655), (-.45, .66)], 40, False, 50)), HOLLOW, True, .5)
    # glowing disc and flame holder
    rr, seg = (0, .12, .26, .40, .53, .662), 32
    V = [(0, 0, -.18)] + [(r * math.sin(2 * PI * k / seg), r * math.cos(2 * PI * k / seg), -.18) for r in rr[1:] for k in range(seg)]
    T = [(0, 1 + (k + 1) % seg, 1 + k) for k in range(seg)]
    for i in range(len(rr) - 2):
        for k in range(seg):
            a, b = 1 + i * seg + k, 1 + i * seg + (k + 1) % seg
            T += [(a, b, b + seg), (a, b + seg, a + seg)]
    M.add(nz(Part(V, T, np.tile([0, 0, 1.0], (len(V), 1)))), DISC, True, .5)
    for r, w in ((.445, .028), (.225, .024)):
        M.add(nz(ringz([(-.05, r + w), (.00, r + w * .2), (.00, r - w * .2), (-.05, r - w)], 36, True, 60)), HOLLOW, True, .5)
    for k in range(8):
        q = box(.026, .42, .03).move(0, .435, -.045)
        M.add(nz(q.rot('Z', k * 45 + 22.5)), HOLLOW, True, .5)
    M.add(nz(ringz([(-.05, .075), (.02, .05), (.05, .001)], 14, True, 60)), HOLLOW, True, .5)


# ------------------------------------------------------------------ rough version
def rough():
    M = Mesh(3)
    S, SF, SB = lofts()
    print('lofts %.1fs' % (time.time() - T0))
    ul = list(np.linspace(0, UE, 60))
    vl = list(np.linspace(YB, 3.5, 50))
    for s_, us, vs in ((S, ul, vl), (SF, np.linspace(0, 2.3, 25), np.linspace(Y0F - .05, 10.08, 34)), (SB, np.linspace(0, 1.7, 22), np.linspace(-8.4, -7, 12))):
        M.add(sheet_uv(s_, us, vs), MAIN, True, .5)
    f = fin_foil()
    M.add(f.grid(np.linspace(0, FIN_H, 12), np.linspace(-1, 1, 17)), SECOND, True, .5)
    f = ventral_foil()
    M.add(f.grid(np.linspace(0, .5, 5), np.linspace(-1, 1, 13)), MAIN, True, .5)
    C = Canopy()
    M.add(sheet_uv(C, np.linspace(-1, 1, 17), np.linspace(2.4, 6.93, 26)), GLASS, False, .5)
    M.add(sheet_uv(C, np.linspace(-1, 1, 17), np.linspace(.7, 2.4, 10)), MAIN, False, .5)
    nozzle(M)
    W = Mesh(5)
    f = wing_foil()
    W.add(f.grid(np.r_[np.linspace(WX0, 9.2, 16), np.linspace(9.3, WX1, 7)], np.linspace(-1, 1, 21)), MAIN, False, .5)
    H = Mesh(6)
    f = stab_foil()
    H.add(f.grid(np.linspace(.03, 2.48, 14), np.linspace(-1, 1, 17)), MAIN, False, .5)
    return M, W, H


# ------------------------------------------------------------------ panel layout
UL = sorted(set(np.round(np.r_[np.arange(-.55, 2.5, .115), UA + np.array([-.42, -.30, -.20, -.13, -.09, -.068, -.046, -.024, .0, .025, .055, .10, .175, .25, .30, .335, .37, .43, .52, .62]),
                               np.linspace(UK, UB_ - .25, 7), UB_ + np.array([-.14, -.05, .05, .15]), np.linspace(UB_ + .27, UC_ - .27, 4),
                               UC_ + np.array([-.15, -.05, .05, .15]), np.linspace(UC_ + .28, UD - .05, 5), np.linspace(UD + .08, 2 * UE - UD - .08, 20)], 4)))
VL = sorted(set(np.round(np.r_[np.linspace(YB, -.62, 31), -.47, -.37, -.30, -.20, -.08, np.linspace(.05, 3.45, 17)], 4)))
ZLIP, YLIP = .42, 3.45                   # the intake lip is raked: its lower edge sits further back


def lip_y(z):
    return YLIP + np.minimum(np.asarray(z, float) - ZLIP, 0) * .62


class Layout:
    """cells between u-curves; every cell becomes one skin panel, doors are cut out of the cell they fall into"""

    def __init__(s, M, S, ul, vl):
        s.M, s.S, s.ul, s.vl, s.doors = M, S, ul, vl, []

    def door(s, uv, mat=None, lift=.004, kind='door'):
        s.doors.append([np.asarray(uv, float), mat, lift, kind, False])

    def cell(s, ua, ub, y0, y1, mat=MAIN, front=None, mirror=True, step=.05, **kw):
        """ua, ub: u as function of y (or number); y0, y1: back and front edge (number or (at ua, at ub))"""
        fa = ua if callable(ua) else (lambda y, a=ua: np.full(np.shape(y), float(a)))
        fb = ub if callable(ub) else (lambda y, b=ub: np.full(np.shape(y), float(b)))
        ya0, yb0 = y0 if isinstance(y0, tuple) else (y0, y0)
        ya1, yb1 = y1 if isinstance(y1, tuple) else (y1, y1)
        if front is not None:                       # front edge follows y = front(u)
            ya1 = float(front(np.array([float(fa(np.array([3.0]))[0])]))[0])
            yb1 = float(front(np.array([float(fb(np.array([3.0]))[0])]))[0])
        n = lambda p, q: max(1, int(math.ceil(abs(p - q) / step)))
        e = np.linspace(ya0, ya1, n(ya0, ya1) + 1)
        A = np.stack([fa(e), e], 1)
        e = np.linspace(yb0, yb1, n(yb0, yb1) + 1)
        B = np.stack([fb(e), e], 1)
        t = np.linspace(0, 1, n(A[0, 0], B[0, 0]) + 1)[1:-1, None]
        bot = A[0] + (B[0] - A[0]) * t
        t = np.linspace(0, 1, 2 * n(A[-1, 0], B[-1, 0]) + 1)[1:-1, None]
        tp = A[-1] + (B[-1] - A[-1]) * t
        if front is not None:
            tp[:, 1] = front(tp[:, 0])
        o = np.vstack([bot, B, tp[::-1], A[::-1]])
        s.add(o, mat, mirror, **kw)

    def add(s, o, mat=MAIN, mirror=True, **kw):
        k = np.linalg.norm(o - np.roll(o, 1, 0), axis=1) > 1e-5
        o = o[k]
        hs = []
        for d in s.doors:
            if not d[4] and inside(o, d[0]).all():
                hs.append(d[0])
                d[4] = True
                if d[3] == 'door':
                    pskin(s.M, s.S, d[0], (), s.ul, s.vl, mat if d[1] is None else d[1], gap=.010, r=.006, lift=d[2], mirror=mirror, hold=.03, clear=.04)
        pskin(s.M, s.S, o, hs, s.ul, s.vl, mat, mirror=mirror, **kw)


def rr(cx, cy, w, h, r=.05, skew=0.0):
    """rounded rectangle (plan view points)"""
    w, h = w / 2, h / 2
    return dens(fillet([(cx - w, cy - h, r), (cx + w, cy - h + skew, r), (cx + w, cy + h + skew, r), (cx - w, cy + h, r)], 3), .08)


def body_skin(M, S):
    L = Layout(M, S, UL, VL)
    tx = lambda x: (lambda y: S.top(np.stack([x(np.asarray(y, float)) if callable(x) else np.full(np.shape(y), float(x)), np.asarray(y, float)], 1))[:, 0])
    cs = keys((3.5, .42), (.55, .40), (-3, .37), (-7.3, .30))
    x1 = lambda y: np.interp(y, [-2.95, -2.8, -.45, -.3, 2.05, 2.2], [.98, 1.08, 1.08, .90, .90, 1.02])
    x2 = lambda y: np.interp(y, [-2.75, -2.6, -.35, -.2], [2.05, 2.22, 2.22, 2.05])
    c0, c1, c2 = tx(cs), tx(x1), tx(x2)
    neg = lambda y: -c0(y)
    T = lambda p: S.top(p)
    E0, E1 = UA - .10, UA + .06
    # doors and hatches (plan view, right side)
    for x, y, w, h in ((.655, 1.45, .28, .50), (1.55, 2.62, .42, .36), (.74, -1.15, .32, .42), (1.52, -.38, .52, .40), (2.64, -.86, .36, .46), (2.60, -1.98, .32, .50), (.68, -3.55, .28, .40)):
        L.door(T(rr(x, y, w, h)))
    # bleed air exit over the engine box, and cooling louvres beside the spine
    vents = [(1.50, 1.12, .62, .26), (.655, .28, .30, .44), (.70, -2.35, .30, .34)]
    for x, y, w, h in vents:
        L.door(T(rr(x, y, w, h, .025)), kind='vent')
    # centre strip
    for y0, y1 in zip((.55, -.75, -2.05, -3.35, -4.65), (3.45, .55, -.75, -2.05, -3.35)):
        L.cell(neg, c0, y0, y1, mirror=False)
    L.cell(neg, c0, -6.0, -4.65, mirror=False)
    L.cell(neg, c0, YB, -6.0, mirror=False)
    # beside the spine
    b = [3.45, 2.12, .82, -.42, -1.72, -2.88, -4.10, -5.35, -6.42, YB]
    for y1, y0 in zip(b[:-1], b[1:]):
        L.cell(c0, c1, y0, y1)
    # over the engines, split under the fin
    fin = tx(1.66)
    b = [1.72, .52, (-.86, -.98), (-2.05, -2.25), (-3.12, -3.12)]
    up = 3.45
    c2f = lambda y: np.where(np.asarray(y) > 2.35, E0, c2(np.minimum(y, 2.35)))
    L.cell(c1, E0, 2.35, 3.45)
    up = 2.35
    for y0 in b:
        L.cell(c1, c2, y0, up)
        up = y0
    b = [-3.12, -4.3, -5.42, -6.42]
    for y1, y0 in zip(b[:-1], b[1:]):
        L.cell(c1, fin, y0, y1)
        L.cell(fin, c2, y0 - (.0 if y0 < -6 else .35), y1 - (.0 if y1 > -3.2 else .35))
    # glove and over-wing fairing
    b = [2.35, 1.28, .04, -.62, -1.42, -2.42, -3.42, -4.55, -5.62, -6.42]
    for k, (y1, y0) in enumerate(zip(b[:-1], b[1:])):
        L.cell(c2, E0 if y1 > .1 else E1, y0, y1, clear=.017)
    # leading edge of the glove
    b = [3.45, 2.60, 1.42, .04]
    for y1, y0 in zip(b[:-1], b[1:]):
        L.cell(E0, UA + .10, y0, y1, step=.06, clear=.017)
    # slot the wing slides through: dark, set back a little
    L.cell(E1, UA + .255, -4.60, .04, SEAL, gap=.004, r=0, hold=0, lift=-.028, b=.4)
    # underside of the glove
    K, R = UK + .14, UD - .30
    zf = lambda u: lip_y(S.P(u, np.full(np.shape(u), 3.0))[..., 2])
    L.cell(UA + .10, K, 1.42, 2.55)
    L.cell(UA + .10, K, .04, 1.42)
    b = [.04, -.95, -2.15, -3.3, -4.60]
    for y1, y0 in zip(b[:-1], b[1:]):
        L.cell(UA + .255, K, y0, y1, clear=.022)
    L.cell(E1, K, -5.62, -4.60, clear=.022)
    L.cell(E1, K, -6.42, -5.62, clear=.022)
    # engine box side; the piece in front carries the lip
    L.cell(UA + .10, K, 2.55, 3.45, front=zf)
    L.cell(K, UB_ - .22, 1.75, 3.2, front=zf)
    bs = [(1.75, 1.75), .55, -.72, -2.0, -3.3, -4.42, -5.45, -6.42]
    dr = [S.side(rr(y, z, w, h)[:, [0, 1]], 2) for y, z, w, h in ((1.15, -.30, .5, .36), (-1.35, -.35, .46, .38), (-2.6, -.38, .62, .30), (-3.85, -.30, .5, .42), (-4.95, -.46, .5, .30))]
    for d in dr:
        L.door(d)
    for y1, y0 in zip(bs[:-1], bs[1:]):
        L.cell(K, UB_ - .22, y0, y1)
    # engine box bottom with gear doors
    L.cell(UB_ - .22, UC_ + .18, 1.55, 3.2, front=zf)
    um = .5 * (UB_ + UC_)
    b = [1.55, .35, -1.05]
    L.cell(UB_ - .22, UC_ + .18, .35, 1.55)
    L.cell(UB_ - .22, um, -1.65, .35)
    L.cell(um, UC_ + .18, -1.65, .35)
    b = [-1.65, -2.75, -3.95, -5.2, -6.42]
    for k, (y1, y0) in enumerate(zip(b[:-1], b[1:])):
        L.cell(UB_ - .22, UC_ + .18, y0, y1)
    # wall of the tunnel between the engines
    b = [3.2, 1.9, .6, -.8, -2.3, -3.7, -5.1, -6.42]
    for k, (y1, y0) in enumerate(zip(b[:-1], b[1:])):
        if k == 0:
            L.cell(UC_ + .18, R, y0, y1, front=lambda u: np.minimum(zf(u), 3.40))
        else:
            L.cell(UC_ + .18, R, y0, y1)
    # belly
    for k, (y1, y0) in enumerate(zip([3.45, 2.2, .9, -.5, -1.9, -3.2, -4.5, -5.8], [2.2, .9, -.5, -1.9, -3.2, -4.5, -5.8, YB])):
        L.cell(R, UE - .42, y0 - (.45 if -6 < y0 < 2 else 0), y1 - (.45 if -6 < y1 < 2 else 0))
        L.cell(UE - .42, UE + .42, y0, y1, mirror=False)
    # hot section round the nozzles, bare metal
    m0, m1 = c1, R
    ring = [c1, tx(1.58), c2, lambda y: np.full(np.shape(y), E1), lambda y: np.full(np.shape(y), K), lambda y: np.full(np.shape(y), UB_ - .22),
            lambda y: np.full(np.shape(y), .5 * (UB_ + UC_)), lambda y: np.full(np.shape(y), UC_ + .18), lambda y: np.full(np.shape(y), R)]
    for a, b_ in zip(ring[:-1], ring[1:]):
        L.cell(a, b_, -6.87, -6.42, METAL)
        L.cell(a, b_, YB, -6.87, METAL)
    left_ = [d for d in L.doors if not d[4]]
    if left_:
        print('doors without a panel', [(np.round(S.P(d[0][:1, 0], d[0][:1, 1])[0], 2).tolist()) for d in left_])
    # vents: dark floor and slats
    for x, y, w, h in vents:
        o = T(rr(x, y, w + .02, h + .02, .02))
        pskin(M, S, o, (), UL, VL, HOLLOW, gap=0, r=0, hold=0, lift=-.055, b=.5)
        n = int(round(h / .075))
        for k in range(n):
            yy = y - h / 2 + (k + .5) * h / n
            xs = np.linspace(x - w / 2 + .01, x + w / 2 - .01, 5)
            P, N = S.PN(T(np.stack([xs, np.full(5, yy)], 1)))
            f = np.array([0, 1.0, 0])
            a, c = P - N * .035 + f * .032, P + N * .002 - f * .022
            V = np.vstack([a, c, c - N * .010, a - N * .010])
            q = []
            for i in range(4):
                for r0, r1 in ((0, 1), (1, 2), (2, 3), (3, 0)):
                    A, B_, C, D_ = r0 * 5 + i, r0 * 5 + i + 1, r1 * 5 + i + 1, r1 * 5 + i
                    q += [(A, C, B_), (A, D_, C)]
            p = Part(V, q, None, None, 30)
            tv = p.V[p.T] - p.V.mean(0)
            if (np.cross(tv[:, 0], tv[:, 1]) * tv[:, 2]).sum() < 0:
                p.flip()
            M.add(p, MAIN, True, .35)
    # dark sheet under the shut lines
    us = np.array(sorted(set(np.round(np.r_[np.linspace(0, 2.6, 17), UA + np.array([-.25, -.1, .0, .1, .2, .3, .42, .55]), UK + np.array([-.15, -.05, .05, .16, .3]),
                                            np.linspace(UK + .45, UB_ - .2, 3), UB_, np.linspace(UB_ + .2, UC_ - .2, 3), UC_, UC_ + .25,
                                            UD + np.array([-.55, -.4, -.25, -.12, 0, .12, .25, .4]), np.linspace(UD + .6, UE, 5)], 3))))
    under_sheet(M, S, F_body, us, np.r_[np.linspace(YB + .02, -.7, 26), np.linspace(-.5, 2.55, 15), np.linspace(2.65, 3.40, 8)], .040, SEAL,
                skip=lambda P: (P[:, 0] > .93) & (P[:, 1] > lip_y(P[:, 2]) - .035))


def body_back(M, S):
    """bulkhead that closes the body round the nozzles"""
    y = YB + .05
    us = np.linspace(0, UE, 200)
    P, N = S.PN(np.stack([us, np.full(200, y)], 1), -.034)
    o = P[:, [0, 2]]
    o = np.vstack([o, (o * [-1, 1])[::-1][1:-1]])
    o = o[::-1] if area2(o) < 0 else o
    hs = [np.array([(c + .74 * math.cos(t), ZN + .74 * math.sin(t)) for t in np.linspace(0, 2 * PI, 33)[:-1]]) for c in (XN, -XN)]
    V, F = cdt(o, hs, np.zeros((0, 2)))
    V3 = np.stack([V[:, 0], np.full(len(V), y), V[:, 1]], 1)
    M.add(Part(V3, F, np.tile([0, -1.0, 0], (len(V3), 1))), SEAL, False, .4)


def intake(M, S):
    """lip, inner walls, ramp and the dark duct behind"""
    y0 = 3.0
    w, h, r = float(NW(y0)), float(NH(y0)), .10
    cx, cz = float(NX(y0)), float(NZ(y0))
    top = .42
    w, h = w + .0, h + .0
    def loop(d, n=5):
        q = fillet([(cx - w + d, cz - h + d, r - d * .5), (cx + w - d, cz - h + d, r - d * .5), (cx + w - d, cz + h - d, r - d * .5), (cx - w + d, cz + h - d, r - d * .5)], n)
        q = dens(q, .16)
        return q
    rows = []
    base = loop(0)
    for d, back in ((-.002, .05), (.006, .0), (.024, -.006), (.052, .02), (.068, .10), (.074, .5), (.084, 1.1), (.11, 2.0)):
        q = base + (np.array([cx, cz]) - base) * 0
        c = np.array([cx, cz])
        v = base - c
        q = c + v * (1 - d / np.array([w, h]))
        rows.append(np.stack([q[:, 0], lip_y(q[:, 1]) - back, q[:, 1]], 1))
    n = len(base)
    def strip(R, mat, b):
        V = np.vstack(R)
        T = []
        for k in range(len(R) - 1):
            for i in range(n):
                j = (i + 1) % n
                a, b_, c, d = k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i
                T += [(a, b_, c), (a, c, d)]
        p = Part(V, T, None, None, 50)
        # inner faces look at the duct axis
        i = -n + np.arange(n)
        if (p.N[:, [0, 2]] * (p.V[:, [0, 2]] - [cx, cz])).sum() > 0 and mat != METAL:
            p.flip()
        if mat == METAL and p.N[:, 1].sum() < 0:
            p.flip()
        M.add(p, mat, True, b)
    strip(rows[:4], METAL, .7)
    strip(rows[3:6], MAIN, .8)
    strip(rows[5:], HOLLOW, .5)
    q = rows[-1]
    V = np.vstack([q, q.mean(0)])
    p = Part(V, [(i, (i + 1) % n, n) for i in range(n)], None, None, 60)
    if p.N[:, 1].mean() < 0:
        p.flip()
    M.add(p, HOLLOW, True, .5)
    # variable ramp hanging from the roof
    zt = cz + h - .07
    def ramp(a, b):
        y = 3.32 - b * 1.7
        z = zt - .03 - .20 * np.sin(np.clip(b / .62, 0, 1) * PI / 2) + .10 * sstep(.62, 1, b)
        return np.stack([cx - w + .06 + a * (2 * w - .12), y, z], -1)
    p = surf_grid(ramp, 2, 8)
    if p.N[:, 2].mean() > 0:
        p.flip()
    M.add(p, METAL, True, .6)
    # splitter: closes the channel between engine box and fuselage roof line
    for x0, x1, z0, z1 in ((.70, cx - w + .03, .27, .47),):
        V = [(x0, 3.435, z0), (x1, 3.435, z0), (x1, 3.435, z1), (x0, 3.435, z1)]
        M.add(Part(V, [(0, 2, 1), (0, 3, 2)], np.tile([0, 1.0, 0], (4, 1))), METAL, True, .6)


def front_skin(M, S):
    ul = sorted(set(np.round(np.r_[np.linspace(-2.30, 2.30, 33)], 4)))
    vl = list(np.linspace(Y0F, 8.35, 20)) + list(np.linspace(8.5, 10.05, 9))
    L = Layout(M, S, ul, vl)
    tx = lambda x: (lambda y: S.top(np.stack([np.full(np.shape(y), x), np.asarray(y, float)], 1))[:, 0])
    full = lambda o0, o: np.where(np.abs(np.abs(o0[:, :1]) - 2.3) < 1e-4, np.stack([o0[:, 0], o[:, 1]], 1), o)
    L.cell(-2.3, 2.3, 8.35, 10.03, MATT, mirror=False, keep=full)
    for y, u, w, h in ((7.75, .80, .42, .28), (6.4, 1.10, .5, .34), (5.2, 1.18, .62, .34), (4.1, 1.12, .52, .36), (7.4, 1.55, .4, .3), (5.6, 1.72, .46, .26)):
        L.door(rr(u, y, h, w))
    ag = lambda y: S.top(np.stack([keys((8.4, .20), (6.9, .30), (6.0, .42), (3.4, .42))(y), y], 1))[:, 0]
    L.cell(lambda y: -ag(y), ag, 6.55, 8.35, MATT, mirror=False)
    L.cell(lambda y: -ag(y), ag, Y0F, 6.55, SEAL, mirror=False)
    for a, b, br in ((ag, .92, (8.35, 7.2, 6.15, 4.85, Y0F)), (.92, 1.42, (8.35, 7.0, 5.75, 4.6, Y0F)), (1.42, 1.95, (8.35, 7.05, 6.25, 4.95, Y0F))):
        for y1, y0 in zip(br[:-1], br[1:]):
            L.cell(a, b, y0, y1)
    for y1, y0 in zip((8.35, 7.6, 5.9, 4.6), (7.6, 5.9, 4.6, Y0F)):
        L.cell(1.95, 2.65, y0, y1, mirror=False)
    M.add(sheet_uv(S, np.linspace(0, 2.3, 15), np.linspace(Y0F - .05, 9.6, 20), -.035, lambda P, N, uv: F_front(np.abs(P[:, 0]), P[:, 1], P[:, 2]) < -.02), SEAL, True, .4)
    # air data probe
    z = float(FT(10.03) + FB(10.03)) / 2
    M.add(ringpipe([(0, 9.98, z), (0, 10.06, z), (0, 10.10, z), (0, 10.55, z), (0, 10.60, z)], [.062, .040, .017, .012, .004], 10), METAL, False, .6)


def sheet_rows(R, smooth=60):
    """open sheet through rows of points"""
    n = len(R[0])
    T = [t for k in range(len(R) - 1) for i in range(n - 1)
         for t in ((k * n + i, k * n + i + 1, (k + 1) * n + i + 1), (k * n + i, (k + 1) * n + i + 1, (k + 1) * n + i))]
    return Part(np.vstack(R), T, None, None, smooth)


def ringpipe(P, r, seg=10):
    return tube(P, r, seg, caps=True)


def canopy(M, S, SF):
    C = Canopy()
    # skirt from the sill down into the fuselage
    ys = np.r_[np.linspace(-.72, 2.5, 9), np.linspace(2.8, 6.9, 18)]
    x0, x1 = CW(ys), CW(ys) + .014
    zb = np.array([float((SF if y > Y0F else S).P((SF if y > Y0F else S).top(np.array([[x, y]]))[:, 0], np.array([y]))[0, 2]) for x, y in zip(x1, ys)]) - .07
    top = np.stack([x0, ys, CZ(ys) + .004], 1)
    low = np.stack([x1, ys, np.minimum(zb, CZ(ys) - .02)], 1)
    p = sheet_rows([top, top * .5 + low * .5, low])
    if p.N[:, 0].mean() < 0:
        p.flip()
    M.add(p, MAIN, True, .62)
    ul = list(np.linspace(-1, 1, 17))
    vl = sorted(list(np.linspace(-.7, 2.3, 9)) + list(np.linspace(2.5, 6.9, 18)))
    fr = lambda a, b, y0, y1, r=.05: dens(fillet([(a, y0, r), (b, y0, r), (b, y1, r), (a, y1, r)], 3), .10)
    holes = [fr(-.33, .33, 6.02, 6.74, .04), dens(fillet([(.42, 5.98, .03), (.90, 5.98, .03), (.90, 6.28, .05), (.42, 6.66, .03)], 3), .08),
             fr(-.90, .90, 4.18, 5.84), fr(-.90, .90, 2.62, 4.07)]
    holes.insert(1, holes[1][::-1] * [-1, 1])
    side = lambda o0, o_: np.where(np.abs(np.abs(o0[:, :1]) - 1) < 1e-4, np.stack([o0[:, 0], o_[:, 1]], 1), o_)
    cut = 2.50
    pskin(M, C, dens([(-1, cut), (1, cut), (1, 6.90), (-1, 6.90)], .12), holes, ul, vl, MAIN, mirror=False, keep=side, hold=.03, clear=.03, r=.008, fl=.035, b=.62)
    pskin(M, C, dens([(-1, 1.05), (1, 1.05), (1, cut), (-1, cut)], .12), (), ul, vl, MAIN, mirror=False, keep=side, hold=.03, clear=.03, b=.40)
    pskin(M, C, dens([(-1, -.72), (1, -.72), (1, 1.05), (-1, 1.05)], .12), (), ul, vl, MAIN, mirror=False, keep=side, hold=.03, clear=.03, b=.56)
    for h in holes:
        pskin(M, C, h, (), ul, vl, GLASS, gap=-.012, r=0, hold=0, lift=-.012, mirror=False, b=.5, clear=.04)
        # dark sealing strip round every pane
        g = thin(C, refine(h if area2(h) > 0 else h[::-1], ul, vl), True, .001)
        M.add(sweep(C, offset_s(C, g, -.006), [(-.016, -.012), (-.012, .004), (.012, .004), (.016, -.012)], True), SEAL, False, .4)
    # seats and coaming, only seen if the glass is see-through
    for y in (4.95, 3.45):
        z = float(CZ(y))
        M.add(rbox(.42, .16, .62, .03).move(0, y - .42, z + .18), SEAL, False, .4)
        M.add(rbox(.26, .14, .20, .03).move(0, y - .40, z + .53), MATT, False, .4)
        M.add(rbox(.62, .35, .12, .03).move(0, y + .55, z + .13), MATT, False, .4)


def beaver_skin(M, S):
    vl = list(np.linspace(-8.40, -6.95, 14))
    ul = sorted(set(np.round(np.r_[np.linspace(-.6, .6, 11), .68, .72, .75, .78, .82, .88, .92, .95, .98, 1.03, np.linspace(1.1, 2.3, 11)], 4)))
    ul = sorted(set(ul + [-u for u in ul if 0 < u < .8]))
    L = Layout(M, S, ul, vl)
    L.cell(-.27, .27, -8.40, -6.95, mirror=False)
    L.cell(.27, .69, -8.40, -6.95)
    L.cell(.69, 1.01, -8.40, -6.95, r=.004, gap=.004)
    L.cell(1.01, 1.43, -8.40, -6.95)
    L.cell(1.43, 1.97, -8.40, -6.95, mirror=False)
    us = np.linspace(0, 1.7, 40)
    P = S.P(us, np.full(40, -8.385))
    o = np.vstack([P, (P * [-1, 1, 1])[::-1][1:-1]])
    c = o.mean(0)
    n = len(o)
    p = Part(np.vstack([o, c]), [(i, (i + 1) % n, n) for i in range(n)], None, None, 60)
    if p.N[:, 1].mean() > 0:
        p.flip()
    M.add(p, SEAL, False, .4)
    M.add(sheet_uv(S, np.linspace(0, 1.7, 14), np.linspace(-8.36, -6.95, 7), -.022, lambda P, N, uv: F_beaver(np.abs(P[:, 0]), P[:, 1], P[:, 2]) < -.012), SEAL, True, .4)
    # fuel dump mast and tail light
    M.add(tube([(0, -8.25, -.02), (0, -8.42, -.02), (0, -8.66, -.02)], [.075, .062, .052], 14, caps=False), METAL, False, .3)
    q = lathe([(0, .052), (0, 0)], 14, 'Y', 40)
    q.move(0, -8.655, -.02)
    M.add(q if q.N[:, 1].mean() < 0 else q.flip(), HOLLOW, False, .4)
    for x in (.36, -.36):
        M.add(rbox(.10, .05, .035, .012).move(x, -8.40, -.02), LWHITE, False, .5)


def foil_core(M, f, us, frac=.96, mirror=True):
    """dark inside of a thin part, seen through its shut lines"""
    vs = np.r_[-np.sqrt(np.linspace(frac, .03, 6)), 0, np.sqrt(np.linspace(.03, frac, 6))]
    M.add(f.grid(us, vs), SEAL, mirror, .4)


def foil_te(M, f, us, mat, mirror=True, b=.5):
    """thin closing strip along the trailing edge"""
    a, c = f.P(us, np.ones(len(us))), f.P(us, -np.ones(len(us)))
    n = len(us)
    V = np.vstack([a, c])
    p = Part(V, [t for i in range(n - 1) for t in ((i, i + 1, n + i + 1), (i, n + i + 1, n + i))], None, None, 60)
    if p.N[:, 1].mean() > 0:
        p.flip()
    M.add(p, mat, mirror, b)


def foil_tip(M, f, mat, mirror=True, b=.5):
    vs = np.r_[np.sqrt(np.linspace(1, 0, 14)), -np.sqrt(np.linspace(0, 1, 14))[1:]]
    P = f.P(np.full(len(vs), f.s1), vs)
    m = 13
    T = []
    for i in range(m):
        a, b_, c, d = i, i + 1, 26 - i - 1, 26 - i
        T += [(a, b_, c), (a, c, d)] if b_ != c else [(a, b_, d)]
    p = Part(P, T, None, None, 60)
    out = f.P(np.array([f.s1]), np.array([.5]))[0] - f.P(np.array([f.s1 - .3]), np.array([.5]))[0]
    if p.N.mean(0) @ out < 0:
        p.flip()
    M.add(p, mat, mirror, b)


KEEP_TE = lambda o0, o: np.where(np.abs(np.abs(o0[:, 1:]) - 1) < 1e-4, np.stack([o[:, 0], o0[:, 1]], 1), o)


def foil_panels(M, f, cells, ul, vl, mirror, mat=MAIN, regions=(), s1=None, s0=None, **kw):
    """cells: (span0, span1, chord0, chord1[, mat]); signed chord fractions, + upper, - lower"""
    q = lambda c: math.copysign(math.sqrt(abs(c)), c)

    def keep(o0, o):
        o = KEEP_TE(o0, o)
        if s0 is not None:
            o = np.where(np.abs(o0[:, :1] - s0) < 1e-4, np.stack([o0[:, 0], o[:, 1]], 1), o)
        if s1 is not None:
            o = np.where(np.abs(o0[:, :1] - s1) < 1e-4, np.stack([o0[:, 0], o[:, 1]], 1), o)
        return o
    for c in cells:
        a, b, c0, c1 = c[:4]
        a0, a1 = a if isinstance(a, tuple) else (a, a)
        b0, b1 = b if isinstance(b, tuple) else (b, b)
        v0, v1 = q(c0), q(c1)
        o = dens([(a0, v0), (b0, v0), (b1, v1), (a1, v1)], .12)
        # thin parts: the rolled edge must not reach through to the other side
        pskin(M, f, o, (), ul, vl, c[4] if len(c) > 4 else mat, mirror=mirror, keep=keep, regions=regions,
              **{'fl': .003 if max(abs(c0), abs(c1)) > .9 else .012, 'r': .004 if max(abs(c0), abs(c1)) > .9 else .007, **kw})


def wing(W):
    f = wing_foil()
    vl = sorted(set(np.round([s_ * math.sqrt(c) for s_ in (-1, 1) for c in (0, .004, .015, .035, .07, .13, .2, .3, .42, .54, .66, .77, .88, 1)], 4)))
    ul = list(np.round(np.r_[np.arange(WX0, 9.2, .36), np.linspace(9.22, WX1, 9)], 4))
    cells = [(WX0, 3.55, -.07, .13), (3.55, 5.45, -.07, .13), (5.45, 7.35, -.07, .13), (7.35, 9.2, -.07, .13)]
    row = lambda br, a, b: [(p, q, a, b) for p, q in zip(br[:-1], br[1:])]
    cells += row([WX0, 3.62, 5.0, 6.4, 7.8, 9.2], .13, .42) + row([WX0, 4.25, 5.7, 7.1, 8.4, 9.2], .42, .66)
    cells += row([WX0, 3.62, 4.95, 6.28, 7.6, 9.2], .66, .77) + row([WX0, 3.62, 6.1, 8.35, 9.2], .77, 1)
    cells += row([WX0, 4.4, 6.2, 7.9, 9.2], -.45, -.07) + row([WX0, 3.8, 5.6, 7.4, 9.2], -.77, -.45) + row([WX0, 3.62, 6.1, 8.35, 9.2], -1, -.77)
    foil_panels(W, f, cells, ul, vl, False, s0=WX0)
    light = (np.array([(9.36, -.30), (9.60, -.30), (9.60, .30), (9.36, .30)]), LGREEN, .5)
    foil_panels(W, f, [(9.2, WX1, -1, 1)], ul, vl, False, regions=[light], s1=WX1, clear=.03)
    foil_core(W, wing_foil(.60), np.r_[np.linspace(WX0, 9.2, 10), 9.5, 9.62], .97, False)
    foil_te(W, f, np.linspace(WX0, WX1, 14), MAIN, False)
    foil_tip(W, f, MAIN, False)
    # inner end, always inside the body
    vs = np.linspace(-1, 1, 15)
    P = f.P(np.full(15, WX0), vs)
    p = Part(P, [(i, i + 1, 14 - i) for i in range(7)] + [(i + 1, 13 - i, 14 - i) for i in range(6)], None, None, 60)
    if p.N[:, 0].mean() > 0:
        p.flip()
    W.add(p, SEAL, False, .4)
    # flap track fairings under the wing
    for x in (4.3, 5.7, 7.1, 8.3):
        c = float(w_le(x) - w_te(x))
        P0 = f.P(np.array([x]), np.array([-math.sqrt(.60)]))[0]
        P1 = f.P(np.array([x]), np.array([-math.sqrt(.985)]))[0]
        t = np.linspace(0, 1, 7)[:, None]
        W.add(tube(P0 + (P1 - P0) * t + np.array([0, 0, -.012]), .045 * np.sin(np.linspace(.12, 2.75, 7)) ** .7 + .004, 8), MAIN, False)


def stab(H):
    f = stab_foil()
    vl = sorted(set(np.round([s_ * math.sqrt(c) for s_ in (-1, 1) for c in (0, .005, .02, .05, .11, .2, .33, .47, .60, .74, .87, 1)], 4)))
    ul = list(np.round(np.r_[np.linspace(.02, 2.16, 11), 2.24, 2.31, 2.38, 2.42, 2.45], 4))
    e = 2.45
    cells = [(.02, 1.2, -.05, .05), (1.2, e, -.05, .05)]
    for a, b in ((.05, 1.0), (-1.0, -.05)):
        lo, hi = (a, .60) if a > 0 else (-.60, b)
        cells += [(.02, .85, lo, hi), (.85, 1.72, lo, hi), (1.72, e, lo, hi)]
        lo, hi = (.60, 1.0) if a > 0 else (-1.0, -.60)
        cells += [(.02, 1.25, lo, hi), (1.25, e, lo, hi)]
    foil_panels(H, f, cells, ul, vl, False, s1=e, s0=.02, clear=.045)
    foil_core(H, stab_foil(.55), np.linspace(.05, 2.36, 7), .96, False)
    foil_te(H, f, np.linspace(.02, e, 9), MAIN, False)
    foil_tip(H, f, MAIN, False)
    P = f.P(np.full(15, .02), np.linspace(-1, 1, 15))
    p = Part(P, [(i, i + 1, 14 - i) for i in range(7)] + [(i + 1, 13 - i, 14 - i) for i in range(6)], None, None, 60)
    if p.N[:, 0].mean() > 0:
        p.flip()
    H.add(p, MAIN, False, .5)
    H.add(tube([(-.16, 0, 0), (.06, 0, 0)], .085, 14), METAL, False, .4)


def fins(M, S):
    f = fin_foil()
    vl = sorted(set(np.round([s_ * math.sqrt(c) for s_ in (-1, 1) for c in (0, .005, .02, .05, .11, .2, .32, .44, .56, .68, .78, .89, 1)], 4)))
    ul = list(np.round(np.r_[np.linspace(0, 2.8, 15), 2.90, 2.96, 3.02, 3.06, FIN_H], 4))
    # diagonal stripe, higher towards the back
    lo = lambda y: 1.18 + .50 * (-5.0 - y)
    band = []
    for off in (0, .58):
        pts = []
        for v in np.linspace(0, 1, 40):
            s_ = 1.5
            for _ in range(30):
                y = float(fin_le(s_) - v * v * (fin_le(s_) - fin_te(s_)))
                s_ += .6 * (float(lo(y)) + off - s_)
            pts.append((s_, v))
        band.append(np.array(pts))
    up = np.vstack([band[0], band[1][::-1]])
    both = np.vstack([band[0][::-1] * [1, -1], band[0][1:], band[1][::-1], (band[1] * [1, -1])[1:]])
    rg = [(both, ACCENT)]
    capc = 2.74
    for sd in (1, -1):
        g = lambda a, b: (a, b) if sd > 0 else (-b, -a)
        foil_panels(M, f, [(0, 1.35, *g(.05, .36)), (0, 1.35, *g(.36, .68)), (1.35, capc, *g(.05, .68)), (0, .30, *g(.68, 1)), (.30, 2.32, *g(.68, 1)), (2.32, capc, *g(.68, 1))],
                    ul, vl, True, SECOND, rg, clear=.045)
    foil_panels(M, f, [(0, capc, -.05, .05)], ul, vl, True, SECOND, rg, clear=.03)
    foil_panels(M, f, [(capc, FIN_H, -1, 1)], ul, vl, True, MAIN, s1=FIN_H, clear=.03)
    foil_core(M, fin_foil(.6), np.linspace(0, 3.0, 8), .97)
    foil_tip(M, f, MAIN)
    s0, s1 = [float(np.interp(1, b[:, 1], b[:, 0])) for b in band]
    for a, b, m in ((0, s0, SECOND), (s0, min(s1, capc), ACCENT), (min(s1, capc), capc, SECOND), (capc, FIN_H, MAIN)):
        if b - a > .01:
            foil_te(M, f, np.linspace(a, b, max(2, int((b - a) / .4) + 1)), m)
    # white light at the back of each tip
    q = f.P(np.array([2.90]), np.array([1.0]))[0]
    M.add(rbox(.05, .07, .09, .015).move(*(q + [0, -.02, 0])), LWHITE, True, .5)
    # root fairing: a hollow curve from the engine skin up to the fin on both sides
    ch = np.linspace(.004, .995, 26)
    ends = []
    c_, s_ = math.cos(math.radians(CANT)), math.sin(math.radians(CANT))
    for sd in (1, -1):
        rows = []
        v = sd * np.sqrt(ch)
        w = .030 + .070 * sstep(0, .22, ch) - .02 * sstep(.8, 1, ch)
        base = f.P(np.zeros(26), v)
        # find where the fin leaves the skin
        h = np.zeros(26)
        for _ in range(12):
            p = f.P(h, v)
            zt = S.P(S.top(p[:, :2])[:, 0], p[:, 1])[:, 2]
            h = h + (zt - p[:, 2])
        top = f.P(h + w, v)
        root = f.P(h, v)
        ft = root + np.stack([sd * w, 0 * w, 0 * w], 1)
        uv = S.top(ft[:, :2])
        foot = S.P(uv[:, 0], uv[:, 1])
        for t in np.linspace(0, 1, 5):
            rows.append((1 - t) ** 2 * top + 2 * t * (1 - t) * root + t * t * foot + np.array([0, 0, .003]))
        ends.append(np.array(rows))
        V = np.vstack(rows)
        T = []
        for i in range(4):
            for j in range(25):
                a, b, c, d = i * 26 + j, i * 26 + j + 1, (i + 1) * 26 + j + 1, (i + 1) * 26 + j
                T += [(a, b, c), (a, c, d)]
        p = Part(V, T, None, None, 60)
        if p.N[:, 2].mean() < 0:
            p.flip()
        M.add(p, MAIN, True, .45)
    for j, d in ((25, -1), (0, 1)):
        V = np.vstack([ends[0][:, j], ends[1][:, j]])
        p = Part(V, [t for i in range(4) for t in ((i, i + 1, i + 6), (i, i + 6, i + 5))], None, None, 60)
        if p.N[:, 1].mean() * d < 0:
            p.flip()
        M.add(p, MAIN, True, .45)


def ventrals(M):
    f = ventral_foil()
    vl = [s_ * math.sqrt(c) for s_ in (-1, 1) for c in (0, .01, .05, .15, .35, .6, .8, 1)]
    ul = [0, .15, .30, .44, .47, .50]
    foil_panels(M, f, [(0, .5, -1, 1)], ul, sorted(set(vl)), True, s1=.50, clear=.03, gap=0)
    foil_te(M, f, np.linspace(0, .5, 3), MAIN)
    foil_tip(M, f, MAIN)


def blade(P, h, c, w=.012, sweep_=.4, down=False):
    """small antenna blade"""
    s_ = -1 if down else 1
    o = [(c / 2, 0), (-c / 2, 0), (-c / 2 - h * sweep_ * .6, h), (c / 2 - h * sweep_ - .02, h)]
    V = [(x, y, z * s_) for x in (-w, w) for y, z in o]
    F = [(0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
    p = Part(V, [t for a, b, c_, d in F for t in ((a, b, c_), (a, c_, d))], None, None, 20)
    ctr = p.V.mean(0)
    fn = np.cross(p.V[p.T[:, 1]] - p.V[p.T[:, 0]], p.V[p.T[:, 2]] - p.V[p.T[:, 0]])
    if (fn * (p.V[p.T].mean(1) - ctr)).sum() < 0:
        p.flip()
    return p.move(*P)


def details(M, S, SF):
    # antenna blades on the spine and belly
    for y, h, c in ((.35, .22, .34), (-1.55, .12, .22)):
        z = max(float(S.P(0, y)[2]), float(CZ(y) + CH(y)))
        M.add(blade((0, y, z - .01), h, c), MAIN, False, .3)
    for y, h, c in ((6.6, .20, .30), (4.7, .14, .24)):
        z = float(SF.P(2.3, y)[2])
        M.add(blade((0, y, z + .01), h, c, down=True), MAIN, False, .3)
    z = float(S.P(UE, .6)[2])
    M.add(blade((0, .6, z + .01), .18, .30, down=True), MAIN, False, .3)
    # sensor pod under the chin
    y = np.linspace(7.95, 6.75, 11)
    r = .13 * np.sin(np.linspace(.35, 2.95, 11)) ** .6
    zc = np.array([float(SF.P(2.3, v)[2]) for v in y]) - .07
    M.add(tube(np.stack([0 * y, y, zc], 1), r, 14), MAIN, False, .55)
    # small probes on the nose sides
    for v, u in ((7.95, 1.0), (7.55, 1.32)):
        p = SF.P(u, v)
        M.add(tube([p, p + [.075, .01, .0], p + [.09, .10, .0]], [.012, .009, .004], 6), METAL, True, .4)
    # fairing beside each nozzle, behind the tailplane shaft
    y = np.linspace(-6.6, -8.12, 9)
    w = np.interp(y, [-8.12, -7.9, -7.25, -6.6], [.012, .035, .075, .06])
    h = np.interp(y, [-8.12, -7.9, -7.25, -6.6], [.025, .06, .115, .10])
    x = np.interp(y, [-8.12, -7.25, -6.6], [2.515, 2.505, 2.48])
    V, T = [], []
    n = 14
    for i in range(9):
        for k in range(n):
            t = 2 * PI * k / n
            V.append((x[i] + w[i] * math.copysign(abs(math.cos(t)) ** .7, math.cos(t)), y[i], HINGE[2] + h[i] * math.copysign(abs(math.sin(t)) ** .7, math.sin(t))))
    for i in range(8):
        for k in range(n):
            a, b, c, d = i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k
            T += [(a, b, c), (a, c, d)]
    T += [(8 * n, 8 * n + k, 8 * n + k + 1) for k in range(1, n - 1)]
    p = Part(V, T, None, None, 50)
    if (p.N[:, 0] * (p.V[:, 0] - 2.5)).sum() < 0:
        p.flip()
    M.add(p, METAL, True, .5)
    # arresting hook lying in the tunnel
    zb = lambda v: float(DB(v))
    pts = [(0, -4.6, zb(-4.6) - .03), (0, -5.2, zb(-5.2) - .10), (0, -7.9, zb(-7.9) - .13)]
    M.add(rod(pts[1], pts[2], .036, 10, step=.6), METAL, False, .3)
    M.add(tube([pts[0], pts[1], (0, -5.35, pts[1][2])], [.03, .055, .04], 10), METAL, False, .4)
    M.add(tube([pts[2], (0, -8.05, pts[2][2] - .03), (0, -8.13, pts[2][2] + .01), (0, -8.12, pts[2][2] + .06)], [.036, .055, .045, .02], 10), METAL, False, .25)


def build():
    M = Mesh(21)
    S, SF, SB = lofts()
    print('lofts %.1fs' % (time.time() - T0))
    n = 0

    def tick(nm):
        nonlocal n
        t = M.tris()
        print('  %-10s %6d tris  %.1fs' % (nm, t - n, time.time() - T0))
        n = t
    body_skin(M, S); tick('body')
    body_back(M, S)
    intake(M, S); tick('intake')
    front_skin(M, SF); tick('front')
    canopy(M, S, SF); tick('canopy')
    beaver_skin(M, SB); tick('beaver')
    fins(M, S); tick('fins')
    ventrals(M)
    details(M, S, SF); tick('details')
    nozzle(M); tick('nozzles')
    W, H = Mesh(5), Mesh(6)
    wing(W)
    stab(H)
    return M, W, H, lod(S, SF, SB)


def lod(S, SF, SB):
    """the whole jet, wings spread, for far away"""
    M = Mesh(2)
    us = np.array([0, .36, .62, 1.05, 1.6, 2.2, UA - .2, UA, UA + .3, UK, .5 * (UK + UB_), UB_ - .1, UC_ + .1, UD, UE])
    ys = np.array([3.45, 2.6, 1.3, .05, -.55, -1.6, -2.9, -4.1, -4.9, -5.7, -6.42])[::-1]
    M.add(sheet_uv(S, us, ys), MAIN, True, .5)
    j = 3
    M.add(sheet_uv(S, us[:j + 1], np.array([YB, -6.42])), MAIN, True, .5)
    M.add(sheet_uv(S, us[j:-1], np.array([YB, -6.42])), METAL, True, .5)
    M.add(sheet_uv(S, us[-2:], np.array([YB, -6.42])), MAIN, True, .5)
    M.add(sheet_uv(SF, np.linspace(0, 2.3, 6), np.array([3.4, 5.2, 7.0, 8.35])), MAIN, True, .5)
    M.add(sheet_uv(SF, np.linspace(0, 2.3, 5), np.array([8.35, 9.3, 10.05])), MATT, True, .5)
    M.add(sheet_uv(SB, np.array([0, .45, .74, .96, 1.25, 1.7]), np.array([-8.38, YB + .1])), MAIN, True, .5)
    y0 = 3.0
    x0, x1 = float(NX(y0) - NW(y0)), float(NX(y0) + NW(y0))
    z0, z1 = float(NZ(y0) - NH(y0)), .42
    V = [(x, float(lip_y(z)) - .02, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
    p = Part(V, [(0, 2, 1), (0, 3, 2)], None, None, 60)
    M.add(p if p.N[0, 1] > 0 else p.flip(), HOLLOW, True, .5)
    C = Canopy()
    M.add(sheet_uv(C, np.linspace(-1, 1, 6), np.array([2.5, 4.0, 5.2, 6.1, 6.9])), GLASS, False, .5)
    M.add(sheet_uv(C, np.linspace(-1, 1, 6), np.array([-.4, 1.0, 2.5])), MAIN, False, .5)
    vs = np.array([-1, -.6, -.2, 0, .2, .6, 1])
    f = fin_foil()
    M.add(f.grid([0, 1.6], vs), SECOND, True, .5)
    M.add(f.grid([1.6, 2.4], vs), ACCENT, True, .5)
    M.add(f.grid([2.4, 2.8], vs), SECOND, True, .5)
    M.add(f.grid([2.8, FIN_H], vs), MAIN, True, .5)
    p = wing_foil().grid([WX0 + .4, 6.0, 9.2, WX1], vs)
    p.V = p.V + PIV
    M.add(p, MAIN, True, .5)
    p = stab_foil().grid([.02, 2.1, 2.45], vs)
    p.V = p.V + HINGE
    M.add(p, MAIN, True, .5)
    nozzle(M, True)
    return M


def left(M):
    """own left-hand geometry"""
    L = Mesh(9)
    for p, m, b in M.parts:
        L.parts.append((p.mirx(), LRED if m == LGREEN else m, (b * 7.31 + .37) % 1 if m == MAIN else b))
    return L


def swept_tip():
    a = math.radians(-SWEEP)
    x, y = 9.75 - PIV[0], -3.2 - PIV[1]
    return PIV[0] + x * math.cos(a) - y * math.sin(a)


def extras():
    tip = [WX1 - PIV[0], float(w_te(WX1 - .02)) - PIV[1], -(WX1 - PIV[0]) * AN]
    zt = FIN_Z + FIN_H * math.cos(math.radians(CANT))
    m = lambda p: [-p[0], p[1], p[2]]
    noz = [XN, YB - AX, ZN]
    return {'half': [WX1, round((zt + 1.45) / 2, 3), 9.6],
            'nozzles': [{'p': g3(m(noz)), 'r': .67}, {'p': g3(noz), 'r': .67}],
            'tips': [g3(m(tip)), g3(tip)],
            'pivots': {'l': g3(m(PIV)), 'r': g3(PIV)},
            'hinges': {'l': g3(m(HINGE)), 'r': g3(HINGE)},
            'sweep': SWEEP}


def wear(nm, V, N, T, I, B, ao):
    """light wear on panel edges in patches, stronger on the edges that meet the air first"""
    w = edge_wear(V, N, T, B, ao)
    f = lambda k, p: np.sin(V @ np.array([k * 1.0, k * .83, k * 1.27]) + p + 2 * np.sin(V @ np.array([-k * .61, k * .47, k * .9]) + p * 2))
    patch = np.clip(.5 + .5 * (f(1.7, 1.1) * .6 + f(5.3, 2.0) * .5), 0, 1)
    w = w * (.10 + .55 * patch ** 2)
    x, y = np.abs(V[:, 0]), V[:, 1]
    le = np.zeros(len(V))
    if nm[:4] == 'wing':
        le = 1 - sstep(.0, .09, w_le(x + PIV[0]) - PIV[1] - y)
    elif nm[:4] == 'stab':
        le = 1 - sstep(.0, .07, st_le(x) - HINGE[1] - y)
    else:
        s_ = (V[:, 2] - FIN_Z) / math.cos(math.radians(CANT))
        fin = (s_ > .15) & (np.abs(x - FIN_X - s_ * math.sin(math.radians(CANT))) < .14) & (y < -2.8)
        le = np.where(fin, 1 - sstep(0, .06, fin_le(s_) - y), 0)
        glove = (y > -.2) & (y < 3.2) & (np.abs(V[:, 2] - .34) < .1)
        le = np.maximum(le, np.where(glove, 1 - sstep(0, .06, edge_x(y) - x), 0))
        lip = (np.abs(y - lip_y(V[:, 2])) < .03) & (x > .95) & (x < 2.05) & (V[:, 2] < .46)
        le = np.maximum(le, lip * 1.0)
    w = np.maximum(w, le * (.30 + .45 * patch))
    w[np.isin(I, [GLASS, DISC, LRED, LGREEN, LWHITE, SEAL, HOLLOW])] = 0
    return w


def bake(M, W, H, L, quick):
    body, wr, sr, wl, sl = soup(M), soup(W), soup(H), soup(left(W)), soup(left(H))
    lod = soup(L)
    out = []
    z = np.zeros(3)
    piv = {'wing_r': PIV, 'wing_l': PIV * [-1, 1, 1], 'stab_r': HINGE, 'stab_l': HINGE * [-1, 1, 1]}
    tb = None if quick else bvh_of([shift(body, 0)])
    for nm, s_ in (('body', body), ('wing_l', wl), ('wing_r', wr), ('stab_l', sl), ('stab_r', sr), ('lod', lod)):
        V, N, T, I, B = s_
        if quick:
            ao, w = np.ones(len(V)), np.zeros(len(V))
        elif nm == 'body':
            ao = bake_ao(V, N, tb)
            w = wear(nm, V, N, T, I, B, ao)
        elif nm == 'lod':
            ao = bake_ao(V, N, bvh_of([shift(lod, 0)]), 48)
            w = np.zeros(len(V))
        else:
            o = piv[nm]
            if nm[:4] == 'wing':        # the wing moves, so the body may not leave a fixed shadow on it: only a soft ring round the pivot
                ao = bake_ao(V, N, bvh_of([shift(s_, 0)]), 48) * (.62 + .38 * sstep(.55, 1.05, np.hypot(V[:, 0], V[:, 1])))
            else:
                ao = bake_ao(V + o, N, bvh_of([shift(s_, o), shift(body, 0)]), 48)
            w = wear(nm, V, N, T, I, B, ao)
        out.append((nm, V, N, T, I, B, ao, w))
        print('  %-7s %6d tris %6d verts  %.1fs' % (nm, len(T), len(V), time.time() - T0), flush=True)
    export('player', out, extras())
    tot = sum(len(p[3]) for p in out if p[0] != 'lod')
    print('EXPORT player total', tot, 'lod', len(lod[2]), 'swept half span %.2f' % swept_tip())
    if not quick:
        to_blend('player', out, piv)


if __name__ == '__main__':
    M, W, H, L = (*rough(), rough()[0]) if ROUGH else build()
    bake(M, W, H, L, ROUGH or NOAO)
