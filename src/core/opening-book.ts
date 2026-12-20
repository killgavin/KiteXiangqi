// 自建小型開局庫：6 種開局、每種 2–3 條變化
// 資料為自建整理的常見開局著法序列（ICCS），不抓外部棋譜資料庫。
// 查表鍵為正規化 FEN（棋盤＋行棋方）；AI 在庫內優先走庫步，脫離後交引擎。
// 只在對弈初期啟用（前 BOOK_MAX_PLY 半步內），中後期重入相同局面不用庫步。

import {
  Move, Position, START_FEN, applyMove, parseFen, positionKey,
} from './board.js';

export interface OpeningLine {
  opening: string;
  variation: string;
  moves: Move[];
}

export const OPENING_LINES: OpeningLine[] = [
  // 中炮
  { opening: '中炮', variation: '中炮對屏風馬', moves: ['h2e2', 'h9g7', 'h0g2', 'i9h9', 'i0h0', 'b9c7', 'b0c2', 'a9b9'] },
  { opening: '中炮', variation: '炮八平五對屏風馬', moves: ['b2e2', 'b9c7', 'b0c2', 'a9b9', 'a0b0', 'h9g7', 'h0g2', 'i9h9'] },
  { opening: '中炮', variation: '中炮進七兵', moves: ['h2e2', 'h9g7', 'c3c4', 'c6c5', 'h0g2', 'b9c7', 'b0c2', 'a9b9'] },
  // 屏風馬（黑方屏風馬應中炮的變化）
  { opening: '屏風馬', variation: '屏風馬雙馬出車', moves: ['h2e2', 'h9g7', 'h0g2', 'b9c7', 'i0h0', 'i9h9', 'b0c2', 'a9b9'] },
  { opening: '屏風馬', variation: '屏風馬進中兵', moves: ['h2e2', 'b9c7', 'e3e4', 'h9g7', 'h0g2', 'i9h9', 'b0c2', 'a9b9'] },
  // 順炮
  { opening: '順炮', variation: '順炮直車對橫車', moves: ['h2e2', 'h7e7', 'h0g2', 'h9g7', 'i0h0', 'i9h9', 'b0c2', 'b9c7'] },
  { opening: '順炮', variation: '順炮炮八平五', moves: ['b2e2', 'b7e7', 'b0c2', 'b9c7', 'a0b0', 'a9b9', 'h0g2', 'h9g7'] },
  { opening: '順炮', variation: '順炮進七兵', moves: ['h2e2', 'h7e7', 'c3c4', 'c6c5', 'h0g2', 'h9g7', 'i0h0', 'i9h9'] },
  // 列炮
  { opening: '列炮', variation: '列炮出車', moves: ['h2e2', 'b7e7', 'h0g2', 'b9c7', 'i0h0', 'a9b9', 'b0c2', 'h9g7'] },
  { opening: '列炮', variation: '列炮炮八平五', moves: ['b2e2', 'h7e7', 'b0c2', 'h9g7', 'a0b0', 'i9h9', 'h0g2', 'b9c7'] },
  // 仙人指路
  { opening: '仙人指路', variation: '仙人指路對卒底炮', moves: ['c3c4', 'b7c7', 'h2e2', 'h9g7', 'h0g2', 'i9h9', 'i0h0', 'b9a7'] },
  { opening: '仙人指路', variation: '仙人指路對中炮', moves: ['c3c4', 'h7e7', 'h2e2', 'h9g7', 'h0g2', 'i9h9', 'i0h0', 'b9c7'] },
  { opening: '仙人指路', variation: '兵三進一轉中炮', moves: ['g3g4', 'g6g5', 'b2e2', 'b9c7', 'b0c2', 'h9g7', 'h0g2', 'i9h9'] },
  // 飛相
  { opening: '飛相', variation: '飛相（相三進五）對中炮', moves: ['c0e2', 'h7e7', 'h0g2', 'h9g7', 'i0h0', 'i9h9', 'c3c4', 'c6c5'] },
  { opening: '飛相', variation: '飛相（相七進五）對中炮', moves: ['g0e2', 'b7e7', 'b0c2', 'b9c7', 'a0b0', 'a9b9', 'h0g2', 'h9g7'] },
  { opening: '飛相', variation: '飛相出車', moves: ['c0e2', 'b9c7', 'h0g2', 'h9g7', 'i0h0', 'i9h9', 'c3c4', 'c6c5'] },
];

/** 正規化查表鍵：棋盤＋行棋方（不含計數） */
export function bookKey(pos: Position): string {
  return positionKey(pos);
}

function buildBook(): Map<string, Move[]> {
  const book = new Map<string, Move[]>();
  for (const line of OPENING_LINES) {
    let pos = parseFen(START_FEN);
    for (const move of line.moves) {
      const key = bookKey(pos);
      const existing = book.get(key) ?? [];
      if (!existing.includes(move)) existing.push(move);
      book.set(key, existing);
      pos = applyMove(pos, move);
    }
  }
  return book;
}

export const OPENING_BOOK: Map<string, Move[]> = buildBook();

/** 開局庫啟用上限：已走半步數達此值後不再查庫（中後期重入局面不用庫步） */
export const BOOK_MAX_PLY = 20;

/**
 * 查目前局面在開局庫中的候選步；不在庫內或已過上限回傳空陣列。
 * maxPly 為難度門檻（入門 0 不用庫、休閒 6、進階／高手 BOOK_MAX_PLY）。
 */
export function bookMoves(
  pos: Position,
  movesPlayed = 0,
  maxPly: number = BOOK_MAX_PLY,
): Move[] {
  if (maxPly <= 0 || movesPlayed >= maxPly) return [];
  // 同時參考 FEN 回合數：匯入的中後期局面即使本局步數少也不用庫步
  const fenPly = (pos.fullmove - 1) * 2 + (pos.side === 'black' ? 1 : 0);
  if (fenPly >= maxPly) return [];
  return OPENING_BOOK.get(bookKey(pos)) ?? [];
}

/** 從開局庫隨機選一步；不在庫內或已過上限回傳 null */
export function pickBookMove(
  pos: Position,
  rng: () => number = Math.random,
  movesPlayed = 0,
  maxPly: number = BOOK_MAX_PLY,
): Move | null {
  const moves = bookMoves(pos, movesPlayed, maxPly);
  if (moves.length === 0) return null;
  const index = Math.min(moves.length - 1, Math.floor(rng() * moves.length));
  return moves[index];
}
