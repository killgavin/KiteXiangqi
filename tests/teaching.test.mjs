// 教學模式：淨損失危險判定（炮架／馬腿）、候選不硬湊、試走限次與觸發
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFen, indexOf } from '../dist/src/core/board.js';
import {
  TrialLimiter, chooseResponseArrow, destinationAction, detectDangers,
  evaluateTrial, seeCapture, selectCandidates, teachingStageText,
} from '../dist/src/core/teaching.js';

const pos = (fen) => parseFen(fen);

test('白送馬提醒、有保護等價交換不提醒', () => {
  const 送馬 = pos('4k4/9/9/9/r3N4/9/9/9/9/4K4 w - - 0 1');
  const dangers = detectDangers(送馬, 'red');
  assert.equal(dangers.length, 1);
  assert.equal(dangers[0].square, indexOf(4, 5));
  assert.equal(dangers[0].reason, 'net-loss');

  const 有保護 = pos('4k4/9/9/9/r3N4/9/4R4/9/9/4K4 w - - 0 1');
  assert.equal(detectDangers(有保護, 'red').length, 0);
});

test('車被過河卒攻擊提醒（即使有保護需換位）', () => {
  const p = pos('3k5/9/9/4p4/4R4/9/3N5/9/9/4K4 w - - 0 1');
  const dangers = detectDangers(p, 'red');
  assert.ok(dangers.some((d) => d.square === indexOf(4, 5) && d.type === 'R'));
});

test('炮架：有炮架才構成危險，無炮架不提醒', () => {
  const 有架 = pos('3k5/9/9/9/c1p1R4/9/9/9/9/4K4 w - - 0 1');
  assert.ok(detectDangers(有架, 'red').some((d) => d.type === 'R'));
  const 無架 = pos('3k5/9/9/9/c3R4/9/9/9/9/4K4 w - - 0 1');
  assert.equal(detectDangers(無架, 'red').length, 0);
});

test('馬腿被塞住不構成危險', () => {
  // 黑馬 c6 攻 e5 紅炮，紅兵 d6 塞馬腿
  const 塞腿 = pos('4k4/9/9/2nP5/4C4/9/9/9/9/4K4 w - - 0 1');
  assert.equal(seeCapture(塞腿, indexOf(4, 5), 'black'), null);
  const 暢通 = pos('4k4/9/9/2n6/4C4/9/9/9/9/4K4 w - - 0 1');
  assert.ok(detectDangers(暢通, 'red').some((d) => d.type === 'C'));
});

test('未過河兵不提醒、被將軍不重複提醒', () => {
  const 兵 = pos('4k4/9/9/9/9/4r4/4P4/9/9/4K4 w - - 0 1');
  assert.equal(detectDangers(兵, 'red').length, 0);
  const 將軍 = pos('4k4/9/9/9/9/9/9/9/4r4/4K4 w - - 0 1');
  assert.equal(detectDangers(將軍, 'red').length, 0);
});

test('候選圈 1～3 隻不硬湊、評分窗外不圈', () => {
  const start = pos('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1');
  const one = selectCandidates(
    [{ move: 'h2e2', score: 0 }, { move: 'b2e2', score: -500 }, { move: 'a0a1', score: -900 }],
    start,
  );
  assert.equal(one.length, 1);
  const three = selectCandidates(
    [
      { move: 'h2e2', score: 0 }, { move: 'b2e2', score: -100 },
      { move: 'h0g2', score: -200 }, { move: 'b0c2', score: -250 },
    ],
    start,
  );
  assert.equal(three.length, 3);
  assert.equal(three[0].move, 'h2e2'); // 最佳步必圈且第一
});

test('試走送子觸發回應箭頭、正常試走不觸發', () => {
  // 紅車 e3 試走 e5，黑車 a5 可白吃
  const p = pos('3k5/9/9/9/r8/9/4R4/9/9/4K4 w - - 0 1');
  const evaluation = evaluateTrial(p, 'e3e5');
  assert.ok(evaluation.triggers.some((t) => t.type === 'trial-piece'));
  const arrow = chooseResponseArrow(evaluation.after, evaluation.triggers, null);
  assert.equal(arrow, 'a5e5');

  const start = pos('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1');
  const quiet = evaluateTrial(start, 'h2e2');
  assert.equal(quiet.triggers.length, 0);
});

test('試走限次：3 個不同目的地、重試免費、耗盡後直接走子', () => {
  const limiter = new TrialLimiter();
  assert.equal(limiter.tryUse('p1', 10).ok, true);
  assert.equal(limiter.tryUse('p1', 10).ok, true); // 重試免費
  limiter.tryUse('p1', 11);
  limiter.tryUse('p1', 12);
  assert.equal(limiter.tryUse('p1', 13).ok, false);
  assert.equal(limiter.exhausted('p1'), true);
  assert.equal(destinationAction('candidates', limiter, 'p1'), 'move');
  assert.equal(destinationAction('candidates', limiter, 'p2'), 'trial');
  assert.match(teachingStageText('candidates', 3), /已用完，點目的地直接走子/);
  assert.match(teachingStageText('candidates', 1), /試走 1\/3/);
  assert.equal(teachingStageText('idle', 0), '');
});
