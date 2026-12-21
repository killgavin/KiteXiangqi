// 建置腳本（只用 Node 內建模組）：清 dist、跑 tsc、複製靜態檔、檢查產物
// 產物 dist/ 可直接放 Cloudflare Pages。
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
execFileSync(
  process.execPath,
  [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'],
  { cwd: root, stdio: 'inherit' },
);

copyFileSync(join(root, 'index.html'), join(dist, 'index.html'));
copyFileSync(join(root, 'src', 'ui', 'styles.css'), join(dist, 'styles.css'));
// PWA：manifest、Service Worker 與圖示
copyFileSync(join(root, 'manifest.json'), join(dist, 'manifest.json'));
copyFileSync(join(root, 'sw.js'), join(dist, 'sw.js'));
mkdirSync(join(dist, 'icons'), { recursive: true });
for (const icon of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
  copyFileSync(join(root, 'icons', icon), join(dist, 'icons', icon));
}
// 授權產物：MIT LICENSE 與第三方聲明隨站散布
copyFileSync(join(root, 'src', 'engine', 'vendor', 'LICENSE'), join(dist, 'LICENSE'));
copyFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(dist, 'THIRD_PARTY_NOTICES.md'));

const required = [
  'index.html',
  'styles.css',
  'manifest.json',
  'sw.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'src/ui/main.js',
  'src/ui/engine-worker.js',
  'src/ui/worker-protocol.js',
  'src/core/board.js',
  'src/core/game.js',
  'src/core/notation.js',
  'src/core/difficulty.js',
  'src/core/opening-book.js',
  'src/core/teaching.js',
  'src/engine/engine.js',
  'src/engine/vendor/wukong.js',
];
const missing = required.filter((file) => !existsSync(join(dist, file)));
if (missing.length > 0) {
  console.error(`build 產物缺少檔案：${missing.join(', ')}`);
  process.exit(1);
}
console.log(`build 完成：dist/ 共檢查 ${required.length} 個必要檔案，齊全`);
