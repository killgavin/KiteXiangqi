import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, deserializeGame } from '../dist/src/core/game.js';
import { XiangqiEngine } from '../dist/src/engine/engine.js';
import { START_FEN } from '../dist/src/core/board.js';

test('將死與困斃裁決', () => {
  const mate = new Game('4k4/3P1P3/4R4/9/9/9/9/9/9/5K3 b - - 0 1');
  assert.deepEqual(mate.status(), { kind: 'checkmate', winner: 'red' });
  const stale = new Game('4k4/3R1R3/9/9/9/9/9/9/9/5K3 b - - 0 1');
  assert.deepEqual(stale.status(), { kind: 'stalemate', winner: 'red' });
});

test('非法步拒絕、悔棋還原', () => {
  const game = new Game();
  assert.throws(() => game.move('e3e5'), /非法著法/);
  game.move('h2e2');
  game.move('h7e7');
  assert.equal(game.undo(), true);
  assert.equal(game.undo(), true);
  assert.equal(game.undo(), false);
  assert.equal(game.currentFen(), START_FEN);
  assert.equal(game.legalMoves().length, 44);
});

test('一般重複判和', () => {
  const game = new Game();
  const cycle = ['b0c2', 'b9c7', 'c2b0', 'c7b9'];
  for (let i = 0; i < 2; i++) {
    for (const move of cycle) game.move(move);
  }
  assert.deepEqual(game.status(), { kind: 'draw', reason: 'repetition' });
});

test('單方長將判負與 AI 根步過濾', () => {
  const game = new Game('4k4/9/9/R8/9/9/9/9/9/5K3 w - - 0 1');
  const seq = ['a6e6', 'e9d9', 'e6d6', 'd9e9', 'd6e6', 'e9d9', 'e6d6', 'd9e9'];
  for (const move of seq) game.move(move);
  // 下一步 d6e6 會形成第三次重複且紅方步步將軍，應被過濾
  const filtered = game.filterAiCandidates([
    { move: 'd6e6', score: 100 },
    { move: 'd6d5', score: 0 },
  ]);
  assert.deepEqual(filtered.map((c) => c.move), ['d6d5']);
  const status = game.move('d6e6');
  assert.deepEqual(status, {
    kind: 'perpetual-check-loss',
    loser: 'red',
    winner: 'black',
  });
});

test('無吃子達門檻僅提示協議和棋、不暫停對弈（R2-03）', () => {
  const game = new Game('3k5/9/9/9/9/9/9/9/9/R3K4 w - - 119 60');
  const status = game.move('a0a1');
  assert.equal(status.kind, 'ongoing');
  assert.equal(status.noCaptureLimitReached, true);
  // 達門檻後仍可繼續走棋，不卡住
  assert.ok(game.legalMoves().length > 0);
  const next = game.move('d9d8');
  assert.equal(next.kind, 'ongoing');
  assert.equal(next.noCaptureLimitReached, true);
  // 同意和棋仍可用
  game.agreeDraw();
  assert.deepEqual(game.status(), { kind: 'draw', reason: 'agreed' });
  game.undo();
  assert.equal(game.status().kind, 'ongoing');
});

test('棋局 JSON 序列化與損壞降級', () => {
  const game = new Game();
  game.move('h2e2');
  game.move('b9c7');
  const restored = deserializeGame(game.serialize());
  assert.equal(restored.recovered, false);
  assert.deepEqual(restored.game.moves, ['h2e2', 'b9c7']);
  assert.equal(restored.game.currentFen(), game.currentFen());

  for (const bad of ['not json', '{"version":2}', '{"version":1,"initialFen":"x","moves":[]}',
    '{"version":1,"initialFen":"' + START_FEN + '","moves":["e3e5"]}']) {
    const result = deserializeGame(bad);
    assert.equal(result.recovered, true);
    assert.equal(result.game.moves.length, 0);
    assert.ok(result.error);
  }
});

test('引擎 patch：search 回傳 score/PV', () => {
  const engine = new XiangqiEngine();
  const result = engine.search(START_FEN, { depth: 3 });
  const game = new Game();
  assert.ok(game.legalMoves().includes(result.bestMove));
  assert.equal(typeof result.score, 'number');
  assert.equal(result.pv[0], result.bestMove);
  assert.ok(result.pv.length >= 2);
  assert.equal(result.depth, 3);
});

test('引擎 patch：根節點候選分數', () => {
  const engine = new XiangqiEngine();
  const candidates = engine.candidates(START_FEN, 2);
  const legal = new Set(new Game().legalMoves());
  assert.equal(candidates.length, 44);
  for (const c of candidates) {
    assert.ok(legal.has(c.move));
    assert.equal(typeof c.score, 'number');
  }
  for (let i = 1; i < candidates.length; i++) {
    assert.ok(candidates[i - 1].score >= candidates[i].score);
  }
});

test('引擎限時搜尋回傳合法步', () => {
  const engine = new XiangqiEngine();
  const start = Date.now();
  const result = engine.search(START_FEN, { depth: 64, timeMs: 300 });
  assert.ok(Date.now() - start < 2000);
  assert.ok(new Game().legalMoves().includes(result.bestMove));
});
