// 四級難度參數與候選步抽樣（純函式，可單元測試）
// 原則：只從「容許評分落差內」的候選步選，絕不亂下。
// 分數尺度：厘兵，兵 = 100（引擎原始分數在 engine.ts 統一換算，
// 上游子力兵 30／士相 120／馬 270／炮 285／車 600，換算後馬 900、車 2000）。
// 將殺分數獨立處理（見 MATE_THRESHOLD_CP），不以一般落差抽樣誤判。
// 參數為初始值，待試玩手感調整（見 README）。

import type { Move } from './board.js';

export interface DifficultyLevel {
  level: 1 | 2 | 3 | 4;
  name: string;
  /** 候選步搜尋深度 */
  depth: number;
  /** 搜尋時間上限（毫秒） */
  timeMs: number;
  /** 最多考慮的候選步數（依分數排序取前 N） */
  candidateCount: number;
  /** 容許評分落差（厘兵）：與最佳步分差在此內才可被選 */
  toleranceCp: number;
  /** 不選最佳步的機率（0–1）；抽中時從落差內非最佳候選隨機選 */
  nonBestProbability: number;
}

export const DIFFICULTY_LEVELS: DifficultyLevel[] = [
  { level: 1, name: '入門', depth: 2, timeMs: 500, candidateCount: 4, toleranceCp: 150, nonBestProbability: 0.4 },
  { level: 2, name: '休閒', depth: 3, timeMs: 1000, candidateCount: 3, toleranceCp: 80, nonBestProbability: 0.25 },
  { level: 3, name: '進階', depth: 4, timeMs: 2000, candidateCount: 2, toleranceCp: 40, nonBestProbability: 0.1 },
  { level: 4, name: '高手', depth: 5, timeMs: 3000, candidateCount: 1, toleranceCp: 0, nonBestProbability: 0 },
];

/** 將殺分數門檻（厘兵尺度）：絕對值達此視為將殺分數，與一般子力分數分開處理 */
export const MATE_THRESHOLD_CP = 90000;

export function isMateScore(scoreCp: number): boolean {
  return Math.abs(scoreCp) >= MATE_THRESHOLD_CP;
}

export function difficultyByLevel(level: number): DifficultyLevel {
  return DIFFICULTY_LEVELS.find((d) => d.level === level) ?? DIFFICULTY_LEVELS[1];
}

export interface ScoredMove {
  move: Move;
  score: number;
}

/**
 * 依難度從候選步選一步。
 * candidates 不需預先排序；回傳 null 表示沒有候選步。
 * rng 為 0–1 隨機來源，測試時可注入固定值。
 */
export function pickCandidate(
  candidates: ScoredMove[],
  difficulty: DifficultyLevel,
  rng: () => number = Math.random,
): ScoredMove | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const best = sorted[0];
  const eligible = sorted
    .slice(0, difficulty.candidateCount)
    .filter((c) => {
      // 將殺分數獨立處理：最佳步是勝勢將殺時，只在同為將殺的步中抽樣，
      // 不因落差計算把將殺步換成一般步；最佳步是敗勢將殺時同理只比將殺步。
      if (isMateScore(best.score) !== isMateScore(c.score)) return false;
      if (isMateScore(best.score) && Math.sign(best.score) !== Math.sign(c.score)) {
        return false;
      }
      return best.score - c.score <= difficulty.toleranceCp;
    });
  if (eligible.length <= 1) return best;
  if (rng() >= difficulty.nonBestProbability) return best;
  const nonBest = eligible.slice(1);
  const index = Math.min(nonBest.length - 1, Math.floor(rng() * nonBest.length));
  return nonBest[index];
}
