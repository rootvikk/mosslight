// Preview-only exporter: renders preview.html in a local headless browser and
// writes the two canvas previews as PNGs. Does not touch the game bundle.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const outDir = here;

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

const server = http.createServer((req, res) => {
  try {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = urlPath.replace(/^\/+/, '');
    const full = path.resolve(root, rel);
    if (!full.startsWith(root)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(full).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  } catch (err) {
    res.writeHead(500);
    res.end(String(err));
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const launchOpts = { headless: true };
if (fs.existsSync(edge)) launchOpts.executablePath = edge;
else launchOpts.channel = 'msedge';

const browser = await chromium.launch(launchOpts);
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('pageerror', (err) => errors.push(String(err)));

await page.goto(`http://127.0.0.1:${port}/water-style-options/river-2-preview/preview.html`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__previewReady === true, null, { timeout: 30000 });

const saveDataUrl = async (getter, fileName) => {
  const dataUrl = await page.evaluate(getter);
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  const outPath = path.join(outDir, fileName);
  fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
  console.log('wrote', path.relative(root, outPath));
};

await saveDataUrl(() => window.__preview.isolated(), 'eastbrook-isolated.png');
await saveDataUrl(() => window.__preview.mockup(), 'eastbrook-mockup.png');

// Full preview page screenshot for quick contact-sheet viewing.
await page.screenshot({ path: path.join(outDir, 'preview-page.png'), fullPage: true });
console.log('wrote', path.relative(root, path.join(outDir, 'preview-page.png')));

if (errors.length) console.error('Console errors:\n' + errors.join('\n'));
await browser.close();
server.close();
