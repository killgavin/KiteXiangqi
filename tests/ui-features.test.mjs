// 移動顯示與單一難度設定：動畫／標示／建議步開關／難度記住上次的產物檢查
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(root, 'dist/src/ui/main.js'), 'utf8');
const html = readFileSync(join(root, 'dist/index.html'), 'utf8');

test('最後一步標示起訖可區分（深紫虛線框＋粗實線外圈）', () => {
  assert.match(main, /#5b2a86/);
  assert.match(main, /stroke-dasharray/);
  assert.doesNotMatch(main, /opacity: 0\.75/); // 舊同色紅框已移除
});

test('電腦走子滑動動畫：狀態先套用、只移動圖層、可取消、尊重 reduced-motion', () => {
  assert.match(main, /applyAndRender\(book\[.*\]\.move, true\)/);
  assert.match(main, /applyAndRender\(move, true\)/);
  assert.match(main, /duration: 380/);
  assert.match(main, /prefers-reduced-motion/);
  assert.match(main, /cancelAnimation\(\)/);
  assert.match(main, /animating\?\.id !== current\.id/); // 過期回呼防護
});

test('單一難度：無使用者切換、難度記住上次、教學模式取代建議步開關', () => {
  assert.doesNotMatch(html, /id="profileSelect"/);
  assert.doesNotMatch(html, /爸爸|兒子|父子/);
  assert.doesNotMatch(main, /爸爸|兒子|父子|profileSelect|difficultyByProfile|gameDifficultyLevel/);
  assert.match(html, /id="difficultySelect"/);
  assert.match(html, /id="teachingCheckbox"/);
  assert.doesNotMatch(html, /allowHintCheckbox/);
  // 選了難度直接生效（AI 步讀 difficultyLevel）並 save() 記住，下次開啟沿用
  assert.match(main, /difficultyByLevel\(difficultyLevel\)/);
  const handler = main.slice(main.indexOf("difficultySelect.addEventListener"));
  assert.match(handler, /difficultyLevel = difficultyByLevel\(Number\(difficultySelect\.value\)\)\.level;\s*save\(\);/);
  assert.match(main, /teachingCheckbox\.disabled = mode === 'two' && twoPlayerGameStarted/);
  assert.match(main, /切換模式已重新開局/);
  // 固定五格按鈕槽位
  for (const id of ['hintBtn', 'confirmTrialBtn', 'retryTrialBtn', 'cancelHintBtn', 'undoBtn']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
});

test('複審修正：Worker 單一請求取消、雙人鎖定、試走裁決與回應箭頭', () => {
  // 同時只允許一個引擎請求，取消清計時器且可限定用途不誤殺 AI
  assert.match(main, /cancelPendingWorker\('teaching'\)/);
  assert.match(main, /clearTimeout\(request\.timer\)/);
  assert.match(main, /pendingRequest !== pending/); // 逾時只殺目前請求
  assert.doesNotMatch(main, /pendingResolve/);
  // 關教學遞增提示序號，舊搜尋結果不得套用
  assert.match(main, /seq !== hintRequestSeq/);
  // 雙人教學鎖定用獨立開局狀態，悔棋回零步不解鎖
  assert.match(main, /twoPlayerGameStarted = true/);
  assert.doesNotMatch(main, /teachingCheckbox\.disabled = mode === 'two' && game\.moves\.length/);
  // 試走先經 clone 歷史裁決，非 ongoing 不顯示對手回應
  assert.match(main, /game\.clone\(\)/);
  assert.match(main, /此步會觸發重複局面處理/);
  // 對手回應箭頭有箭頭尖端、終點外圈不被棋子遮
  assert.match(main, /url\(#responseArrow\)/);
  // 試走將軍圈依預覽局面判定
  assert.match(main, /isInCheck\(pos, pos\.side\)/);
  // 悔棋清該局面額度、切模式清全部額度
  assert.match(main, /trialLimiter\.clearPosition\(positionId\(\)\)/);
  assert.match(main, /切換模式一律清除試走額度/);
});

test('第二輪小建議：試走序號、取消不補畫、無著法切模式重設雙人鎖定', () => {
  // 每次 startTrial 遞增序號，背景回呼驗序號（重試同一步舊回呼失效）
  assert.match(main, /const seq = \+\+trialSeq/);
  assert.match(main, /seq !== trialSeq/);
  // 被取消（response null）直接 return，不補畫靜態箭頭；逾時/失敗回 error 物件仍可 fallback
  assert.match(main, /if \(response === null\)\s*return;/);
  // 無著法切模式重設 twoPlayerGameStarted（雙人悔棋回 0 步切走再切回不鎖死）
  assert.match(main, /無著法切模式/);
  const modeHandler = main.slice(main.indexOf("modeSelect.addEventListener"));
  assert.match(modeHandler, /else \{[\s\S]*?twoPlayerGameStarted = false;/);
});
