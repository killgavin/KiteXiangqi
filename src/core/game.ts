// 自有裁決層：棋局狀態、歷史、勝負與重複裁決、棋局 JSON
// 與搜尋引擎分離：引擎只負責搜尋，裁決一律以本層為準。

import {
  Color, Move, Position, START_FEN, applyMove, isInCheck,
  legalMoves, moveTo, opponent, parseFen, positionKey,
  pseudoTargets, toFen,
} from './board.js';
import { toChineseNotation } from './notation.js';

/**
 * 連續未吃子半步門檻（休閒規則）：達到時只顯示協議和棋提示
 * （可按同意和棋），不自動判和、也不暫停對弈，仍可繼續走棋。
 * 門檻待查證：正式競賽自然限著標準尚未定案，第一版先用 120
 * 並在介面明示為休閒規則、僅提示不裁決。
 */
export const NO_CAPTURE_LIMIT_HALFMOVES = 120;

/** 同一局面第幾次出現觸發重複裁決 */
export const REPETITION_LIMIT = 3;

export type GameStatus =
  | {
      kind: 'ongoing';
      inCheck: boolean;
      /** 連續未吃子達門檻：僅提示可協議和棋，不暫停、不裁決 */
      noCaptureLimitReached: boolean;
    }
  | { kind: 'checkmate'; winner: Color }
  | { kind: 'stalemate'; winner: Color }
  | { kind: 'draw'; reason: 'repetition' | 'agreed' }
  | { kind: 'perpetual-check-loss'; loser: Color; winner: Color }
  | { kind: 'resigned'; loser: Color; winner: Color }
  | {
      kind: 'needs-decision';
      reason: 'complex-repetition';
      detail: string;
    };

export interface GameJson {
  version: 1;
  initialFen: string;
  moves: Move[];
  /** 雙方協議和棋（舊版 JSON 無此欄位，讀取時視為 false） */
  agreedDraw?: boolean;
  /** 認輸方（舊版 JSON 無此欄位，讀取時視為未認輸） */
  resigned?: Color;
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
  private resignedColor: Color | null = null;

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

  get resigned(): Color | null {
    return this.resignedColor;
  }

  /**
   * 認輸（比照西洋棋）：對局進行中（含暫停裁決）可認輸，對方勝；
   * 已終局或已認輸回傳 false 不改變狀態。納入棋局 JSON，
   * 悔棋退步後清除認輸、可繼續下。
   */
  resign(color: Color): boolean {
    if (color !== 'red' && color !== 'black') return false;
    const kind = this.status().kind;
    if (kind !== 'ongoing' && kind !== 'needs-decision') return false;
    this.resignedColor = color;
    return true;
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
    // 比照西洋棋：悔棋退步後清除認輸，回到認輸前繼續下
    this.resignedColor = null;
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
    if (this.resignedColor) {
      return {
        kind: 'resigned',
        loser: this.resignedColor,
        winner: opponent(this.resignedColor),
      };
    }
    const pos = this.position;
    const legal = legalMoves(pos);
    if (legal.length === 0) {
      // 將死或困斃，行棋方負（困斃判負為象棋規則）
      return isInCheck(pos, pos.side)
        ? { kind: 'checkmate', winner: opponent(pos.side) }
        : { kind: 'stalemate', winner: opponent(pos.side) };
    }
    const repetition = this.repetitionStatus();
    if (repetition && repetition.kind !== 'needs-decision') return repetition;
    if (this.agreedDrawFlag) return { kind: 'draw', reason: 'agreed' };
    if (repetition) return repetition;
    // 自然限著門檻僅提示協議和棋，不進 needs-decision 暫停：
    // 悔棋改走仍會達門檻，強制暫停會卡住對弈（R2-03）。
    return {
      kind: 'ongoing',
      inCheck: isInCheck(pos, pos.side),
      noCaptureLimitReached: pos.halfmove >= NO_CAPTURE_LIMIT_HALFMOVES,
    };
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
    // 每步走後，該方全部棋子對對方棋子的攻擊關係（被攻子 id → 攻擊者 id 集合）。
    // 只看移動棋子會漏掉間接攻擊：移動棋子讓開／擋住路線，使未移動的
    // 車炮交替攻擊同一子（R2-02），故須看全盤攻擊關係的變化。
    const attackedBySide: Record<Color, Map<number, Set<number>>[]> = {
      red: [],
      black: [],
    };
    // 每步因該步而新增／消失攻擊關係的被攻子（與走前比較）
    const changedBySide: Record<Color, Set<number>[]> = { red: [], black: [] };
    // 每步移動棋子本身攻擊的對方棋子
    const movedAttackBySide: Record<Color, Set<number>[]> = {
      red: [],
      black: [],
    };
    for (let i = cycleStart; i < this.moves.length; i++) {
      const mover = this.positions[i].side;
      const before = this.positions[i];
      const after = this.positions[i + 1];
      checkBySide[mover].push(isInCheck(after, after.side));
      const beforeMap = this.attackRelations(before, mover);
      const afterMap = this.attackRelations(after, mover);
      attackedBySide[mover].push(afterMap);
      const changed = new Set<number>();
      for (const id of new Set([...beforeMap.keys(), ...afterMap.keys()])) {
        const b = beforeMap.get(id);
        const a = afterMap.get(id);
        const same =
          b !== undefined && a !== undefined &&
          b.size === a.size && [...b].every((x) => a.has(x));
        if (!same) changed.add(id);
      }
      changedBySide[mover].push(changed);
      const movedPiece = after.board[moveTo(this.moves[i])];
      const movedAttacks = new Set<number>();
      if (movedPiece) {
        for (const [victimId, attackers] of afterMap) {
          if (attackers.has(movedPiece.id)) movedAttacks.add(victimId);
        }
      }
      movedAttackBySide[mover].push(movedAttacks);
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
    // 疑似長捉（保守偵測，含間接攻擊）：能確定是普通重複才自動判和，
    // 無法可靠分類就暫停（寧可暫停），不做正式長捉裁判。不要求被捉子
    // 無保護或價值高低。判定疑似的條件（同一被攻子）：
    // - 攻擊關係因該方著法反覆新增／消失（>= 2 步）：含移動棋子讓開或
    //   擋住路線、使未移動棋子交替攻擊的間接長捉；或
    // - 該子在該方每步走後都被攻擊，且移動棋子本身反覆攻擊它（直接長捉）。
    // 全程不變的靜態攻擊（與循環著法無關）不算疑似，避免普通重複誤判暫停。
    const repeatedAttack = (color: Color) => {
      const maps = attackedBySide[color];
      if (maps.length === 0) return false;
      const changedCount = new Map<number, number>();
      for (const changed of changedBySide[color]) {
        for (const id of changed) {
          changedCount.set(id, (changedCount.get(id) ?? 0) + 1);
        }
      }
      for (const count of changedCount.values()) {
        if (count >= 2) return true;
      }
      let common = new Set(maps[0].keys());
      for (const map of maps.slice(1)) {
        common = new Set([...common].filter((id) => map.has(id)));
      }
      const movedCount = new Map<number, number>();
      for (const attacks of movedAttackBySide[color]) {
        for (const id of attacks) {
          movedCount.set(id, (movedCount.get(id) ?? 0) + 1);
        }
      }
      for (const id of common) {
        if ((movedCount.get(id) ?? 0) >= 2) return true;
      }
      return false;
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
   * 某方全部棋子對對方棋子的攻擊關係（被攻子 id → 攻擊者 id 集合，
   * 不含將帥）。保守偵測：被捉子即使有保護也計入。
   */
  private attackRelations(
    pos: Position,
    color: Color,
  ): Map<number, Set<number>> {
    const result = new Map<number, Set<number>>();
    for (let from = 0; from < 90; from++) {
      const piece = pos.board[from];
      if (!piece || piece.color !== color) continue;
      for (const target of pseudoTargets(pos, from)) {
        const victim = pos.board[target];
        if (!victim || victim.color === color || victim.type === 'K') continue;
        let attackers = result.get(victim.id);
        if (!attackers) {
          attackers = new Set();
          result.set(victim.id, attackers);
        }
        attackers.add(piece.id);
      }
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
      resignedColor: Color | null;
    };
    internals.positions = this.positions.slice();
    internals.positionKeys = this.positionKeys.slice();
    internals.agreedDrawFlag = this.agreedDrawFlag;
    internals.resignedColor = this.resignedColor;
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
    if (this.resignedColor) json.resigned = this.resignedColor;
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
    const allowed = new Set([
      'version', 'initialFen', 'moves', 'agreedDraw', 'resigned',
    ]);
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
    if (
      json.resigned !== undefined &&
      json.resigned !== 'red' &&
      json.resigned !== 'black'
    ) {
      throw new Error('棋局資料 resigned 應為 red 或 black');
    }
    const game = new Game(json.initialFen);
    for (const move of json.moves) {
      if (typeof move !== 'string' || !/^[a-i][0-9][a-i][0-9]$/.test(move)) {
        throw new Error(`棋局資料有無法辨識的著法：${String(move)}`);
      }
      game.move(move);
    }
    if (json.agreedDraw) game.agreeDraw();
    // 認輸在著法重播後套用；重播局面已終局時 resign 回 false、
    // 不覆蓋原裁決結果
    if (json.resigned) game.resign(json.resigned);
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
 * （pv[0] === bestMove）且逐步合法並經歷史裁決，否則省略 PV 只給建議步本身。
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
  // PV 逐步經裁決層執行（clone 棋局含完整歷史）：遇非 ongoing
  // （判和／判負／暫停裁決）即停止，不顯示終局之後的步（R2-04）。
  const followUpMoves: Move[] = [];
  const trial = game.clone();
  for (const move of pv.slice(0, 4)) {
    if (typeof move !== 'string' || !trial.legalMoves().includes(move)) {
      return { move: bestMove, followUpMoves: [] };
    }
    const status = trial.move(move);
    if (move !== bestMove) followUpMoves.push(move);
    if (status.kind !== 'ongoing') break;
    if (followUpMoves.length >= 3) break;
  }
  return { move: bestMove, followUpMoves };
}
