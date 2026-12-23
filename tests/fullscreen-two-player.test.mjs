// 雙人對戰滿版＋浮動面板：觸控裝置限定、棋盤盡量大但四邊留白、既有節點搬移不複製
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

test('滿版觸發：雙人模式＋coarse pointer，桌面滑鼠與人機不進滿版', () => {
  assert.match(main, /matchMedia\('\(pointer: coarse\)'\)/);
  assert.match(main, /mode === 'two' && coarsePointerQuery\.matches/);
  assert.match(main, /classList\.toggle\('two-fullscreen', on\)/);
  // 指標型態改變（接上／拔掉滑鼠）即時進出滿版
  assert.match(main, /coarsePointerQuery\.addEventListener\('change', updateTwoFullscreen\)/);
  // CSS 滿版規則全部包在 coarse pointer 媒體查詢內，fine pointer 不受影響
  const mediaAt = css.indexOf('@media (pointer: coarse)');
  assert.ok(mediaAt > 0, '缺 @media (pointer: coarse)');
  assert.ok(css.indexOf('body.two-fullscreen {') > mediaAt, '滿版規則須在媒體查詢內');
  assert.doesNotMatch(css.slice(0, mediaAt), /body\.two-fullscreen[ {]/);
});

test('棋盤盡量大但四邊留白置中、頁面不捲動，回合小標籤左上留白區、完整狀態進面板', () => {
  assert.match(css, /body\.two-fullscreen \{[^}]*overflow: hidden;[^}]*height: 100dvh;/);
  // 留白量：clamp(12px, 3vmin, 28px)，手機約 12px、平板約 24–28px
  assert.match(css, /--board-margin: clamp\(12px, 3vmin, 28px\);/);
  // 棋盤尺寸同時受寬高約束且兩邊都扣掉四邊留白（寬高比 0.903）
  assert.match(css, /width: min\(calc\(100vw - 2 \* var\(--board-margin\)\), calc\(\(100dvh - 2 \* var\(--board-margin\)\) \* 0\.903\)\);/);
  // 舊貼邊滿版公式不得殘留，棋盤也不再被覆寫成無圓角無陰影
  assert.doesNotMatch(css, /width: min\(100vw, calc\(100dvh \* 0\.903\)\)/);
  assert.doesNotMatch(css, /body\.two-fullscreen #board svg \{ border-radius: 0;/);
  assert.match(css, /body\.two-fullscreen main \{[^}]*align-items: center;[^}]*justify-content: center;/);
  // 回合小標籤浮在左上留白區（偏移取留白一半），FAB 貼右下留白區；
  // 標題列整列隱藏，完整狀態列搬進面板（未吃子步數等仍看得到）
  assert.match(css, /body\.two-fullscreen header \{ display: none; \}/);
  assert.match(css, /body\.two-fullscreen #turnIndicator \{[^}]*top: calc\(env\(safe-area-inset-top, 0px\) \+ var\(--board-margin\) \/ 2\);[^}]*left: calc\(env\(safe-area-inset-left, 0px\) \+ var\(--board-margin\) \/ 2\);[^}]*border-radius: 999px;[^}]*pointer-events: none;/);
  assert.match(html, /id="turnIndicator"/);
  assert.match(css, /#panelFabBtn, #turnIndicator \{ display: none; \}/);
  assert.match(main, /panelEl\.prepend\(teachingBarEl, quickActionsEl, hintTextEl, statusEl\)/);
  assert.match(main, /headerEl\.append\(statusEl\)/);
  assert.match(css, /body\.two-fullscreen #panelFabBtn \{[^}]*right: calc\(env\(safe-area-inset-right, 0px\) \+ var\(--board-margin\) \/ 2\);[^}]*bottom: calc\(env\(safe-area-inset-bottom, 0px\) \+ var\(--board-margin\) \/ 2\);/);
  // 面板右緣對齊留白、底緣在 FAB 上方
  assert.match(css, /body\.two-fullscreen #panel \{[^}]*right: var\(--board-margin\);[^}]*bottom: calc\(env\(safe-area-inset-bottom, 0px\) \+ var\(--board-margin\) \/ 2 \+ 44px \+ 0\.5rem\);/);
});

test('浮動面板：既有 #panel 改 fixed overlay、限高 50dvh 內部捲動，未展開不顯示', () => {
  assert.match(css, /body\.two-fullscreen #panel \{[^}]*position: fixed;[^}]*max-height: 50dvh;[^}]*overflow-y: auto;/);
  // 教學列與五格按鈕搬到面板最上方（prepend 順序：教學列在前、按鈕其次）
  assert.match(main, /panelEl\.prepend\(teachingBarEl, quickActionsEl, hintTextEl, statusEl\)/);
  assert.match(css, /body\.two-fullscreen:not\(\.panel-open\) #panel \{ display: none; \}/);
  // 右下角小顆半透明 ☰，z-index 在面板（40）與狀態列（30）之上
  assert.match(html, /id="panelFabBtn"[^>]*aria-expanded="false"[^>]*>☰<\/button>/);
  assert.match(css, /#panelFabBtn, #turnIndicator \{ display: none; \}/);
  assert.match(css, /body\.two-fullscreen #panelFabBtn \{[^}]*position: fixed;[^}]*z-index: 50;[^}]*background: rgba\(43, 33, 24, 0\.45\);/);
});

test('面板重用既有 DOM 節點：教學列／五格按鈕／提示文字搬入搬出、不複製', () => {
  assert.match(html, /id="teachingBar"/);
  assert.match(html, /id="quickActions"/);
  assert.match(main, /panelEl\.prepend\(teachingBarEl, quickActionsEl, hintTextEl, statusEl\)/);
  assert.match(main, /boardWrapEl\.append\(teachingBarEl, quickActionsEl, hintTextEl\)/);
  // 五格按鈕在 HTML 只出現一次（沒有複製一份進面板）
  for (const id of ['hintBtn', 'confirmTrialBtn', 'retryTrialBtn', 'cancelHintBtn', 'undoBtn']) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `${id} 不應複製`);
  }
});

test('FAB 切換面板、點面板外或 Esc 收起，展開後不自動收起', () => {
  assert.match(main, /panelFabBtn\.addEventListener\('click'/);
  assert.match(main, /setPanelOpen\(!document\.body\.classList\.contains\('panel-open'\)\)/);
  assert.match(main, /!panelEl\.contains\(target\) && !panelFabBtn\.contains\(target\)/);
  assert.match(main, /event\.key === 'Escape'/);
  assert.match(main, /panelFabBtn\.setAttribute\('aria-expanded', String\(open\)\)/);
});

test('模式切換與還原：切人機離開滿版、存檔雙人啟動直接滿版、SW 升 v5', () => {
  // modeSelect change 與啟動 load() 後都呼叫 updateTwoFullscreen
  assert.equal(main.split('updateTwoFullscreen();').length - 1, 2);
  assert.ok(main.indexOf('load();') < main.lastIndexOf('updateTwoFullscreen();'));
  assert.match(sw, /const CACHE = 'kite-xiangqi-v5'/);
});
