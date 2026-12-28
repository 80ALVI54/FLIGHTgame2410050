# OPERATION MAVERICK — Graphics Audit (December 27, 2026)

Scope: read-only inspection of the game, one bounded set of changes (see "Changes made"),
and browser measurements on the cloud VM. Nothing in the game was rebuilt or replaced.

## 1. Engine and rendering architecture

- Vite + TypeScript + Three.js `0.180` (WebGL2, `WebGLRenderer`, ACES tone mapping).
- One `Game` class (`src/game.ts`) owns the scene, camera, render loop and quality switches.
- No external 3D assets: every mesh, texture and shader is generated in code at startup.
  `dist/assets/index-*.js` ≈ 789 kB (220 kB gzip); no model or texture files are shipped.
- 11,772 lines of TypeScript in `src/` (after this change).

| Module | Lines | Role |
| --- | --- | --- |
| `game.ts` | ~1770 | scene, render loop, settings, quality apply/rebuild, adaptive render scale |
| `aircraft/models.ts` | ~770 | procedural aircraft models, paint materials, canopy, flames, nozzles |
| `aircraft/physics.ts`, `specs.ts` | – | 6-DOF flight model, 4 aircraft specs |
| `world/terrain.ts` | 915 | analytic terrain, hydraulic erosion, clipmap blocks, terrain shader, ocean |
| `world/city.ts` | 1280 | shoebox city with shader "room" interiors, towers, bridges, lamps, cars, trees |
| `world/sky.ts` | 593 | sky dome shader, sun, PMREM environment, instanced cloud puffs, light rays |
| `world/carrier.ts` | 378 | carrier island, deck, parked aircraft |
| `effects/effects.ts` | 634 | ribbon trails, shock cone, puffs, sparks, explosions (with pools) |
| `gameplay/mission-runner.ts` | 2082 | missions, AI wingmen/enemies, gates, missiles |
| `mission-runner` / `missions.ts` | 461 | mission definitions and checkpoints |
| `ui/hud.ts` | 532 | HUD, radar, targets, subtitles |
| `audio/audio.ts` | 587 | procedural Web Audio synthesis (engine, wind, weapons) |
| `main.ts` | 601 | menus, hangar preview, settings UI |
| `core/settings.ts` | ~86 | quality tiers and localStorage settings |

## 2. Aircraft model inventory

Flyable aircraft (`AircraftId`): `fa18e`, `fa18f`, `f14`, `darkstar`.
All four are built by `createAircraftModel()` in `src/aircraft/models.ts` from
`LatheGeometry`, extruded 2-D profiles and boxes. F/A-18E = 62 meshes.

Per model: fuselage (lathe), dorsal spine, LERX, wings, tailplanes, twin tails, canopy
(`MeshPhysicalMaterial`, clearcoat 1, opacity 0.8, envMapIntensity 2.1), nozzles with
afterburner flame layers and glow materials, landing gear, pylons/missiles, canvas-text
decals (`textTexture` / `makeDecal`), enemy/wingman paint variants (`ModelOptions`).

Materials before this change: one new `MeshStandardMaterial` per `std()` call
(body, panels, dark, accent, nozzles, wheels, missiles), no textures on paint,
single flat roughness per material. Lighting response came from the PMREM environment
map and the sun light with shadow map.

## 3. Blender assets

Present in the workspace now (`blender/`, originals untouched):
`player.blend`, `leader.blend`, `trainer.blend`, `straight.blend`, `forward.blend`,
`delta.blend` and `scripts/` (`kit_base.py`, `kit_player.py`, `kit_rivals.py`,
`jet_player.py`, `jet_leader.py`, `jet_trainer.py`, `jet_straight.py`, `jet_forward.py`,
`jet_delta.py`, `rooms.py`).

Provenance: these six jets are the arcade fleet of the Ridgeline project
(`https://zerowing.in/jet/dl/ridgeline-blender-files.zip`), not the game's four Top Gun
aircraft. Inspected: `kit_base.py` (mesh helpers, `to_blend`, LOD helpers, `.bin`/`.json`
export), `jet_player.py` (48° variable-sweep wing, 16-petal nozzle, tailhook, AO bake,
distant `lod` part), `rooms.py` (16 rooms, 12 furniture, 8 trees/bushes, 512×288 atlas).
The `.blend` files are binary; no Blender is installed on this VM, so they were not
opened or re-exported.

Integration status: **not integrated into the runtime.** The game's four flyable aircraft
carry the missions, specs, HUD and liveries; replacing them would break the "do not
replace" rule. Importing the six jets as an extra fleet was not done (no exporter for
the Ridgeline `.bin` format in this project, no Blender to regenerate assets).

## 4. Optimization systems that already existed

- Clipmap terrain: 6–8 levels, per-level vertex spacing, block budget 8–30, pooled blocks.
- Sky: instanced cloud puffs, instanced light-ray planes, PMREM environment.
- City: instanced trees (foliage + trunks), one shader material for all buildings,
  far-distance room fade to average colour, round colliders.
- Effects: fixed-size pools for puffs/sparks/debris; ribbon trails reuse geometry.
- Adaptive render scale (1.0 → 0.45) with cooldown when frame time is high.
- Quality tiers: Low / Medium / High (before), now Low / Medium / High / Ultra / Cinematic.

## 5. Measured GPU/CPU numbers (cloud VM browser, Medium, pixelRatio 1)

Cloud VM uses Intel UHD (ANGLE) and is present-bound at ~90 ms per frame, so FPS here
is not representative of user hardware. Draw calls, triangles, geometries, textures and
JS heap are valid.

| View | Draw calls | Triangles | Geometries | Textures | JS heap |
| --- | --- | --- | --- | --- | --- |
| Open ocean (before) | 125 | 22,898 | 201 | 8 | 28.5 MB |
| Open ocean (after) | 126 | 23,186 | 200 | 10 | 27.6 MB |
| City flyover (before) | 146 | 43,496 | 207 | 9 | 44.0 MB |
| City flyover (after) | 145 | 43,208 | 207 | 11 | 29.2 MB |
| Carrier mission (before) | 473 | 41,768 | 592 | 12 | 41.8 MB |
| Carrier mission (after) | 473 | 41,768 | 592 | 14 | 35.9 MB |

Ultra: 486 calls / 45,776 tris (carrier view). Cinematic: 490 calls / 47,088 tris.
Switching Low→Ultra→Cinematic→Medium through the settings buttons worked with no
console errors.

Bottleneck findings:
- Draw calls: carrier view is the worst case (473). Most come from parked aircraft
  (62 meshes each) and carrier detail meshes. Merging them was not done (see limitations).
- Triangles are low everywhere (< 50 k). Geometry is not the bottleneck.
- The two new 256×256 canvas textures add 2 textures total (shared by all aircraft).
- Memory: JS heap 27–44 MB. No leak observed across mission switches.

## 6. Changes made

1. `src/core/settings.ts`, `main.ts`: quality settings expose Low / Medium / High /
   Ultra / Cinematic; the current city grids range from 31×31 to 59×59.
2. `src/game.ts`: distance culling for the city group (> radius + 6 km) and carrier group
   (> 9 km). Measured effect: 0–1 draw call in the three test views, because camera
   frustum culling already removed them. It removes the visibility work, not draw calls.
3. `src/aircraft/models.ts`: shared procedural paint detail (`paint()`): 256×256 colour
   map (panel seams every 1 m, rivet rows, grime, wear streaks, scratches) and matching
   roughness map. Applied to 27 airframe meshes of each aircraft (body, panels, accent,
   missiles, doors); canopy, nozzles, tyres and glass are unchanged. Lathe UVs rescaled
   to one tile per metre. Slight roughness variation replaces one flat gloss value.

## 7. Not done (limitations)

- Blender models: not imported, not re-exported, not re-rendered; no Blender on the VM.
  No Blender rendering changes were made; scripts are preserved unmodified.
- Blender-side material/geometry improvements (sections 2–4) were not made.
- No new HDRI, volumetric-cloud, or ray-marching architecture was added. The existing
  Rayleigh sky, PMREM IBL, mist, shadow map, aerial perspective and depth-aware rays
  were retained; follow-up visual tuning is recorded in section 9.
- No aircraft LOD for the procedural models, no billboard impostors for buildings,
  no mesh quantisation, no trim sheets, no wave-function-collapse city, no merging of
  carrier/parked-aircraft draw calls, and no motion-blur changes.
- No before/after FPS or GPU frame times: cloud VM is present-bound (~90 ms/frame).
- Only the F/A-18E was compared visually (hangar preview). F/A-18F, F-14 and Darkstar
  share the same `paint()` path and build succeeded, but were not screenshotted.

## 8. Evidence

- Before: `screenshots/aircraft-fa18.png` (plain fins/wings).
- After: `screenshots/audit-after-aircraft.png` (panel seams, rivets, roughness variation).
- City: `screenshots/city-v2-skyline.png`, `screenshots/city-v2-towers.png` (unchanged).

## 9. Follow-up: shared world and flight readability

- The game remains one continuous world for campaign, training, and free flight;
  the locations select launch points rather than separate maps.
- `src/world/terrain.ts` varies peak sharpness by massif and adds broad relief.
  `src/world/forest.ts` streams instanced evergreen stands, filtered by terrain
  height and slope and kept clear of the city and salt flat.
- City grid sizes were expanded across quality tiers (31×31 Low through 59×59
  Cinematic). See `WFC_CITY.md` for the current 46 m tile scale.
- The 96×48 Rayleigh sky LUT, 6× land-air scale, 6×7 km terrain shade map and
  depth-aware 56-step rays already existed. The follow-up lowers mountain mist
  and ray strength, evaluates dusk at the camera/world location, and uses a
  Reinhard highlight shoulder after exposure while retaining twice the valley
  exposure inside the city dusk.
- Free Flight's tower start is now 120 m AGL. `R` requests the existing
  quaternion-controlled 90° bank, the tower approach requests the same bank
  automatically, and city collision checks include both wing tips. Camera bank
  follows at one quarter strength.
- Visual checks: `npm run look -- /tmp/valley.jpg valley 2`,
  `npm run look -- /tmp/early.jpg ridge 1.5`,
  `npm run look -- /tmp/city.jpg city 2`, and
  `npm run look -- /tmp/gap.jpg towers 3.85`. The screenshot harness also accepts
  an optional key and release time after the aircraft name (for example
  `KeyR 0.35`) and reports bank angle for roll checks. The R test reached 87.9°
  by 0.35 s and returned to 0° after release; the tower run reached 90° and
  cleared the gap at 3.85 s.
- The towers Free Flight launch has no AI wingman in the current mission setup;
  no separate green-jet route was introduced there. Existing Hangman formation
  behavior remains scoped to the missions that spawn him.

## 10. Phase 1 — Cox's Bazar–Chattogram geographic data

- The shared map is georeferenced in UTM zone 46N, anchored at the OSM
  Chattogram place node and the existing city center. Free Flight's city,
  ridgeline, valley, lake, coast and open-water launches now map to real
  locations in the corridor; the carrier start and mission systems remain.
- `terrainHeight(x, z)` still returns world-space metres. Within the exact
  91.4–92.5°E, 21.1–22.7°N corridor, it bilinearly samples a clipped
  1-arc-second Copernicus GLO-30 elevation grid (stored as decimetres).
  Existing authored canyon and city landmarks remain compatible with flight
  and collision logic.
- OpenStreetMap roads, waterways and urban building footprints are clipped to
  the corridor and stored in 2 km gzip-compressed tiles. Urban footprints are
  limited to city neighborhoods and loaded within 5 km of the camera; tiles
  are fetched and meshed asynchronously. Terrain clipmap blocks are also
  queued and built over successive frames, with only the closest pair primed
  synchronously.
- Data attribution is shown in-game. OSM data is © OpenStreetMap contributors
  under the ODbL; Copernicus GLO-30 is identified as the elevation source.
- Offline derivation: `python3 scripts/prepare_corridor_data.py`. It requires
  Pillow and NumPy and refuses to overwrite existing output. `npm run
  verify:corridor` checks geographic alignment, terrain heights, launch
  clearance, clipmap seams and map streaming.

## 11. Sentinel-2 surface detail and water/forest polish

- Added a 2025 EOX Sentinel-2 cloudless mosaic for the same 91.4–92.5°E,
  21.1–22.7°N corridor. The 1,040 zoom-13 tiles are warped into a 4096 × 6345
  WGS84 / UTM zone 46N atlas, aligned to the existing terrain coordinates and
  sampled as terrain albedo. The atlas retains the elevation-driven terrain,
  sun/shade, river, mist and aerial-perspective shading. Its effective atlas
  texel size is about 28 m; it provides real land-use/coastline context without
  requiring hundreds of megabytes of high-resolution imagery. The runtime
  downsamples the atlas when a GPU's maximum texture size is smaller.
- Source: EOX Sentinel-2 cloudless 2025, containing modified Copernicus
  Sentinel data 2025. The mosaic is **CC BY-NC-SA 4.0**; reuse and
  redistribution must follow its non-commercial and share-alike terms. The
  in-game attribution links to the source and license. The preparation script
  checks current WMTS metadata and license, caps individual tiles and total
  download/storage, preserves cached source tiles, and refuses to replace
  existing output unless `--rebuild-atlas` is passed.
- The world forest now uses broadleaf crowns, visible trunks and branches
  rather than stacked conifer cones. Ocean normals use longer, lower-amplitude
  wave bands with stronger distance attenuation; specular glints and foam are
  reduced to avoid silver aliasing. The shared world preset uses less ground
  mist and lower base exposure; dusk still receives exactly twice the valley
  exposure.
- The production asset is about 10 MB. In the headless SwiftShader visual
  captures, frame rate ranged from 4.7 to 7.1 FPS; this software-rendered
  measurement is not representative of a hardware GPU. `npm run
  verify:corridor` also confirms that the atlas texture and UTM bounds load
  alongside the existing terrain, streaming, collision and carrier tests.
