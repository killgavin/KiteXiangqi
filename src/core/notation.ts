// 中文記譜：ICCS 座標轉中文縱線記譜
// 紅方縱線由右至左一至九（中文數字），黑方由右至左 1 至 9（阿拉伯數字）

import {
  Move, PieceType, Position, fileOf, moveFrom, moveTo, rankOf,
} from './board.js';

const RED_NAMES: Record<PieceType, string> = {
  K: '帥', A: '仕', B: '相', N: '馬', R: '車', C: '炮', P: '兵',
};
const BLACK_NAMES: Record<PieceType, string> = {
  K: '將', A: '士', B: '象', N: '馬', R: '車', C: '炮', P: '卒',
};
const RED_NUMERALS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 紅方縱線編號：file 0(a)=九 … file 8(i)=一 */
function redFileNumber(file: number): number {
  return 9 - file;
}

/** 黑方縱線編號：file 0(a)=1 … file 8(i)=9 */
function blackFileNumber(file: number): number {
  return file + 1;
}

function numeral(color: 'red' | 'black', n: number): string {
  return color === 'red' ? RED_NUMERALS[n] : String(n);
}

/**
 * 將 ICCS 著法轉為中文記譜。pos 為走子前局面。
 * 同縱線同兵種以「前／後」區分（仕、相依慣例不加前後，方向即可區分）；
 * 同縱線三個以上兵（卒）以一、二、三…由前至後編號。
 */
export function toChineseNotation(pos: Position, move: Move): string {
  const from = moveFrom(move);
  const to = moveTo(move);
  const piece = pos.board[from];
  if (!piece) throw new Error(`著法 ${move} 起點沒有棋子，無法記譜`);
  const color = piece.color;
  const name = color === 'red' ? RED_NAMES[piece.type] : BLACK_NAMES[piece.type];
  const fromFile = fileOf(from);
  const fromRank = rankOf(from);
  const toFile = fileOf(to);
  const toRank = rankOf(to);

  // 同縱線同兵種同色棋子（依前後排序：紅方 rank 大者為前，黑方 rank 小者為前）
  const sameFile: number[] = [];
  for (let rank = 0; rank <= 9; rank++) {
    const p = pos.board[rank * 9 + fromFile];
    if (p && p.type === piece.type && p.color === color) sameFile.push(rank);
  }
  sameFile.sort((a, b) => (color === 'red' ? b - a : a - b));

  let prefix: string;
  if (sameFile.length >= 2 && piece.type !== 'A' && piece.type !== 'B') {
    const order = sameFile.indexOf(fromRank);
    if (piece.type === 'P' && sameFile.length >= 3) {
      prefix = numeral(color, order + 1) + name;
    } else {
      prefix = (order === 0 ? '前' : '後') + name;
    }
  } else {
    const fileNumber = color === 'red' ? redFileNumber(fromFile) : blackFileNumber(fromFile);
    prefix = name + numeral(color, fileNumber);
  }

  const forward = color === 'red' ? toRank > fromRank : toRank < fromRank;
  const direction = toRank === fromRank ? '平' : forward ? '進' : '退';

  let suffix: string;
  if (direction === '平' || piece.type === 'N' || piece.type === 'B' || piece.type === 'A') {
    const destNumber = color === 'red' ? redFileNumber(toFile) : blackFileNumber(toFile);
    suffix = numeral(color, destNumber);
  } else {
    suffix = numeral(color, Math.abs(toRank - fromRank));
  }
  return prefix + direction + suffix;
}
