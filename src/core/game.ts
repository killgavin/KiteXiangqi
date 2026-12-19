// 自有裁決層：棋局狀態、歷史、勝負與重複裁決、棋局 JSON
// 與搜尋引擎分離：引擎只負責搜尋，裁決一律以本層為準。

import {
  Color, Move, PieceType, Position, START_FEN, applyMove, isInCheck,
  isSquareAttacked, legalMoves, moveTo, opponent, parseFen, positionKey,
  pseudoTargets, toFen,
} from './board.js';
import { toChineseNotation } from './notation.js';

/**
 * 連續未吃子半步上限，達到判和（休閒規則）。
 * 門檻待查證：上游引擎搜尋內部用 120 半步；正式競賽自然限著標準尚未定案，
 * 第一版先用 120 並在介面明示為休閒規則。
 */
export const NO_CAPTURE_LIMIT_HALFMOVES = 120;

/** 同一局面第幾次出現觸發重複裁決 */
export const REPETITION_LIMIT = 3;

export type GameStatus =
  | { kind: 'ongoing'; inCheck: boolean }
  | { kind: 'checkmate'; winner: Color }
  | { kind: 'stalemate'; winner: Color }
  | { kind: 'draw'; reason: 'no-capture-limit' | 'repetition' }
  | { kind: 'perpetual-check-loss'; loser: Color; winner: Color }
  | {
      kind: 'needs-decision';
      reason: 'complex-repetition';
      detail: string;
    };

export interface GameJson {
  version: 1;
  initialFen: string;
  moves: Move[];
}

export class Game {
  readonly initialFen: string;
  private positions: Position[];
  readonly moves: Move[] = [];

  constructor(initialFen: string = START_FEN) {
    this.initialFen = initialFen;
    this.positions = [parseFen(initialFen)];
  }

  get position(): Position {
    return this.positions[this.positions.length - 1];
  }

  get sideToMove(): Color {
    return this.position.side;
  }

  legalMoves(): Move[] {
    if (this.status().kind !== 'ongoing') return [];
    return legalMoves(this.position);
  }

  /** 走一步；非法步或棋局已結束時拋錯。回傳走後裁決狀態。 */
  move(move: Move): GameStatus {
    const status = this.status();
    if (status.kind !== 'ongoing') {
      throw new Error('棋局已結束或等待裁決，不能再走子');
    }
    if (!legalMoves(this.position).includes(move)) {
      throw new Error(`非法著法：${move}`);
    }
    this.positions.push(applyMove(this.position, move));
    this.moves.push(move);
    return this.status();
  }

  undo(): boolean {
    if (this.moves.length === 0) return false;
    this.moves.pop();
    this.positions.pop();
    return true;
  }

  /** 中文記譜列表 */
  notationList(): string[] {
    return this.moves.map((move, i) => toChineseNotation(this.positions[i], move));
  }

  currentFen(): string {
    return toFen(this.position);
  }

  status(): GameStatus {
    const pos = this.position;
    const legal = legalMoves(pos);
    if (legal.length === 0) {
      // 將死或困斃，行棋方負（困斃判負為象棋規則）
      return isInCheck(pos, pos.side)
        ? { kind: 'checkmate', winner: opponent(pos.side) }
        : { kind: 'stalemate', winner: opponent(pos.side) };
    }
    if (pos.halfmove >= NO_CAPTURE_LIMIT_HALFMOVES) {
      return { kind: 'draw', reason: 'no-capture-limit' };
    }
    const repetition = this.repetitionStatus();
    if (repetition) return repetition;
    return { kind: 'ongoing', inCheck: isInCheck(pos, pos.side) };
  }

  /**
   * 重複局面裁決（休閒規則簡化版）：
   * - 單方在重複循環中每步都將軍（長將）→ 該方判負
   * - 雙方都長將，或疑似長捉（一方每步都攻擊同一子）→ 暫停，等待人工裁決
   * - 其餘一般重複 → 判和
   */
  private repetitionStatus(): GameStatus | null {
    const keys = this.positions.map(positionKey);
    const currentKey = keys[keys.length - 1];
    const occurrences: number[] = [];
    keys.forEach((key, i) => {
      if (key === currentKey) occurrences.push(i);
    });
    if (occurrences.length < REPETITION_LIMIT) return null;

    const cycleStart = occurrences[0];
    // 循環內的著法 index：moves[cycleStart] 起，走後局面為 positions[i + 1]
    const checkBySide: Record<Color, boolean[]> = { red: [], black: [] };
    const attackedBySide: Record<Color, Map<number, PieceType>[]> = {
      red: [],
      black: [],
    };
    const attackerTypeBySide: Record<Color, PieceType[]> = { red: [], black: [] };
    for (let i = cycleStart; i < this.moves.length; i++) {
      const mover = this.positions[i].side;
      const after = this.positions[i + 1];
      checkBySide[mover].push(isInCheck(after, after.side));
      attackedBySide[mover].push(this.attackedPieces(after, moveTo(this.moves[i])));
      const moved = after.board[moveTo(this.moves[i])];
      attackerTypeBySide[mover].push(moved ? moved.type : 'P');
    }
    const allCheck = (color: Color) =>
      checkBySide[color].length > 0 && checkBySide[color].every(Boolean);
    const redCheck = allCheck('red');
    const blackCheck = allCheck('black');
    if (redCheck && blackCheck) {
      return {
        kind: 'needs-decision',
        reason: 'complex-repetition',
        detail: '雙方在重複循環中都步步將軍，休閒規則不自動裁決，請悔棋或協議和棋',
      };
    }
    if (redCheck || blackCheck) {
      const loser: Color = redCheck ? 'red' : 'black';
      return { kind: 'perpetual-check-loss', loser, winner: opponent(loser) };
    }
    // 疑似長捉（窄啟發式，避免一般重複誤判）：一方的每一步都攻擊
    // 同一個對方棋子、該子在循環中曾移動逃避、且攻擊子價值不高於被捉子。
    // 正式長捉裁決不在休閒規則範圍，只暫停提示人工處理。
    const VALUES: Record<PieceType, number> = {
      K: 100, R: 9, C: 5, N: 4, B: 2, A: 2, P: 1,
    };
    const chase = (color: Color) => {
      const maps = attackedBySide[color];
      if (maps.length === 0) return false;
      let common = new Set(maps[0].keys());
      for (const map of maps.slice(1)) {
        common = new Set([...common].filter((id) => map.has(id)));
      }
      for (const id of common) {
        const targetType = maps[0].get(id)!;
        const attackerOk = attackerTypeBySide[color].every(
          (t) => VALUES[t] < VALUES[targetType],
        );
        if (!attackerOk) continue;
        const squares = new Set<number>();
        for (let i = cycleStart; i < this.positions.length; i++) {
          const idx = this.positions[i].board.findIndex((p) => p && p.id === id);
          if (idx >= 0) squares.add(idx);
        }
        if (squares.size > 1) return true;
      }
      return false;
    };
    if (chase('red') || chase('black')) {
      return {
        kind: 'needs-decision',
        reason: 'complex-repetition',
        detail: '重複循環中疑似長捉，休閒規則不自動裁決，請悔棋或協議和棋',
      };
    }
    return { kind: 'draw', reason: 'repetition' };
  }

  /**
   * 走子後，落在 to 格的棋子所攻擊的對方棋子（id → 兵種，不含將帥）。
   * 被捉子若有己方保護則不計（休閒規則簡化）。
   */
  private attackedPieces(pos: Position, from: number): Map<number, PieceType> {
    const result = new Map<number, PieceType>();
    const piece = pos.board[from];
    if (!piece) return result;
    for (const target of pseudoTargets(pos, from)) {
      const victim = pos.board[target];
      if (!victim || victim.color === piece.color || victim.type === 'K') continue;
      if (isSquareAttacked(pos, target, victim.color)) continue;
      result.set(victim.id, victim.type);
    }
    return result;
  }

  /**
   * AI 根步過濾：排除走後會被裁決判負的候選步（例如長將判負）。
   * 判和與等待裁決的步保留，由呼叫端依難度策略決定。
   */
  filterAiCandidates<T extends { move: Move }>(candidates: T[]): T[] {
    const mover = this.sideToMove;
    return candidates.filter((candidate) => {
      const trial = this.clone();
      try {
        const status = trial.move(candidate.move);
        return !(
          (status.kind === 'perpetual-check-loss' && status.loser === mover) ||
          ((status.kind === 'checkmate' || status.kind === 'stalemate') &&
            status.winner !== mover)
        );
      } catch {
        return false;
      }
    });
  }

  clone(): Game {
    const game = new Game(this.initialFen);
    for (const move of this.moves) game.move(move);
    return game;
  }

  toJson(): GameJson {
    return { version: 1, initialFen: this.initialFen, moves: [...this.moves] };
  }

  serialize(): string {
    return JSON.stringify(this.toJson());
  }

  static fromJson(json: GameJson): Game {
    if (!json || json.version !== 1) {
      throw new Error('棋局資料版本不支援');
    }
    if (typeof json.initialFen !== 'string' || !Array.isArray(json.moves)) {
      throw new Error('棋局資料格式損壞');
    }
    const game = new Game(json.initialFen);
    for (const move of json.moves) {
      if (typeof move !== 'string' || !/^[a-i][0-9][a-i][0-9]$/.test(move)) {
        throw new Error(`棋局資料有無法辨識的著法：${String(move)}`);
      }
      game.move(move);
    }
    return game;
  }
}

export interface DeserializeResult {
  game: Game;
  /** true 表示資料損壞、已降級為新棋局 */
  recovered: boolean;
  error?: string;
}

/** 反序列化棋局 JSON；資料損壞時降級回傳新棋局，不拋錯 */
export function deserializeGame(text: string): DeserializeResult {
  try {
    const parsed = JSON.parse(text) as GameJson;
    return { game: Game.fromJson(parsed), recovered: false };
  } catch (err) {
    return {
      game: new Game(),
      recovered: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
