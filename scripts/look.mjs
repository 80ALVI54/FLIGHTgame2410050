// Screenshot harness: npm run look -- <out.jpg> <place> <seconds> [aircraft] [holdKey] [releaseAt]
//
// Starts the game in a headless browser, launches Free Flight at the named
// place with afterburner held, flies for <seconds> of game time and saves a
// JPEG frame. Valid Free Flight IDs are carrier, canyon (Canyon River), towers,
// city, mountains, ridge, valley, desert, lake, and ocean.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import path from 'node:path';

const [out = 'look.jpg', place = 'ocean', secondsArg = '2', aircraft = 'fa18e', holdKey, releaseAtArg] = process.argv.slice(2);
const seconds = Math.max(0, parseFloat(secondsArg) || 0);
const releaseAt = Number.parseFloat(releaseAtArg);
const outPath = path.resolve(process.cwd(), out);

const server = await createServer({
  server: { host: '127.0.0.1', port: 5317, strictPort: false },
  logLevel: 'error',
});
await server.listen();
const url = server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5317/';

// On machines without system Chromium libraries, use locally extracted ones
// (see README note) if they are present.
import fs from 'node:fs';
const localLibs = '/tmp/pwlibs/usr/lib/x86_64-linux-gnu:/tmp/pwlibs/lib/x86_64-linux-gnu';
const env = { ...process.env };
if (!fs.existsSync('/usr/lib/x86_64-linux-gnu/libglib-2.0.so.0') && fs.existsSync('/tmp/pwlibs/usr/lib/x86_64-linux-gnu')) {
  env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${localLibs}:${env.LD_LIBRARY_PATH}` : localLibs;
  if (fs.existsSync('/tmp/pwlibs/etc/fonts/fonts.conf')) env.FONTCONFIG_FILE = '/tmp/pwlibs/etc/fonts/fonts.conf';
}

const browser = await chromium.launch({
  headless: true,
  env,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

let code = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => console.error('[look] page error:', e.message));
  await page.goto(url, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => !!window.__MAVERICK__, null, { timeout: 180000 });

  const start = await page.evaluate(({ place, aircraft }) => {
    const M = window.__MAVERICK__;
    const g = M.game;
    const loc = (M.debugLocations || []).find((l) => l.id === place);
    if (!loc) return { error: 'unknown place: ' + place + ' (have: ' + (M.debugLocations || []).map((l) => l.id).join(', ') + ')' };
    return { loc };
  }, { place, aircraft });
  if (start.error) throw new Error(start.error);

  await page.evaluate(({ loc, aircraft }) => {
    const M = window.__MAVERICK__;
    return M.debugStart('free', { aircraft, freeLocation: loc, difficulty: 'recruit' });
  }, { loc: start.loc, aircraft });

  const t0 = await page.evaluate(() => {
    const g = window.__MAVERICK__.game;
    // Keep the full render scale for the picture.
    g.perfCooldown = 1e9;
    g.renderScale = 1;
    g.applyRenderScale?.();
    if (g.player) g.player.invulnerable = true;
    return g.time ?? 0;
  });

  // Hold the afterburner (Space) so the jet accelerates through Mach.
  await page.keyboard.down('Space');
  if (holdKey) await page.keyboard.down(holdKey);
  if (holdKey && Number.isFinite(releaseAt)) {
    await page.waitForFunction(
      ({ t0, releaseAt }) => ((window.__MAVERICK__.game.time ?? 0) - t0) >= releaseAt,
      { t0, releaseAt },
      { timeout: 240000, polling: 50 },
    );
    await page.keyboard.up(holdKey);
  }
  await page.waitForFunction(
    ({ t0, seconds }) => ((window.__MAVERICK__.game.time ?? 0) - t0) >= seconds,
    { t0, seconds },
    { timeout: 240000, polling: 100 },
  );

  const liveInfo = await page.evaluate(() => window.__MAVERICK__.debugInfo());
  await page.evaluate(() => {
    const M = window.__MAVERICK__;
    M.debugPause?.();
    M.debugOpenOverlay?.('none');
  });
  // One frame to settle after the pause.
  await page.waitForTimeout(400);
  await page.screenshot({ path: outPath, type: 'jpeg', quality: 90 });
  console.log(`[look] ${outPath} place=${place} t=${seconds}s aircraft=${aircraft}`);
  console.log(`[look] mach=${liveInfo.mach} speed=${liveInfo.speed} altitude=${liveInfo.altitude} agl=${liveInfo.agl} roll=${liveInfo.rollDeg}`);
  console.log(`[look] fps=${liveInfo.fps} drawCalls=${liveInfo.drawCalls} triangles=${liveInfo.triangles} terrainBlocks=${liveInfo.terrainBlocks} terrainTriangles=${liveInfo.terrainTriangles} mapTiles=${liveInfo.geographicTiles} mapTilesLoading=${liveInfo.geographicTilesLoading}`);
} catch (e) {
  console.error('[look] failed:', e.message);
  code = 1;
} finally {
  await browser.close();
  await server.close();
}
process.exit(code);
