// KiteXiangqi 自有棋盤模型與走法生成（裁決層基礎，不依賴搜尋引擎）
// 座標：ICCS，縱線 a–i（紅方左至右），橫線 0–9（紅方底線為 0）

export type Color = 'red' | 'black';
export type PieceType = 'K' | 'A' | 'B' | 'N' | 'R' | 'C' | 'P';

export interface Piece {
  id: number;
  type: PieceType;
  color: Color;
}

export interface Position {
  /** 90 格，index = rank * 9 + file；file 0=a，rank 0=紅方底線 */
  board: (Piece | null)[];
  side: Color;
  /** 連續未吃子半步數（自然限著計數） */
  halfmove: number;
  fullmove: number;
}

export const START_FEN =
  'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

export function opponent(color: Color): Color {
  return color === 'red' ? 'black' : 'red';
}

export function fileOf(index: number): number {
  return index % 9;
}

export function rankOf(index: number): number {
  return Math.floor(index / 9);
}

export function indexOf(file: number, rank: number): number {
  return rank * 9 + file;
}

export function inBoard(file: number, rank: number): boolean {
  return file >= 0 && file <= 8 && rank >= 0 && rank <= 9;
}

export function squareName(index: number): string {
  return 'abcdefghi'[fileOf(index)] + String(rankOf(index));
}

/** ICCS 著法字串，例如 h2e2 */
export type Move = string;

export function moveFrom(move: Move): number {
  return indexOf(move.charCodeAt(0) - 97, move.charCodeAt(1) - 48);
}

export function moveTo(move: Move): number {
  return indexOf(move.charCodeAt(2) - 97, move.charCodeAt(3) - 48);
}

export function makeMoveString(from: number, to: number): Move {
  return squareName(from) + squareName(to);
}

const FEN_PIECES: Record<string, { type: PieceType; color: Color }> = {
  K: { type: 'K', color: 'red' },
  A: { type: 'A', color: 'red' },
  B: { type: 'B', color: 'red' },
  E: { type: 'B', color: 'red' },
  N: { type: 'N', color: 'red' },
  H: { type: 'N', color: 'red' },
  R: { type: 'R', color: 'red' },
  C: { type: 'C', color: 'red' },
  P: { type: 'P', color: 'red' },
  k: { type: 'K', color: 'black' },
  a: { type: 'A', color: 'black' },
  b: { type: 'B', color: 'black' },
  e: { type: 'B', color: 'black' },
  n: { type: 'N', color: 'black' },
  h: { type: 'N', color: 'black' },
  r: { type: 'R', color: 'black' },
  c: { type: 'C', color: 'black' },
  p: { type: 'P', color: 'black' },
};

const TYPE_TO_FEN: Record<PieceType, string> = {
  K: 'K', A: 'A', B: 'B', N: 'N', R: 'R', C: 'C', P: 'P',
};

export class FenError extends Error {}

/** 解析 FEN，格式錯誤時拋 FenError（中文訊息） */
export function parseFen(fen: string): Position {
  if (typeof fen !== 'string' || fen.trim() === '') {
    throw new FenError('FEN 是空的');
  }
  const parts = fen.trim().split(/\s+/);
  const rows = parts[0].split('/');
  if (rows.length !== 10) {
    throw new FenError(`FEN 應有 10 橫列，實際 ${rows.length} 列`);
  }
  const board: (Piece | null)[] = new Array(90).fill(null);
  let nextId = 1;
  let redKings = 0;
  let blackKings = 0;
  for (let row = 0; row < 10; row++) {
    const rank = 9 - row;
    let file = 0;
    for (const ch of rows[row]) {
      if (ch >= '1' && ch <= '9') {
        file += ch.charCodeAt(0) - 48;
      } else {
        const spec = FEN_PIECES[ch];
        if (!spec) throw new FenError(`FEN 有無法辨識的棋子符號「${ch}」`);
        if (file > 8) throw new FenError(`FEN 第 ${row + 1} 列超過 9 格`);
        board[indexOf(file, rank)] = { id: nextId++, type: spec.type, color: spec.color };
        if (spec.type === 'K') {
          if (spec.color === 'red') redKings++;
          else blackKings++;
        }
        file++;
      }
    }
    if (file !== 9) {
      throw new FenError(`FEN 第 ${row + 1} 列應合計 9 格，實際 ${file} 格`);
    }
  }
  if (redKings !== 1 || blackKings !== 1) {
    throw new FenError('FEN 必須恰有一個帥與一個將');
  }
  let side: Color = 'red';
  if (parts.length >= 2) {
    if (parts[1] === 'w' || parts[1] === 'r') side = 'red';
    else if (parts[1] === 'b') side = 'black';
    else throw new FenError(`FEN 行棋方應為 w 或 b，實際「${parts[1]}」`);
  }
  let halfmove = 0;
  let fullmove = 1;
  if (parts.length >= 5) {
    halfmove = Number(parts[4]);
    if (!Number.isInteger(halfmove) || halfmove < 0) {
      throw new FenError('FEN 未吃子計數不是非負整數');
    }
  }
  if (parts.length >= 6) {
    fullmove = Number(parts[5]);
    if (!Number.isInteger(fullmove) || fullmove < 1) {
      throw new FenError('FEN 回合數不是正整數');
    }
  }
  return { board, side, halfmove, fullmove };
}

/** 自寫 FEN 匯出（上游引擎匯出損壞，不採用） */
export function toFen(pos: Position): string {
  const rows: string[] = [];
  for (let rank = 9; rank >= 0; rank--) {
    let row = '';
    let empty = 0;
    for (let file = 0; file <= 8; file++) {
      const piece = pos.board[indexOf(file, rank)];
      if (!piece) {
        empty++;
      } else {
        if (empty > 0) row += String(empty);
        empty = 0;
        const letter = TYPE_TO_FEN[piece.type];
        row += piece.color === 'red' ? letter : letter.toLowerCase();
      }
    }
    if (empty > 0) row += String(empty);
    rows.push(row);
  }
  const side = pos.side === 'red' ? 'w' : 'b';
  return `${rows.join('/')} ${side} - - ${pos.halfmove} ${pos.fullmove}`;
}

/** 局面識別鍵（棋盤＋行棋方，不含計數），供重複偵測 */
export function positionKey(pos: Position): string {
  return toFen(pos).split(' ').slice(0, 2).join(' ');
}

function inPalace(color: Color, file: number, rank: number): boolean {
  if (file < 3 || file > 5) return false;
  return color === 'red' ? rank >= 0 && rank <= 2 : rank >= 7 && rank <= 9;
}

/** 單一棋子的偽合法目標格（含吃己方子的攻擊格，供將軍判定；不含送將過濾） */
export function pseudoTargets(pos: Position, from: number): number[] {
  const piece = pos.board[from];
  if (!piece) return [];
  const file = fileOf(from);
  const rank = rankOf(from);
  const targets: number[] = [];
  const push = (f: number, r: number) => {
    if (inBoard(f, r)) targets.push(indexOf(f, r));
  };

  switch (piece.type) {
    case 'K':
      for (const [df, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (inPalace(piece.color, file + df, rank + dr)) push(file + df, rank + dr);
      }
      break;
    case 'A':
      for (const [df, dr] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        if (inPalace(piece.color, file + df, rank + dr)) push(file + df, rank + dr);
      }
      break;
    case 'B':
      for (const [df, dr] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
        const f = file + df;
        const r = rank + dr;
        if (!inBoard(f, r)) continue;
        if (piece.color === 'red' ? r > 4 : r < 5) continue; // 不過河
        if (pos.board[indexOf(file + df / 2, rank + dr / 2)]) continue; // 塞象眼
        push(f, r);
      }
      break;
    case 'N': {
      const steps: [number, number, number, number][] = [
        // [目標 df, dr, 馬腳 df, dr]
        [1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1],
        [2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0],
      ];
      for (const [df, dr, lf, lr] of steps) {
        if (!inBoard(file + df, rank + dr)) continue;
        if (pos.board[indexOf(file + lf, rank + lr)]) continue; // 蹩馬腿
        push(file + df, rank + dr);
      }
      break;
    }
    case 'R':
    case 'C': {
      for (const [df, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let f = file + df;
        let r = rank + dr;
        let screens = 0;
        while (inBoard(f, r)) {
          const target = pos.board[indexOf(f, r)];
          if (piece.type === 'R') {
            push(f, r);
            if (target) break;
          } else {
            if (screens === 0) {
              if (target) screens = 1;
              else push(f, r);
            } else {
              if (target) {
                push(f, r); // 隔炮架吃子
                break;
              }
            }
          }
          f += df;
          r += dr;
        }
      }
      break;
    }
    case 'P': {
      const forward = piece.color === 'red' ? 1 : -1;
      push(file, rank + forward);
      const crossed = piece.color === 'red' ? rank >= 5 : rank <= 4;
      if (crossed) {
        push(file - 1, rank);
        push(file + 1, rank);
      }
      break;
    }
  }
  return targets;
}

export function kingIndex(pos: Position, color: Color): number {
  for (let i = 0; i < 90; i++) {
    const p = pos.board[i];
    if (p && p.type === 'K' && p.color === color) return i;
  }
  return -1;
}

/** 將帥是否照面（同縱線且中間無子） */
export function generalsFacing(pos: Position): boolean {
  const red = kingIndex(pos, 'red');
  const black = kingIndex(pos, 'black');
  if (red < 0 || black < 0) return false;
  if (fileOf(red) !== fileOf(black)) return false;
  const file = fileOf(red);
  for (let rank = rankOf(red) + 1; rank < rankOf(black); rank++) {
    if (pos.board[indexOf(file, rank)]) return false;
  }
  return true;
}

export function isSquareAttacked(pos: Position, square: number, by: Color): boolean {
  for (let i = 0; i < 90; i++) {
    const p = pos.board[i];
    if (!p || p.color !== by) continue;
    if (pseudoTargets(pos, i).includes(square)) return true;
  }
  // 將帥照面視為被將軍
  const king = kingIndex(pos, opponent(by));
  if (square === king && generalsFacing(pos)) return true;
  return false;
}

export function isInCheck(pos: Position, color: Color): boolean {
  const king = kingIndex(pos, color);
  if (king < 0) return false;
  if (generalsFacing(pos)) return true;
  const enemy = opponent(color);
  const file = fileOf(king);
  const rank = rankOf(king);
  const at = (f: number, r: number) =>
    inBoard(f, r) ? pos.board[indexOf(f, r)] : null;
  // 車（直線第一子）與炮（隔一炮架）
  for (const [df, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    let screens = 0;
    let f = file + df;
    let r = rank + dr;
    while (inBoard(f, r)) {
      const piece = at(f, r);
      if (piece) {
        if (screens === 0) {
          if (piece.color === enemy && piece.type === 'R') return true;
          screens = 1;
        } else {
          if (piece.color === enemy && piece.type === 'C') return true;
          break;
        }
      }
      f += df;
      r += dr;
    }
  }
  // 馬（檢查馬腳）
  // [馬位置 df, dr, 馬腳 df, dr]（皆相對將帥位置）
  const knightSpots: [number, number, number, number][] = [
    [1, 2, 1, 1], [-1, 2, -1, 1], [1, -2, 1, -1], [-1, -2, -1, -1],
    [2, 1, 1, 1], [2, -1, 1, -1], [-2, 1, -1, 1], [-2, -1, -1, -1],
  ];
  for (const [df, dr, lf, lr] of knightSpots) {
    const piece = at(file + df, rank + dr);
    if (
      piece && piece.color === enemy && piece.type === 'N' &&
      !at(file + lf, rank + lr)
    ) return true;
  }
  // 兵／卒：正面與過河橫移
  const pawnFront = at(file, rank + (color === 'red' ? 1 : -1));
  if (pawnFront && pawnFront.color === enemy && pawnFront.type === 'P') return true;
  for (const df of [-1, 1]) {
    const pawn = at(file + df, rank);
    if (pawn && pawn.color === enemy && pawn.type === 'P') {
      const crossed = enemy === 'red' ? rank >= 5 : rank <= 4;
      if (crossed) return true;
    }
  }
  return false;
}

/** 套用著法回傳新局面（不驗證合法性，呼叫端先以 legalMoves 驗證） */
export function applyMove(pos: Position, move: Move): Position {
  const from = moveFrom(move);
  const to = moveTo(move);
  const piece = pos.board[from];
  if (!piece) throw new Error(`著法 ${move} 起點沒有棋子`);
  const captured = pos.board[to];
  const board = pos.board.slice();
  board[to] = piece;
  board[from] = null;
  return {
    board,
    side: opponent(pos.side),
    halfmove: captured ? 0 : pos.halfmove + 1,
    fullmove: pos.side === 'black' ? pos.fullmove + 1 : pos.fullmove,
  };
}

/** 行棋方全部合法步（排除送將與露出將帥照面） */
export function legalMoves(pos: Position): Move[] {
  const result: Move[] = [];
  for (let from = 0; from < 90; from++) {
    const piece = pos.board[from];
    if (!piece || piece.color !== pos.side) continue;
    for (const to of pseudoTargets(pos, from)) {
      const target = pos.board[to];
      if (target && target.color === pos.side) continue;
      const next = applyMove(pos, makeMoveString(from, to));
      if (!isInCheck(next, pos.side)) result.push(makeMoveString(from, to));
    }
  }
  return result;
}

export function perft(pos: Position, depth: number): number {
  if (depth === 0) return 1;
  const moves = legalMoves(pos);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const move of moves) {
    nodes += perft(applyMove(pos, move), depth - 1);
  }
  return nodes;
}
