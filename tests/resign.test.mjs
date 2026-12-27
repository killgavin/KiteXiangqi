import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Game, parseGameJson } from '../dist/src/core/game.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const main = readFileSync(
  new URL('../dist/src/ui/main.js', import.meta.url), 'utf8',
);
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

test('認輸終局：認輸方判負、對方勝，終局後不能再走子或重複認輸', () => {
  const game = new Game();
  game.move('h2e2');
  // 雙人目前回合方（黑方）認輸
  assert.equal(game.resign(game.sideToMove), true);
  assert.deepEqual(game.status(), {
    kind: 'resigned', loser: 'black', winner: 'red',
  });
  assert.equal(game.legalMoves().length, 0);
  assert.throws(() => game.move('h7e7'), /棋局已結束/);
  // 已終局再認輸無效、狀態不變
  assert.equal(game.resign('red'), false);
  assert.equal(game.status().loser, 'black');
});

test('人機玩家認輸：不論目前輪到誰，玩家方判負', () => {
  const game = new Game();
  game.move('h2e2'); // 玩家執紅走完，輪到電腦（黑方）
  assert.equal(game.sideToMove, 'black');
  assert.equal(game.resign('red'), true);
  assert.deepEqual(game.status(), {
    kind: 'resigned', loser: 'red', winner: 'black',
  });
});

test('已將死終局按認輸無效，不覆蓋原裁決', () => {
  const mate = new Game('4k4/3P1P3/4R4/9/9/9/9/9/9/5K3 b - - 0 1');
  assert.equal(mate.status().kind, 'checkmate');
  assert.equal(mate.resign('red'), false);
  assert.deepEqual(mate.status(), { kind: 'checkmate', winner: 'red' });
});

test('悔棋清除認輸，回到認輸前繼續下（比照西洋棋）', () => {
  const game = new Game();
  game.move('h2e2');
  game.move('h7e7');
  game.resign('red');
  assert.equal(game.status().kind, 'resigned');
  assert.equal(game.undo(), true);
  assert.equal(game.status().kind, 'ongoing');
  assert.equal(game.resigned, null);
  assert.ok(game.legalMoves().length > 0);
});

test('認輸納入棋局 JSON 存取，舊 JSON 無欄位照常讀取', () => {
  const game = new Game();
  game.move('h2e2');
  game.resign('black');
  const restored = parseGameJson(game.serialize());
  assert.deepEqual(restored.status(), {
    kind: 'resigned', loser: 'black', winner: 'red',
  });
  assert.equal(restored.moves.length, 1);

  const legacy = parseGameJson(JSON.stringify({
    version: 1, initialFen: game.initialFen, moves: ['h2e2'],
  }));
  assert.equal(legacy.status().kind, 'ongoing');

  assert.throws(
    () => parseGameJson(JSON.stringify({
      version: 1, initialFen: game.initialFen, moves: [], resigned: 'green',
    })),
    /resigned/,
  );
});

test('介面：認輸按鈕位置、確認文案、停用條件、狀態與記譜文案', () => {
  // 控制順序比照西洋棋：新局／翻轉／認輸／同意和棋
  const order = ['newBtn', 'flipBtn', 'resignBtn', 'drawBtn']
    .map((id) => html.indexOf(`id="${id}"`));
  assert.ok(order.every((pos) => pos >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(html, /id="resignBtn" type="button">認輸</);

  // 人機玩家認輸、雙人回合方認輸；確認對話框文案比照西洋棋
  assert.match(main, /mode === 'ai' \? humanColor : game\.sideToMove/);
  assert.match(main, /確定要認輸嗎？/);
  assert.match(main, /確定要讓\$\{colorName\(color\)\}認輸嗎？/);
  // 電腦思考中可認輸：handler 先 invalidateConditions 停止思考
  assert.match(main, /resignBtn\.addEventListener\('click'[\s\S]*?invalidateConditions\(\);[\s\S]*?game\.resign\(color\)/);
  // 停用條件：已終局／無著法／試走中／動畫中
  assert.match(main, /resignBtn\.disabled =\s*gameFinished\(\) \|\| game\.moves\.length === 0 \|\|\s*teach\.stage === 'trial' \|\| animating !== null/);
  // 終局文案與記譜結果列
  assert.match(main, /\$\{colorName\(status\.loser\)\}認輸，\$\{colorName\(status\.winner\)\}勝/);
  assert.match(main, /li\.className = 'result'/);
  // 雙人橫幅勝方醒目（resigned 納入 finished／active 判定）
  assert.match(main, /status\.kind === 'resigned'/);
});

test('SW 快取升 v8', () => {
  assert.match(sw, /const CACHE = 'kite-xiangqi-v8'/);
});
