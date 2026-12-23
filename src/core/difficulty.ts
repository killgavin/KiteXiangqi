// 五級難度參數與候選步抽樣（純函式，可單元測試）
// 原則：只從「容許評分落差內」的候選步選，絕不亂下。
// 分數尺度：厘兵，兵 = 100（引擎原始分數在 engine.ts 統一換算，
// 上游子力兵 30／士相 120／馬 270／炮 285／車 600，換算後馬 900、車 2000）。
// 將殺分數獨立處理（見 MATE_THRESHOLD_CP），不以一般落差抽樣誤判。
// 2026-12-20 試玩回饋調整：Gavin 回報新手連舊版預設休閒都過不了，
// 改採五級：舊四級整體往後推一級（參數不變），前面新增「新手」級並設為預設，
// 開局庫依難度限縮（見 bookMaxPly）。舊存檔難度需遷移 +1（見 migrateDifficultyLevel）。
// 2026-12-20 第二次試玩回饋：新手級仍有點難，再降最低兩級（其餘不變）——
// 新手候選 8→12、容許落差 600→1000、非最佳機率 0.85→0.95；
// 入門容許落差 250→350、非最佳機率 0.55→0.65。
// 新手容許落差 1000 厘兵約為一隻馬／炮子力（900／950）：
// 會偶爾送子給新手機會，但將殺分流維持，不會故意被將死或亂下。

import type { Move } from './board.js';

export interface DifficultyLevel {
  level: 1 | 2 | 3 | 4 | 5;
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
  /** 開局庫啟用上限（半步）：新手不用庫、入門／休閒只用前幾步、進階／高手全程初期 */
  bookMaxPly: number;
}

export const DIFFICULTY_LEVELS: DifficultyLevel[] = [
  { level: 1, name: '新手', depth: 1, timeMs: 300, candidateCount: 12, toleranceCp: 1000, nonBestProbability: 0.95, bookMaxPly: 0 },
  { level: 2, name: '入門', depth: 2, timeMs: 500, candidateCount: 5, toleranceCp: 350, nonBestProbability: 0.65, bookMaxPly: 6 },
  { level: 3, name: '休閒', depth: 3, timeMs: 1000, candidateCount: 3, toleranceCp: 100, nonBestProbability: 0.25, bookMaxPly: 12 },
  { level: 4, name: '進階', depth: 4, timeMs: 2000, candidateCount: 2, toleranceCp: 40, nonBestProbability: 0.1, bookMaxPly: 20 },
  { level: 5, name: '高手', depth: 5, timeMs: 3000, candidateCount: 1, toleranceCp: 0, nonBestProbability: 0, bookMaxPly: 20 },
];

/** 將殺分數門檻（厘兵尺度）：絕對值達此視為將殺分數，與一般子力分數分開處理 */
export const MATE_THRESHOLD_CP = 90000;

export function isMateScore(scoreCp: number): boolean {
  return Math.abs(scoreCp) >= MATE_THRESHOLD_CP;
}

export function difficultyByLevel(level: number): DifficultyLevel {
  // 無效等級退回新手（預設難度）
  return DIFFICULTY_LEVELS.find((d) => d.level === level) ?? DIFFICULTY_LEVELS[0];
}

/**
 * 存檔難度遷移：五級制存檔 version >= 2，difficultyLevel 直接用；
 * 舊四級制（version 1 或無版本）語意位移一級，舊 1–4 對應新 2–5，
 * 避免老玩家難度被偷偷降低。無效值退回預設新手（1）。
 */
export function migrateDifficultyLevel(
  savedLevel: unknown,
  saveVersion: unknown,
): number {
  if (typeof savedLevel !== 'number' || !Number.isFinite(savedLevel)) return 1;
  const level = Math.trunc(savedLevel);
  if (typeof saveVersion === 'number' && saveVersion >= 2) {
    return difficultyByLevel(level).level;
  }
  if (level >= 1 && level <= 4) return level + 1;
  return 1;
}

/**
 * 單一難度設定解析（純函式）：難度只記前一次使用的等級。
 * 舊存檔若有雙人各自難度（difficultyByProfile）與目前選的使用者（profile），
 * 取目前選的那一份當單一難度（profile 無效時退回舊預設 dad）；
 * 該份無效或無舊雙人資料時用 difficultyLevel；都沒有退回預設新手（1）。
 * 舊四級存檔（version 1）的位移一併由 migrateDifficultyLevel 處理。
 */
export function resolveSavedDifficultyLevel(
  saved: Record<string, unknown>,
): number {
  const byProfile = saved.difficultyByProfile;
  if (byProfile && typeof byProfile === 'object' && !Array.isArray(byProfile)) {
    const key = saved.profile === 'son' ? 'son' : 'dad';
    const chosen = (byProfile as Record<string, unknown>)[key];
    if (typeof chosen === 'number' && Number.isFinite(chosen)) {
      return migrateDifficultyLevel(chosen, saved.version);
    }
  }
  return migrateDifficultyLevel(saved.difficultyLevel, saved.version);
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
