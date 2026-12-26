// 對齊西洋棋四處（2026-12-23 Gavin 逐項定案）：確認保護、終局後教學勾選、
// 減少動態、滿版回合橫幅。UI 行為以產物靜態斷言驗證（與既有 UI 測試同方式）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(root, 'dist/src/ui/main.js'), 'utf8');
const html = readFileSync(join(root, 'dist/index.html'), 'utf8');
const css = readFileSync(join(root, 'dist/styles.css'), 'utf8');

test('確認保護：有著法且未終局才跳確認，已終局或無著法直接放行', () => {
  // 終局判定排除 needs-decision（暫停裁決還能悔棋續弈，不算終局）
  assert.match(main, /function gameFinished\(\) \{[^}]*kind !== 'ongoing' && kind !== 'needs-decision'/);
  assert.match(
    main,
    /function confirmOverwrite\(question\) \{[\s\S]*?game\.moves\.length === 0 \|\| gameFinished\(\)\)\s*return true;[\s\S]*?window\.confirm\(question\)/,
  );
});

test('確認保護：新局與切模式文案，取消保留原棋局、切模式選單回復', () => {
  assert.match(main, /confirmOverwrite\('目前棋局尚未結束，開新局會覆蓋它。確定嗎？'\)/);
  const modeHandler = main.slice(main.indexOf("modeSelect.addEventListener"));
  assert.match(modeHandler, /confirmOverwrite\('目前棋局尚未結束，切換模式會重新開局並覆蓋它。確定嗎？'\)/);
  // 取消在 invalidateConditions 之前 return，選單回復原模式、設定不被改掉
  const cancelAt = modeHandler.indexOf('modeSelect.value = mode;');
  assert.ok(cancelAt > 0 && cancelAt < modeHandler.indexOf('invalidateConditions()'));
  // 確認後切模式流程不變：重新開局＋訊息
  assert.match(modeHandler, /切換模式已重新開局。/);
});

test('終局後教學勾選：進行中鎖定、終局解鎖只存下一局偏好', () => {
  assert.match(
    main,
    /const teachingLocked =\s*mode === 'two' && twoPlayerGameStarted && !gameFinished\(\);/,
  );
  assert.match(main, /teachingCheckbox\.disabled = teachingLocked;/);
  // 鎖定時勾選顯示本局鎖定值，解鎖（終局／未開局）顯示下一局偏好
  assert.match(main, /teachingCheckbox\.checked = teachingLocked\s*\? gameTeachingTwo\s*: mode === 'two' \? teachingTwo : teachingAi;/);
  const handler = main.slice(main.indexOf("teachingCheckbox.addEventListener"));
  assert.match(handler, /if \(twoPlayerGameStarted && !gameFinished\(\)\) \{\s*render\(\);\s*return;\s*\}/);
  assert.match(handler, /teachingTwo = teachingCheckbox\.checked;/);
  // 終局後不改本局鎖定值（悔棋續弈仍照本局教學）；未開局才兩者一起設定
  assert.match(handler, /if \(!twoPlayerGameStarted\)\s*gameTeachingTwo = teachingTwo;/);
  // 新局把下一局偏好套用為本局教學
  assert.match(main, /function resetGame\(newGame\) \{[^}]*gameTeachingTwo = teachingTwo;/);
});

test('減少動態：電腦走子不播滑動、危險標記不閃爍，標示照常', () => {
  // 滑動動畫：系統開減少動態時 animating 為 null，棋子直接到位；
  // 上一手起訖標示是 renderBoard 靜態繪製，不受動畫開關影響
  assert.match(main, /window\.matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/);
  assert.match(main, /animate && piece && !reducedMotion/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.danger-flash \{ animation: none; \}/);
});

test('滿版回合橫幅：近側正向、遠側旋轉 180 度、完整狀態搬進面板', () => {
  assert.match(html, /<div id="turnBannerNear" class="turn-banner turn-banner-near" aria-live="polite">/);
  assert.match(html, /<div id="turnBannerFar" class="turn-banner turn-banner-far" aria-hidden="true">/);
  assert.doesNotMatch(html, /turnIndicator/);
  // 非滿版隱藏；滿版橫幅不吃點擊、遠側內層旋轉 180 度
  assert.match(css, /#panelFabBtn, \.turn-banner \{ display: none; \}/);
  assert.match(css, /body\.two-fullscreen \.turn-banner \{[^}]*position: fixed;[^}]*pointer-events: none;/);
  assert.match(css, /body\.two-fullscreen \.turn-banner-far \.turn-banner-inner \{[^}]*transform: rotate\(180deg\);/);
  // 橫幅文案不含未吃子長文字（完整狀態在面板內）
  const bannerBlock = main.slice(
    main.indexOf('function renderTurnBanners'),
    main.indexOf('function renderStatus'),
  );
  assert.doesNotMatch(bannerBlock, /未吃子/);
  // 完整狀態列進出滿版搬移：進面板、離開搬回標題列
  assert.match(main, /panelEl\.prepend\(teachingBarEl, quickActionsEl, hintTextEl, statusEl\)/);
  assert.match(main, /headerEl\.append\(statusEl\)/);
  assert.match(css, /body\.two-fullscreen header \{ display: none; \}/);
});
