// 單一難度設定：舊雙人存檔相容（profile 忽略、進行中棋局不壞）、介面無寫死稱呼
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { START_FEN } from '../dist/src/core/board.js';
import { resolveSavedDifficultyLevel } from '../dist/src/core/difficulty.js';
import { deserializeGame } from '../dist/src/core/game.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const main = readFileSync(join(root, 'dist/src/ui/main.js'), 'utf8');
const html = readFileSync(join(root, 'dist/index.html'), 'utf8');

test('舊存檔含 profile／雙人難度：取目前使用者難度、進行中棋局正常載入', () => {
  // 舊版 localStorage 存檔形狀：profile 與 difficultyByProfile 在最外層，
  // game 內含進行中著法
  const oldSave = {
    version: 2,
    game: { version: 1, initialFen: START_FEN, moves: ['h2e2'] },
    mode: 'ai',
    humanColor: 'red',
    difficultyLevel: 4,
    profile: 'son',
    difficultyByProfile: { dad: 4, son: 2 },
    gameDifficultyLevel: 4,
    teachingAi: true,
    teachingTwo: false,
    gameTeachingTwo: false,
    flipped: false,
  };
  // 難度取目前選的 son 那份（2），不是 dad 的 4
  assert.equal(resolveSavedDifficultyLevel(oldSave), 2);
  // 進行中棋局照常還原，著法不遺失、不降級為新局
  const result = deserializeGame(JSON.stringify(oldSave.game));
  assert.equal(result.recovered, false);
  assert.deepEqual(result.game.moves, ['h2e2']);
  // main 載入時忽略舊 profile 欄位（含誤放在 game 內的），不讓棋局降級
  assert.match(main, /delete gameData\.profile;/);
  assert.match(main, /difficultyLevel = resolveSavedDifficultyLevel\(saved\);/);
});

test('新存檔只寫單一 difficultyLevel，不再寫 profile／雙人難度', () => {
  const saveBody = main.slice(
    main.indexOf('function save()'),
    main.indexOf('function load()'),
  );
  assert.match(saveBody, /difficultyLevel,/);
  assert.doesNotMatch(saveBody, /profile|difficultyByProfile|gameDifficultyLevel/);
});

test('介面可見文字無爸爸／兒子／父子，標題維持 KiteXiangqi 象棋', () => {
  assert.match(html, /<title>KiteXiangqi 象棋<\/title>/);
  assert.doesNotMatch(html, /爸爸|兒子|父子|profileSelect/);
  assert.doesNotMatch(main, /爸爸|兒子|父子/);
  // 難度下拉仍在（單一設定），教學開關仍獨立存在
  assert.match(html, /id="difficultySelect"/);
  assert.match(html, /id="teachingCheckbox"/);
});
