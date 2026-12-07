// Opens Journey 1 at desktop, portrait, and landscape sizes in Chromium.
// Sends a real drop input and checks that the tower grows or reports a miss.
//   node tools/browser-play.mjs [GAME_DIR] [--shots OUT_DIR]
// Serves GAME_DIR on loopback (never tests/, tools/ or dot-names), the engine
// itself from wiki.starhermit.com as the loader pins it. playwright-core is
// resolved from GAME_DIR's node_modules or any sibling game's.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const dir = resolve(args[0] ?? '.');
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = opt('--shots', null);

function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

// Chrome on the machine's GPU (~/games/tools/gpu-chrome.mjs: headed on a private Xvfb, one at a
// time), falling back to headless SwiftShader where it cannot (GPU_ADAPTER=software forces that).
const gpuChrome = existsSync(join(dir, '..', 'tools', 'gpu-chrome.mjs')) ? join(dir, '..', 'tools', 'gpu-chrome.mjs') : join(homedir(), 'games/tools/gpu-chrome.mjs');
const { launchChrome } = await import(gpuChrome);
const { browser, gpu, close } = await launchChrome(chromium);
console.log(`# chrome on ${gpu}`);
let failed = false;
const views = [
  { name: 'desktop', viewport: { width: 1366, height: 768 } },
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'landscape', viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
];

const timeout = 70000;
const statusText = () => [...document.querySelectorAll('#starhermit-access [data-access-id]')]
  .filter((item) => !item.childElementCount).map((item) => item.textContent.trim()).filter(Boolean).join(' ');

async function activate(page, name, byTouch) {
  const handle = await page.waitForFunction((label) => {
    const mirror = document.getElementById('starhermit-access');
    for (const button of mirror?.querySelectorAll('[role="button"]') ?? []) {
      if (button.getAttribute('aria-label') !== label || button.getAttribute('aria-disabled') === 'true' || button.closest('[inert]')) continue;
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (rect.width > 0 && rect.height > 0 && x > 0 && x < innerWidth && y > 0 && y < innerHeight) return { x, y };
    }
    return null;
  }, name, { timeout });
  const { x, y } = await handle.jsonValue();
  await handle.dispose();
  await page.waitForTimeout(150);
  if (byTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

for (const view of views) {
  const { name, ...device } = view;
  const ctx = await browser.newContext(device);
  const page = await ctx.newPage();
  const problems = [];
  const probeNotes = /^(?:No available adapters\.|WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost|Failed to create WebGPU Context Provider)$/;
  page.on('console', (message) => {
    const type = message.type();
    const msg = message.text();
    if ((type === 'error' || type === 'warning') && !probeNotes.test(msg) && !msg.startsWith('GL Driver Message')) problems.push(`${type}: ${msg}`);
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  let result = 'unknown';
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    await page.waitForFunction(() => document.documentElement.dataset.starhermit === 'running', null, { timeout });
    await activate(page, 'Play', view.hasTouch);
    await activate(page, 'Journey', view.hasTouch);
    await activate(page, '1. First Stone', view.hasTouch);
    // Wait out the countdown without advancing via test or game state.
    await page.waitForFunction(() => [...document.querySelectorAll('#starhermit-access [role="button"]')]
      .some((button) => button.getAttribute('aria-label') === 'Drop' && button.getAttribute('aria-disabled') !== 'true'), null, { timeout });
    await page.waitForTimeout(1350);
    if (view.hasTouch) await activate(page, 'Drop', true);
    else await page.keyboard.press('Space');
    // A valid press either lands the slab or ends the one-life round.
    const outcome = await page.waitForFunction(() => {
      const status = [...document.querySelectorAll('#starhermit-access [data-access-id]')]
        .filter((item) => !item.childElementCount).map((item) => item.textContent.trim()).filter(Boolean).join(' ');
      if (/Height 1(?:\D|$)/.test(status)) return 'slab landed';
      if (/Round over/.test(status)) return 'miss recorded';
      return null;
    }, null, { timeout: 12000 });
    result = await outcome.jsonValue();
    await outcome.dispose();
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${name}-drop.png`) });
    }
  } catch (error) {
    problems.push(`${error.message.split('\n')[0]} | ${(await page.evaluate(statusText).catch(() => '')).slice(0, 300)}`);
  } finally {
    await ctx.close();
  }
  const ok = problems.length === 0;
  failed ||= !ok;
  console.log(`${ok ? 'ok' : 'not ok'} - ${name} played: ${result}`);
  for (const problem of problems) console.log(`  ${problem}`);
}
await close();
server.close();
process.exit(failed ? 1 : 0);
