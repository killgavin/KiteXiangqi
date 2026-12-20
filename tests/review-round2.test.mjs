// 複審第二輪（ChatGPT R2-01～R2-04）修正的迴歸測試
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { START_FEN } from '../dist/src/core/board.js';
import { Game, validateHint } from '../dist/src/core/game.js';
import { XiangqiEngine } from '../dist/src/engine/engine.js';

test('R2-01 逾時搜尋最佳步／評分／PV／深度同源', () => {
  const engine = new XiangqiEngine();
  const legal = new Set(new Game().legalMoves());
  // 短預算多次：不論在哪一層逾時，bestMove 必須等於同次完整迭代的 pv[0]
  for (const timeMs of [1, 5, 20, 50, 120]) {
    const result = engine.search(START_FEN, { depth: 64, timeMs });
    assert.ok(legal.has(result.bestMove), `timeMs=${timeMs} 最佳步合法`);
    assert.equal(result.pv[0], result.bestMove, `timeMs=${timeMs} pv[0]==bestMove`);
    assert.equal(typeof result.score, 'number');
    assert.ok(result.depth >= 0 && result.depth <= 64);
    // depth=0 僅允許無完整迭代的退路，此時 PV 只有最佳步、評分為 0
    if (result.depth === 0) {
      assert.deepEqual(result.pv, [result.bestMove]);
      assert.equal(result.score, 0);
    } else {
      assert.ok(result.pv.length >= 1);
    }
  }
  // 固定深度完整搜尋：深度與 PV 長度對應同一次迭代
  const full = engine.search(START_FEN, { depth: 3 });
  assert.equal(full.depth, 3);
  assert.equal(full.pv[0], full.bestMove);
});

test('R2-02 間接攻擊重複不誤判和，改暫停裁決', () => {
  // 紅兵 a5/b5 來回移動，交替讓 a、b 兩車攻擊黑炮 a8/b8（間接攻擊）
  const game = new Game('4k4/c8/9/9/P8/9/9/9/9/RR3K3 w - - 0 1');
  const cycle = ['a5b5', 'a8b8', 'b5a5', 'b8a8'];
  for (let i = 0; i < 2; i++) for (const move of cycle) game.move(move);
  const status = game.status();
  assert.equal(status.kind, 'needs-decision');
  assert.equal(status.reason, 'complex-repetition');

  // 明確一般重複仍判和（靜態攻擊與循環無關，不誤觸暫停）
  const ordinary = new Game();
  const knightCycle = ['b0c2', 'b9c7', 'c2b0', 'c7b9'];
  for (let i = 0; i < 2; i++) for (const move of knightCycle) ordinary.move(move);
  assert.deepEqual(ordinary.status(), { kind: 'draw', reason: 'repetition' });

  // 明確單方長將仍判負
  const perpetual = new Game('4k4/9/9/R8/9/9/9/9/9/5K3 w - - 0 1');
  const seq = ['a6e6', 'e9d9', 'e6d6', 'd9e9', 'd6e6', 'e9d9', 'e6d6', 'd9e9'];
  for (const move of seq) perpetual.move(move);
  assert.deepEqual(perpetual.move('d6e6'), {
    kind: 'perpetual-check-loss', loser: 'red', winner: 'black',
  });
});

test('R2-03 自然限著達門檻仍可續弈，引擎不自動和棋評估', () => {
  const game = new Game('3k5/9/9/9/9/9/9/9/9/R3K4 w - - 119 60');
  const status = game.move('a0a1'); // 未吃子達 120 半步
  assert.equal(status.kind, 'ongoing');
  assert.equal(status.noCaptureLimitReached, true);
  // 後續雙方都還能走，不進 needs-decision
  assert.equal(game.move('d9d8').kind, 'ongoing');
  assert.equal(game.move('a1a2').kind, 'ongoing');
  assert.equal(game.status().noCaptureLimitReached, true);

  // 引擎內部 sixty>=120 自動和棋已停用：紅方多一車，達門檻局面
  // 搜尋評分仍應明顯有利紅方，而非被當和棋回 0
  const engine = new XiangqiEngine();
  const fen = '3k5/9/9/9/9/9/9/9/9/R3K4 w - - 120 61';
  const result = engine.search(fen, { depth: 2 });
  assert.ok(result.score > 500, `多車局面評分應有利紅方，實際 ${result.score}`);
});

test('R2-04 建議步 PV 經歷史裁決，不含終局後步', () => {
  // 一般重複即將成立：再走一輪循環的最後一步即第三次重複判和
  const game = new Game();
  const cycle = ['b0c2', 'b9c7', 'c2b0', 'c7b9'];
  for (const move of cycle) game.move(move);
  for (const move of cycle.slice(0, 3)) game.move(move);
  // 此時黑方行棋，c7b9 形成第三次重複判和；PV 後續步不應顯示
  assert.equal(game.sideToMove, 'black');
  const hint = validateHint(game, 'c7b9', ['c7b9', 'b0c2', 'b9c7']);
  assert.ok(hint);
  assert.equal(hint.move, 'c7b9');
  assert.deepEqual(hint.followUpMoves, []);

  // 未觸發裁決的正常 PV 仍完整顯示後續變化
  const fresh = new Game();
  const ok = validateHint(fresh, 'b0c2', ['b0c2', 'b9c7', 'c2b0']);
  assert.deepEqual(ok.followUpMoves, ['b9c7', 'c2b0']);
});

test('可選小修：開局庫啟用同時參考 FEN 回合數', async () => {
  const { parseFen } = await import('../dist/src/core/board.js');
  const { bookMoves } = await import('../dist/src/core/opening-book.js');
  const start = parseFen(START_FEN);
  assert.ok(bookMoves(start, 0).length > 0);
  // 同一局面但 FEN 回合數已到中後期（匯入局面）：不用庫步
  const late = parseFen(START_FEN.replace(/ 0 1$/, ' 0 30'));
  assert.deepEqual(bookMoves(late, 0), []);
});
