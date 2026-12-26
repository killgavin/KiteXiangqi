// 教學模式預設改版（2026-12-26 Gavin 定案）：照模式預設（人機全開、雙人全關）、
// 保留開關可手動改；切換模式回該模式預設覆蓋手動設定，同模式連續開新局保留
// 手動設定，還原存檔不被預設覆蓋，切模式確認取消原設定不變。
// UI 行為以產物靜態斷言驗證（與既有 UI 測試同方式）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(root, 'dist/src/ui/main.js'), 'utf8');
const sw = readFileSync(join(root, 'sw.js'), 'utf8');

const modeHandler = main.slice(
  main.indexOf("modeSelect.addEventListener"),
  main.indexOf("teachingCheckbox.addEventListener"),
);

test('切模式回預設：人機教學開、雙人教學關（含本局鎖定值）', () => {
  assert.match(
    main,
    /function resetTeachingToModeDefault\(\) \{\s*if \(mode === 'ai'\) \{\s*teachingAi = true;\s*\}\s*else \{\s*teachingTwo = false;\s*gameTeachingTwo = false;\s*\}\s*\}/,
  );
  // 切模式 handler 在模式賦值後呼叫回預設，覆蓋先前手動設定
  const assignAt = modeHandler.indexOf("mode = modeSelect.value === 'two' ? 'two' : 'ai';");
  const resetAt = modeHandler.indexOf('resetTeachingToModeDefault();');
  assert.ok(assignAt > 0 && resetAt > assignAt);
  // 全域只有切模式一處呼叫：開新局／還原存檔都不回預設
  assert.equal(main.split('resetTeachingToModeDefault();').length - 1, 1);
});

test('切模式確認取消：教學設定與原棋局都不變', () => {
  // 取消在模式賦值與回預設之前 return，選單回復原模式
  const cancelAt = modeHandler.indexOf('modeSelect.value = mode;');
  const returnAt = modeHandler.indexOf('return;', cancelAt);
  const resetAt = modeHandler.indexOf('resetTeachingToModeDefault();');
  assert.ok(cancelAt > 0 && returnAt > cancelAt && returnAt < resetAt);
});

test('同模式連續開新局保留手動設定，終局後下一局偏好套用不被洗掉', () => {
  // resetGame 不重置 teachingAi／teachingTwo，只把雙人下一局偏好
  // 套用為本局鎖定值（父子教學局連續開局教學仍開、人機關教學仍關）
  const resetGame = main.slice(
    main.indexOf('function resetGame(newGame)'),
    main.indexOf("el('newBtn')") > 0
      ? main.indexOf("el('newBtn')")
      : main.indexOf('newBtn'),
  );
  assert.match(resetGame, /gameTeachingTwo = teachingTwo;/);
  assert.doesNotMatch(resetGame, /teachingAi =|teachingTwo =|resetTeachingToModeDefault/);
  // 新局按鈕只確認覆蓋後 resetGame，不回模式預設
  const newBtn = main.slice(
    main.indexOf("addEventListener('click'"),
  );
  assert.doesNotMatch(
    main.slice(main.indexOf('confirmOverwrite(\'目前棋局尚未結束，開新局會覆蓋它。確定嗎？\')'),
      main.indexOf('confirmOverwrite(\'目前棋局尚未結束，開新局會覆蓋它。確定嗎？\')') + 200),
    /resetTeachingToModeDefault/,
  );
  assert.ok(newBtn.length > 0);
});

test('還原存檔照存檔教學狀態，不被模式預設覆蓋；無存檔依模式預設', () => {
  const load = main.slice(
    main.indexOf('function load()'),
    main.indexOf('// ---------- Web Worker ----------'),
  );
  assert.match(load, /teachingAi = saved\.teachingAi !== false;/);
  assert.match(load, /teachingTwo = saved\.teachingTwo === true \|\| saved\.allowHintTwo === true;/);
  assert.match(load, /gameTeachingTwo = typeof saved\.gameTeachingTwo === 'boolean'/);
  assert.doesNotMatch(load, /resetTeachingToModeDefault/);
  // 無存檔全新開始：初始值即模式預設（人機開、雙人關）
  assert.match(main, /let teachingAi = true;\s*let teachingTwo = false;\s*let gameTeachingTwo = false;/);
});

test('手動開關保留：人機隨時可改、雙人進行中鎖定、終局後設定下一局', () => {
  const handler = main.slice(main.indexOf("teachingCheckbox.addEventListener"));
  assert.match(handler, /teachingAi = teachingCheckbox\.checked;/);
  assert.match(handler, /if \(twoPlayerGameStarted && !gameFinished\(\)\) \{\s*render\(\);\s*return;\s*\}/);
  assert.match(handler, /teachingTwo = teachingCheckbox\.checked;/);
  assert.match(handler, /if \(!twoPlayerGameStarted\)\s*gameTeachingTwo = teachingTwo;/);
});

test('SW 快取升 v7', () => {
  assert.match(sw, /const CACHE = 'kite-xiangqi-v7'/);
});
