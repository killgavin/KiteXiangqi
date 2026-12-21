// PWA 條件驗證：manifest 欄位、圖示尺寸、index 連結、SW 快取清單與策略
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

function pngSize(path) {
  const buf = readFileSync(path);
  assert.equal(buf.subarray(1, 4).toString(), 'PNG', `${path} 不是 PNG`);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test('manifest 可讀且欄位齊全', () => {
  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
  assert.ok(manifest.name);
  assert.ok(manifest.short_name);
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.display, 'standalone');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  const purposes = manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`);
  assert.ok(purposes.includes('192x192:any'));
  assert.ok(purposes.includes('512x512:any'));
  assert.ok(purposes.includes('512x512:maskable'));
});

test('圖示尺寸正確（含 apple-touch-icon 180）', () => {
  assert.deepEqual(pngSize(join(dist, 'icons/icon-192.png')), [192, 192]);
  assert.deepEqual(pngSize(join(dist, 'icons/icon-512.png')), [512, 512]);
  assert.deepEqual(pngSize(join(dist, 'icons/icon-maskable-512.png')), [512, 512]);
  assert.deepEqual(pngSize(join(dist, 'icons/apple-touch-icon.png')), [180, 180]);
});

test('index.html 連結 manifest、theme-color 與 apple 圖示', () => {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  assert.match(html, /rel="manifest" href="\.\/manifest\.json"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /id="installBtn"/);
});

test('Service Worker 網路優先且預快取含引擎 Worker', () => {
  const sw = readFileSync(join(dist, 'sw.js'), 'utf8');
  assert.match(sw, /const CACHE = 'kite-xiangqi-v\d+'/);
  for (const file of ['./index.html', './manifest.json', './src/ui/main.js', './src/core/teaching.js', './src/ui/engine-worker.js', './src/engine/vendor/wukong.js']) {
    assert.ok(sw.includes(`'${file}'`), `SW 預快取缺 ${file}`);
    assert.ok(existsSync(join(dist, file)), `dist 缺 ${file}`);
  }
  // 網路優先：先 fetch，失敗才 caches.match
  assert.ok(sw.indexOf('fetch(request)') < sw.indexOf('caches.match(request'));
  const main = readFileSync(join(dist, 'src/ui/main.js'), 'utf8');
  assert.match(main, /serviceWorker\.register\('\.\/sw\.js'\)/);
  assert.match(main, /beforeinstallprompt/);
});
