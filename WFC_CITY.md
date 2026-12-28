# WFC City Kit of Parts

The city is generated in three WFC passes with a fixed seed, so the result is
the same every run. Each pass uses the generic solver in `src/world/wfc.ts`.
It is part of the same continuous terrain used by campaign, training, and free
flight; locations are launch points, not separate map copies.

## Pass 1 — Streets (46 m world grid)

`CITY.tile` is 46 m. The city grid scales with quality: Low 31×31, Medium
41×41, High 47×47, Ultra 53×53, and Cinematic 59×59 (about 1.4–2.7 km across).

Tiles (`WFC_TILES`, derived from `TILES` in `src/world/city.ts`):

- Roads: `cross`, `straight_h`, `straight_v`, `corner_ne/nw/se/sw`,
  `tee_new/sew/nsw/nes`. A road side is an open socket (1).
- Non-road: `office`, `residential`, `industrial`, `park`. Closed socket (0).

Adjacency: two cells may touch when their facing sockets are equal
(open touches open, closed touches closed). Roads therefore connect only to
roads; buildings and parks sit next to buildings and parks. The central column
is pinned as the avenue (straight vertical, cross every 5–7 rows). Boundary
cells cannot have open sockets pointing outward.

## Pass 2 — Building massing (46 m cells)

Tiles (`MASSING_TILES`): `empty`, `low`, `mid`, `tall`, `tower`, `stepped`.
All sockets are 0 (closed), so any profile may sit next to any other. Weights
bias the centre toward `tower`/`stepped`/`tall` and the edges toward `low`;
generated buildings occupy varied sub-cell footprints.

## Pass 3 — Facade type

Tiles (`FACADE_TILES`): `bronze`, `brick`, `stone`, `glass`, `white`, `metal`
(indices 0–5, matching the shader material kinds). All sockets are 0.

## Geometry rules

- Office buildings range from about 110 m to 340 m near the city centre;
  residential blocks and industrial sheds step down toward the edge.
- Glass skybridges connect selected tall buildings above the surrounding roofs.
- The two round towers keep their place and 13.5 m gap, with glass floors and
  one glowing bridge at 205 m.
- The quay between the towers and the sea is paved.
- Windows are 8.5 m wide and 4.8 m high; one third are plain yellow glass.
- Trees, lamps and cars (white front lights, red rear lights) are added.
- All geometry is joined into a few meshes (facades, ground, details, glass,
  glow) plus instanced trees.

## Geographic surroundings

The city center is anchored to Chattogram, Bangladesh, in the shared
Cox's Bazar–Chattogram corridor. The WFC street grid and its landmark towers
remain an authored gameplay district; real OSM roads, rivers and nearby
building footprints stream in as separate 2 km tiles around the camera.
Those tiles are generated asynchronously, while the original city and mission
systems stay available.
