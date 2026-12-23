// 教學模式純邏輯（規格：2026-12-21 棋類教學模式，含西洋棋實玩修正）
// 危險判定看交換後淨損失（SEE 類），不是單純被攻擊；炮架、馬腿、
// 將帥照面、過河兵都由 board.ts 的合法步生成自然納入。
// 教學開關獨立於難度；覆盤／開局名稱／一步殺不做。

import {
  Color, Move, Piece, PieceType, Position, applyMove, isInCheck, isSquareAttacked,
  kingIndex, legalMoves, moveFrom, moveTo, opponent, rankOf,
} from './board.js';

/** 棋子價值（教學尺度；過河兵另計） */
export const PIECE_VALUES: Record<PieceType, number> = {
  K: 0, R: 600, C: 300, N: 270, B: 120, A: 120, P: 60,
};
export const CROSSED_PAWN_VALUE = 120;
/** 淨損失門檻：約一隻過河兵以上才提醒 */
export const DANGER_NET_THRESHOLD = 90;
/** 候選步評分窗：引擎分數為厘兵（兵=100），300 約 3 隻未過河兵，
 * 換算教學尺度（未過河兵=60）約 180；數值維持 300 待實玩校準 */
export const CANDIDATE_WINDOW_CP = 300;
export const TRIAL_LIMIT_PER_TURN = 3;

export function pieceValue(piece: Piece, square: number): number {
  if (piece.type === 'P') {
    const crossed = piece.color === 'red' ? rankOf(square) >= 5 : rankOf(square) <= 4;
    return crossed ? CROSSED_PAWN_VALUE : PIECE_VALUES.P;
  }
  return PIECE_VALUES[piece.type];
}

function withSide(pos: Position, side: Color): Position {
  return { ...pos, side };
}

/** color 在 square 的合法吃子步（不論目前輪到誰；禁吃將帥） */
export function legalCapturesTo(pos: Position, square: number, color: Color): Move[] {
  return legalMoves(withSide(pos, color)).filter(
    (move) => moveTo(move) === square && pos.board[square] !== null,
  );
}

/**
 * attackerColor 在 square 的最佳吃子序列淨收益（雙方可停手）。
 * 無合法吃子回 null。棄子攻殺若交換淨結果不虧，不會被判危險。
 */
export function seeCapture(
  pos: Position, square: number, attackerColor: Color, depth = 0,
): number | null {
  if (depth > 12) return 0;
  const target = pos.board[square];
  if (!target || target.color === attackerColor || target.type === 'K') return null;
  const captures = legalCapturesTo(pos, square, attackerColor).sort(
    (a, b) =>
      pieceValue(pos.board[moveFrom(a)]!, moveFrom(a)) -
      pieceValue(pos.board[moveFrom(b)]!, moveFrom(b)),
  );
  if (captures.length === 0) return null;
  let best = -Infinity;
  for (const capture of captures) {
    const gained = pieceValue(target, square);
    const next = applyMove(withSide(pos, attackerColor), capture);
    const recapture = seeCapture(next, square, opponent(attackerColor), depth + 1);
    const net = gained - Math.max(0, recapture ?? 0);
    if (net > best) best = net;
  }
  return best === -Infinity ? null : best;
}

/** opponent 下一步可將死 color 的著法（困斃亦算），無則 null */
export function mateInOneThreat(pos: Position, color: Color): Move | null {
  const enemy = opponent(color);
  for (const move of legalMoves(withSide(pos, enemy))) {
    const next = applyMove(withSide(pos, enemy), move);
    if (legalMoves(next).length === 0) return move;
  }
  return null;
}

export interface Danger {
  square: number;
  type: PieceType;
  severity: number;
  net: number | null;
  reason: 'mate-in-one' | 'net-loss';
}

/**
 * color（即將行棋、被教學的一方）的危險標記，最多 limit 處、嚴重優先。
 * 被將軍時不重複提醒；未過河兵不提醒。提醒一律看交換淨損失是否達門檻，
 * 不因攻擊者價值較低就繞過門檻（有保護的等價交換不誤報）。
 * includeMate=false 供已自行判定一步殺的呼叫端避免重複搜尋。
 */
export function detectDangers(
  pos: Position, color: Color, limit = 2, includeMate = true,
): Danger[] {
  if (pos.side === color && isInCheck(pos, color)) return [];
  const enemy = opponent(color);
  const dangers: Danger[] = [];

  if (includeMate && mateInOneThreat(pos, color)) {
    const king = kingIndex(pos, color);
    if (king >= 0) {
      dangers.push({
        square: king, type: 'K', severity: 100000, net: null, reason: 'mate-in-one',
      });
    }
  }

  for (let square = 0; square < 90; square++) {
    const piece = pos.board[square];
    if (!piece || piece.color !== color || piece.type === 'K') continue;
    const crossedPawn =
      piece.type === 'P' &&
      (color === 'red' ? rankOf(square) >= 5 : rankOf(square) <= 4);
    if (piece.type === 'P' && !crossedPawn) continue;
    if (!isSquareAttacked(pos, square, enemy)) continue;
    const captures = legalCapturesTo(pos, square, enemy);
    if (captures.length === 0) continue; // 攻擊者被牽制等，實際吃不到
    const net = seeCapture(pos, square, enemy);
    if ((net ?? -Infinity) < DANGER_NET_THRESHOLD) continue;
    dangers.push({
      square,
      type: piece.type,
      severity: net ?? 0,
      net,
      reason: 'net-loss',
    });
  }

  const bySquare = new Map<number, Danger>();
  for (const danger of dangers) {
    const existing = bySquare.get(danger.square);
    if (!existing || danger.severity > existing.severity) {
      bySquare.set(danger.square, danger);
    }
  }
  return [...bySquare.values()]
    .sort((a, b) => b.severity - a.severity)
    .slice(0, limit);
}

export interface TeachingCandidate {
  move: Move;
  score: number;
  square: number;
  boost: number;
}

function candidateBoost(pos: Position, move: Move, dangers: Danger[]): number | null {
  if (!legalMoves(pos).includes(move)) return null;
  const mover = pos.side;
  const enemy = opponent(mover);
  const captured = pos.board[moveTo(move)];
  const next = applyMove(pos, move);
  let boost = 0;
  const dangerSquares = dangers
    .filter((d) => d.reason !== 'mate-in-one')
    .map((d) => d.square);
  if (dangerSquares.includes(moveFrom(move))) boost += 3;
  for (const square of dangerSquares) {
    if (square === moveFrom(move)) {
      const destNet = isSquareAttacked(next, moveTo(move), enemy)
        ? seeCapture(next, moveTo(move), enemy)
        : null;
      const capturedValue = captured ? pieceValue(captured, moveTo(move)) : 0;
      if ((destNet ?? -Infinity) >= DANGER_NET_THRESHOLD + capturedValue) boost -= 3;
      continue;
    }
    const piece = next.board[square];
    if (!piece || piece.color !== mover) { boost += 3; continue; }
    const net = isSquareAttacked(next, square, enemy)
      ? seeCapture(next, square, enemy)
      : null;
    if ((net ?? -Infinity) < DANGER_NET_THRESHOLD) boost += 3;
  }
  if (captured) {
    const recapture = seeCapture(next, moveTo(move), enemy);
    const net = pieceValue(captured, moveTo(move)) - Math.max(0, recapture ?? 0);
    if (net >= DANGER_NET_THRESHOLD) boost += 2;
  }
  if (isInCheck(next, enemy)) boost += legalMoves(next).length === 0 ? 5 : 2;
  return boost;
}

/**
 * 圈 1～3 隻候選棋子：評分在最佳步 CANDIDATE_WINDOW_CP 內、依起點去重、
 * 不硬湊、不標名次。最佳步的棋子必圈，其餘優先人能理解的類型。
 */
export function selectCandidates(
  candidates: { move: Move; score: number }[],
  pos: Position,
  dangers: Danger[] = [],
): TeachingCandidate[] {
  if (candidates.length === 0) return [];
  const scored = [...candidates].sort((a, b) => b.score - a.score);
  const bestScore = scored[0].score;
  const eligible: TeachingCandidate[] = [];
  const seenFrom = new Set<number>();
  for (const candidate of scored) {
    if (bestScore - candidate.score > CANDIDATE_WINDOW_CP) continue;
    const from = moveFrom(candidate.move);
    if (seenFrom.has(from)) continue;
    const boost = candidateBoost(pos, candidate.move, dangers);
    if (boost === null) continue;
    seenFrom.add(from);
    eligible.push({ ...candidate, square: from, boost });
  }
  if (eligible.length === 0) return [];
  const [best, ...rest] = eligible;
  rest.sort((a, b) => b.boost - a.boost || b.score - a.score);
  return [best, ...rest].slice(0, 3);
}

export interface TrialTrigger {
  type: 'mate' | 'trial-piece' | 'big-piece' | 'check';
  square?: number;
  net?: number;
}

export interface TrialEvaluation {
  after: Position;
  triggers: TrialTrigger[];
  inCheck: boolean;
}

/** 試走評估：是否觸發對手回應箭頭（未觸發不代表安全，文案不得宣稱安全） */
export function evaluateTrial(pos: Position, move: Move): TrialEvaluation | null {
  if (!legalMoves(pos).includes(move)) return null;
  const mover = pos.side;
  const enemy = opponent(mover);
  const after = applyMove(pos, move);
  const inCheck = isInCheck(after, enemy);
  if (legalMoves(after).length === 0) {
    return { after, triggers: [], inCheck };
  }
  const triggers: TrialTrigger[] = [];
  let canMate = false;
  let canCheck = false;
  for (const reply of legalMoves(after)) {
    const next = applyMove(after, reply);
    if (isInCheck(next, mover)) {
      canCheck = true;
      if (legalMoves(next).length === 0) canMate = true;
    }
    if (canMate && canCheck) break;
  }
  if (canMate) triggers.push({ type: 'mate' });

  const dest = moveTo(move);
  if (isSquareAttacked(after, dest, enemy)) {
    const net = seeCapture(after, dest, enemy);
    // 扣掉試走步本身吃到的子力（與 candidateBoost 口徑一致）：
    // 等價換子或小換大即使被吃回，淨結果不虧就不觸發警告
    const captured = pos.board[dest];
    const capturedValue = captured ? pieceValue(captured, dest) : 0;
    const effectiveNet = (net ?? -Infinity) - capturedValue;
    if (effectiveNet >= DANGER_NET_THRESHOLD) {
      triggers.push({ type: 'trial-piece', square: dest, net: effectiveNet });
    }
  }
  // 一步殺已在上方迴圈判定，不讓 detectDangers 再搜尋一次
  for (const danger of detectDangers(after, mover, Infinity, false)) {
    if (danger.square === dest || danger.reason === 'mate-in-one') continue;
    if (PIECE_VALUES[danger.type] < PIECE_VALUES.N) continue;
    if ((danger.net ?? -Infinity) < DANGER_NET_THRESHOLD) continue;
    triggers.push({ type: 'big-piece', square: danger.square, net: danger.net ?? undefined });
  }
  if (!canMate && canCheck) triggers.push({ type: 'check' });
  return { after, triggers, inCheck };
}

/** 對手回應箭頭：必須是符合觸發條件的合法回應，優先引擎最佳步 */
export function chooseResponseArrow(
  after: Position, triggers: TrialTrigger[], engineMove: Move | null = null,
): Move | null {
  if (triggers.length === 0) return null;
  const mover = opponent(after.side);
  const matching: { move: Move; severity: number }[] = [];
  for (const reply of legalMoves(after)) {
    const captured = after.board[moveTo(reply)];
    const next = applyMove(after, reply);
    const replyCheck = isInCheck(next, mover);
    const replyMate = replyCheck && legalMoves(next).length === 0;
    let severity: number | null = null;
    for (const trigger of triggers) {
      if (trigger.type === 'mate' && replyMate) {
        severity = 100000;
      } else if (
        (trigger.type === 'trial-piece' || trigger.type === 'big-piece') &&
        captured && moveTo(reply) === trigger.square
      ) {
        const recapture = seeCapture(next, moveTo(reply), mover);
        const net = pieceValue(captured, moveTo(reply)) - Math.max(0, recapture ?? 0);
        if (net >= DANGER_NET_THRESHOLD && net > (severity ?? -Infinity)) severity = net;
      } else if (trigger.type === 'check' && replyCheck && severity === null) {
        severity = 1;
      }
    }
    if (severity !== null) matching.push({ move: reply, severity });
  }
  if (matching.length === 0) return null;
  const enginePick = engineMove ? matching.find((m) => m.move === engineMove) : undefined;
  if (enginePick) return enginePick.move;
  return matching.sort((a, b) => b.severity - a.severity)[0].move;
}

/** 每回合試走預覽上限 3 個不同目的地；重試同一目的地免費 */
export class TrialLimiter {
  private byPosition = new Map<string, Set<number>>();
  constructor(readonly limit = TRIAL_LIMIT_PER_TURN) {}

  tryUse(positionId: string, destination: number): { ok: boolean; used: number } {
    let used = this.byPosition.get(positionId);
    if (!used) {
      used = new Set();
      this.byPosition.set(positionId, used);
    }
    if (used.has(destination)) return { ok: true, used: used.size };
    if (used.size >= this.limit) return { ok: false, used: used.size };
    used.add(destination);
    return { ok: true, used: used.size };
  }

  usedCount(positionId: string): number {
    return this.byPosition.get(positionId)?.size ?? 0;
  }

  exhausted(positionId: string): boolean {
    return this.usedCount(positionId) >= this.limit;
  }

  /** 清除單一局面的額度紀錄（悔棋回到該局面時可重新試走） */
  clearPosition(positionId: string): void {
    this.byPosition.delete(positionId);
  }

  clear(): void {
    this.byPosition.clear();
  }
}

export type TeachingStage = 'idle' | 'candidates' | 'trial' | 'arrow';

/** 點目的地此刻的意義：提示流程內且額度未用完＝試走，否則直接走子 */
export function destinationAction(
  stage: TeachingStage, limiter: TrialLimiter, positionId: string,
): 'trial' | 'move' {
  const inHint = stage !== 'idle' && !limiter.exhausted(positionId);
  return inHint ? 'trial' : 'move';
}

/** 教學列引導文案由階段即時產生，警告不殘留；額度常駐顯示 x/3 */
export function teachingStageText(
  stage: TeachingStage, used = 0, responseText = '', limit = TRIAL_LIMIT_PER_TURN,
  responsePending = false,
): string {
  if (stage === 'idle') return '';
  const quota = `試走 ${used}/${limit}`;
  const exhausted = used >= limit;
  if (stage === 'trial') {
    // 已偵測到威脅、等引擎回應箭頭時不得顯示「未發現立即威脅」
    const lead = responsePending
      ? '分析對手回應中…'
      : responseText || '未發現立即威脅，可就走這步或換一步試';
    return exhausted
      ? `${lead}・${quota} 已用完，點其他目的地直接走子`
      : `${lead}・${quota}`;
  }
  if (exhausted) return `${quota} 已用完，點目的地直接走子`;
  if (stage === 'arrow') return `點目的地可試走（不會真的走）・${quota}`;
  return `點一隻棋子，再點目的地試走（不會真的走）・${quota}`;
}
