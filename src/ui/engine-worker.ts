// 引擎 Web Worker：搜尋在此執行，不阻塞棋盤介面
// 只回傳搜尋結果；裁決與 AI 步過濾在主執行緒的裁決層處理。

import { XiangqiEngine } from '../engine/engine.js';
import type { WorkerRequest, WorkerResponse } from './worker-protocol.js';

const engine = new XiangqiEngine();

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
};

scope.onmessage = (event) => {
  const { requestId, kind, fen, depth, timeMs } = event.data;
  try {
    if (kind === 'candidates') {
      const candidates = engine.candidates(fen, depth, timeMs);
      scope.postMessage({ requestId, kind: 'candidates', candidates });
    } else {
      const hint = engine.search(fen, { depth, timeMs });
      scope.postMessage({ requestId, kind: 'hint', hint });
    }
  } catch (err) {
    scope.postMessage({
      requestId,
      kind: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
