import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { START_FEN, parseFen } from '../dist/src/core/board.js';
import {
  DIFFICULTY_LEVELS, difficultyByLevel, migrateDifficultyLevel,
} from '../dist/src/core/difficulty.js';
import { bookMoves, pickBookMove } from '../dist/src/core/opening-book.js';

test('五級難度參數表（2026-12-20 試玩回饋調整）', () => {
  assert.deepEqual(
    DIFFICULTY_LEVELS.map((d) => [
      d.level, d.name, d.depth, d.timeMs, d.candidateCount,
      d.toleranceCp, d.nonBestProbability, d.bookMaxPly,
    ]),
    [
      [1, '新手', 1, 300, 12, 1000, 0.95, 0],
      [2, '入門', 2, 500, 5, 350, 0.65, 6],
      [3, '休閒', 3, 1000, 3, 100, 0.25, 12],
      [4, '進階', 4, 2000, 2, 40, 0.1, 20],
      [5, '高手', 5, 3000, 1, 0, 0, 20],
    ],
  );
  // 無效等級退回預設新手
  assert.equal(difficultyByLevel(99).level, 1);
  assert.equal(difficultyByLevel(0).level, 1);
});

test('舊四級存檔難度遷移 +1，新存檔不位移', () => {
  // 舊版 version 1：舊 1–4 對應新 2–5，難度不被偷偷降低
  assert.equal(migrateDifficultyLevel(1, 1), 2);
  assert.equal(migrateDifficultyLevel(2, 1), 3);
  assert.equal(migrateDifficultyLevel(3, 1), 4);
  assert.equal(migrateDifficultyLevel(4, 1), 5);
  // 無版本欄位的舊存檔同樣遷移
  assert.equal(migrateDifficultyLevel(2, undefined), 3);
  // 新版 version 2：直接用新 level，含新手 1
  assert.equal(migrateDifficultyLevel(1, 2), 1);
  assert.equal(migrateDifficultyLevel(3, 2), 3);
  assert.equal(migrateDifficultyLevel(5, 2), 5);
  // 無效值退回預設新手
  assert.equal(migrateDifficultyLevel(undefined, 2), 1);
  assert.equal(migrateDifficultyLevel('3', 1), 1);
  assert.equal(migrateDifficultyLevel(9, 1), 1);
});

test('開局庫依難度門檻：新手不用、入門前6、休閒前12、進階高手前20', () => {
  const start = parseFen(START_FEN);
  for (const d of DIFFICULTY_LEVELS) {
    if (d.bookMaxPly === 0) {
      assert.deepEqual(bookMoves(start, 0, d.bookMaxPly), []);
      assert.equal(pickBookMove(start, () => 0, 0, d.bookMaxPly), null);
    } else {
      assert.ok(bookMoves(start, 0, d.bookMaxPly).length > 0, `${d.name} 起始應有庫步`);
      assert.ok(bookMoves(start, d.bookMaxPly - 1, d.bookMaxPly).length > 0);
      assert.deepEqual(bookMoves(start, d.bookMaxPly, d.bookMaxPly), []);
    }
  }
  // 預設參數維持舊行為（前 20 半步）
  assert.ok(bookMoves(start, 19).length > 0);
  assert.deepEqual(bookMoves(start, 20), []);
});

test('預設難度為新手（index.html 選項與 main.ts 初始值）', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<option value="1" selected>1 新手</option>'));
  assert.ok(html.includes('<option value="5">5 高手</option>'));
  const main = readFileSync(
    new URL('../src/ui/main.ts', import.meta.url), 'utf8',
  );
  assert.ok(main.includes('let difficultyLevel = 1;'));
  assert.ok(main.includes('version: 2'));
});
