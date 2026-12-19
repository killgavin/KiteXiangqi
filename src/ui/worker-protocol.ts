// Web Worker 訊息協定與請求追蹤（純邏輯，可單元測試）
// 取消方式：主執行緒 invalidate 後忽略過期結果，必要時 terminate 重建 Worker。

import type { Move } from '../core/board.js';

export type WorkerRequestKind = 'candidates' | 'hint';

export interface WorkerRequest {
  requestId: number;
  kind: WorkerRequestKind;
  fen: string;
  depth: number;
  timeMs: number;
}

export interface CandidateResult {
  move: Move;
  score: number;
}

export interface HintResult {
  bestMove: Move;
  score: number;
  pv: Move[];
  depth: number;
  nodes: number;
}

export type WorkerResponse =
  | { requestId: number; kind: 'candidates'; candidates: CandidateResult[] }
  | { requestId: number; kind: 'hint'; hint: HintResult }
  | { requestId: number; kind: 'error'; message: string };

/** 追蹤最新請求；舊請求的回應視為過期，一律忽略 */
export class RequestTracker {
  private currentId = 0;

  /** 發出新請求，回傳 requestId（同時使先前請求過期） */
  next(): number {
    this.currentId += 1;
    return this.currentId;
  }

  /** 取消進行中的請求（悔棋／新局／匯入時呼叫） */
  invalidate(): void {
    this.currentId += 1;
  }

  /** 此回應是否為目前有效請求的回應 */
  accept(requestId: number): boolean {
    return requestId === this.currentId && requestId !== 0;
  }

  get pendingId(): number {
    return this.currentId;
  }
}

export interface HintState {
  move: Move;
  notation: string;
  /** 後續變化中文記譜（不含建議步本身，最多 3 手） */
  followUp: string[];
}

/** 建議步提示狀態：走子／悔棋／新局／匯入時清除 */
export class HintStore {
  private hint: HintState | null = null;

  set(hint: HintState): void {
    this.hint = hint;
  }

  clear(): void {
    this.hint = null;
  }

  get current(): HintState | null {
    return this.hint;
  }
}

/**
 * 行棋條件快照：AI／建議步非同步計算開始時擷取，
 * 套用結果前與目前條件比對，任一改變即丟棄結果。
 * epoch 在所有改變行棋條件的操作（模式／執子／難度切換、新局、
 * 匯入、悔棋、協議和棋）時遞增。
 */
export interface TurnSnapshot {
  epoch: number;
  mode: string;
  sideToMove: string;
  moveCount: number;
}

export class EpochGuard {
  private epochValue = 0;

  get epoch(): number {
    return this.epochValue;
  }

  /** 行棋條件改變時呼叫，使所有進行中的非同步結果失效 */
  invalidate(): number {
    this.epochValue += 1;
    return this.epochValue;
  }

  snapshot(mode: string, sideToMove: string, moveCount: number): TurnSnapshot {
    return { epoch: this.epochValue, mode, sideToMove, moveCount };
  }

  /** 結果套用前重驗：epoch、模式、行棋方、已走步數都必須未變 */
  isCurrent(
    snap: TurnSnapshot,
    mode: string,
    sideToMove: string,
    moveCount: number,
  ): boolean {
    return (
      snap.epoch === this.epochValue &&
      snap.mode === mode &&
      snap.sideToMove === sideToMove &&
      snap.moveCount === moveCount
    );
  }
}
