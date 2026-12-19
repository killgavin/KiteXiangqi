import { test } from 'node:test';
import assert from 'node:assert/strict';
import { START_FEN, parseFen } from '../dist/src/core/board.js';
import { toChineseNotation } from '../dist/src/core/notation.js';
import { Game } from '../dist/src/core/game.js';

test('常見開局記譜', () => {
  const start = parseFen(START_FEN);
  assert.equal(toChineseNotation(start, 'h2e2'), '炮二平五');
  assert.equal(toChineseNotation(start, 'b2e2'), '炮八平五');
  assert.equal(toChineseNotation(start, 'b0c2'), '馬八進七');
  assert.equal(toChineseNotation(start, 'h0g2'), '馬二進三');
  assert.equal(toChineseNotation(start, 'a0a1'), '車九進一');
  assert.equal(toChineseNotation(start, 'c3c4'), '兵七進一');
  assert.equal(toChineseNotation(start, 'c0e2'), '相七進五');
  assert.equal(toChineseNotation(start, 'g0e2'), '相三進五');
  assert.equal(toChineseNotation(start, 'd0e1'), '仕六進五');
  const black = parseFen(START_FEN.replace(' w ', ' b '));
  assert.equal(toChineseNotation(black, 'h9g7'), '馬8進7');
  assert.equal(toChineseNotation(black, 'b7e7'), '炮2平5');
  assert.equal(toChineseNotation(black, 'h7e7'), '炮8平5');
});

test('前後炮、前後車', () => {
  const cannons = parseFen('4k4/9/9/9/9/3C5/9/3C5/9/3K5 w - - 0 1');
  assert.equal(toChineseNotation(cannons, 'd4d5'), '前炮進一');
  assert.equal(toChineseNotation(cannons, 'd2d3'), '後炮進一');
  const rooks = parseFen('4k4/9/9/9/R8/9/9/R8/9/3K5 w - - 0 1');
  assert.equal(toChineseNotation(rooks, 'a5a6'), '前車進一');
  assert.equal(toChineseNotation(rooks, 'a2b2'), '後車平八');
  const blackCannons = parseFen('4k4/9/4c4/9/4c4/9/9/9/9/3K5 b - - 0 1');
  assert.equal(toChineseNotation(blackCannons, 'e5e4'), '前炮進1');
  assert.equal(toChineseNotation(blackCannons, 'e7e6'), '後炮進1');
});

test('同縱線三兵編號', () => {
  const pawns = parseFen('4k4/9/4P4/9/4P4/9/4P4/9/9/3K5 w - - 0 1');
  assert.equal(toChineseNotation(pawns, 'e7e8'), '一兵進一');
  assert.equal(toChineseNotation(pawns, 'e5e6'), '二兵進一');
  assert.equal(toChineseNotation(pawns, 'e3e4'), '三兵進一');
});

test('棋局記譜列表', () => {
  const game = new Game();
  game.move('h2e2');
  game.move('h7e7');
  game.move('h0g2');
  game.move('h9g7');
  assert.deepEqual(game.notationList(), ['炮二平五', '炮8平5', '馬二進三', '馬8進7']);
});
