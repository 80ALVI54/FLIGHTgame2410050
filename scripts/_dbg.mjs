import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 5318, strictPort: false }, logLevel: 'error' });
await server.listen();
const url = server.resolvedUrls.local[0];
const env = { ...process.env, LD_LIBRARY_PATH: '/tmp/pwlibs/usr/lib/x86_64-linux-gnu:/tmp/pwlibs/lib/x86_64-linux-gnu', FONTCONFIG_FILE: '/tmp/pwlibs/etc/fonts/fonts.conf' };
const browser = await chromium.launch({ headless: true, env, args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => { const t = m.text(); if (!/vite|TOP GUN/.test(t)) console.log('[console]', m.type(), t.slice(0, 600)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => !!window.__MAVERICK__, null, { timeout: 180000 });
const start = await page.evaluate(() => {
  const M = window.__MAVERICK__;
  const loc = M.debugLocations.find((l) => l.id === 'lake');
  M.debugStart('free', { aircraft: 'fa18e', freeLocation: loc, difficulty: 'recruit' });
  const g = M.game;
  g.perfCooldown = 1e9; g.player.invulnerable = true;
  return { t0: g.time };
});
await page.keyboard.down('ShiftLeft');
await page.keyboard.down('Space');
await page.waitForFunction(({ t0 }) => {
  const g = window.__MAVERICK__.game;
  return (g.time - t0) >= 3.4 && g.player.mach >= 0.99;
}, start, { timeout: 240000, polling: 50 });
const info = await page.evaluate(() => {
  const M = window.__MAVERICK__; const g = M.game; const e = g.effects;
  M.debugPause();
  M.debugOpenOverlay('none');
  const p = g.player.position;
  let maxY = 0, n = 0;
  for (let i = 0; i < e.sprayOutAlpha.length; i++) if (e.sprayOutAlpha[i] > 0.01) { n++; maxY = Math.max(maxY, e.sprayOutPos[i * 3 + 1]); }
  return { mach: g.player.mach, y: p.y, sprayN: n, maxY: Math.round(maxY), jet: p.toArray().map((v) => Math.round(v)) };
});
console.log('[dbg]', JSON.stringify(info));
await page.waitForTimeout(400);
await page.screenshot({ path: '/tmp/spray-chase.jpg', type: 'jpeg', quality: 88 });
await page.evaluate(() => {
  const g = window.__MAVERICK__.game;
  const p = g.player.position;
  const f = g.player.getForward().clone();
  // Look back down the spray track from behind and to the side.
  g.camera.position.set(p.x + 55, 42, p.z + 260);
  g.camera.lookAt(p.x, 12, p.z + 30);
  g.camera.updateMatrixWorld(true);
  g.effects.cone.visible = false;
  g.renderer.render(g.scene, g.camera);
});
await page.screenshot({ path: '/tmp/spray-track.jpg', type: 'jpeg', quality: 88 });
console.log('[done]');
await browser.close();
await server.close();
process.exit(0);
