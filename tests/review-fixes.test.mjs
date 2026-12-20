// 複審第一輪（ChatGPT／Gemini）P1／P2 修正的迴歸測試
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  START_FEN, indexOf, legalMoves, parseFen,
} from '../dist/src/core/board.js';
import {
  Game, deserializeGame, parseGameJson, validateHint,
} from '../dist/src/core/game.js';
import {
  DIFFICULTY_LEVELS, isMateScore, pickCandidate,
} from '../dist/src/core/difficulty.js';
import { OPENING_LINES, bookMoves, pickBookMove } from '../dist/src/core/opening-book.js';
import { toChineseNotation } from '../dist/src/core/notation.js';
import { XiangqiEngine, convertScore } from '../dist/src/engine/engine.js';
import { EpochGuard } from '../dist/src/ui/worker-protocol.js';

test('P1-1 難度表與評分尺度：兵=100、將殺獨立處理', () => {
  assert.deepEqual(
    DIFFICULTY_LEVELS.map((d) => [
      d.depth, d.candidateCount, d.toleranceCp, d.nonBestProbability,
    ]),
    [
      [1, 12, 1000, 0.95],
      [2, 5, 350, 0.65],
      [3, 3, 100, 0.25],
      [4, 2, 40, 0.1],
      [5, 1, 0, 0],
    ],
  );
  // 上游子力換算：兵30→100、士相120→400、馬270→900、炮285→950、車600→2000
  assert.equal(convertScore(30), 100);
  assert.equal(convertScore(120), 400);
  assert.equal(convertScore(270), 900);
  assert.equal(convertScore(285), 950);
  assert.equal(convertScore(600), 2000);
  assert.equal(convertScore(-270), -900);
  // 將殺分數獨立映射且保留快慢排序
  assert.ok(isMateScore(convertScore(48999)));
  assert.ok(convertScore(48999) > convertScore(48990));
  assert.ok(convertScore(-48999) < convertScore(-48990));
  // 最佳步為將殺時，新手難度也不得抽樣到非將殺步
  const candidates = [
    { move: 'a0a1', score: convertScore(48995) },
    { move: 'a0a2', score: 500 },
    { move: 'a0a3', score: convertScore(48990) },
  ];
  for (let i = 0; i < 200; i++) {
    const picked = pickCandidate(candidates, DIFFICULTY_LEVELS[0]);
    assert.ok(isMateScore(picked.score), `抽到非將殺步 ${picked.move}`);
  }
  // 新手容許落差 1000 厘兵（約一馬炮，會偶爾送子），但落差外（-1200）永不選
  const loseKnight = [
    { move: 'a0a1', score: 0 },
    { move: 'a0a2', score: -1200 },
  ];
  for (let i = 0; i < 50; i++) {
    assert.equal(pickCandidate(loseKnight, DIFFICULTY_LEVELS[0]).move, 'a0a1');
  }
});

test('P1-2 候選搜尋逾時回傳完整集合，不回部分候選', () => {
  const engine = new XiangqiEngine();
  const legal = new Set(new Game().legalMoves());
  for (const [depth, timeMs] of [[5, 1], [5, 30], [4, 50]]) {
    const candidates = engine.candidates(START_FEN, depth, timeMs);
    assert.equal(
      candidates.length, legal.size,
      `depth=${depth} timeMs=${timeMs} 候選不完整：${candidates.length}`,
    );
    for (const c of candidates) assert.ok(legal.has(c.move));
  }
  // 極短時間 search 也回合法步且 PV 與最佳步一致
  const result = engine.search(START_FEN, { depth: 64, timeMs: 1 });
  assert.ok(legal.has(result.bestMove));
  assert.equal(result.pv[0], result.bestMove);
});

test('P1-3 UI 競態守衛：epoch／模式／行棋方／步數任一改變即失效', () => {
  const guard = new EpochGuard();
  const snap = guard.snapshot('ai', 'black', 5);
  assert.equal(guard.isCurrent(snap, 'ai', 'black', 5), true);
  assert.equal(guard.isCurrent(snap, 'two', 'black', 5), false);
  assert.equal(guard.isCurrent(snap, 'ai', 'red', 5), false);
  assert.equal(guard.isCurrent(snap, 'ai', 'black', 6), false);
  guard.invalidate(); // 模式切換／新局／匯入／悔棋等統一失效
  assert.equal(guard.isCurrent(snap, 'ai', 'black', 5), false);
  // 產物層面確認失效入口與 Worker 錯誤處理已接上
  const main = readFileSync('dist/src/ui/main.js', 'utf8');
  assert.match(main, /invalidateConditions/);
  assert.match(main, /onmessageerror/);
  assert.match(main, /系統建議和棋/);
});

test('P1-4 filterAiCandidates 長棋局效能與等價性', () => {
  // 確定性產生 80 半步棋局（保持 ongoing、避免重複裁決）
  const game = new Game();
  let seed = 12345;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  while (game.moves.length < 80) {
    const options = game.legalMoves()
      .map((move) => ({ move, order: rng() }))
      .sort((a, b) => a.order - b.order);
    let advanced = false;
    for (const { move } of options) {
      const trial = game.clone();
      if (trial.move(move).kind === 'ongoing') {
        game.move(move);
        advanced = true;
        break;
      }
    }
    assert.ok(advanced, `第 ${game.moves.length} 半步無可續走步`);
  }
  const candidates = game.legalMoves().map((move) => ({ move, score: 0 }));
  const start = Date.now();
  const filtered = game.filterAiCandidates(candidates);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 400, `過濾耗時 ${elapsed}ms，應明顯低於舊版約 1.2 秒`);
  // 等價性：逐一試走的結果與過濾一致
  const mover = game.sideToMove;
  for (const candidate of candidates) {
    const trial = game.clone();
    const status = trial.move(candidate.move);
    const losing =
      (status.kind === 'perpetual-check-loss' && status.loser === mover) ||
      ((status.kind === 'checkmate' || status.kind === 'stalemate') &&
        status.winner !== mover);
    assert.equal(filtered.includes(candidate), !losing, candidate.move);
  }
  // clone 快照獨立：改 clone 不影響原棋局
  const copy = game.clone();
  copy.undo();
  assert.equal(game.moves.length, 80);
  assert.equal(copy.moves.length, 79);
});

test('P1-5 FEN 可對弈驗證與禁止吃將帥', () => {
  // 複審重現案例：非行棋方被將軍，必須拒絕
  assert.throws(
    () => parseFen('r3k4/4R4/9/9/9/9/9/9/9/5K3 w - - 0 1'),
    /非行棋方正被將軍/,
  );
  // 將帥不在九宮
  assert.throws(
    () => parseFen('k8/9/9/9/9/9/9/9/9/4K4 w - - 0 1'),
    /黑將不在九宮/,
  );
  assert.throws(
    () => parseFen('4k4/9/9/9/9/9/9/9/9/K8 w - - 0 1'),
    /紅帥不在九宮/,
  );
  // 棋子數量超限
  assert.throws(
    () => parseFen('4k4/9/9/9/9/9/9/9/9/RRRK3R1 w - - 0 1'),
    /數量 .* 超過上限/,
  );
  assert.throws(
    () => parseFen('4k4/9/9/9/9/PPPPPP3/9/9/9/4K4 w - - 0 1'),
    /超過上限/,
  );
  // 超長輸入與多餘欄位
  assert.throws(() => parseFen('9/'.repeat(200)), /長度上限/);
  assert.throws(
    () => parseFen(`${START_FEN} extra`),
    /欄位過多/,
  );
  // 走法生成禁止直接吃將帥（手動構造局面繞過 FEN 驗證）
  const pos = parseFen('4k4/9/9/9/9/9/9/9/9/5K3 w - - 0 1');
  pos.board[indexOf(4, 8)] = { id: 99, type: 'R', color: 'red' };
  assert.ok(!legalMoves(pos).includes('e8e9'));
});

test('P1-6 重複裁決保守化：疑似長捉與部分將軍不直接判和', () => {
  // 疑似長捉：紅車每步都攻擊同一黑馬，馬來回逃避
  const chase = new Game('4k4/1n7/9/R8/9/9/9/9/9/5K3 w - - 0 1');
  const chaseCycle = ['a6a8', 'b8c6', 'a8a6', 'c6b8'];
  for (let i = 0; i < 2; i++) for (const move of chaseCycle) chase.move(move);
  assert.equal(chase.status().kind, 'needs-decision');
  assert.equal(chase.status().reason, 'complex-repetition');

  // 部分將軍（非明確單方長將）：紅車一將一閒
  const partial = new Game('4k4/9/9/R8/9/9/9/9/9/5K3 w - - 0 1');
  const partialCycle = ['a6e6', 'e9d9', 'e6a6', 'd9e9'];
  for (let i = 0; i < 2; i++) for (const move of partialCycle) partial.move(move);
  assert.equal(partial.status().kind, 'needs-decision');

  // 長將裁決優先於自然限著：同一步同時達 120 半步與長將判負
  const priority = new Game('4k4/9/9/R8/9/9/9/9/9/5K3 w - - 111 60');
  const seq = ['a6e6', 'e9d9', 'e6d6', 'd9e9', 'd6e6', 'e9d9', 'e6d6', 'd9e9'];
  for (const move of seq) priority.move(move);
  const status = priority.move('d6e6'); // 未吃子達 120 且長將判負
  assert.deepEqual(status, {
    kind: 'perpetual-check-loss', loser: 'red', winner: 'black',
  });
});

test('P1-7 建議步經裁決過濾、PV 逐步驗合法', () => {
  const game = new Game('4k4/9/9/R8/9/9/9/9/9/5K3 w - - 0 1');
  const seq = ['a6e6', 'e9d9', 'e6d6', 'd9e9', 'd6e6', 'e9d9', 'e6d6', 'd9e9'];
  for (const move of seq) game.move(move);
  // d6e6 是長將判負步，不可推薦
  assert.equal(validateHint(game, 'd6e6', ['d6e6', 'e9d9']), null);
  // 合規步 + 合法 PV
  const ok = validateHint(game, 'd6a6', ['d6a6', 'e9d9', 'a6a5']);
  assert.equal(ok.move, 'd6a6');
  assert.deepEqual(ok.followUpMoves, ['e9d9', 'a6a5']);
  // PV 與最佳步不一致或含非法步 → 省略 PV
  assert.deepEqual(validateHint(game, 'd6a6', ['d6e6']).followUpMoves, []);
  assert.deepEqual(
    validateHint(game, 'd6a6', ['d6a6', 'e9e7']).followUpMoves, [],
  );
});

test('P1-8 dist 授權產物', () => {
  const license = readFileSync('dist/LICENSE', 'utf8');
  assert.match(license, /MIT License/);
  assert.match(license, /Maksym Korzh/);
  const notices = readFileSync('dist/THIRD_PARTY_NOTICES.md', 'utf8');
  assert.match(notices, /Wukong Xiangqi/);
  assert.match(notices, /9ef8db735e78ec640a64d50240698087b44c5294/);
});

test('P2 開局庫名稱正確、只在初期啟用', () => {
  const line = OPENING_LINES.find((l) => l.variation === '仙人指路對卒底炮');
  assert.ok(line);
  assert.equal(line.moves[1], 'b7c7'); // 炮2平3 卒底炮，非進卒
  const game = new Game();
  game.move(line.moves[0]);
  assert.equal(toChineseNotation(game.position, line.moves[1]), '炮2平3');
  // 中後期重入起始局面不用庫步
  const start = parseFen(START_FEN);
  assert.ok(bookMoves(start, 0).length > 0);
  assert.deepEqual(bookMoves(start, 20), []);
  assert.deepEqual(bookMoves(start, 40), []);
  assert.equal(pickBookMove(start, () => 0, 24), null);
});

test('P2 協議和棋納入棋局 JSON、舊版相容、匯入白名單與大小上限', () => {
  const game = new Game();
  game.move('h2e2');
  game.agreeDraw();
  const restored = parseGameJson(game.serialize());
  assert.equal(restored.agreedDraw, true);
  assert.deepEqual(restored.status(), { kind: 'draw', reason: 'agreed' });
  // 舊版 JSON 無 agreedDraw 欄位
  const legacy = parseGameJson(
    JSON.stringify({ version: 1, initialFen: START_FEN, moves: ['h2e2'] }),
  );
  assert.equal(legacy.agreedDraw, false);
  // 未知欄位、畸形型別、超大輸入一律拒絕且不拋未捕捉例外
  assert.throws(
    () => parseGameJson(JSON.stringify({
      version: 1, initialFen: START_FEN, moves: [], evil: true,
    })),
    /未知欄位/,
  );
  assert.throws(
    () => parseGameJson(JSON.stringify({
      version: 1, initialFen: START_FEN, moves: 'h2e2',
    })),
    /格式損壞/,
  );
  assert.throws(() => parseGameJson('x'.repeat(200001)), /長度上限/);
  assert.throws(() => parseGameJson('{"version":1,'), /不是有效的 JSON/);
  const recovered = deserializeGame('{"version":1,"initialFen":123,"moves":[]}');
  assert.equal(recovered.recovered, true);
});
