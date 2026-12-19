// 搜尋引擎封裝：vendor Wukong Xiangqi 核心（MIT，見 THIRD_PARTY_NOTICES.md）
// 只負責搜尋；勝負與禁著裁決一律以 core/game.ts 的裁決層為準。

import { Engine } from './vendor/wukong.js';
import type { Move } from '../core/board.js';

/**
 * 上游原始分數換算為厘兵（兵 = 100）。
 * 上游子力權重：兵 30、士相 120、馬 270、炮 285、車 600，
 * 故乘以 100/30。將殺分數（原始絕對值 >= 48000）獨立映射到
 * ±(100000 - 距將殺步數)，保留快慢將殺排序，不與子力分數混算。
 */
export const MATE_SCORE_CP = 100000;

export function convertScore(rawScore: number): number {
  if (Math.abs(rawScore) >= 48000) {
    const distance = 49000 - Math.abs(rawScore);
    return Math.sign(rawScore) * (MATE_SCORE_CP - distance);
  }
  return Math.round((rawScore * 100) / 30);
}

export interface SearchResult {
  bestMove: Move;
  /** 行棋方視角分數（厘兵）；接近 ±49000 為將殺分數 */
  score: number;
  /** 主要推演（ICCS 著法序列） */
  pv: Move[];
  depth: number;
  nodes: number;
}

export interface Candidate {
  move: Move;
  /** 行棋方視角分數（厘兵） */
  score: number;
}

export interface SearchOptions {
  depth: number;
  /** 時間上限毫秒；未設定則只依深度搜尋 */
  timeMs?: number;
}

interface VendorEngine {
  setBoard(fen: string): void;
  resetTimeControl(): void;
  setTimeControl(tc: {
    timeSet: number;
    stopTime: number;
    stopped: number;
    time: number;
  }): void;
  moveToString(move: number): string;
  search(depth: number): {
    bestMove: number;
    score: number;
    pv: number[];
    depth: number;
    nodes: number;
  };
  searchCandidates(depth: number): { move: number; score: number }[];
}

export class XiangqiEngine {
  private engine: VendorEngine;

  constructor() {
    this.engine = (Engine as unknown as () => VendorEngine)();
  }

  private prepare(fen: string, timeMs?: number): void {
    this.engine.setBoard(fen);
    this.engine.resetTimeControl();
    if (timeMs !== undefined) {
      this.engine.setTimeControl({
        timeSet: 1,
        time: timeMs,
        stopTime: Date.now() + timeMs,
        stopped: 0,
      });
    }
  }

  /** 搜尋最佳步；同步阻塞，正式版應在 Web Worker 內呼叫 */
  search(fen: string, options: SearchOptions): SearchResult {
    this.prepare(fen, options.timeMs);
    const result = this.engine.search(options.depth);
    const bestMove = this.engine.moveToString(result.bestMove);
    const pv = result.pv.map((m) => this.engine.moveToString(m));
    return {
      bestMove,
      score: convertScore(result.score),
      // PV 必須與最佳步來自同一次完整搜尋；不一致時省略 PV
      pv: pv[0] === bestMove ? pv : [],
      depth: result.depth,
      nodes: result.nodes,
    };
  }

  /** 根節點候選步與分數（由高至低），供難度抽樣 */
  candidates(fen: string, depth: number, timeMs?: number): Candidate[] {
    this.prepare(fen, timeMs);
    return this.engine
      .searchCandidates(depth)
      .map((c) => ({
        move: this.engine.moveToString(c.move),
        score: convertScore(c.score),
      }));
  }
}
