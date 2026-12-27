"""Small mustard jet with twin tail booms: a pod in the middle, an engine in each boom and a tail bridge
between two fins that lean in, so from behind it is an open gate."""
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit_rivals import *

BX, BZ = 2.4, -.06          # boom centre line
NZ = (BX, -6.35, BZ + .04)


def build(M):
    W = lambda c, a, b: np.where(c, a, b)

    # ---- pod
    def pod_paint(th, y):
        m = np.full(len(y), MAIN)
        m = np.where((y > 4.15) & (th > 12) & (th < 168), MATT, m)
        return np.where(y > 5.05, MATT, m)
    body = hull(w=[(-3.5, .04), (-3.2, .13), (-2.2, .36), (-.8, .60), (1.0, .70), (2.8, .68), (4.1, .52), (4.9, .33), (5.4, .16), (5.6, .03)],
                t=[(-3.5, .04), (-3.2, .13), (-2.2, .38), (-.8, .70), (.6, .86), (2.4, .74), (4.1, .46), (4.9, .28), (5.4, .13), (5.6, .03)],
                b=[(-3.5, .04), (-3.2, .13), (-2.2, .34), (-.8, .56), (1.0, .68), (2.8, .68), (4.1, .54), (4.9, .34), (5.4, .16), (5.6, .03)],
                zc=[(-3.5, .30), (-2.2, .22), (0, .1), (3, .06), (5.6, -.06)], nt=2.1, nb=2.5, y=(-3.5, 5.6), step=.42,
                yb=[-2.3, -.9, .45, 1.9, 3.1, 4.15, 5.05], thb=[-52, 12, 58, 122, 168, 232], ky=[], kth=[12, 168],
                lys=[-2.2, -.6, 1.0, 2.8, 4.15, 5.05], paint=pod_paint, seed=0)
    M.add(body)
    M.add(hull(w=[(.05, .05), (.5, .30), (1.4, .47), (2.6, .47), (3.5, .34), (4.0, .16), (4.15, .03)],
               t=[(.05, .04), (.5, .36), (1.3, .66), (2.2, .72), (3.1, .56), (3.8, .22), (4.15, .03)], b=.3,
               zc=[(.05, .78), (1.5, .72), (2.6, .66), (4.15, .46)], nt=2.0, y=(.05, 4.15), step=.34, n=20,
               ky=[.95, 1.03, 2.22, 2.32, 3.32, 3.4], kth=[8, 172], lys=[1.3, 2.2, 3.2],
               paint=lambda th, y: W(((th > 8) & (th < 172)) & ~(((y > .95) & (y < 1.03)) | ((y > 2.22) & (y < 2.32)) | ((y > 3.32) & (y < 3.4)) | (y < .5)),
                                     GLASS, MAIN), seed=0))
    M.add(pod((0, -3.5, .30), .07, .07, .16, WHITE))

    # ---- wing: thick and straight, the outer panels bend up at the booms
    def wp(t, q, s):
        m = np.full(len(t), MAIN)
        m = W((t > 5.55), SECOND, m)
        return W((t > 4.85) & (t < 5.3), ACCENT, m)
    sta = [[0, 0, 1.42, .02, 0, -1.28, .02, .42], [BX, BX, 1.42, .02, BX, -1.28, .02, .40],
           [6.25, 6.25, .86, .46, 6.25, -.72, .46, .20], [6.5, 6.5, .55, .485, 6.5, -.70, .485, .14]]
    M.add(wing(sta, tb=[.75, 1.6, 3.3, 4.2, 4.85, 5.3, 5.55], qb=[.055, .30, .60], kt=[4.85, 5.3, 5.55],
               surfs=[(.85, 1.82, .73), (3.05, 4.55, .73), (4.6, 6.1, .73)], paint=wp, step=.75, seed=0), mirror=True)
    M.add(pod((6.5, .1, .485), .055, .06, .30, GREEN), mirror=True)

    # ---- booms with an engine each
    def bp(th, y):
        m = np.full(len(y), MAIN)
        m = W(y < -4.55, SECOND, m)
        return W((y > -3.0) & (y < -2.55), ACCENT, m)
    M.add(nacelle(BX, BZ, [(-5.85, .455), (-5.0, .46), (-3.0, .45), (-1, .50), (.8, .56), (1.9, .54), (2.55, .46)], y=(-5.85, 2.55), sq=1.12,
                  yb=[-4.55, -3.0, -2.55, -1.35, 0.0, 1.45, 2.2], thb=[-40, 40, 90, 140, 220], ky=[-4.55, -3.0, -2.55],
                  lys=[-4.4, -1, 1.5], paint=bp, lip=SECOND, seed=0, step=.6), mirror=True)
    M.add(nozzle(NZ, .37, .47, .55, petals=14, base=MAIN), mirror=True)

    # ---- fins lean inwards and carry the tail bridge
    top = np.array([BX - .42, 0, 2.62])
    lean = nrm(np.array([2.3, 0, .42]))
    fp = lambda t, q, s: W(t > 2.2, ACCENT, np.full(len(t), SECOND))
    M.add(wing([[0, BX, -3.10, .25, BX, -5.75, .25, .30], [.35, BX - .06, -3.75, .58, BX - .06, -5.80, .58, .27],
                [2.42, top[0], -4.72, top[2], top[0], -6.20, top[2], .19]], nd=lean, tb=[.9, 1.6, 2.2], qb=[.06, .45], kt=[2.2],
               surfs=[(.5, 1.72, .68)], paint=fp, step=.6), mirror=True)
    M.add(wing([[0, 0, -4.70, 2.30, 0, -6.10, 2.30, .24], [2.06, 2.06, -4.70, 2.30, 2.06, -6.10, 2.30, .24]], tb=[.05, 1.05], qb=[.06, .4],
               surfs=[(.04, 1.86, .62)], paint=lambda t, q, s: np.full(len(t), SECOND), step=.7), mirror=True)
    M.add(pod((top[0], -5.9, top[2] + .02), .05, .05, .2, WHITE), mirror=True)

    # ---- small things
    if not Q.lod:
        blade(M, 0, -.55, .82, .26, .30)
        blade(M, 0, 1.6, -.62, .2, .26, up=(0, 0, -1))
        M.add(door(body.P, 200, 222, -.3, .35, (0, 0, 0), du=.5, dv=.02, pan=1), mirror=True)
        M.add(door(body.P, 146, 166, -.75, -.1, (0, 0, 0), du=.5, dv=.02, pan=2), mirror=True)
        M.add(hull(w=[(5.5, .02), (6.1, .012)], t=[(5.5, .02), (6.1, .012)], b=[(5.5, .02), (6.1, .012)], zc=-.06, y=(5.5, 6.1), n=6, step=1,
                   paint=lambda th, y: np.full(len(y), MATT)))


finish('trainer', build, [((-NZ[0], NZ[1], NZ[2]), .37), (NZ, .37)], ((-6.5, -.70, .485), (6.5, -.70, .485)), seed=11, quick=quick())
