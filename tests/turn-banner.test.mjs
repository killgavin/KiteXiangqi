// 雙人滿版回合橫幅（2026-12-26 Gavin 定案，取代左上小標籤）：
// 直向上下留白（近側正向、遠側旋轉 180 度）、橫向左右色塊（方案 B）、
// 底色跟回合微變、被將軍紅底白字、上下方顏色跟隨翻轉。
// UI 行為以產物靜態斷言驗證（與既有 UI 測試同方式）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(root, 'dist/src/ui/main.js'), 'utf8');
const html = readFileSync(join(root, 'dist/index.html'), 'utf8');
const css = readFileSync(join(root, 'dist/styles.css'), 'utf8');
const sw = readFileSync(join(root, 'dist/sw.js'), 'utf8');

const bannerFn = main.slice(
  main.indexOf('function renderTurnBanners'),
  main.indexOf('function renderStatus'),
);

test('橫幅文案：輪到誰、被將軍、勝方、和棋與暫停裁決', () => {
  assert.match(bannerFn, /`輪到\$\{colorName\(color\)\}`/);
  assert.match(bannerFn, /`\$\{colorName\(color\)\}被將軍`/);
  assert.match(bannerFn, /`\$\{colorName\(color\)\}勝`/);
  assert.match(bannerFn, /neutralText = '和棋'/);
  assert.match(bannerFn, /neutralText = '暫停裁決'/);
  // 終局三種（將死／困斃／長將判負）都以勝方為醒目方
  assert.match(bannerFn, /status\.kind === 'checkmate' \|\|\s*status\.kind === 'stalemate' \|\|\s*status\.kind === 'perpetual-check-loss'/);
  assert.match(bannerFn, /activeColor = status\.winner;/);
  // 進行中以行棋方為醒目方，將軍標在行棋方；試走不另外改文案
  assert.match(bannerFn, /activeColor = game\.sideToMove;/);
  assert.match(bannerFn, /if \(status\.inCheck\)\s*checkColor = game\.sideToMove;/);
  assert.doesNotMatch(bannerFn, /試走中/);
  // renderStatus 每幀呼叫，翻轉／換手／終局即時更新
  assert.match(main, /renderTurnBanners\(status\);/);
});

test('上下方顏色跟隨翻轉：未翻轉紅下黑上、翻轉後黑下紅上', () => {
  assert.match(bannerFn, /const nearColor = flipped \? 'black' : 'red';/);
  assert.match(bannerFn, /const farColor = flipped \? 'red' : 'black';/);
  assert.match(bannerFn, /paint\(turnBannerNearEl, nearColor\);/);
  assert.match(bannerFn, /paint\(turnBannerFarEl, farColor\);/);
  // 顏色 class 帶在橫幅上，圓點與醒目字色依顏色
  assert.match(css, /body\.two-fullscreen \.turn-banner\.color-red\.is-active \.turn-banner-inner \{ color: #c02020; \}/);
  assert.match(css, /body\.two-fullscreen \.turn-banner\.color-black\.is-active \.turn-banner-inner \{ color: #1e1e1e; \}/);
  assert.match(css, /body\.two-fullscreen \.turn-banner\.color-red \.turn-dot \{ background: #c02020; \}/);
  assert.match(css, /body\.two-fullscreen \.turn-banner\.color-black \.turn-dot \{ background: #1e1e1e; \}/);
});

test('直向：上下留白置中、輪到方 36px 粗體、等待方 26px 灰字、遠側旋轉 180 度', () => {
  // 橫幅區高度＝棋盤上下實際留白，近側貼下、遠側貼上
  assert.match(css, /body\.two-fullscreen \.turn-banner \{[^}]*height: calc\(\(100dvh - var\(--board-h\)\) \/ 2\);[^}]*z-index: 30;[^}]*pointer-events: none;/);
  assert.match(css, /body\.two-fullscreen \.turn-banner-near \{[^}]*bottom: env\(safe-area-inset-bottom, 0px\);/);
  assert.match(css, /body\.two-fullscreen \.turn-banner-far \{[^}]*top: env\(safe-area-inset-top, 0px\);/);
  assert.match(css, /body\.two-fullscreen \.turn-banner-far \.turn-banner-inner \{[^}]*transform: rotate\(180deg\);/);
  // 字級上限照示意圖（36／26px），留白不足時以 --turn-space 比例縮小不壓棋盤
  assert.match(css, /\.turn-banner\.is-active \.turn-banner-inner,[\s\S]*?font-size: clamp\(18px, calc\(var\(--turn-space\) \* 0\.42\), 36px\);[^}]*font-weight: 800;/);
  assert.match(css, /\.turn-banner\.is-waiting \.turn-banner-inner \{[^}]*font-size: clamp\(15px, calc\(var\(--turn-space\) \* 0\.32\), 26px\);[^}]*color: #96918c;/);
  // 等待方與中性（和棋／暫停）不顯示圓點
  assert.match(css, /body\.two-fullscreen \.turn-banner\.is-waiting \.turn-dot \{ display: none; \}/);
  assert.match(css, /body\.two-fullscreen \.turn-banner\.is-neutral \.turn-dot \{ display: none; \}/);
});

test('橫向方案 B：左右色塊、近側右正向、遠側左旋轉、色塊明暗互換', () => {
  const landscapeAt = css.indexOf('@media (orientation: landscape)');
  assert.ok(landscapeAt > css.indexOf('@media (pointer: coarse)'), '橫向橫幅須在滿版媒體查詢內');
  const landscape = css.slice(landscapeAt);
  // 橫幅區寬＝棋盤左右實際留白，近側右、遠側左
  assert.match(landscape, /body\.two-fullscreen \.turn-banner \{[^}]*width: calc\(\(100vw - var\(--board-w\)\) \/ 2\);/);
  assert.match(landscape, /body\.two-fullscreen \.turn-banner-near \{[^}]*right: env\(safe-area-inset-right, 0px\);/);
  assert.match(landscape, /body\.two-fullscreen \.turn-banner-far \{[^}]*left: env\(safe-area-inset-left, 0px\);/);
  // 色塊約 244×156 概念、依留白縮放，圓角 18px
  assert.match(landscape, /width: min\(244px, calc\(100% - 24px\)\);/);
  assert.match(landscape, /min-height: min\(156px,/);
  assert.match(landscape, /border-radius: 18px;/);
  // 輪到方 40px、等待方 30px（上限），底色加深依顏色
  assert.match(landscape, /font-size: clamp\(20px, calc\(var\(--turn-space\) \* 0\.17\), 40px\);/);
  assert.match(landscape, /font-size: clamp\(16px, calc\(var\(--turn-space\) \* 0\.13\), 30px\);/);
  assert.match(landscape, /\.turn-banner\.color-red\.is-active \.turn-banner-inner \{[^}]*background: #f8dcd0;/);
  assert.match(landscape, /\.turn-banner\.color-black\.is-active \.turn-banner-inner \{[^}]*background: #dedee2;/);
  // FAB 仍右下、z-index 50 在橫幅之上，色塊垂直置中不與 FAB 重疊
  assert.match(css, /body\.two-fullscreen #panelFabBtn \{[^}]*z-index: 50;/);
});

test('底色跟回合微變、被將軍加深一階、橫幅紅底白字', () => {
  assert.match(bannerFn, /document\.body\.dataset\.turn = activeColor \?\? 'neutral';/);
  assert.match(bannerFn, /document\.body\.dataset\.check = checkColor !== null \? 'true' : 'false';/);
  assert.match(css, /body\.two-fullscreen\[data-turn="red"\] \{ background: #fceee8; \}/);
  assert.match(css, /body\.two-fullscreen\[data-turn="black"\] \{ background: #eeeef0; \}/);
  assert.match(css, /body\.two-fullscreen\[data-turn="neutral"\] \{ background: var\(--paper\); \}/);
  assert.match(css, /body\.two-fullscreen\[data-turn="red"\]\[data-check="true"\] \{ background: #fce8e4; \}/);
  assert.match(css, /body\.two-fullscreen\[data-turn="black"\]\[data-check="true"\] \{ background: #e2e2e6; \}/);
  assert.match(css, /body\.two-fullscreen \{[^}]*transition: background-color 0\.45s ease;/);
  // 被將軍橫幅紅底白字、圓點改白；橫向色塊同樣紅底（覆蓋加深底色）
  assert.match(css, /body\.two-fullscreen \.turn-banner\.is-check \.turn-banner-inner \{[^}]*background: #c02020;[^}]*color: #fff;/);
  assert.match(css, /body\.two-fullscreen \.turn-banner\.is-check \.turn-dot \{ background: #fff; \}/);
});

test('減少動態關閉過渡；非滿版橫幅隱藏、舊小標籤不殘留；SW 升 v7', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*body\.two-fullscreen,\s*body\.two-fullscreen \.turn-banner-inner \{ transition: none; \}/);
  assert.match(css, /#panelFabBtn, \.turn-banner \{ display: none; \}/);
  assert.doesNotMatch(html, /turnIndicator/);
  assert.doesNotMatch(main, /turnIndicator/);
  assert.doesNotMatch(css, /turnIndicator/);
  assert.match(sw, /const CACHE = 'kite-xiangqi-v7'/);
});
