// 自有裁決層：棋局狀態、歷史、勝負與重複裁決、棋局 JSON
// 與搜尋引擎分離：引擎只負責搜尋，裁決一律以本層為準。

import {
  Color, Move, PieceType, Position, START_FEN, applyMove, isInCheck,
  legalMoves, moveTo, opponent, parseFen, positionKey,
  pseudoTargets, toFen,
} from './board.js';
import { toChineseNotation } from './notation.js';

/**
 * 連續未吃子半步門檻（休閒規則）：達到時不自動判和，
 * 改觸發 needs-decision 協議提示（悔棋或同意和棋）。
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
  | { kind: 'draw'; reason: 'repetition' | 'agreed' }
  | { kind: 'perpetual-check-loss'; loser: Color; winner: Color }
  | {
      kind: 'needs-decision';
      reason: 'complex-repetition' | 'no-capture-limit';
      detail: string;
    };

export interface GameJson {
  version: 1;
  initialFen: string;
  moves: Move[];
  /** 雙方協議和棋（舊版 JSON 無此欄位，讀取時視為 false） */
  agreedDraw?: boolean;
}

/** 棋局 JSON 匯入上限：文字長度與著法數，避免畸形超大輸入 */
export const MAX_GAME_JSON_LENGTH = 200000;
export const MAX_GAME_MOVES = 2000;

export class Game {
  readonly initialFen: string;
  private positions: Position[];
  /** 與 positions 平行的局面識別鍵快取，避免重複偵測反覆重算 FEN */
  private positionKeys: string[];
  readonly moves: Move[] = [];
  private agreedDrawFlag = false;

  constructor(initialFen: string = START_FEN) {
    this.initialFen = initialFen;
    const initial = parseFen(initialFen);
    this.positions = [initial];
    this.positionKeys = [positionKey(initial)];
  }

  get agreedDraw(): boolean {
    return this.agreedDrawFlag;
  }

  /** 協議和棋（needs-decision 時由介面呼叫；納入棋局 JSON） */
  agreeDraw(): void {
    this.agreedDrawFlag = true;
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
    const next = applyMove(this.position, move);
    this.positions.push(next);
    this.positionKeys.push(positionKey(next));
    this.moves.push(move);
    return this.status();
  }

  undo(): boolean {
    if (this.moves.length === 0) return false;
    this.moves.pop();
    this.positions.pop();
    this.positionKeys.pop();
    this.agreedDrawFlag = false;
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
    // 重複裁決優先於自然限著：明確長將判負／明確一般重複判和先行
    const repetition = this.repetitionStatus();
    if (repetition && repetition.kind !== 'needs-decision') return repetition;
    if (this.agreedDrawFlag) return { kind: 'draw', reason: 'agreed' };
    if (repetition) return repetition;
    if (pos.halfmove >= NO_CAPTURE_LIMIT_HALFMOVES) {
      return {
        kind: 'needs-decision',
        reason: 'no-capture-limit',
        detail:
          `連續未吃子達 ${pos.halfmove} 半步（休閒規則門檻 ${NO_CAPTURE_LIMIT_HALFMOVES} 半步，` +
          '門檻待查證），不自動判和，請悔棋或協議和棋',
      };
    }
    return { kind: 'ongoing', inCheck: isInCheck(pos, pos.side) };
  }

  /**
   * 重複局面裁決（休閒規則，保守分類）：
   * - 明確單方長將：一方在循環中每步都將軍、對方從未將軍 → 長將方判負
   * - 明確一般重複：循環中雙方都未將軍、也沒有一方每步攻擊同一子 → 判和
   * - 其餘無法可靠分類（雙方長將、交替將捉、疑似長捉等）→ needs-decision
   *   暫停提示悔棋或協議和棋，不直接判和。正式長捉裁決不在休閒規則範圍。
   */
  private repetitionStatus(): GameStatus | null {
    const keys = this.positionKeys;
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
    for (let i = cycleStart; i < this.moves.length; i++) {
      const mover = this.positions[i].side;
      const after = this.positions[i + 1];
      checkBySide[mover].push(isInCheck(after, after.side));
      attackedBySide[mover].push(this.attackedPieces(after, moveTo(this.moves[i])));
    }
    const allCheck = (color: Color) =>
      checkBySide[color].length > 0 && checkBySide[color].every(Boolean);
    const anyCheck = (color: Color) => checkBySide[color].some(Boolean);
    const redAll = allCheck('red');
    const blackAll = allCheck('black');
    // 明確單方長將：一方步步將軍且對方從未將軍
    if (redAll !== blackAll) {
      const loser: Color = redAll ? 'red' : 'black';
      if (!anyCheck(opponent(loser))) {
        return { kind: 'perpetual-check-loss', loser, winner: opponent(loser) };
      }
    }
    if (anyCheck('red') || anyCheck('black')) {
      return {
        kind: 'needs-decision',
        reason: 'complex-repetition',
        detail:
          '重複循環中涉及將軍但非明確單方長將（可能為雙方長將或交替將捉），' +
          '休閒規則不自動裁決，請悔棋或協議和棋',
      };
    }
    // 疑似長捉（保守偵測）：一方在循環中每一步都攻擊同一個對方棋子。
    // 不要求該子無保護或價值高低——無法可靠分類就暫停，不直接判和。
    const repeatedAttack = (color: Color) => {
      const maps = attackedBySide[color];
      if (maps.length === 0) return false;
      let common = new Set(maps[0].keys());
      for (const map of maps.slice(1)) {
        common = new Set([...common].filter((id) => map.has(id)));
      }
      return common.size > 0;
    };
    if (repeatedAttack('red') || repeatedAttack('black')) {
      return {
        kind: 'needs-decision',
        reason: 'complex-repetition',
        detail:
          '重複循環中疑似長捉，休閒規則不自動裁決，請悔棋或協議和棋',
      };
    }
    return { kind: 'draw', reason: 'repetition' };
  }

  /**
   * 走子後，落在 to 格的棋子所攻擊的對方棋子（id → 兵種，不含將帥）。
   * 保守偵測：被捉子即使有保護也計入，無法可靠分類時交 needs-decision。
   */
  private attackedPieces(pos: Position, from: number): Map<number, PieceType> {
    const result = new Map<number, PieceType>();
    const piece = pos.board[from];
    if (!piece) return result;
    for (const target of pseudoTargets(pos, from)) {
      const victim = pos.board[target];
      if (!victim || victim.color === piece.color || victim.type === 'K') continue;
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

  /**
   * 直接複製歷史快照（positions／positionKeys／moves 陣列淺複製）。
   * Position 與 Piece 物件在走子時不被修改（applyMove 產生新陣列），
   * 故淺複製安全；避免舊版重播整份歷史造成中後期主執行緒阻塞。
   */
  clone(): Game {
    const game = new Game(this.initialFen);
    const internals = game as unknown as {
      positions: Position[];
      positionKeys: string[];
      agreedDrawFlag: boolean;
    };
    internals.positions = this.positions.slice();
    internals.positionKeys = this.positionKeys.slice();
    internals.agreedDrawFlag = this.agreedDrawFlag;
    game.moves.push(...this.moves);
    return game;
  }

  toJson(): GameJson {
    const json: GameJson = {
      version: 1,
      initialFen: this.initialFen,
      moves: [...this.moves],
    };
    if (this.agreedDrawFlag) json.agreedDraw = true;
    return json;
  }

  serialize(): string {
    return JSON.stringify(this.toJson());
  }

  static fromJson(json: GameJson): Game {
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw new Error('棋局資料格式損壞');
    }
    // 欄位白名單驗證：未知欄位直接拒絕，畸形資料不進入棋局
    const allowed = new Set(['version', 'initialFen', 'moves', 'agreedDraw']);
    for (const key of Object.keys(json)) {
      if (!allowed.has(key)) throw new Error(`棋局資料有未知欄位：${key}`);
    }
    if (json.version !== 1) {
      throw new Error('棋局資料版本不支援');
    }
    if (typeof json.initialFen !== 'string' || !Array.isArray(json.moves)) {
      throw new Error('棋局資料格式損壞');
    }
    if (json.moves.length > MAX_GAME_MOVES) {
      throw new Error(`棋局著法數超過上限 ${MAX_GAME_MOVES}`);
    }
    if (
      json.agreedDraw !== undefined &&
      typeof json.agreedDraw !== 'boolean'
    ) {
      throw new Error('棋局資料 agreedDraw 應為布林值');
    }
    const game = new Game(json.initialFen);
    for (const move of json.moves) {
      if (typeof move !== 'string' || !/^[a-i][0-9][a-i][0-9]$/.test(move)) {
        throw new Error(`棋局資料有無法辨識的著法：${String(move)}`);
      }
      game.move(move);
    }
    if (json.agreedDraw) game.agreeDraw();
    return game;
  }
}

export interface DeserializeResult {
  game: Game;
  /** true 表示資料損壞、已降級為新棋局 */
  recovered: boolean;
  error?: string;
}

/**
 * 解析棋局 JSON 文字（含大小上限）；格式錯誤時拋錯（中文訊息）。
 * 匯入介面用此函式顯示錯誤；存局讀取用 deserializeGame 降級。
 */
export function parseGameJson(text: string): Game {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error('棋局 JSON 是空的');
  }
  if (text.length > MAX_GAME_JSON_LENGTH) {
    throw new Error(`棋局 JSON 超過長度上限 ${MAX_GAME_JSON_LENGTH} 字元`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('棋局 JSON 不是有效的 JSON 文字');
  }
  return Game.fromJson(parsed as GameJson);
}

/** 反序列化棋局 JSON；資料損壞時降級回傳新棋局，不拋錯 */
export function deserializeGame(text: string): DeserializeResult {
  try {
    return { game: parseGameJson(text), recovered: false };
  } catch (err) {
    return {
      game: new Game(),
      recovered: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface ValidatedHint {
  move: Move;
  /** 後續變化著法（不含建議步本身，最多 3 手）；PV 不可靠時為空陣列 */
  followUpMoves: Move[];
}

/**
 * 建議步裁決驗證：最佳步必須合法且經裁決層過濾（不推薦長將判負步），
 * 否則回傳 null 由呼叫端改選或提示。PV 必須與最佳步同一搜尋結果
 * （pv[0] === bestMove）且逐步合法，否則省略 PV 只給建議步本身。
 */
export function validateHint(
  game: Game,
  bestMove: Move,
  pv: Move[],
): ValidatedHint | null {
  if (!game.legalMoves().includes(bestMove)) return null;
  if (game.filterAiCandidates([{ move: bestMove }]).length === 0) return null;
  if (!Array.isArray(pv) || pv[0] !== bestMove) {
    return { move: bestMove, followUpMoves: [] };
  }
  const followUpMoves: Move[] = [];
  let pos = game.position;
  for (const move of pv.slice(0, 4)) {
    if (typeof move !== 'string' || !legalMoves(pos).includes(move)) {
      return { move: bestMove, followUpMoves: [] };
    }
    pos = applyMove(pos, move);
    if (move !== bestMove) followUpMoves.push(move);
    if (followUpMoves.length >= 3) break;
  }
  return { move: bestMove, followUpMoves };
}
