import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({
  server: { host: '127.0.0.1', port: 5318, strictPort: false },
  logLevel: 'error',
});
await server.listen();

const localLibs = '/tmp/pwlibs/usr/lib/x86_64-linux-gnu:/tmp/pwlibs/lib/x86_64-linux-gnu';
const env = { ...process.env };
if (!process.env.LD_LIBRARY_PATH && !process.env.DYLD_LIBRARY_PATH) {
  env.LD_LIBRARY_PATH = localLibs;
}
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
  env,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const url = server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5318/';
  await page.goto(url, { waitUntil: 'load', timeout: 120_000 });
  await page.waitForFunction(() => !!window.__MAVERICK__, null, { timeout: 180_000 });

  const result = await page.evaluate(async () => {
    const api = window.__MAVERICK__;
    const game = api.game;
    const { worldToGeographic } = await import('/src/world/georeference.ts');
    const { terrainHeight } = await import('/src/world/terrain.ts');
    const satelliteResponse = await fetch('/data/corridor/satellite.json');
    if (!satelliteResponse.ok) throw new Error(`Satellite metadata unavailable: ${satelliteResponse.status}`);
    const satelliteMetadata = await satelliteResponse.json();
    const satelliteTexture = game.terrain.material.uniforms.uSatelliteMap.value;
    const satelliteRect = game.terrain.material.uniforms.uSatelliteRect.value;
    if (
      satelliteMetadata.license !== 'CC BY-NC-SA 4.0' ||
      !satelliteTexture?.image ||
      satelliteMetadata.imageWidth <= 0 ||
      satelliteMetadata.imageHeight <= 0 ||
      satelliteTexture.image.width > game.renderer.capabilities.maxTextureSize ||
      satelliteTexture.image.height > game.renderer.capabilities.maxTextureSize ||
      satelliteTexture.colorSpace !== 'srgb' ||
      satelliteRect.z <= 0 ||
      satelliteRect.w <= 0
    ) {
      throw new Error('The georeferenced satellite atlas is not loaded correctly.');
    }
    const locations = new Map(api.debugLocations.map((location) => [location.id, location]));
    const carrierStart = locations.get('carrier');
    if (!carrierStart) throw new Error('Missing carrier Free Flight location.');
    const { CARRIER_POS } = await import('/src/world/carrier.ts');
    const carrierElevation = terrainHeight(CARRIER_POS.x, CARRIER_POS.z);
    const carrierStartElevation = terrainHeight(carrierStart.x, carrierStart.z);
    if (carrierElevation > 0.5 || carrierStartElevation > 0.5) {
      throw new Error(`Carrier launch is not over open water (${carrierElevation} m ship, ${carrierStartElevation} m start).`);
    }
    const anchor = worldToGeographic(8500, 13500);
    if (Math.abs(anchor.longitude - 91.8344348) > 1e-6 || Math.abs(anchor.latitude - 22.333778) > 1e-6) {
      throw new Error(`Chattogram map anchor is misaligned: ${anchor.longitude}, ${anchor.latitude}`);
    }
    const known = [
      { id: 'city', longitude: 91.8345661, latitude: 22.3179714, elevation: 20 },
      { id: 'ridge', longitude: 91.6843056, latitude: 22.6334722, elevation: 341.4 },
      { id: 'valley', longitude: 92.18, latitude: 22.14, elevation: 48.2 },
      { id: 'mountains', longitude: 92.34125, latitude: 22.6015278, elevation: 581.6 },
      { id: 'desert', longitude: 91.9823611, latitude: 21.4204167, elevation: -2.6 },
      { id: 'lake', longitude: 92.1309722, latitude: 22.46625, elevation: 0.5 },
    ];
    const geographicSites = known.map((site) => {
      const location = locations.get(site.id);
      if (!location) throw new Error(`Missing Free Flight location: ${site.id}`);
      const coordinate = worldToGeographic(location.x, location.z);
      return {
        id: site.id,
        longitude: coordinate.longitude,
        latitude: coordinate.latitude,
        elevation: terrainHeight(location.x, location.z),
        expected: site,
      };
    });

    for (const site of geographicSites) {
      if (Math.abs(site.longitude - site.expected.longitude) > 0.0002 || Math.abs(site.latitude - site.expected.latitude) > 0.0002) {
        throw new Error(`${site.id} geographic alignment failed: ${site.longitude}, ${site.latitude}`);
      }
      if (Math.abs(site.elevation - site.expected.elevation) > 8) {
        throw new Error(`${site.id} elevation sample failed: ${site.elevation} m`);
      }
    }

    const level = game.terrain.levels[0];
    const left = game.terrain.makeBlock(0, 0, 0);
    const right = game.terrain.makeBlock(0, 1, 0);
    const cells = level.cells;
    const stride = cells + 1;
    const leftPositions = left.geometry.attributes.position.array;
    const rightPositions = right.geometry.attributes.position.array;
    let seamError = 0;
    for (let row = 0; row <= cells; row++) {
      const leftY = leftPositions[(row * stride + cells) * 3 + 1];
      const rightY = rightPositions[row * stride * 3 + 1];
      seamError = Math.max(seamError, Math.abs(leftY - rightY));
    }
    left.geometry.dispose();
    right.geometry.dispose();
    left.material.dispose();
    right.material.dispose();
    if (seamError > 1e-5) throw new Error(`Terrain block seam mismatch: ${seamError} m`);

    const collision = [];
    for (const id of ['carrier', 'ridge', 'valley', 'city']) {
      const location = locations.get(id);
      if (!location) throw new Error(`Missing Free Flight location: ${id}`);
      api.debugStart('free', { aircraft: 'fa18e', freeLocation: location });
      await new Promise((resolve) => setTimeout(resolve, 120));
      const ground = terrainHeight(game.player.position.x, game.player.position.z);
      const agl = game.player.position.y - ground;
      if (!Number.isFinite(agl) || agl < 0) throw new Error(`${id} launch intersects terrain (${agl} m AGL)`);
      collision.push({ id, agl, ground });
    }

    const city = locations.get('city');
    const canyon = locations.get('canyon');
    if (!canyon) throw new Error('Missing Canyon River Free Flight location.');
    api.debugStart('free', { aircraft: 'fa18e', freeLocation: canyon });
    const canyonHeight = terrainHeight(8500, -5000);
    if (canyonHeight < 1000) throw new Error(`Canyon set-piece terrain was not enabled (${canyonHeight} m).`);
    api.debugStart('free', { aircraft: 'fa18e', freeLocation: city });
    const mappedCityNorthHeight = terrainHeight(8500, -5000);
    if (mappedCityNorthHeight > 50) throw new Error(`Synthetic canyon terrain leaked into Free Flight (${mappedCityNorthHeight} m).`);
    api.debugStart('free', { aircraft: 'fa18e', freeLocation: city });
    game.geographicFeatures.update(city.x, city.z);
    const deadline = Date.now() + 30_000;
    while (game.geographicFeatures.loadingChunkCount() > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const renderer = game.renderer;
    renderer.info.autoReset = false;
    renderer.info.reset();
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const info = game.debugInfo();
    renderer.info.autoReset = true;
    if (game.geographicFeatures.loadedChunkCount() === 0) throw new Error('No OSM map chunks streamed near Chattogram.');
    if (game.terrain.blockCount() === 0) throw new Error('No terrain clipmap blocks were built.');
    return {
      satelliteAtlas: {
        sourceLayer: satelliteMetadata.sourceLayer,
        sourceDimensions: [satelliteMetadata.imageWidth, satelliteMetadata.imageHeight],
        gpuDimensions: [satelliteTexture.image.width, satelliteTexture.image.height],
        maxTextureSize: game.renderer.capabilities.maxTextureSize,
        colorSpace: satelliteTexture.colorSpace,
        worldRect: satelliteRect.toArray(),
      },
      geographicSites,
      collision,
      carrierWater: { shipElevation: carrierElevation, startElevation: carrierStartElevation },
      corridorIsolation: { canyonHeight, mappedCityNorthHeight },
      seamError,
      loadedMapTiles: game.geographicFeatures.loadedChunkCount(),
      loadingMapTiles: game.geographicFeatures.loadingChunkCount(),
      terrainBlocks: game.terrain.blockCount(),
      fps: info.fps,
      drawCalls: info.drawCalls,
      triangles: info.triangles,
    };
  });

  await page.evaluate(() => window.__MAVERICK__.debugStart('free', { aircraft: 'fa18e' }));
  const carrierDeck = await page.evaluate(async () => {
    const game = window.__MAVERICK__.game;
    const { MissionRunner } = await import('/src/gameplay/mission-runner.ts');
    game.runner?.destroy();
    const def = {
      id: 'carrier',
      kind: 'campaign',
      index: '01',
      title: 'Carrier launch check',
      tagline: '',
      description: '',
      aircraft: 'fa18e',
      env: 'world',
      location: 'carrier',
      timeOfDay: 'day',
      duration: '',
      brief: [],
      objectives: ['Walk', 'Start engines', 'Launch', 'Fly', 'Land'],
    };
    const runner = new MissionRunner(def, game);
    game.runner = runner;
    game.missionDef = def;
    const deckPosition = game.player.position.clone();
    if (!game.player.onDeck || !game.player.gearDown) throw new Error('Carrier startup did not place the aircraft on deck.');
    runner.stage = 'startup';
    return { deckPosition: deckPosition.toArray() };
  });
  await page.keyboard.down('e');
  const startup = await page.evaluate(() => {
    const game = window.__MAVERICK__.game;
    game.updateCarrierLaunch(0.016);
    return game.engineStarting;
  });
  await page.keyboard.up('e');
  if (!startup) throw new Error('Carrier engine-start input was not accepted.');
  await page.evaluate(() => window.__MAVERICK__.game.updateCarrierLaunch(3.2));
  await page.evaluate(() => {
    const game = window.__MAVERICK__.game;
    if (game.runner.stage !== 'catapult') throw new Error(`Carrier startup ended in ${game.runner.stage}, not catapult.`);
  });
  await page.keyboard.down('Space');
  const takeoff = await page.evaluate(() => {
    const game = window.__MAVERICK__.game;
    const deckPosition = game.player.position.clone();
    game.updateCarrierLaunch(1.5);
    if (!game.catapultMoving) throw new Error('Carrier shuttle did not begin moving.');
    game.updateCarrierLaunch(2.4);
    return {
      stage: game.runner.stage,
      onDeck: game.player.onDeck,
      gearDown: game.player.gearDown,
      speed: game.player.velocity.length(),
      travel: game.player.position.distanceTo(deckPosition),
    };
  });
  await page.keyboard.up('Space');
  assert.equal(takeoff.stage, 'flight');
  assert.equal(takeoff.onDeck, false);
  assert.equal(takeoff.gearDown, false);
  assert.ok(takeoff.speed >= 85, `Carrier launch speed too low: ${takeoff.speed} m/s`);
  assert.ok(takeoff.travel >= 80, `Carrier launch distance too short: ${takeoff.travel} m`);
  result.carrierDeck = carrierDeck;
  result.carrierTakeoff = takeoff;

  assert.equal(pageErrors.length, 0, `Browser errors: ${pageErrors.join('; ')}`);
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
  await server.close();
}
