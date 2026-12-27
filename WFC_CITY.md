# WFC City Kit of Parts

The city is generated in three WFC passes with a fixed seed, so the result is
the same every run. Each pass uses the generic solver in `src/world/wfc.ts`.

## Pass 1 — Streets (17 m grid)

Tiles (`WFC_TILES`, derived from `TILES` in `src/world/city.ts`):

- Roads: `cross`, `straight_h`, `straight_v`, `corner_ne/nw/se/sw`,
  `tee_new/sew/nsw/nes`. A road side is an open socket (1).
- Non-road: `office`, `residential`, `industrial`, `park`. Closed socket (0).

Adjacency: two cells may touch when their facing sockets are equal
(open touches open, closed touches closed). Roads therefore connect only to
roads; buildings and parks sit next to buildings and parks. The central column
is pinned as the avenue (straight vertical, cross every 5–7 rows). Boundary
cells cannot have open sockets pointing outward.

## Pass 2 — Building massing (17 m wide / 19 m high blocks)

Tiles (`MASSING_TILES`): `empty`, `low`, `mid`, `tall`, `tower`, `stepped`.
All sockets are 0 (closed), so any profile may sit next to any other. Weights
bias the centre toward `tower`/`stepped`/`tall` and the edges toward `low`.

## Pass 3 — Facade type

Tiles (`FACADE_TILES`): `bronze`, `brick`, `stone`, `glass`, `white`, `metal`
(indices 0–5, matching the shader material kinds). All sockets are 0.

## Geometry rules

- Fronts sit 51 m (3 cells) from the avenue centre, 90–230 m tall.
- Towers behind may reach 340 m.
- Glass bridges over the avenue stay above 185 m; only tall fronts hold them.
- The two round towers keep their place and 13.5 m gap, with glass floors and
  one glowing bridge at 205 m.
- The quay between the towers and the sea is paved.
- Windows are 8.5 m wide and 4.8 m high; one third are plain yellow glass.
- Trees, lamps and cars (white front lights, red rear lights) are added.
- All geometry is joined into a few meshes (facades, ground, details, glass,
  glow) plus instanced trees.
