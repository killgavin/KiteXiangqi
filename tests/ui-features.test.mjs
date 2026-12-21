// 移動顯示與父子共用：動畫／標示／建議步開關／難度分開記的產物檢查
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

test('父子共用：使用者預設分開記難度、教學模式取代建議步開關', () => {
  assert.match(html, /id="profileSelect"/);
  assert.match(html, /爸爸/);
  assert.match(html, /兒子/);
  assert.match(html, /id="teachingCheckbox"/);
  assert.doesNotMatch(html, /allowHintCheckbox/);
  assert.match(main, /difficultyByProfile\[profile\] = difficultyLevel/);
  assert.match(main, /teachingCheckbox\.disabled = mode === 'two' && game\.moves\.length > 0/);
  assert.match(main, /切換模式已重新開局/);
  // 固定五格按鈕槽位
  for (const id of ['hintBtn', 'confirmTrialBtn', 'retryTrialBtn', 'cancelHintBtn', 'undoBtn']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
});
