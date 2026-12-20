import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Game } from '../dist/src/core/game.js';
import { START_FEN, parseFen } from '../dist/src/core/board.js';
import {
  DIFFICULTY_LEVELS, difficultyByLevel, pickCandidate,
} from '../dist/src/core/difficulty.js';
import {
  OPENING_LINES, bookMoves, pickBookMove,
} from '../dist/src/core/opening-book.js';
import { HintStore, RequestTracker } from '../dist/src/ui/worker-protocol.js';

test('難度抽樣只選容許落差與候選數內的步', () => {
  const candidates = [
    { move: 'a0a1', score: 100 },
    { move: 'a0a2', score: 90 },
    { move: 'a0a3', score: 60 },
    { move: 'a0a4', score: -1200 },
    { move: 'a0a5', score: 95 },
  ];
  for (const level of DIFFICULTY_LEVELS) {
    for (let i = 0; i < 200; i++) {
      const picked = pickCandidate(candidates, level);
      assert.ok(picked);
      assert.ok(
        100 - picked.score <= level.toleranceCp,
        `等級 ${level.level} 選了落差外步 ${picked.move}`,
      );
      assert.notEqual(picked.move, 'a0a4');
    }
  }
  // 候選數上限：只考慮前 2 名時不會選到第 3 名（即使落差內）
  const narrow = { ...difficultyByLevel(1), candidateCount: 2, toleranceCp: 1000, nonBestProbability: 1 };
  for (let i = 0; i < 50; i++) {
    const picked = pickCandidate(candidates, narrow);
    assert.ok(['a0a1', 'a0a5'].includes(picked.move));
  }
  // 非最佳機率 0 時永遠選最佳步；空候選回傳 null
  const strict = { ...difficultyByLevel(5), nonBestProbability: 0 };
  assert.equal(pickCandidate(candidates, strict).move, 'a0a1');
  assert.equal(pickCandidate([], strict), null);
  // 五級參數單調：深度遞增、容許落差與非最佳機率遞減
  for (let i = 1; i < DIFFICULTY_LEVELS.length; i++) {
    assert.ok(DIFFICULTY_LEVELS[i].depth > DIFFICULTY_LEVELS[i - 1].depth);
    assert.ok(DIFFICULTY_LEVELS[i].toleranceCp < DIFFICULTY_LEVELS[i - 1].toleranceCp);
    assert.ok(
      DIFFICULTY_LEVELS[i].nonBestProbability <
        DIFFICULTY_LEVELS[i - 1].nonBestProbability,
    );
  }
});

test('開局庫 6 種開局、每種 2–3 條變化且步步合法', () => {
  const byOpening = new Map();
  for (const line of OPENING_LINES) {
    byOpening.set(line.opening, (byOpening.get(line.opening) ?? 0) + 1);
    const game = new Game();
    for (const move of line.moves) {
      assert.ok(
        game.legalMoves().includes(move),
        `${line.opening}／${line.variation} 的 ${move} 不合法`,
      );
      game.move(move);
    }
    assert.equal(game.status().kind, 'ongoing');
  }
  assert.deepEqual(
    [...byOpening.keys()].sort(),
    ['中炮', '列炮', '屏風馬', '仙人指路', '飛相', '順炮'].sort(),
  );
  for (const [opening, count] of byOpening) {
    assert.ok(count >= 2 && count <= 3, `${opening} 有 ${count} 條變化`);
  }
});

test('開局庫查表：起始局面與中炮後都有庫步，脫離後交引擎', () => {
  const start = parseFen(START_FEN);
  assert.ok(bookMoves(start).includes('h2e2'));
  assert.ok(pickBookMove(start, () => 0));
  const game = new Game();
  game.move('h2e2');
  const replies = bookMoves(game.position);
  assert.ok(replies.includes('h9g7')); // 屏風馬
  assert.ok(replies.includes('h7e7')); // 順炮
  assert.ok(replies.includes('b7e7')); // 列炮
  // 不在庫內的局面回傳空／null
  const odd = new Game('3k5/9/9/9/9/9/9/9/9/5K3 w - - 0 1');
  assert.deepEqual(bookMoves(odd.position), []);
  assert.equal(pickBookMove(odd.position), null);
});

test('Worker 協定：過期結果忽略、取消後舊回應失效', () => {
  const tracker = new RequestTracker();
  const first = tracker.next();
  assert.equal(tracker.accept(first), true);
  const second = tracker.next();
  assert.equal(tracker.accept(first), false);
  assert.equal(tracker.accept(second), true);
  tracker.invalidate();
  assert.equal(tracker.accept(second), false);
  const third = tracker.next();
  assert.equal(tracker.accept(third), true);
});

test('建議步狀態：設定與清除（走子／悔棋／新局時呼叫 clear）', () => {
  const store = new HintStore();
  assert.equal(store.current, null);
  store.set({ move: 'h2e2', notation: '炮二平五', followUp: ['馬8進7'] });
  assert.equal(store.current.notation, '炮二平五');
  store.clear();
  assert.equal(store.current, null);
});

test('build 產物齊全且無外部資源引用', () => {
  const required = [
    'dist/index.html',
    'dist/styles.css',
    'dist/src/ui/main.js',
    'dist/src/ui/engine-worker.js',
    'dist/src/engine/vendor/wukong.js',
  ];
  for (const file of required) assert.ok(existsSync(file), `缺少 ${file}`);
  const html = readFileSync('dist/index.html', 'utf8');
  assert.match(html, /noindex/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /(?:src|href)="\//);
  const css = readFileSync('dist/styles.css', 'utf8');
  assert.doesNotMatch(css, /https?:\/\/|@import|url\(/);
  const main = readFileSync('dist/src/ui/main.js', 'utf8');
  // SVG namespace 字串不是外部資源；其餘不得有 http(s) 引用
  assert.doesNotMatch(
    main.replaceAll('http://www.w3.org/2000/svg', ''),
    /https?:\/\//,
  );
});
