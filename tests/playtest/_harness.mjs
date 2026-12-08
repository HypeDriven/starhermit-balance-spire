// Shared playtest harness for Balance Spire.
// Serves the packaged game folder on loopback (excluding dev folders) and
// launches Chromium on SwiftShader WebGL2 so screenshots render visibly even
// on CPU-only k3s pods (SwiftShader WebGPU produces blank black swapchains).
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.opus': 'audio/ogg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg', '.ktx2': 'application/octet-stream', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};

function findPlaywright(dir) {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}

export async function startPlaytest({ persona, viewport, isMobile = false, hasTouch = false, deviceScaleFactor = 1 }) {
  const dir = resolve('.');
  const outDir = join(dir, 'out', 'playtest', persona);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const server = createServer((req, res) => {
    const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
    const parts = p.split('/');
    if (parts.some((s) => s.startsWith('.') || s === '..') || ['tests', 'tools', 'node_modules', 'out'].includes(parts[0])) {
      res.writeHead(404).end();
      return;
    }
    const f = join(dir, p);
    if (!existsSync(f) || !statSync(f).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;

  const { chromium } = findPlaywright(dir);
  const extraArgs = process.env.CHROME_EXTRA_ARGS ? JSON.parse(process.env.CHROME_EXTRA_ARGS) : [];
  const executablePath = process.env.CHROME_PATH;
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    headless: true,
    args: [
      '--no-sandbox', '--disable-dev-shm-usage',
      '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      ...extraArgs,
    ],
  });

  const ctx = await browser.newContext({ viewport, isMobile, hasTouch, deviceScaleFactor });
  const page = await ctx.newPage();
  const errors = [];
  const probeNotes = /^(?:No available adapters\.|WebGL: CONTEXT_LOST_WEBGL|Failed to create WebGPU Context Provider)/;
  page.on('console', (m) => {
    const type = m.type();
    const txt = m.text();
    if ((type === 'error' || type === 'warning') && !probeNotes.test(txt) && !txt.startsWith('GL Driver Message')) {
      errors.push(`${type}: ${txt}`);
    }
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 70000 });
  await page.waitForFunction(() => document.documentElement.dataset.starhermit === 'running', null, { timeout: 70000 });

  let shotIdx = 0;
  const log = [];

  async function readAccess() {
    return page.evaluate(() => ({
      text: [...document.querySelectorAll('#starhermit-access [data-access-id]')]
        .filter((e) => !e.childElementCount).map((e) => e.textContent.trim()).filter(Boolean),
      buttons: [...document.querySelectorAll('#starhermit-access [role="button"]')].map((b) => {
        const r = b.getBoundingClientRect();
        return {
          label: b.getAttribute('aria-label') || '',
          disabled: b.getAttribute('aria-disabled') === 'true',
          inert: !!b.closest('[inert]'),
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          w: Math.round(r.width),
          h: Math.round(r.height),
        };
      }),
    }));
  }

  async function snap(tag) {
    shotIdx++;
    const name = `${String(shotIdx).padStart(2, '0')}-${tag}.png`;
    await page.screenshot({ path: join(outDir, name), timeout: 180000 });
    const st = await readAccess();
    const summary = st.text.slice(0, 16).join(' | ');
    log.push(`${name}: ${summary}`);
    console.log(`[${persona}] ${name} :: ${summary}`);
    return st;
  }

  async function waitFrames(n = 2) {
    await page.evaluate((count) => new Promise((resolve) => {
      let left = count;
      const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
      requestAnimationFrame(step);
    }), n);
  }

  async function waitButton(label, timeout = 45000) {
    const deadline = Date.now() + timeout;
    let prev = null;
    while (Date.now() < deadline) {
      await waitFrames(1);
      const st = await readAccess();
      const b = st.buttons.find((btn) => btn.label === label && !btn.disabled && !btn.inert && btn.w > 0 && btn.h > 0 && btn.x > 0 && btn.x < viewport.width && btn.y > 0 && btn.y < viewport.height);
      if (b) {
        if (prev && Math.abs(prev.x - b.x) <= 2 && Math.abs(prev.y - b.y) <= 2) return b;
        prev = b;
      } else {
        prev = null;
      }
    }
    const st = await readAccess();
    throw new Error(`Button "${label}" not ready. Visible: ${st.buttons.map((b) => `${b.label}${b.disabled ? '(dis)' : ''}@${b.x},${b.y}`).join(', ')}`);
  }

  // Click/tap a button reliably under slow software WebGL2 frames.
  async function activate(label, expectFn = null, timeout = 45000) {
    const deadline = Date.now() + timeout;
    if (expectFn && expectFn(await readAccess())) return null;
    for (let attempt = 0; attempt < 4 && Date.now() < deadline; attempt++) {
      if (expectFn && expectFn(await readAccess())) return null;
      const b = await waitButton(label, Math.max(8000, deadline - Date.now()));
      if (expectFn && expectFn(await readAccess())) return null;
      console.log(`[${persona}] activate "${label}" at (${b.x},${b.y}) attempt ${attempt + 1}`);
      if (hasTouch) {
        await page.touchscreen.tap(b.x, b.y);
      } else {
        await page.mouse.move(b.x, b.y);
        await waitFrames(1);
        await page.mouse.down();
        await waitFrames(2);
        await page.mouse.up();
      }
      await waitFrames(3);
      if (!expectFn) return b;
      const waitEnd = Date.now() + 7000;
      let leftScreen = false;
      while (Date.now() < waitEnd) {
        const st = await readAccess();
        if (expectFn(st)) return b;
        if (!st.buttons.some((btn) => btn.label === label && !btn.disabled && !btn.inert)) leftScreen = true;
        await waitFrames(1);
      }
      if (leftScreen) {
        while (Date.now() < deadline) {
          const st = await readAccess();
          if (expectFn(st)) return b;
          await waitFrames(1);
        }
        break;
      }
    }
    if (expectFn) {
      const st = await readAccess();
      if (expectFn(st)) return null;
      throw new Error(`activate("${label}") did not reach expected state. Visible buttons: ${st.buttons.map((b) => b.label).join(', ')} | text: ${st.text.join(' | ')}`);
    }
    return null;
  }

  async function waitActive(timeout = 85000) {
    return waitButton('Drop', timeout);
  }

  async function pressDropKey() {
    await page.keyboard.down('Space');
    await page.waitForTimeout(220);
    await page.keyboard.up('Space');
  }

  async function finish() {
    console.log(`[${persona}] total shots: ${shotIdx}, errors: ${errors.length}`);
    for (const e of errors) console.log(`[${persona}] ERROR: ${e}`);
    await ctx.close();
    await browser.close();
    server.close();
    return { shotIdx, errors, log };
  }

  return { page, snap, readAccess, waitButton, activate, waitActive, pressDropKey, finish, errors };
}
