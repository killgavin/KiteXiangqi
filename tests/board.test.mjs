import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  START_FEN, parseFen, toFen, legalMoves, perft, isInCheck, FenError,
} from '../dist/src/core/board.js';

function legalSet(fen) {
  return new Set(legalMoves(parseFen(fen)));
}

test('perft 深度 1–4', () => {
  const pos = parseFen(START_FEN);
  assert.equal(perft(pos, 1), 44);
  assert.equal(perft(pos, 2), 1920);
  assert.equal(perft(pos, 3), 79666);
  assert.equal(perft(pos, 4), 3290240);
});

test('特殊規則：馬腳、象眼、炮架', () => {
  let s = legalSet('3k5/9/9/9/4P4/4N4/9/9/9/5K3 w - - 0 1');
  assert.ok(!s.has('e4d6') && !s.has('e4f6') && s.has('e4g5'));
  s = legalSet('3k5/9/9/9/9/9/3P5/4B4/9/5K3 w - - 0 1');
  assert.ok(!s.has('e2c4') && s.has('e2g4'));
  s = legalSet('3k5/4r4/9/4p4/9/4C4/9/9/9/5K3 w - - 0 1');
  assert.ok(s.has('e4e8') && !s.has('e4e6') && !s.has('e4e7') && s.has('e4e5'));
});

test('特殊規則：兵過河、九宮', () => {
  let s = legalSet('3k5/9/9/9/4P4/9/P8/9/9/5K3 w - - 0 1');
  assert.ok(s.has('e5e6') && s.has('e5d5') && s.has('e5f5'));
  assert.ok(s.has('a3a4') && !s.has('a3b3'));
  s = legalSet('3k5/9/9/9/9/9/9/9/4A4/4K4 w - - 0 1');
  assert.deepEqual(
    [...s].filter((m) => m.startsWith('e1')).sort(),
    ['e1d0', 'e1d2', 'e1f0', 'e1f2'],
  );
  s = legalSet('5k3/9/9/9/9/9/9/9/9/3K5 w - - 0 1');
  assert.ok(s.has('d0d1') && s.has('d0e0') && !s.has('d0c0'));
});

test('將帥照面與送將排除', () => {
  // 兵在將帥之間，橫移露出照面不可走
  const s = legalSet('4k4/9/9/9/4P4/9/9/9/9/4K4 w - - 0 1');
  assert.ok(!s.has('e5d5') && !s.has('e5f5') && s.has('e5e6'));
  // 照面局面 FEN 直接拒絕（可對弈驗證）
  assert.throws(
    () => parseFen('4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1'),
    /將帥照面/,
  );
  const inCheck = legalSet('3k5/9/9/9/9/9/9/9/9/r3K4 w - - 0 1');
  assert.deepEqual([...inCheck], ['e0e1']);
});

test('FEN round-trip', () => {
  for (const fen of [
    START_FEN,
    'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 3 2',
    '4k4/9/9/3R5/9/9/9/9/9/5K3 w - - 119 60',
    '3k5/4r4/9/4p4/9/4C4/9/9/9/5K3 b - - 0 1',
  ]) {
    assert.equal(toFen(parseFen(fen)), fen);
  }
});

test('FEN 錯誤訊息', () => {
  assert.throws(() => parseFen(''), FenError);
  assert.throws(() => parseFen('9/9/9 w - - 0 1'), /10 橫列/);
  assert.throws(() => parseFen('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABN w - - 0 1'), /9 格/);
  assert.throws(() => parseFen('4k4/9/9/9/9/9/9/9/9/9 w - - 0 1'), /一個帥與一個將/);
  assert.throws(() => parseFen('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR x - - 0 1'), /行棋方/);
});

test('馬將軍與馬腳遮擋', () => {
  const open = parseFen('3k5/9/9/9/9/9/9/3n5/9/4K4 w - - 0 1');
  assert.equal(isInCheck(open, 'red'), true);
  const blocked = parseFen('3k5/9/9/9/9/9/9/3n5/3P5/4K4 w - - 0 1');
  assert.equal(isInCheck(blocked, 'red'), false);
});
