# The picture atlas for the city: 16 rooms seen in exact one-point perspective through a window, 12 pieces of furniture on
# clear backgrounds, and 8 trees and bushes.
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P blender/rooms.py -- <work folder> [names...]
#   python3 blender/rooms.py <work folder>          packs the renders into assets/tex/rooms.webp
# Room pictures: the window is 8.5 x 4.8 m and fills the frame, the camera stands 7 m in front of it, the room is 7 m deep. So a
# point at depth z lands at 7/(7+z) of its place on the window, which is all the shader needs to put the picture back on the walls.
# Colours are saved as square roots. Plants: red = lit by the sky, green = lit by lamps at their feet, blue = leaf colour variation.
import sys, os, math, random
ROOMS = ['living', 'study', 'desks', 'openoffice', 'library', 'kitchen', 'gym', 'cafe', 'bedroom', 'meeting', 'lobby', 'music', 'dining', 'lab', 'loft', 'atrium']
CARDS = ['c_sofa', 'c_plant', 'c_lamp', 'c_armchair', 'c_desk', 'c_chair', 'c_table', 'c_case', 'c_bed', 'c_tread', 'c_bar', 'c_easel']
PLANTS = ['p_tree1', 'p_tree2', 'p_slim', 'p_top1', 'p_bush1', 'p_bush2', 'p_bush3', 'p_top2']
W, H = 512, 288
try: import bpy
except ImportError: bpy = None

if bpy is None:                                                                 # ---------- pack
    import numpy as np; from PIL import Image
    d = sys.argv[1]; out = []
    def shrink(a, w, h): return a.reshape(h, a.shape[0] // h, w, a.shape[1] // w, a.shape[2]).mean((1, 3))
    def bleed(a):                                                               # spread leaf and furniture colour into the clear part, so edges stay clean when shrunk
        c = a[..., :3] * a[..., 3:]; w = a[..., 3:].copy(); full = np.where(w > .02, c / np.maximum(w, 1e-4), 0); m = (w > .02).astype(float); q, k = full * m, m
        for _ in range(24):
            s = sum(np.roll(q, o, (0, 1)) for o in [(1, 0), (-1, 0), (0, 1), (0, -1)]); t = sum(np.roll(k, o, (0, 1)) for o in [(1, 0), (-1, 0), (0, 1), (0, -1)]); new = (k < .5) & (t > .5); q = np.where(new, s / np.maximum(t, 1), q); k = np.where(new, 1, k)
        return np.concatenate([q, w], -1)
    for n in ROOMS:
        f = f'{d}/{n}.npy'; a = shrink(np.load(f)[..., :3], W, H) if os.path.exists(f) else np.full((H, W, 3), .2); out.append(np.concatenate([np.sqrt(np.clip(a, 0, 1)), np.ones((H, W, 1))], -1))
    half = []
    for n in CARDS + PLANTS:
        f = f'{d}/{n}.npy'
        if not os.path.exists(f): half.append(np.zeros((H, W // 2, 4))); continue
        a = bleed(shrink(np.load(f), W // 2, H)); a[..., :3] = np.sqrt(np.clip(a[..., :3], 0, 1)); a[..., 3] = np.maximum(a[..., 3], .004); half.append(a)   # never fully clear, or the browser throws the colour away
    for i in range(0, len(half), 2): out.append(np.concatenate(half[i:i + 2], 1))
    img = (np.clip(np.concatenate(out), 0, 1) * 255 + .5).astype(np.uint8); os.makedirs('assets/tex', exist_ok=True)
    Image.fromarray(img, 'RGBA').save('assets/tex/rooms.tmp.webp', quality=88, method=5, exact=True); os.replace('assets/tex/rooms.tmp.webp', 'assets/tex/rooms.webp')
    print('rooms.webp', img.shape, os.path.getsize('assets/tex/rooms.webp') // 1024, 'KB'); sys.exit()

import numpy as np
from mathutils import Vector, Matrix
work = sys.argv[sys.argv.index('--') + 1]; only = sys.argv[sys.argv.index('--') + 2:]; os.makedirs(work, exist_ok=True)
sc = bpy.context.scene; R = random.Random(4)

# ---------- small kit
MAT = {}
def mat(c, rough=.6, metal=0, emit=0, name=None):
    k = (tuple(c), rough, metal, emit)
    if k in MAT: return MAT[k]
    m = bpy.data.materials.new('m'); m.use_nodes = True; b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'); b.inputs['Base Color'].default_value = (*c, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if emit: b.inputs['Emission Color'].default_value = (*c, 1); b.inputs['Emission Strength'].default_value = emit
    MAT[k] = m; return m
def obj(me, m, loc=(0, 0, 0), rot=0):
    o = bpy.data.objects.new('o', me); o.location = loc; o.rotation_euler[2] = rot; me.materials.append(m); sc.collection.objects.link(o); return o
class At:                                                                       # a place to put furniture: position and turn
    def __init__(s, x=0, y=0, z=0, r=0, k=None): s.m = Matrix.Translation((x, y, z)) @ Matrix.Rotation(r, 4, 'Z') @ Matrix.Scale(k or FS, 4)
FS = 1.                                                                         # furniture is drawn a little large, so it reads on a phone
O = At()
def box(x0, x1, y0, y1, z0, z1, m, bev=0, at=O, seg=3):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]; f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    me = bpy.data.meshes.new('b'); me.from_pydata(v, [], f); me.update(); o = obj(me, m); o.matrix_world = at.m
    if bev: b = o.modifiers.new('b', 'BEVEL'); b.width = bev; b.segments = seg; me.shade_smooth()
    return o
def cyl(x, y, z0, z1, r, m, r2=None, n=28, at=O, cap=True):
    r2 = r if r2 is None else r2; v = []; f = []
    for i in range(n): a = i / n * math.tau; v += [(x + math.cos(a) * r, y + math.sin(a) * r, z0), (x + math.cos(a) * r2, y + math.sin(a) * r2, z1)]
    for i in range(n): j = (i + 1) % n; f.append((2 * i, 2 * j, 2 * j + 1, 2 * i + 1))
    if cap: f += [tuple(2 * i for i in reversed(range(n))), tuple(2 * i + 1 for i in range(n))]
    me = bpy.data.meshes.new('c'); me.from_pydata(v, [], f); me.update(); o = obj(me, m); o.matrix_world = at.m; return o
def ball(x, y, z, r, m, at=O, sz=1):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=r); o = bpy.context.object; o.data.shade_smooth(); o.data.materials.append(m); o.matrix_world = at.m @ Matrix.Translation((x, y, z)) @ Matrix.Diagonal((1, 1, sz, 1)); return o
def area(x, y, z, sx, sy, p, c=(1, .72, .42), rx=0, ry=0):
    l = bpy.data.lights.new('l', 'AREA'); l.shape = 'RECTANGLE'; l.size = sx; l.size_y = sy; l.energy = p; l.color = c; o = bpy.data.objects.new('l', l); o.location = (x, y, z); o.rotation_euler = (rx, ry, 0); sc.collection.objects.link(o); return o
def point(x, y, z, p, c=(1, .62, .30), r=.12, at=O):
    l = bpy.data.lights.new('l', 'POINT'); l.energy = p; l.color = c; l.shadow_soft_size = r; o = bpy.data.objects.new('l', l); o.matrix_world = at.m @ Matrix.Translation((x, y, z)); sc.collection.objects.link(o)

WOOD, DARKW, WHITE, BLACK, CREAM = (.30, .155, .07), (.095, .048, .024), (.72, .69, .64), (.018, .018, .02), (.62, .52, .40)
BULB = lambda e=9: mat((1, .74, .42), emit=e); STEEL = lambda: mat((.5, .5, .52), .3, 1)
def leaves(n, blob, size, m, seed=1, up=.35, at=O, droop=0):                     # a cloud of single leaves around some blobs (x,y,z,r)
    rg = np.random.default_rng(seed); bl = np.array(blob, float); k = rg.choice(len(bl), n, p=bl[:, 3] ** 2 / (bl[:, 3] ** 2).sum()); d = rg.normal(size=(n, 3)); d /= np.linalg.norm(d, axis=1)[:, None]; c = bl[k, :3] + d * bl[k, 3:4] * (rg.random((n, 1)) ** .28) * [1, 1, .8]
    nn = d + rg.normal(size=(n, 3)) * .55 + [0, 0, up]; nn /= np.linalg.norm(nn, axis=1)[:, None]; t = np.cross(nn, rg.normal(size=(n, 3))); t /= np.linalg.norm(t, axis=1)[:, None]; t[:, 2] -= droop; b = np.cross(nn, t); s = size * (.6 + .8 * rg.random((n, 1)))
    V = np.stack([c - t * s, c + b * s * .42 - t * s * .1, c + t * s, c - b * s * .42 - t * s * .1], 1).reshape(-1, 3); F = np.arange(n * 4).reshape(n, 4); me = bpy.data.meshes.new('leaf'); me.from_pydata(V.tolist(), [], F.tolist()); me.update()
    a = me.attributes.new('tone', 'FLOAT', 'FACE'); a.data.foreach_set('value', rg.random(n)); o = obj(me, m); o.matrix_world = at.m; return o
def leafmat():
    if 'leaf' in MAT: return MAT['leaf']
    m = bpy.data.materials.new('leaf'); m.use_nodes = True; nt = m.node_tree; b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'); at = nt.nodes.new('ShaderNodeAttribute'); at.attribute_name = 'tone'; r = nt.nodes.new('ShaderNodeValToRGB'); r.color_ramp.elements[0].color = (.018, .055, .012, 1); r.color_ramp.elements[1].color = (.10, .19, .04, 1); nt.links.new(at.outputs['Fac'], r.inputs['Fac']); nt.links.new(r.outputs['Color'], b.inputs['Base Color']); b.inputs['Roughness'].default_value = .45; MAT['leaf'] = m; return m
def plant(x, y, h, z=0, pot=.26, seed=3, at=O, c=(.55, .53, .50)):
    h *= 1 + (FS - 1) * .6; pot *= FS
    cyl(x, y, z, z + h * .24, pot * .78, mat(c, .5), pot, at=at); r = random.Random(seed)
    for i in range(7): a = r.random() * 6.28; box(x - .012, x + .012, y - .012, y + .012, z + h * .2, z + h * .72, mat((.10, .07, .035)), at=at)
    big = h > 4; leaves(1500 if big else 420, [(x + math.cos(a) * h * .15, y + math.sin(a) * h * .15, z + h * q, h * .19) for a, q in [(0, .55), (2.1, .62), (4.2, .58), (1, .8), (3.6, .84)]], h * (.042 if big else .078), leafmat(), seed, at=at, droop=.35)

# ---------- furniture
def cushion(x, y, z, s, c, at=O, r=.25): o = box(-s / 2, s / 2, -.09, .09, -s / 2, s / 2, mat(c, .9), .08, seg=4); o.matrix_world = at.m @ Matrix.Translation((x, y, z)) @ Matrix.Rotation(r, 4, 'X'); return o
def sofa(at, w=2.8, c=CREAM, cc=((.55, .20, .09), (.75, .68, .56))):             # faces -Y
    m = mat(c, .95); box(-w / 2, w / 2, -.45, .5, .12, .42, m, .06, at); n = 3 if w > 2.2 else 1; iw = (w - .44) / n
    for i in range(n): x = -w / 2 + .22 + i * iw; box(x + .01, x + iw - .01, -.48, .22, .40, .60, m, .07, at); box(x + .01, x + iw - .01, .14, .42, .56, 1.02, m, .09, at)
    for k in (-1, 1): box(k * w / 2 - (.24 if k > 0 else 0), k * w / 2 + (.24 if k < 0 else 0), -.45, .5, .12, .70, m, .08, at)
    box(-w / 2, w / 2, .34, .52, .12, .92, m, .08, at)
    if n > 1: cushion(-w / 2 + .52, .02, .82, .46, cc[0], at); cushion(w / 2 - .52, .02, .82, .46, cc[1], at); cushion(w / 2 - .92, .0, .80, .40, cc[0], at)
    else: cushion(0, .02, .80, .40, cc[0], at)
def lampfloor(x, y, h=1.75, at=O, p=60):
    if FS != 1: at = At(x, y); x = y = 0; h /= 1.12
    cyl(x, y, 0, .03, .17, mat(BLACK, .4), at=at); cyl(x, y, 0, h - .3, .018, mat(BLACK, .4), at=at); cyl(x, y, h - .36, h, .29, mat((1, .70, .36), emit=5), .21, at=at, cap=False); point(x, y, h - .5, p * .5, at=at); point(x, y, h + .15, p * .5, at=at)
def lamptable(x, y, z, at=O, p=30):
    if FS != 1 and at is O: at = At(x, y, z * FS); x = y = z = 0
    cyl(x, y, z, z + .28, .05, mat((.35, .2, .1), .3), .03, at=at); cyl(x, y, z + .26, z + .52, .19, mat((1, .70, .36), emit=5), .13, at=at, cap=False); point(x, y, z + .7, p, at=at)
def pendant(x, y, z, r=.32, H=4.8, e=9, p=50): cyl(x, y, z + r * .5, H, .012, mat(BLACK)); cyl(x, y, z, z + r * .6, r, mat((.03, .03, .032), .35), r * .35, cap=False); ball(x, y, z + r * .12, r * .42, BULB(e)); point(x, y, z - .15, p)
def table(at, w=2, d=.95, h=.74, m=None): m = m or mat(WOOD, .35); box(-w / 2, w / 2, -d / 2, d / 2, h - .05, h, m, .01, at); [box(sx * (w / 2 - .08) - .03, sx * (w / 2 - .08) + .03, sy * (d / 2 - .08) - .03, sy * (d / 2 - .08) + .03, 0, h - .05, mat(BLACK, .4), 0, at) for sx in (-1, 1) for sy in (-1, 1)]
def chair(at, c=(.10, .09, .085)): m = mat(c, .7); box(-.23, .23, -.22, .22, .42, .48, m, .02, at); box(-.23, .23, .17, .22, .48, .92, m, .02, at); [box(x - .018, x + .018, y - .018, y + .018, 0, .42, mat(BLACK, .4), 0, at) for x in (-.2, .2) for y in (-.19, .19)]
def officechair(at, c=(.03, .03, .035)): m = mat(c, .7); box(-.27, .27, -.26, .26, .46, .56, m, .04, at); box(-.25, .25, .22, .29, .62, 1.22, m, .05, at); cyl(0, 0, .1, .46, .03, STEEL(), at=at); [cyl(math.cos(a) * .24, math.sin(a) * .24, 0, .08, .05, mat(BLACK), at=at) for a in (0, 1.257, 2.513, 3.77, 5.03)]
def screen(at, z=.74, w=.72, c=(.32, .55, 1.0), e=2.4):
    box(-w / 2, w / 2, -.02, .02, z + .16, z + .60, mat(BLACK, .3), .008, at); box(-w / 2 + .02, w / 2 - .02, -.026, -.021, z + .18, z + .58, mat(c, emit=e), 0, at); box(-.03, .03, .0, .04, z, z + .2, mat(BLACK), 0, at); box(-.12, .12, -.08, .1, z, z + .015, mat(BLACK), 0, at)
    for i in range(4): x = -w / 2 + .06; box(x, x + w * (.25 + .5 * R.random()), -.030, -.027, z + .24 + i * .08, z + .27 + i * .08, mat((.85, .93, 1.0), emit=3.2), 0, at)
def desk(at, w=1.8, screens=2): table(at, w, .8, .74, mat((.42, .27, .15), .4)); [screen(At2(at, (i - (screens - 1) / 2) * .78, .12), .74) for i in range(screens)]; box(-.24, .24, -.24, -.08, .74, .765, mat((.6, .6, .62)), 0, at)
def At2(a, x, y, z=0, r=0): b = At(); b.m = a.m @ Matrix.Translation((x, y, z)) @ Matrix.Rotation(r, 4, 'Z'); return b
def shelf(x0, x1, y, z0, z1, d=.36, nz=6, nx=3, side=0, lit=True, m=None, fill=.85):  # against the back wall (side 0), left (-1) or right (1)
    m = m or mat(DARKW, .5); a = At(0, 0, 0, 0) if side == 0 else None; r = random.Random(int((x0 + x1 + y) * 97) + nz)
    def b(u0, u1, v0, v1, a0, a1, mm):
        if side == 0: box(u0, u1, y - v1, y - v0, a0, a1, mm)
        else: X = y; box(*(sorted((X - side * v0, X - side * v1))), u0, u1, a0, a1, mm)
    cols = [(.45, .10, .06), (.10, .17, .28), (.62, .50, .32), (.12, .22, .13), (.70, .62, .50), (.30, .12, .08), (.55, .32, .10), (.05, .06, .09), (.66, .27, .10)]
    b(x0, x1, 0, .03, z0, z1, m); hh = (z1 - z0) / nz; ww = (x1 - x0) / nx
    for i in range(nz + 1): b(x0, x1, 0, d, z0 + i * hh - .02, z0 + i * hh + .02, m)
    for i in range(nx + 1): b(x0 + i * ww - .02, x0 + i * ww + .02, 0, d, z0, z1, m)
    for i in range(nz):
        if lit: b(x0 + .03, x1 - .03, d - .06, d - .03, z0 + (i + 1) * hh - .045, z0 + (i + 1) * hh - .025, mat((1, .66, .30), emit=7))
        for j in range(nx):
            u = x0 + j * ww + .04
            while u < x0 + (j + 1) * ww - .06:
                if r.random() > fill: u += .12 + r.random() * .25; continue
                t = .035 + r.random() * .05; b(u, min(u + t, x0 + (j + 1) * ww - .03), .05, d * (.6 + .25 * r.random()), z0 + i * hh + .02, z0 + i * hh + hh * (.55 + .3 * r.random()), mat(r.choice(cols), .7)); u += t + .004
def art(x, z, w, h, y=6.97, side=0, seed=1, X=4.25):
    r = random.Random(seed); f = mat(BLACK, .4)
    def b(u0, u1, a0, a1, e, m):
        if side == 0: box(u0, u1, y - e, y, a0, a1, m)
        else: box(*sorted((side * X, side * (X - e))), u0, u1, a0, a1, m)
    b(x - w / 2 - .04, x + w / 2 + .04, z - h / 2 - .04, z + h / 2 + .04, .03, f); pal = r.choice([[(.75, .70, .60), (.70, .22, .08), (.10, .14, .22)], [(.10, .20, .30), (.80, .55, .18), (.70, .66, .58)], [(.72, .68, .62), (.08, .08, .09), (.62, .38, .12)]]); b(x - w / 2, x + w / 2, z - h / 2, z + h / 2, .034, mat(pal[0], .8))
    b(x - w / 2, x - w * .05, z - h / 2, z + h * .1, .036, mat(pal[1], .8)); b(x - w * .15, x + w * .35, z - h * .05, z + h * .35, .038, mat(pal[2], .8))
def rug(x0, x1, y0, y1, c): box(x0, x1, y0, y1, 0, .02, mat(c, 1)); box(x0 + .12, x1 - .12, y0 + .12, y1 - .12, .018, .026, mat(tuple(v * .72 for v in c), 1))
def shell(wall=(.52, .42, .31), floor=(.24, .13, .062), ceil=(.62, .57, .50), k=1, side=None, lights=1, p=150, c=(1, .70, .40), cove=True, frough=.35):
    w, h, d = 4.25 * k, 4.8 * k, 7 * k; t = .1; box(-w, w, -.02, d, -t, 0, mat(floor, frough)); box(-w, w, -.02, d, h, h + t, mat(ceil, .9)); box(-w, w, d, d + t, 0, h, mat(wall, .9)); s = side or wall; box(-w - t, -w, -.02, d, 0, h, mat(s, .9)); box(w, w + t, -.02, d, 0, h, mat(s, .9))
    for i in range(1, 7): box(-w, w, d * i / 7 - .006, d * i / 7 + .006, 0, .003, mat(tuple(v * .5 for v in floor), .6))
    box(-w, w, d - .03, d, 0, .14, mat((.4, .36, .3)))
    if cove: e = mat((1, .70, .38), emit=9); box(-w + .1, w - .1, d - .14, d - .08, h - .10, h - .05, e); box(-w + .08, -w + .14, .2, d - .1, h - .10, h - .05, e); box(w - .14, w - .08, .2, d - .1, h - .10, h - .05, e)
    for i in range(lights): area(0, d * (i + .5) / lights, h - .06, w * 1.3, d / lights * .55, p * k * k / lights, c)
def spots(n, k=1, ys=(1.6, 4.2), H=4.8):
    for y in ys:
        for i in range(n): x = (-4.25 + 8.5 * (i + .5) / n) * k; cyl(x, y * k, H * k - .03, H * k - .005, .09 * k, BULB(14)); point(x, y * k, H * k - .25, 26 * k * k, (1, .72, .42), .08)

# ---------- the sixteen rooms (x -4.25..4.25, y 0 window .. 7 back wall, z 0..4.8)
def living(): shell(); rug(-2.6, 2.4, 2.2, 5.6, (.62, .50, .36)); sofa(At(-.2, 5.7), 3.6); table(At(-.2, 3.9), 1.5, .8, .38); lampfloor(-3.2, 5.8, 2.1, p=110); lampfloor(3.0, 5.7, 2.0, p=90); art(-.2, 2.9, 2.6, 1.5, seed=2); plant(3.6, 3.4, 2.2, seed=5); art(3.6, 2.4, 1.6, 1.4, side=-1, seed=4); shelf(1.6, 5.4, -4.25, .1, 2.9, side=-1, nz=5, nx=3); sofa(At(3.3, 3.0, 0, -1.57), 1.1, (.30, .12, .05)); spots(3)
def study(): shell((.30, .19, .11), (.17, .085, .04)); shelf(-4.1, 4.1, 7, .1, 4.4, nz=8, nx=6); sofa(At(-1.2, 4.7), 2.8, (.33, .10, .045)); lampfloor(1.1, 5.0, 2.0, p=130); sofa(At(2.6, 4.2, 0, -.6), 1.1, (.50, .40, .28)); rug(-2.8, 3.2, 1.8, 5.0, (.42, .10, .06)); table(At(-.6, 3.0), 1.3, .7, .38); shelf(1.0, 6.4, 4.25, .1, 4.4, side=1, nz=8, nx=4); art(3.6, 2.6, 2, 1.6, side=-1, seed=8); plant(-3.6, 2.4, 2, seed=8)
def desks():
    shell((.42, .38, .33), (.13, .12, .115), (.55, .53, .50)); shelf(-4.1, 4.1, 7, .1, 3.2, nz=5, nx=6, fill=.6); art(2.6, 2.4, 2, 1.5, side=1, seed=3)
    for x in (-2.2, 1.7): desk(At(x, 4.6), 2.6, 3); officechair(At(x, 3.7, 0, 3.0))
    desk(At(-2.6, 2.0), 2.2, 2); officechair(At(-2.5, 1.2, 0, 3.4)); plant(3.6, 2.6, 2.4, seed=2); plant(-.1, 6.2, 2.2, seed=4)
    for x in (-2.2, 1.7): box(x - 1.3, x + 1.3, 4.3, 4.42, 2.9, 2.98, mat((1, .80, .55), emit=14)); area(x, 4.36, 2.88, 2.6, .12, 60)
def openoffice():
    shell((.50, .47, .43), (.16, .15, .145), (.10, .10, .105), cove=False, p=60)
    for y in (2.0, 3.9, 5.8):
        for x in (-2.7, 0, 2.7): desk(At(x, y), 1.9, 2); officechair(At(x + .1, y - .75, 0, 3.14 + R.random() - .5))
        box(-4.0, 4.0, y - .06, y + .06, 3.7, 3.8, mat((1, .84, .62), emit=16)); area(0, y, 3.65, 8, .12, 130, (1, .80, .56))
    plant(-3.8, 6.4, 2.2); plant(3.8, 6.5, 2.4, seed=9); art(4.2, 2.6, 3.4, 1.5, side=-1, seed=6); art(0, 3.1, 3.2, 1.2, seed=11)
def library():
    shell((.26, .16, .09), (.16, .08, .038)); shelf(-4.1, 4.1, 7, .1, 4.6, nz=9, nx=7); shelf(.8, 6.5, -4.25, .1, 4.6, side=-1, nz=9, nx=5); shelf(.8, 6.5, 4.25, .1, 4.6, side=1, nz=9, nx=5); table(At(0, 4.0), 3.4, 1.1, .76, mat(DARKW, .3)); [lamptable(x, 4.0, .76, p=45) for x in (-1.1, 1.1)]; [chair(At(x, 3.2, 0, 3.14), (.32, .10, .05)) for x in (-1.1, 0, 1.1)]; rug(-2.6, 2.6, 2.2, 5.4, (.40, .09, .05)); pendant(0, 4.0, 3.3, .5, p=120)
def kitchen():
    shell((.60, .56, .49), (.34, .30, .26)); w = mat((.10, .15, .15), .4); box(-4.1, 4.1, 6.3, 7, 0, .92, w, .01); box(-4.1, 4.1, 6.28, 7, .92, .97, mat((.75, .72, .68), .2)); box(-4.1, -1.2, 6.55, 7, 1.75, 3.0, w); box(1.2, 4.1, 6.55, 7, 1.75, 3.0, w); box(-1.0, 1.0, 6.6, 7, 2.1, 3.6, STEEL()); [box(a, b, 6.52, 6.56, 1.70, 1.74, mat((1, .76, .45), emit=16)) for a, b in ((-4, -1.3), (1.3, 4))]; box(-4.1, 4.1, 6.96, 6.99, .97, 1.75, mat((.70, .42, .22), .3))
    box(-2.2, 2.2, 3.2, 4.3, 0, .92, mat((.46, .27, .13), .5), .01); box(-2.35, 2.35, 3.1, 4.4, .92, .99, mat((.78, .76, .72), .15), .01); [(cyl(x, 2.7, 0, .66, .03, STEEL()), cyl(x, 2.7, .66, .74, .2, mat((.42, .14, .05), .6))) for x in (-1.5, -.5, .5, 1.5)]; [pendant(x, 3.75, 2.35, .28, p=75) for x in (-1.4, 0, 1.4)]
    [ball(-.3 + i * .16, 3.7, 1.10, .09, mat((.75, .30, .04))) for i in range(4)]; plant(3.6, 5.6, 1.9); box(3.5, 4.2, 2.4, 3.5, 0, 2.3, STEEL(), .02); shelf(1.2, 4.6, -4.25, 1.4, 3.4, side=-1, nz=3, nx=3, fill=.5)
def gym():
    shell((.20, .21, .23), (.055, .055, .06), (.06, .06, .065), cove=False, p=90, c=(1, .82, .62)); box(-4.2, 4.2, 6.95, 6.98, .4, 3.6, mat((.62, .66, .70), .08, 1)); [box(-4.0, 4.0, y - .05, y + .05, 4.5, 4.58, mat((1, .84, .64), emit=16)) for y in (1.6, 3.6, 5.6)]; [area(0, y, 4.4, 8, .15, 110, (1, .82, .60)) for y in (1.6, 3.6, 5.6)]
    for x in (-3, -1.1, .8): tread(At(x, 3.2, 0, 3.14))
    for i in range(3): box(2.4, 4.1, 5.6 - .2 * i, 6.0 - .2 * i, .35 + i * .4, .42 + i * .4, STEEL()); [cyl(2.6 + j * .28, 5.7 - .2 * i, .44 + i * .4, .60 + i * .4, .11, mat(R.choice([(.6, .05, .03), BLACK, (.65, .42, .04)]), .5)) for j in range(6)]
    box(2.4, 3.4, 1.8, 3.6, .38, .52, mat((.55, .05, .03), .5), .04); box(2.8, 3.0, 1.9, 3.5, 0, .4, STEEL()); ball(-3.4, 5.6, .42, .42, mat((.05, .25, .5), .4)); box(-4.22, -4.18, 1, 6, 2.4, 2.6, mat((1, .32, .06), emit=8)); box(4.18, 4.22, 1, 6, 2.4, 2.6, mat((1, .32, .06), emit=8))
def tread(at): b = mat(BLACK, .4); box(-.4, .4, -.9, .9, .08, .22, b, .03, at); box(-.28, .28, -.85, .85, .22, .235, mat((.09, .09, .095), .9), 0, at); [box(x - .035, x + .035, -.82, -.72, .2, 1.35, STEEL(), 0, at) for x in (-.38, .38)]; box(-.42, .42, -.92, -.72, 1.30, 1.62, b, .03, at); box(-.3, .3, -.71, -.705, 1.36, 1.56, mat((.25, .7, 1), emit=4), 0, at); [box(x - .02, x + .02, -.75, -.1, 1.05, 1.10, STEEL(), 0, at) for x in (-.4, .4)]
def cafe():
    shell((.38, .15, .075), (.20, .115, .06), (.09, .08, .075), cove=False, p=70); box(-3.9, 1.6, 5.3, 6.0, 0, 1.12, mat((.05, .13, .12), .5), .01); box(-4.0, 1.7, 5.2, 6.1, 1.12, 1.18, mat((.45, .26, .12), .3), .01); shelf(-3.8, 1.5, 7, 1.4, 3.6, nz=4, nx=4, fill=.7); [cyl(-3.6 + i * .22, 6.8, 1.5, 1.72, .05, mat(R.choice([(.6, .2, .04), (.05, .2, .06), (.7, .6, .4)]), .2)) for i in range(20)]
    [pendant(x, 5.4, 2.5, .24, p=60) for x in (-3.2, -1.9, -.6, .7)]
    for x, y in ((-2.7, 2.4), (.1, 1.9), (2.8, 2.6), (3.0, 5.2)): cyl(x, y, .70, .74, .42, mat(WOOD, .3)); cyl(x, y, 0, .7, .035, mat(BLACK)); chair(At(x - .62, y, 0, 1.57), (.50, .22, .07)); chair(At(x + .62, y, 0, -1.57), (.50, .22, .07)); pendant(x, y, 2.5, .3, p=70)
    plant(3.8, 6.3, 2.3); art(4, 2.7, 2.4, 1.3, side=-1, seed=5); art(3.2, 2.6, 1.6, 1.6, seed=9)
def bedroom(): shell((.42, .33, .27), (.33, .24, .16)); box(-1.7, 1.7, 6.75, 7, .2, 1.9, mat((.24, .11, .06), .7), .04); b = mat((.78, .74, .68), .95); box(-1.5, 1.5, 3.9, 6.8, .2, .62, b, .1, seg=5); box(-1.55, 1.55, 3.8, 5.4, .5, .72, mat((.44, .17, .09), .95), .08, seg=5); [cushion(x, 6.35, .95, .75, (.82, .78, .72), r=-.35) for x in (-.75, .75)]; [(box(x - .35, x + .35, 6.2, 6.9, 0, .55, mat(DARKW, .5), .01), lamptable(x, 6.55, .55, p=70)) for x in (-2.3, 2.3)]; art(0, 3.1, 2.6, 1.0, seed=7); rug(-2.8, 2.8, 2.6, 5.2, (.60, .54, .46)); sofa(At(3.1, 2.8, 0, -1.2), 1.1, (.20, .28, .28)); plant(-3.6, 3.6, 2.1); box(-4.25, -3.7, 4.4, 6.9, 0, 3.4, mat((.36, .22, .12), .5)); lampfloor(3.6, 4.4, 1.9, p=60)
def meeting():
    shell((.30, .33, .36), (.13, .115, .10), (.60, .58, .55)); box(-1.9, 1.9, 6.93, 6.97, 1.4, 3.4, mat(BLACK, .3)); box(-1.8, 1.8, 6.91, 6.925, 1.5, 3.3, mat((.10, .30, .62), emit=2.6)); [box(-1.5 + i * .62, -1.1 + i * .62, 6.90, 6.905, 1.7, 1.9 + .25 * i, mat((.9, .95, 1), emit=3)) for i in range(5)]
    box(-2.6, 2.6, 2.9, 4.5, .70, .77, mat((.40, .22, .10), .25), .02); box(-1.6, 1.6, 3.4, 4.0, 0, .7, mat(BLACK)); [officechair(At(x, y, 0, r), (.40, .15, .06)) for x in (-1.9, -.65, .65, 1.9) for y, r in ((2.35, 3.14), (5.1, 0))]; box(-2.2, 2.2, 3.6, 3.8, 3.0, 3.1, mat((1, .80, .54), emit=16)); area(0, 3.7, 2.95, 4.2, .3, 190, (1, .78, .5)); plant(3.6, 6.2, 2.4); plant(-3.6, 6.2, 2.4, seed=6); shelf(1.4, 5.2, 4.25, .1, 2.6, side=1, nz=4, nx=3, fill=.5); art(3.4, 2.6, 2.6, 1.4, side=-1, seed=12)
def lobby(): shell((.44, .34, .24), (.40, .35, .29), frough=.12); [plant(x, y, h, pot=.42, seed=s) for x, y, h, s in ((-3.3, 1.8, 3.4, 1), (-3.4, 4.6, 3.8, 2), (3.3, 2.2, 3.6, 3), (3.4, 5.2, 3.8, 4), (-1.2, 6.2, 2.6, 5), (1.6, 6.2, 2.8, 6))]; box(-1.4, 1.4, 4.7, 5.4, 0, 1.1, mat((.50, .28, .13), .4), .02); box(-1.5, 1.5, 4.6, 5.5, 1.1, 1.16, mat(WHITE, .2)); [box(-3.9 + i * .39, -3.75 + i * .39, 6.8, 7, 0, 4.8, mat((.40, .22, .10), .5)) for i in range(21)]; sofa(At(-1.7, 2.4, 0, 1.2), 1.9, (.10, .25, .22)); sofa(At(1.8, 2.3, 0, -1.2), 1.9, (.10, .25, .22)); [(cyl(0, 3.4, 3.6 + i * .4, 3.68 + i * .4, 1.3 - .3 * i, mat((1, .74, .42), emit=8), cap=False)) for i in range(3)]; point(0, 3.4, 3.4, 260); spots(4)
def music(): shell((.12, .20, .22), (.22, .12, .06)); b = mat((.012, .012, .014), .08); box(-.2, 2.2, 3.6, 5.6, .72, 1.05, b, .12, seg=5); [cyl(x, y, 0, .72, .06, b) for x, y in ((.1, 3.9), (1.9, 3.9), (1.0, 5.3))]; box(-.1, 2.1, 3.35, 3.7, .74, .80, mat(WHITE, .2)); o = box(-.1, 2.2, 0, .04, 0, 1.7, b); o.matrix_world = Matrix.Translation((0, 5.5, 1.05)) @ Matrix.Rotation(.5, 4, 'X'); box(.6, 1.5, 2.6, 3.0, .45, .55, b, .03); lampfloor(3.2, 4.9, 2.0, p=130); [art(-3.0 + i * 1.5, 3.0, 1.1, 1.3, seed=20 + i) for i in range(5)]; sofa(At(-2.4, 4.8, 0, .4), 2.4, (.55, .30, .09)); rug(-3.4, 2.8, 2.3, 5.6, (.52, .42, .30)); [(box(-4.2, -4.05, y - .18, y + .18, 1.6, 2.7, mat(c, .3), .08)) for y, c in ((2.0, (.55, .10, .02)), (3.0, (.60, .36, .06)), (4.0, (.10, .16, .30)))]; plant(-3.5, 6.3, 2.2)
def dining(): shell((.48, .40, .32), (.27, .15, .07)); table(At(0, 3.9), 3.6, 1.2, .76, mat((.34, .17, .07), .25)); [chair(At(x, y, 0, r), (.58, .46, .32)) for x in (-1.3, -.43, .43, 1.3) for y, r in ((3.0, 3.14), (4.8, 0))]; [pendant(x, 3.9, 2.2, .42, p=100) for x in (-1.0, 1.0)]; art(0, 2.9, 3.4, 1.6, seed=14); shelf(1.4, 5.8, 4.25, .1, 2.9, side=1, nz=5, nx=3, fill=.55); plant(-3.5, 5.9, 2.5, seed=11); [cyl(-1.2 + i * .8, 3.9, .76, .92, .07, mat((.8, .75, .65), .2), .1) for i in range(4)]; lampfloor(3.2, 6.2, 1.9, p=60)
def lab():
    shell((.62, .66, .70), (.26, .28, .30), (.66, .68, .70), p=210, c=(.78, .90, 1.0), cove=False); [box(-3.9, 3.9, y - .1, y + .1, 4.72, 4.78, mat((.80, .92, 1), emit=12)) for y in (1.4, 3.4, 5.4)]
    for y in (2.4, 4.6): box(-3.0, 3.0, y - .45, y + .45, 0, .92, mat(WHITE, .4), .01); [screen(At(x, y + .1), .92, .8, (.12, .62, .80)) for x in (-2.1, -.7, .7, 2.1)]; [officechair(At(x, y - .85, 0, 3.1), (.10, .25, .42)) for x in (-1.6, .9)]
    box(-3.6, 3.6, 6.94, 6.97, 1.5, 3.7, mat((.06, .20, .34), emit=1.2)); [box(-3.3 + i * .8, -2.8 + i * .8, 6.92, 6.935, 1.8, 2.1 + .3 * ((i * 5) % 4), mat((.45, .90, 1), emit=3)) for i in range(9)]; plant(3.7, 6.2, 2.2)
def loft():                                                                     # twice the size: 17 x 9.6 x 14 m
    shell((.44, .34, .25), (.25, .13, .06), (.50, .45, .40), k=2, p=170); shelf(-8.3, -1.0, 14, .1, 8.8, .5, nz=10, nx=8); art(3.9, 5.8, 5.2, 3.2, y=13.9, seed=2); sofa(At(1.6, 10.2, 0, 0), 5.0, (.62, .52, .40)); sofa(At(6.1, 7.6, 0, -1.57), 3.4, (.36, .12, .05)); rug(-2.4, 6.0, 5.2, 10.2, (.55, .42, .29)); table(At(1.8, 7.6), 2.6, 1.4, .42); lampfloor(-2.2, 9.8, 3.2, p=420); lampfloor(7.2, 11.2, 3.2, p=380)
    for i in range(3): cyl(1.8, 7.4, 6.2 + i * .55, 6.38 + i * .55, 2.3 - .5 * i, mat((1, .74, .42), emit=8), cap=False)
    point(1.8, 7.4, 5.9, 900); plant(-6.6, 4.4, 5.4, pot=.6, seed=4); plant(7.2, 3.6, 5.0, pot=.6, seed=7); box(-8.5, -6.6, 5.6, 14, 4.7, 5.0, mat(DARKW, .5)); [box(-6.66, -6.6, 5.6 + i * .6, 5.64 + i * .6, 5, 6, mat(BLACK)) for i in range(14)]; box(-6.68, -6.58, 5.6, 14, 5.95, 6.03, mat(DARKW)); spots(4, 2); table(At(-4.8, 6.2, 0, 0), 2.6, 1.2, .76); [chair(At(-5.4 + i * 1.2, 5.3, 0, 3.14), (.5, .4, .28)) for i in range(2)]; pendant(-4.8, 6.2, 2.6, .5, 9.6, p=160)
def atrium():
    shell((.30, .20, .12), (.36, .30, .24), (.42, .36, .30), k=2, p=170, frough=.15); shelf(-8.3, 8.3, 14, .1, 4.4, .5, nz=6, nx=12); shelf(-8.3, 8.3, 14, 5.2, 9.4, .5, nz=6, nx=12); shelf(2, 13, -8.5, .1, 4.4, .5, side=-1, nz=6, nx=7); shelf(2, 13, -8.5, 5.2, 9.4, .5, side=-1, nz=6, nx=7); box(-8.5, 8.5, 12.3, 14, 4.5, 4.9, mat(DARKW, .5)); box(-8.5, 8.5, 12.26, 12.32, 4.9, 5.9, mat((.5, .42, .3), .2)); box(-8.5, 8.5, 12.24, 12.34, 5.86, 5.94, mat(BLACK)); box(-8.5, 8.5, 12.2, 12.3, 4.42, 4.5, mat((1, .70, .36), emit=9))
    o = box(-.9, .9, 0, 9.4, -.16, .16, mat((.40, .23, .11), .5)); o.matrix_world = Matrix.Translation((4.4, 4.6, .1)) @ Matrix.Rotation(.56, 4, 'X')
    for x, y, s in ((-6.0, 5.0, 1), (6.6, 9.5, 3)): plant(x, y, 5.0, pot=.6, seed=s); cyl(x, y, 0, .5, 1.3, mat(WHITE, .5))
    for x in (-4, 0, 4): cyl(x, 7, 7.0, 7.25, 1.2, mat((1, .74, .42), emit=9), cap=False); point(x, 7, 6.7, 620)
    sofa(At(-1.6, 9.0, 0, .1), 3.4, (.10, .26, .22)); table(At(-1.4, 6.4), 1.6, .9, .4); lampfloor(2.2, 9.6, 3.0, p=420); lampfloor(-5.2, 9.6, 3.0, p=420)

# ---------- cards: one piece of furniture each, seen from the front and a little above
def c_sofa(): sofa(At(-.1, 0, 0, .28), 2.7); lampfloor(1.35, .5, 2.6, p=50); return 3.3
def c_plant(): plant(0, 0, 2.6, pot=.34, seed=5); return 2.5
def c_lamp(): lampfloor(.15, 0, 2.5, p=60); cyl(-.55, 0, 0, .5, .3, mat(DARKW, .5)); [box(-.72, -.4, -.14, .14, .5 + i * .05, .54 + i * .05, mat(c)) for i, c in enumerate(((.5, .1, .05), (.1, .2, .3), (.7, .6, .4)))]; return 2.5
def c_armchair(): sofa(At(-.25, 0, 0, .5), 1.25, (.50, .17, .06), ((.75, .68, .55),) * 2); plant(.75, .4, 1.7, pot=.24, seed=8); return 2.5
def c_desk(): desk(At(0, 0, 0, .25), 2.4, 3); officechair(At(.1, -.75, 0, 2.7)); lamptable(-1.0, .15, .74, p=20); return 3.3
def c_chair(): officechair(At(0, 0, 0, 2.4)); return 2.5
def c_table(): cyl(0, 0, .72, .77, .75, mat(WOOD, .3)); cyl(0, 0, 0, .72, .05, mat(BLACK)); [chair(At(math.cos(a) * 1.05, math.sin(a) * .8, 0, a - 1.57), (.55, .27, .10)) for a in (.4, 2.6, 4.3)]; cyl(0, 0, .77, 1.0, .06, mat((.7, .68, .6), .2)); leaves(60, [(0, 0, 1.2, .22)], .11, leafmat(), 4); return 3.3
def c_case(): shelf(-1.05, 1.05, .2, 0, 1.3, nz=3, nx=3); lamptable(-.6, 0, 1.3, p=35); plant(.55, 0, .9, z=1.3, pot=.14, seed=2); return 2.5
def c_bed(): b = mat((.80, .76, .70), .95); at = At(0, 0, 0, .35); box(-1.4, 1.2, -.8, .8, .18, .6, b, .1, at, 5); box(-1.42, .4, -.84, .84, .4, .68, mat((.44, .17, .09), .95), .08, at, 5); box(1.15, 1.35, -.9, .9, .1, 1.25, mat((.24, .11, .06), .7), .05, at); lamptable(1.35, -.9, .5, p=25); return 3.3
def c_tread(): tread(At(0, 0, 0, 2.4)); return 3.3
def c_bar(): box(-1.4, 1.4, -.3, .3, 0, 1.1, mat((.05, .14, .13), .5), .02); box(-1.5, 1.5, -.4, .4, 1.1, 1.16, mat(WOOD, .3)); [(cyl(x, -.75, 0, .74, .03, STEEL()), cyl(x, -.75, .74, .82, .2, mat((.5, .2, .06)))) for x in (-.9, 0, .9)]; return 3.3
def c_easel(): [box(x - .03, x + .03, -.03, .03, 0, 2.0, mat(WOOD), 0, At(0, 0, 0, 0)) for x in (-.45, .45)]; box(-.7, .7, -.1, -.05, .8, 1.9, mat((.75, .70, .60))); box(-.6, .0, -.105, -.1, .9, 1.5, mat((.70, .22, .08))); box(-.1, .5, -.11, -.105, 1.2, 1.75, mat((.10, .17, .28))); return 2.5

# ---------- plants for outdoors
def branch(p, d, l, r, n, rng, tips):
    q = p + d * l; me = bpy.data.meshes.new('t'); a = d.orthogonal().normalized(); b = d.cross(a); v = []; 
    for t, rr, o in ((0, r, p), (1, r * .68, q)): v += [tuple(o + (a * math.cos(i / 7 * math.tau) + b * math.sin(i / 7 * math.tau)) * rr) for i in range(7)]
    me.from_pydata(v, [], [(i, (i + 1) % 7, 7 + (i + 1) % 7, 7 + i) for i in range(7)]); me.update(); obj(me, mat((.12, .085, .06), .9))
    if n == 0: tips.append(q); return
    if n < 3: tips.append(q)
    for i in range(3): e = (d + Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-.15, .75))) * .85).normalized(); branch(q, e, l * rng.uniform(.62, .82), r * .62, n - 1, rng, tips)
def tree(seed, h=10, spread=1., n=15000, size=.21):                             # about h metres tall
    rng = random.Random(seed); tips = []; branch(Vector((0, 0, 0)), Vector((.02, 0, 1)), h * .25, h * .022, 3, rng, tips); c = []
    while len(c) < 70:                                                          # a full round crown made of many smaller clouds, with gaps between them
        a, b, z = rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1); q = math.sqrt(a * a + b * b + z * z)
        if q < 1: f = 1 if q > .45 else .8; c.append((a * h * .34 * spread, b * h * .34 * spread, h * .61 + z * h * .27, h * rng.uniform(.055, .105) * f))
    leaves(n, c, size, leafmat(), seed)
def bush(seed, w=1.15, h=1.7, n=5200, size=.08, droop=.2): rng = random.Random(seed); leaves(n, [(rng.uniform(-.48, .48) * w, rng.uniform(-.4, .4), h * rng.uniform(.22, .74), h * rng.uniform(.10, .19)) for _ in range(20)], size, leafmat(), seed, droop=droop)
def p_tree1(): tree(3, 10, 1.12, 30000, .125); return 10, 16
def p_tree2(): tree(8, 10, 1.2, 26000, .15); return 10, 16
def p_slim(): tree(21, 10, .66, 17000, .12); return 10, 12
def p_top1(): tree(3, 10, 1.12, 30000, .125); return 10, 50
def p_top2(): tree(8, 10, 1.2, 26000, .15); return 10, 50
def p_bush1(): bush(2); return 2, 14
def p_bush2(): bush(7, 1.2, 1.4, 6500, .06, .5); return 2, 14
def p_bush3(): bush(12, .95, 1.8, 2600, .13, .3); return 2, 14

# ---------- render
def clear():
    for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
    for m in list(bpy.data.meshes): bpy.data.meshes.remove(m)
    for l in list(bpy.data.lights): bpy.data.lights.remove(l)
def world(c, s): w = sc.world or bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True; b = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND'); b.inputs['Color'].default_value = (*c, 1); b.inputs['Strength'].default_value = s
def shoot(name, w, h, alpha):
    sc.render.resolution_x, sc.render.resolution_y = w, h; sc.render.film_transparent = alpha; f = f'{work}/_{name}.exr'; sc.render.filepath = f; bpy.ops.render.render(write_still=True); i = bpy.data.images.load(f, check_existing=False); i.colorspace_settings.name = 'Non-Color'; a = np.empty(w * h * 4, np.float32); i.pixels.foreach_get(a); bpy.data.images.remove(i); os.remove(f); return a.reshape(h, w, 4)[::-1].copy()
def setup():
    sc.render.engine = 'CYCLES'; c = sc.cycles; c.samples = 64; c.use_denoising = True; c.max_bounces = 6; c.sample_clamp_indirect = 4; sc.render.image_settings.file_format = 'OPEN_EXR'; sc.render.image_settings.color_mode = 'RGBA'; sc.render.image_settings.color_depth = '16'; sc.view_settings.view_transform = 'Raw'
    try: p = bpy.context.preferences.addons['cycles'].preferences; p.compute_device_type = 'METAL'; p.get_devices(); [setattr(d, 'use', True) for d in p.devices]; c.device = 'GPU'
    except Exception as e: print('no gpu', e)
def camera(): c = bpy.data.cameras.new('c'); o = bpy.data.objects.new('c', c); sc.collection.objects.link(o); sc.camera = o; return c, o
def tonemap(a, e): c = a[..., :3] * e; l = c.max(-1, keepdims=True); a[..., :3] = c * np.where(l > .55, (.55 + .45 * (1 - np.exp(-(l - .55) / .45))) / np.maximum(l, 1e-4), 1); return a   # soft shoulder, keeps the warm colour of lamps

setup()
for n in ROOMS + CARDS + PLANTS:
    if only and n not in only: continue
    clear(); MAT.clear(); R.seed(sum(map(ord, n))); FS = 1. if n in CARDS + PLANTS else 1.75 if n in ('loft', 'atrium') else 1.32; res = globals()[n]()
    cam, co = camera()
    if n in ROOMS:
        k = 2 if n in ('loft', 'atrium') else 1; cam.lens_unit = 'FOV'; cam.sensor_fit = 'HORIZONTAL'; cam.angle = 2 * math.atan(4.25 / 7); co.location = (0, -7 * k, 2.4 * k); co.rotation_euler = (math.pi / 2, 0, 0); world((.35, .42, .62), .12); a = shoot(n, W * 2, H * 2, False); m = a[..., :3].mean(); a = tonemap(a, .27 / max(m, .01) if m > .27 or m < .2 else 1.); print(n, 'mean', round(float(m), 3)); np.save(f'{work}/{n}.npy', a)
    elif n in CARDS:
        cam.type = 'ORTHO'; cam.sensor_fit = 'HORIZONTAL'; cam.ortho_scale = res; hh = res * 288 / 256; t = math.radians(7); co.location = (0, -12 * math.cos(t), hh / 2 * math.cos(t) + 12 * math.sin(t) - .02); co.rotation_euler = (math.pi / 2 - t, 0, 0); world((1, .74, .48), .22); area(1.2, -2.5, 4.5, 3, 2, 260, (1, .74, .46), .5); a = shoot(n, W, H * 2, True); a[..., :3] /= np.maximum(a[..., 3:], 1e-3); np.save(f'{work}/{n}.npy', tonemap(a, 1.))
    else:
        h, el = res; t = math.radians(el); cam.type = 'ORTHO'; cam.sensor_fit = 'HORIZONTAL'; fh = h * (1.06 if el < 40 else .98); cam.ortho_scale = fh * 256 / 288; cz = h * .5; co.location = (0, -40 * math.cos(t), cz + 40 * math.sin(t)); co.rotation_euler = (math.pi / 2 - t, 0, 0)
        leaf = leafmat(); nt = leaf.node_tree; b = next(x for x in nt.nodes if x.type == 'BSDF_PRINCIPLED'); at = next(x for x in nt.nodes if x.type == 'ATTRIBUTE'); [nt.links.remove(l) for l in list(b.inputs['Base Color'].links)]; b.inputs['Base Color'].default_value = (.8, .8, .8, 1); b.inputs['Roughness'].default_value = .8
        world((1, 1, 1), .9); sky = shoot(n, W, H * 2, True); world((0, 0, 0), 0)
        for i in range(4): point(math.cos(i * 1.57 + .6) * h * .26, math.sin(i * 1.57 + .6) * h * .26, h * .02, 95 * h * h * .10, (1, 1, 1), h * .03)
        up = shoot(n, W, H * 2, True); nt.links.new(at.outputs['Fac'], b.inputs['Emission Color']); b.inputs['Emission Strength'].default_value = 1; b.inputs['Base Color'].default_value = (0, 0, 0, 1)
        for o in list(bpy.data.objects):
            if o.type == 'LIGHT': bpy.data.objects.remove(o, do_unlink=True)
        var = shoot(n, W, H * 2, True); al = sky[..., 3:]; g = lambda a: a[..., :1] / np.maximum(a[..., 3:], 1e-3); a = np.concatenate([np.clip(g(sky), 0, 1), np.clip(g(up), 0, 1), np.clip(g(var), 0, 1), al], -1); print(n, 'sky', round(float(g(sky)[al > .5].mean()), 3), 'up', round(float(g(up)[al > .5].mean()), 3), 'cover', round(float(al.mean()), 3)); np.save(f'{work}/{n}.npy', a)
print('ROOMS DONE')
