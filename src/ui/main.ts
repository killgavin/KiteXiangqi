// KiteXiangqi 棋盤介面（原生 TypeScript + SVG，零第三方套件）
// 裁決一律走 core/game.ts；引擎搜尋在 Web Worker，AI 步經裁決層過濾後才走。

import {
  Color, Move, PieceType, applyMove, fileOf, indexOf, isInCheck, kingIndex,
  makeMoveString, moveFrom, moveTo, rankOf, toFen,
} from '../core/board.js';
import {
  Game, NO_CAPTURE_LIMIT_HALFMOVES, deserializeGame, parseGameJson,
  validateHint,
} from '../core/game.js';
import { toChineseNotation } from '../core/notation.js';
import {
  difficultyByLevel, pickCandidate, resolveSavedDifficultyLevel,
} from '../core/difficulty.js';
import { bookMoves } from '../core/opening-book.js';
import {
  EpochGuard, HintStore, RequestTracker, WorkerRequest, WorkerResponse,
} from './worker-protocol.js';
import {
  Danger, TeachingCandidate, TeachingStage, TrialLimiter, chooseResponseArrow,
  destinationAction, detectDangers, evaluateTrial, selectCandidates,
  teachingStageText,
} from '../core/teaching.js';

const SAVE_KEY = 'kite-xiangqi-save-v1';
const HINT_DEPTH = 5;
const HINT_TIME_MS = 700;

type Mode = 'two' | 'ai';

const PIECE_CHARS: Record<Color, Record<PieceType, string>> = {
  red: { K: '帥', A: '仕', B: '相', N: '馬', R: '車', C: '炮', P: '兵' },
  black: { K: '將', A: '士', B: '象', N: '馬', R: '車', C: '炮', P: '卒' },
};

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`找不到介面元素 ${id}`);
  return node as T;
}

const boardDiv = el<HTMLDivElement>('board');
const statusEl = el<HTMLParagraphElement>('status');
const hintTextEl = el<HTMLParagraphElement>('hintText');
const messageEl = el<HTMLParagraphElement>('message');
const notationListEl = el<HTMLOListElement>('notationList');
const modeSelect = el<HTMLSelectElement>('modeSelect');
const colorSelect = el<HTMLSelectElement>('colorSelect');
const difficultySelect = el<HTMLSelectElement>('difficultySelect');
const ioText = el<HTMLTextAreaElement>('ioText');
const drawBtn = el<HTMLButtonElement>('drawBtn');
const resignBtn = el<HTMLButtonElement>('resignBtn');
const hintBtn = el<HTMLButtonElement>('hintBtn');
const undoBtn = el<HTMLButtonElement>('undoBtn');
const teachingCheckbox = el<HTMLInputElement>('teachingCheckbox');
const teachingLabel = el<HTMLSpanElement>('teachingLabel');
const teachingStageEl = el<HTMLSpanElement>('teachingStage');
const confirmTrialBtn = el<HTMLButtonElement>('confirmTrialBtn');
const retryTrialBtn = el<HTMLButtonElement>('retryTrialBtn');
const cancelHintBtn = el<HTMLButtonElement>('cancelHintBtn');
const boardWrapEl = el<HTMLElement>('boardWrap');
const panelEl = el<HTMLElement>('panel');
const headerEl = document.querySelector('header') as HTMLElement;
const turnBannerNearEl = el<HTMLDivElement>('turnBannerNear');
const turnBannerFarEl = el<HTMLDivElement>('turnBannerFar');
const teachingBarEl = el<HTMLDivElement>('teachingBar');
const quickActionsEl = el<HTMLDivElement>('quickActions');
const panelFabBtn = el<HTMLButtonElement>('panelFabBtn');

let game = new Game();
let mode: Mode = 'ai';
let humanColor: Color = 'red';
/** 單一難度設定：只記前一次使用的等級，選了存 localStorage、下次開啟沿用，
 * 中途調整直接生效（下一個電腦步即用新等級）。預設新手（試玩回饋：新手過不了舊休閒）；
 * 已存選擇在 load() 還原（含舊雙人存檔與舊四級遷移） */
let difficultyLevel = 1;
let flipped = false;
let selected: number | null = null;
let thinking = false;
/** AI 無步可走（所有候選都被裁決過濾）時提示協議和棋／悔棋，不卡死 */
let aiNoMove = false;
/** 教學模式開／關（獨立於難度，2026-12-26 Gavin 定案）：
 * 照模式預設——人機全開、雙人全關；保留開關可手動改
 * （人機對局中隨時可改；雙人開局前與終局後可改、對局中鎖定到終局）。
 * 切換模式時回到該模式預設、覆蓋手動設定；同模式連續開新局保留手動設定。
 * gameTeachingTwo 是雙人本局鎖定值，teachingTwo 是下一局偏好 */
let teachingAi = true;
let teachingTwo = false;
let gameTeachingTwo = false;

/** 切換模式時教學回到該模式預設（人機開、雙人關），覆蓋先前手動設定。
 * 只在切模式呼叫：同模式開新局不呼叫（保留手動設定），
 * 還原存檔不呼叫（進行中棋局照存檔），切模式確認取消不呼叫（原設定不變） */
function resetTeachingToModeDefault(): void {
  if (mode === 'ai') {
    teachingAi = true;
  } else {
    teachingTwo = false;
    gameTeachingTwo = false;
  }
}
/** 雙人本局是否已開始（走過任一步）：教學開關鎖定到終局，
 * 悔棋回到零步不解鎖，避免中途偷開教學 */
let twoPlayerGameStarted = false;

function teachingOn(): boolean {
  return mode === 'ai' ? teachingAi : gameTeachingTwo;
}

// ---------- 雙人對戰滿版＋浮動面板（僅觸控裝置） ----------
// 雙人模式＋coarse pointer 才滿版：棋盤盡量大但四邊留白、控制全收進浮動面板，
// 由右下角 ☰ 開關。桌面滑鼠（fine pointer）與人機模式版面完全不變。
// 面板重用既有 DOM 節點：進入滿版把教學列／五格按鈕／提示文字／完整狀態列
// 搬進 #panel 最上方（未吃子步數等資訊在面板內仍看得到），回合改由上下／左右
// 留白的大橫幅顯示（近側正向、遠側旋轉 180 度）；離開時全部搬回原位，
// 不複製節點、無狀態同步問題。
const coarsePointerQuery = window.matchMedia('(pointer: coarse)');
let twoFullscreen = false;

function setPanelOpen(open: boolean): void {
  document.body.classList.toggle('panel-open', open);
  panelFabBtn.setAttribute('aria-expanded', String(open));
}

function updateTwoFullscreen(): void {
  const on = mode === 'two' && coarsePointerQuery.matches;
  if (on === twoFullscreen) return;
  twoFullscreen = on;
  document.body.classList.toggle('two-fullscreen', on);
  if (on) {
    panelEl.prepend(teachingBarEl, quickActionsEl, hintTextEl, statusEl);
  } else {
    boardWrapEl.append(teachingBarEl, quickActionsEl, hintTextEl);
    headerEl.append(statusEl);
    setPanelOpen(false);
  }
}

panelFabBtn.addEventListener('click', () => {
  setPanelOpen(!document.body.classList.contains('panel-open'));
});
// 點面板外收起；面板展開後不自動收起（教學流程要用），由使用者自己收
document.addEventListener('click', (event) => {
  if (!twoFullscreen || !document.body.classList.contains('panel-open')) return;
  const target = event.target as Node;
  if (!panelEl.contains(target) && !panelFabBtn.contains(target)) {
    setPanelOpen(false);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') setPanelOpen(false);
});
// 接上／拔掉滑鼠等指標型態改變時即時進出滿版
coarsePointerQuery.addEventListener('change', updateTwoFullscreen);

interface TeachState {
  stage: TeachingStage;
  candidates: TeachingCandidate[];
  trialMove: Move | null;
  returnStage: TeachingStage;
  responseArrow: Move | null;
  responseText: string;
  /** 已偵測到試走威脅、對手回應箭頭搜尋中（文案顯示分析中） */
  responsePending: boolean;
  trialArrow: boolean;
}
const teach: TeachState = {
  stage: 'idle', candidates: [], trialMove: null, returnStage: 'candidates',
  responseArrow: null, responseText: '', responsePending: false, trialArrow: false,
};
const trialLimiter = new TrialLimiter();
/** 試走序號：每次 startTrial 遞增，背景回應回呼驗序號，
 * 快速重試完全相同一步時舊回呼不得影響新試走狀態 */
let trialSeq = 0;
let dangersCache: { key: string; value: Danger[] } = { key: '', value: [] };
let dangerFlashKey = '';

function clearTeach(): void {
  trialSeq += 1; // 失效任何進行中的試走背景回呼
  teach.stage = 'idle';
  teach.candidates = [];
  teach.trialMove = null;
  teach.responseArrow = null;
  teach.responseText = '';
  teach.responsePending = false;
  teach.trialArrow = false;
  hintStore.clear();
}

function positionId(): string {
  return `${game.moves.length}|${game.currentFen()}`;
}

function currentDangers(): Danger[] {
  if (!teachingOn() || thinking || animating || teach.stage === 'trial' ||
      !isHumanTurn() || gameOver()) return [];
  const key = positionId();
  if (dangersCache.key !== key) {
    dangersCache = { key, value: detectDangers(game.position, game.sideToMove, Infinity) };
  }
  return dangersCache.value.slice(0, 2);
}
/** 電腦走子滑動動畫（純視覺，狀態已先套用）；id 防過期回呼 */
interface MoveAnimation {
  id: number;
  move: Move;
  piece: { color: Color; type: PieceType };
  captured: { color: Color; type: PieceType } | null;
}
let animating: MoveAnimation | null = null;
let animationSeq = 0;
let activeAnimation: Animation | null = null;

function cancelAnimation(): void {
  animating = null;
  activeAnimation?.cancel();
  activeAnimation = null;
}

function hintAllowed(): boolean {
  return teachingOn();
}

const epochGuard = new EpochGuard();
const hintStore = new HintStore();
const tracker = new RequestTracker();
let worker: Worker | null = null;
/** 同時只允許一個引擎請求：計時器與 settle 綁在同一物件，
 * 舊請求被取消時一併清除計時器，不會誤殺後續請求的 Worker */
type WorkerPurpose = 'ai' | 'teaching';
interface PendingWorkerRequest {
  id: number;
  purpose: WorkerPurpose;
  timer: ReturnType<typeof setTimeout> | null;
  settle: (response: WorkerResponse | null) => void;
}
let pendingRequest: PendingWorkerRequest | null = null;
/** 提示搜尋序號：關教學／取消提示時遞增，舊結果不得再套用 */
let hintRequestSeq = 0;

function setMessage(text: string): void {
  messageEl.textContent = text;
}

function isHumanTurn(): boolean {
  return mode === 'two' || game.sideToMove === humanColor;
}

function gameOver(): boolean {
  return game.status().kind !== 'ongoing';
}

/** 真正終局（分出勝負或判和）；needs-decision 是暫停裁決、還能悔棋續弈，
 * 不算終局：覆蓋確認照跳、雙人教學照鎖，避免中途改教學影響續弈 */
function gameFinished(): boolean {
  const kind = game.status().kind;
  return kind !== 'ongoing' && kind !== 'needs-decision';
}

/** 覆蓋保護（比照西洋棋）：有著法且未終局時，開新局／切模式先確認；
 * 取消回傳 false，呼叫端保留原棋局與原設定。已終局或尚無著法直接放行 */
function confirmOverwrite(question: string): boolean {
  if (game.moves.length === 0 || gameFinished()) return true;
  return window.confirm(question);
}

// ---------- 存局／續局 ----------

function save(): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      version: 2, // 五級難度制；舊版 version 1 的 difficultyLevel 載入時遷移 +1
      game: game.toJson(),
      mode,
      humanColor,
      difficultyLevel,
      teachingAi,
      teachingTwo,
      gameTeachingTwo,
      twoPlayerGameStarted,
      flipped,
      // 協議和棋已納入棋局 JSON；此欄位保留供舊版存局相容
      agreedDraw: game.agreedDraw,
    }));
  } catch {
    // localStorage 不可用時靜默略過，不影響對弈
  }
}

function load(): void {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw || raw.length > 300000) return;
    const saved = JSON.parse(raw) as Record<string, unknown>;
    if (saved.mode === 'two' || saved.mode === 'ai') mode = saved.mode;
    if (saved.humanColor === 'red' || saved.humanColor === 'black') {
      humanColor = saved.humanColor;
    }
    // 單一難度：舊雙人存檔取目前選的使用者那份、舊四級存檔位移一級，
    // 遷移後下次 save() 只存 difficultyLevel（舊欄位自然消失）
    difficultyLevel = resolveSavedDifficultyLevel(saved);
    // 教學設定遷移：舊 allowHintTwo 視為雙人教學偏好。
    // 還原存檔照存檔教學狀態，不被模式預設覆蓋（進行中棋局續局不變）
    teachingAi = saved.teachingAi !== false;
    teachingTwo = saved.teachingTwo === true || saved.allowHintTwo === true;
    gameTeachingTwo = typeof saved.gameTeachingTwo === 'boolean'
      ? saved.gameTeachingTwo
      : teachingTwo;
    flipped = saved.flipped === true;
    // 舊存檔的 profile 等欄位一律忽略，不影響進行中棋局載入
    const gameData = { ...((saved.game ?? {}) as Record<string, unknown>) };
    delete gameData.profile;
    const result = deserializeGame(JSON.stringify(gameData));
    game = result.game;
    twoPlayerGameStarted = typeof saved.twoPlayerGameStarted === 'boolean'
      ? saved.twoPlayerGameStarted
      : game.moves.length > 0;
    if (result.recovered) {
      setMessage('先前存局資料損壞，已降級為新棋局。');
    } else if (saved.agreedDraw === true && !game.agreedDraw) {
      game.agreeDraw(); // 舊版存局的協議和棋欄位遷移
    }
  } catch {
    game = new Game();
    setMessage('先前存局資料損壞，已降級為新棋局。');
  }
}

// ---------- Web Worker ----------

/** 結束 pending 請求：清計時器、解除 pending、settle Promise（只執行一次由呼叫端保證 pending 仍是它） */
function settlePending(
  request: PendingWorkerRequest, response: WorkerResponse | null,
): void {
  if (pendingRequest !== request) return;
  pendingRequest = null;
  if (request.timer !== null) clearTimeout(request.timer);
  request.settle(response);
}

/**
 * 取消進行中的引擎請求（可限定用途，避免誤取消正常 AI 走子搜尋）：
 * 清計時器、terminate Worker 釋放搜尋、settle 為 null 讓等待端收尾。
 * 回傳是否真的取消了請求。
 */
function cancelPendingWorker(purpose?: WorkerPurpose): boolean {
  const request = pendingRequest;
  if (!request || (purpose && request.purpose !== purpose)) return false;
  pendingRequest = null;
  if (request.timer !== null) clearTimeout(request.timer);
  tracker.invalidate();
  if (worker) {
    worker.terminate();
    worker = null;
  }
  request.settle(null);
  return true;
}

function ensureWorker(): Worker | null {
  if (!worker) {
    try {
      worker = new Worker(new URL('./engine-worker.js', import.meta.url), {
        type: 'module',
      });
    } catch {
      worker = null;
      return null;
    }
    const self = worker;
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (worker !== self) return; // 已被 terminate 重建的舊實例，忽略
      if (!tracker.accept(event.data.requestId)) return; // 過期結果忽略
      const request = pendingRequest;
      if (request && request.id === event.data.requestId) {
        settlePending(request, event.data);
      }
    };
    const onWorkerFailure = () => {
      if (worker !== self) return; // 舊實例的錯誤不影響新實例與進行中請求
      // Worker 初始化失敗或例外：解除思考狀態、丟棄並可重建
      worker.terminate();
      worker = null;
      const request = pendingRequest;
      if (request) {
        settlePending(request, {
          requestId: request.id,
          kind: 'error',
          message: '引擎 Worker 發生錯誤，已重置，請再試一次。',
        });
      }
    };
    worker.onerror = onWorkerFailure;
    worker.onmessageerror = onWorkerFailure;
  }
  return worker;
}

/**
 * 統一失效入口：所有改變行棋條件的操作（模式／執子／難度切換、新局、
 * 匯入、悔棋、協議和棋）都先呼叫此函式——epoch 遞增、取消 Worker、
 * 解除思考狀態、清除建議步與選取。
 */
function invalidateConditions(): void {
  cancelAnimation();
  clearTeach();
  hintRequestSeq += 1;
  epochGuard.invalidate();
  thinking = false;
  aiNoMove = false;
  hintStore.clear();
  selected = null;
  cancelPendingWorker();
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

function requestWorker(
  kind: WorkerRequest['kind'],
  depth: number,
  timeMs: number,
  fen: string = game.currentFen(),
  purpose: WorkerPurpose = 'teaching',
): Promise<WorkerResponse | null> {
  // 同時只允許一個請求：新請求先取消舊的（清計時器＋settle），
  // 舊計時器不會在之後誤殺這個新請求的 Worker
  cancelPendingWorker();
  const requestId = tracker.next();
  const request: WorkerRequest = {
    requestId, kind, fen, depth, timeMs,
  };
  return new Promise((resolve) => {
    const pending: PendingWorkerRequest = {
      id: requestId, purpose, timer: null, settle: resolve,
    };
    pendingRequest = pending;
    // 逾時保護：只在仍是目前請求時才 terminate 重建並回報錯誤
    pending.timer = setTimeout(() => {
      if (pendingRequest !== pending) return;
      pendingRequest = null;
      tracker.invalidate();
      if (worker) {
        worker.terminate();
        worker = null;
      }
      resolve({
        requestId,
        kind: 'error',
        message: '引擎回應逾時，Worker 已重置。',
      });
    }, timeMs + 4000);
    const active = ensureWorker();
    if (!active) {
      settlePending(pending, {
        requestId,
        kind: 'error',
        message: '引擎 Worker 初始化失敗，請重新整理頁面再試。',
      });
      return;
    }
    active.postMessage(request);
  });
}

// ---------- 走子 ----------

function applyAndRender(move: Move, animate = false): void {
  // 正式走子後試走回應搜尋已無意義，取消它（不影響 AI 走子搜尋）
  cancelPendingWorker('teaching');
  hintRequestSeq += 1;
  const piece = game.position.board[moveFrom(move)];
  const captured = game.position.board[moveTo(move)];
  game.move(move);
  if (mode === 'two') twoPlayerGameStarted = true;
  aiNoMove = false;
  clearTeach();
  selected = null;
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  animating =
    animate && piece && !reducedMotion
      ? { id: ++animationSeq, move, piece, captured }
      : null;
  save();
  render();
}

async function maybeAiMove(): Promise<void> {
  if (mode !== 'ai' || thinking || gameOver() || isHumanTurn()) return;
  const snap = epochGuard.snapshot(mode, game.sideToMove, game.moves.length);
  const stillCurrent = () =>
    epochGuard.isCurrent(snap, mode, game.sideToMove, game.moves.length) &&
    mode === 'ai' &&
    !isHumanTurn() &&
    game.status().kind === 'ongoing';
  thinking = true;
  render();

  const difficulty = difficultyByLevel(difficultyLevel);
  // 開局庫優先，依難度限縮（新手不用庫、入門前 6、休閒前 12、進階／高手前 20 半步）；
  // 庫步經裁決層過濾
  const book = game.filterAiCandidates(
    bookMoves(game.position, game.moves.length, difficulty.bookMaxPly)
      .map((move) => ({ move, score: 0 })),
  );
  if (book.length > 0) {
    await new Promise((r) => setTimeout(r, 300));
    if (!stillCurrent()) return; // 延遲期間條件已變，丟棄庫步
    thinking = false;
    applyAndRender(book[Math.floor(Math.random() * book.length)].move, true);
    return;
  }

  const response = await requestWorker(
    'candidates', difficulty.depth, difficulty.timeMs, game.currentFen(), 'ai',
  );
  if (!stillCurrent()) return;
  thinking = false;

  let move: Move | null = null;
  if (response && response.kind === 'candidates') {
    const filtered = game.filterAiCandidates(response.candidates);
    move = pickCandidate(filtered, difficulty)?.move ?? null;
    if (!move && response.candidates.length > 0) {
      // 所有引擎候選都被裁決過濾（例如都會長將判負）：不卡死，明確提示
      aiNoMove = true;
      setMessage(
        '電腦的候選步都會被裁決判負（例如長將），無法走子。' +
          '可按「同意和棋」結束，或悔棋續弈。',
      );
      render();
      return;
    }
  }
  if (!move) {
    // 引擎逾時／錯誤或無候選時退回裁決層合法步（已過濾判負步）
    const legal = game.filterAiCandidates(
      game.legalMoves().map((m) => ({ move: m, score: 0 })),
    );
    move = legal[0]?.move ?? null;
    if (move) {
      setMessage(
        response && response.kind === 'error'
          ? `${response.message}電腦改走合法步。`
          : '引擎回應逾時，電腦改走合法步。',
      );
    }
  }
  if (!move) {
    aiNoMove = true;
    setMessage(
      '電腦所有合法步都會被裁決判負（例如長將），無法走子。' +
        '可按「同意和棋」結束，或悔棋續弈。',
    );
    render();
    return;
  }
  if (stillCurrent()) applyAndRender(move, true);
  else render();
}

function onSquareClick(index: number): void {
  if (thinking || animating || gameOver() || !isHumanTurn()) return;
  const piece = game.position.board[index];
  if (selected !== null) {
    const move = makeMoveString(selected, index);
    if (game.legalMoves().includes(move)) {
      // 提示流程內點目的地＝試走預覽；額度耗盡後直接走子（紅點）
      if (destinationAction(teach.stage, trialLimiter, positionId()) === 'trial') {
        startTrial(move);
      } else {
        applyAndRender(move);
        void maybeAiMove();
      }
      return;
    }
  }
  if (piece && piece.color === game.sideToMove) {
    selected = index;
  } else {
    selected = null;
  }
  render();
}

/** 試走預覽：不正式走子；觸發條件成立時請引擎給對手回應箭頭 */
function startTrial(move: Move): void {
  if (!game.legalMoves().includes(move)) return;
  const used = trialLimiter.tryUse(positionId(), moveTo(move));
  if (!used.ok) {
    applyAndRender(move);
    void maybeAiMove();
    return;
  }
  // 換一步試走先取消上一試走的背景回應搜尋，避免舊請求干擾新請求；
  // 序號遞增讓舊回呼（即使試走同一步）驗序號後直接失效
  const seq = ++trialSeq;
  cancelPendingWorker('teaching');
  if (teach.stage !== 'trial') teach.returnStage = teach.stage;
  teach.stage = 'trial';
  teach.trialMove = move;
  teach.responseArrow = null;
  teach.responseText = '';
  teach.responsePending = false;
  selected = moveFrom(move);

  // 試走先經歷史裁決（clone 含完整歷史）：會進入 needs-decision／判和／
  // 判負時不搜尋、不顯示對手回應，文案說明此步的裁決後果
  const trialGame = game.clone();
  const trialStatus = trialGame.move(move);
  if (trialStatus.kind !== 'ongoing') {
    teach.responseText =
      trialStatus.kind === 'needs-decision'
        ? '此步會觸發重複局面處理（暫停裁決），不顯示對手回應'
        : trialStatus.kind === 'draw'
          ? '此步會因重複局面判和，不顯示對手回應'
          : trialStatus.kind === 'perpetual-check-loss'
            ? '此步會被裁決長將判負，不顯示對手回應'
            : '此步已分出勝負，不顯示對手回應';
    render();
    return;
  }

  const evaluation = evaluateTrial(game.position, move);
  if (!evaluation || evaluation.triggers.length === 0) {
    render();
    return;
  }
  teach.responsePending = true;
  teach.responseText = '分析對手回應中…';
  render();
  const token = { move, posId: positionId(), moves: game.moves.length };
  // 對手回應搜尋綁定試走步與局面，舊結果不得畫到新試走
  void (async () => {
    const response = await requestWorker(
      'candidates', HINT_DEPTH, HINT_TIME_MS, toFen(evaluation.after), 'teaching',
    );
    // response 為 null 代表被取消（逾時／失敗回 error 物件）：取消端已處理
    // 文案與狀態，這裡直接 return，不補畫靜態箭頭、不覆寫狀態
    if (response === null) return;
    if (seq !== trialSeq || teach.stage !== 'trial' || teach.trialMove !== token.move ||
        positionId() !== token.posId || game.moves.length !== token.moves ||
        !teachingOn()) return;
    teach.responsePending = false;
    const engineMove = response && response.kind === 'candidates'
      ? response.candidates[0]?.move ?? null
      : null;
    const arrow = chooseResponseArrow(evaluation.after, evaluation.triggers, engineMove);
    if (arrow) {
      teach.responseArrow = arrow;
      teach.responseText = '對手可能這樣回';
    } else {
      teach.responseText = '對手有立即回應，請謹慎';
    }
    render();
  })();
}

// ---------- 建議步 ----------

async function requestHint(): Promise<void> {
  if (thinking || animating || gameOver() || !isHumanTurn() || !hintAllowed()) return;
  // 試走中看箭頭：先取消背景回應搜尋，威脅文案保留、不取消試走本身
  if (teach.stage === 'trial' && teach.responsePending) {
    cancelPendingWorker('teaching');
    teach.responsePending = false;
    teach.responseText = '對手有立即回應，請謹慎';
  }
  const seq = ++hintRequestSeq;
  if (teach.stage === 'idle') {
    const snap0 = epochGuard.snapshot(mode, game.sideToMove, game.moves.length);
    thinking = true;
    render();
    const resp = await requestWorker(
      'candidates', HINT_DEPTH, HINT_TIME_MS, game.currentFen(), 'teaching',
    );
    // 搜尋期間關教學／取消提示／走子都會遞增序號，舊結果不得套用
    if (seq !== hintRequestSeq) return;
    if (!epochGuard.isCurrent(snap0, mode, game.sideToMove, game.moves.length)) return;
    thinking = false;
    if (!teachingOn()) { render(); return; }
    const filtered = resp && resp.kind === 'candidates'
      ? game.filterAiCandidates(resp.candidates)
      : [];
    const candidates = selectCandidates(filtered, game.position, currentDangers());
    if (candidates.length === 0) {
      setMessage('提示計算失敗或逾時，請再按一次提示。');
      render();
      return;
    }
    teach.candidates = candidates;
    teach.stage = 'candidates';
    setMessage('');
    render();
    return;
  }
  const snap = epochGuard.snapshot(mode, game.sideToMove, game.moves.length);
  const stillCurrent = () =>
    seq === hintRequestSeq &&
    teachingOn() &&
    epochGuard.isCurrent(snap, mode, game.sideToMove, game.moves.length) &&
    isHumanTurn() &&
    game.status().kind === 'ongoing';
  thinking = true;
  render();
  const response = await requestWorker(
    'hint', HINT_DEPTH, HINT_TIME_MS, game.currentFen(), 'teaching',
  );
  if (!stillCurrent()) return;
  thinking = false;
  if (!response || response.kind !== 'hint') {
    setMessage(
      response && response.kind === 'error'
        ? response.message
        : '建議步計算逾時，請再試一次。',
    );
    render();
    return;
  }
  // 建議步經裁決層過濾：不推薦長將判負步；PV 逐步驗合法，不可靠就省略
  const validated = validateHint(game, response.hint.bestMove, response.hint.pv);
  if (!validated) {
    // 引擎最佳步被裁決過濾或已失效：改用候選步中最佳的合規步（無 PV）
    thinking = true;
    render();
    const fallback = await requestWorker(
      'candidates', HINT_DEPTH - 1, HINT_TIME_MS, game.currentFen(), 'teaching',
    );
    if (!stillCurrent()) return;
    thinking = false;
    let fallbackMove: Move | null = null;
    if (fallback && fallback.kind === 'candidates') {
      const filtered = game.filterAiCandidates(fallback.candidates);
      fallbackMove = filtered[0]?.move ?? null;
    }
    if (!fallbackMove) {
      setMessage('目前沒有合規的建議步（最佳步會被裁決判負），請自行判斷或悔棋。');
      render();
      return;
    }
    hintStore.set({
      move: fallbackMove,
      notation: toChineseNotation(game.position, fallbackMove),
      followUp: [],
    });
    if (teach.stage === 'trial') teach.trialArrow = true;
    else teach.stage = 'arrow';
    setMessage('引擎最佳步會被裁決判負，已改推薦次佳合規步。');
    render();
    return;
  }
  const followUp: string[] = [];
  let pos = game.position;
  pos = applyMove(pos, validated.move);
  for (const move of validated.followUpMoves) {
    followUp.push(toChineseNotation(pos, move));
    pos = applyMove(pos, move);
  }
  hintStore.set({
    move: validated.move,
    notation: toChineseNotation(game.position, validated.move),
    followUp,
  });
  if (teach.stage === 'trial') teach.trialArrow = true;
  else teach.stage = 'arrow';
  setMessage('');
  render();
}

// ---------- 棋盤繪製（SVG） ----------

const NS = 'http://www.w3.org/2000/svg';
const MARGIN = 60;
const STEP = 90;
const WIDTH = MARGIN * 2 + STEP * 8;
const HEIGHT = MARGIN * 2 + STEP * 9;

function xy(file: number, rank: number): [number, number] {
  const displayFile = flipped ? 8 - file : file;
  const displayRank = flipped ? rank : 9 - rank;
  return [MARGIN + displayFile * STEP, MARGIN + displayRank * STEP];
}

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(NS, tag) as SVGElement;
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

function line(
  svg: SVGElement, file1: number, rank1: number, file2: number, rank2: number,
  stroke = '#7a5230', width = 2,
): void {
  const [x1, y1] = xy(file1, rank1);
  const [x2, y2] = xy(file2, rank2);
  svg.appendChild(svgEl('line', { x1, y1, x2, y2, stroke, 'stroke-width': width }));
}

function renderBoard(): void {
  const svg = svgEl('svg', {
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    role: 'img',
    'aria-label': '中國象棋棋盤',
  });
  svg.appendChild(svgEl('rect', {
    x: 0, y: 0, width: WIDTH, height: HEIGHT, fill: '#e8c98a',
  }));

  // 箭頭標記（建議步）
  const defs = svgEl('defs', {});
  const marker = svgEl('marker', {
    id: 'hintArrow', viewBox: '0 0 10 10', refX: 8, refY: 5,
    markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse',
  });
  marker.appendChild(svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: '#1d5c38' }));
  defs.appendChild(marker);
  // 對手回應箭頭標記（紅色，方向明確）
  const responseMarker = svgEl('marker', {
    id: 'responseArrow', viewBox: '0 0 10 10', refX: 8, refY: 5,
    markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse',
  });
  responseMarker.appendChild(svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: '#d42a1e' }));
  defs.appendChild(responseMarker);
  svg.appendChild(defs);

  // 橫線
  for (let rank = 0; rank <= 9; rank++) line(svg, 0, rank, 8, rank);
  // 縱線（內側縱線在河界中斷）
  for (let file = 0; file <= 8; file++) {
    if (file === 0 || file === 8) {
      line(svg, file, 0, file, 9);
    } else {
      line(svg, file, 0, file, 4);
      line(svg, file, 5, file, 9);
    }
  }
  // 九宮斜線
  line(svg, 3, 0, 5, 2); line(svg, 5, 0, 3, 2);
  line(svg, 3, 7, 5, 9); line(svg, 5, 7, 3, 9);
  // 外框
  const [ox1, oy1] = xy(0, 9);
  const [ox2, oy2] = xy(8, 0);
  svg.appendChild(svgEl('rect', {
    x: Math.min(ox1, ox2) - 8, y: Math.min(oy1, oy2) - 8,
    width: Math.abs(ox2 - ox1) + 16, height: Math.abs(oy2 - oy1) + 16,
    fill: 'none', stroke: '#7a5230', 'stroke-width': 3,
  }));

  // 河界文字
  const riverY = (xy(0, 4)[1] + xy(0, 5)[1]) / 2;
  const leftText = flipped ? '漢界' : '楚河';
  const rightText = flipped ? '楚河' : '漢界';
  for (const [text, cx] of [[leftText, WIDTH * 0.28], [rightText, WIDTH * 0.72]] as const) {
    const node = svgEl('text', {
      x: cx, y: riverY, 'text-anchor': 'middle', 'dominant-baseline': 'central',
      'font-size': 44, fill: '#7a5230', 'letter-spacing': 12,
    });
    node.textContent = text;
    svg.appendChild(node);
  }

  const inTrial = teach.stage === 'trial' && teach.trialMove !== null;
  const pos = inTrial ? applyMove(game.position, teach.trialMove!) : game.position;
  const status = game.status();

  // 最後一步標示：起點深紫虛線淡框、終點深紫粗實線外圈（形狀＋顏色雙重區分方向，
  // 避開紅方棋子／將軍紅圈／選取藍圈／建議步綠圈；留到下一手，沒注意看也知道走哪）
  const lastMove = game.moves[game.moves.length - 1];
  if (lastMove) {
    const [fx, fy] = xy(fileOf(moveFrom(lastMove)), rankOf(moveFrom(lastMove)));
    svg.appendChild(svgEl('rect', {
      x: fx - 42, y: fy - 42, width: 84, height: 84, rx: 10,
      fill: 'none', stroke: '#5b2a86', 'stroke-width': 3,
      'stroke-dasharray': '8 6', opacity: 0.8,
    }));
    const [tx, ty] = xy(fileOf(moveTo(lastMove)), rankOf(moveTo(lastMove)));
    svg.appendChild(svgEl('circle', {
      cx: tx, cy: ty, r: 46, fill: 'none', stroke: '#5b2a86', 'stroke-width': 5,
    }));
  }

  // 將軍提示：被將的將帥紅圈。試走預覽依預覽局面判定，
  // 不用原始局面的將軍狀態圈預覽行棋方（會圈錯對象）
  const previewInCheck = inTrial
    ? isInCheck(pos, pos.side)
    : status.kind === 'ongoing' && status.inCheck;
  if (previewInCheck) {
    const king = kingIndex(pos, pos.side);
    if (king >= 0) {
      const [x, y] = xy(fileOf(king), rankOf(king));
      svg.appendChild(svgEl('circle', {
        cx: x, cy: y, r: 46, fill: 'none', stroke: '#d42a1e', 'stroke-width': 5,
      }));
    }
  }

  // 危險提醒：橘色圈＋驚嘆號（形狀＋顏色），閃爍一次後靜止；只標危險不給解法
  const dangers = currentDangers();
  const dangerKey = `${positionId()}|${dangers.map((d) => d.square).join(',')}`;
  const dangerFlash = dangers.length > 0 && dangerKey !== dangerFlashKey;
  if (dangers.length > 0) dangerFlashKey = dangerKey;
  for (const danger of dangers) {
    const [x, y] = xy(fileOf(danger.square), rankOf(danger.square));
    const group = svgEl('g', {
      'pointer-events': 'none', ...(dangerFlash ? { class: 'danger-flash' } : {}),
    });
    group.appendChild(svgEl('circle', {
      cx: x, cy: y, r: 47, fill: 'none', stroke: '#e06c00', 'stroke-width': 4,
      'stroke-dasharray': '4 5',
    }));
    const mark = svgEl('text', {
      x: x + 34, y: y - 34, 'text-anchor': 'middle', 'dominant-baseline': 'central',
      'font-size': 30, 'font-weight': 900, fill: '#e06c00',
    });
    mark.textContent = '!';
    group.appendChild(mark);
    svg.appendChild(group);
  }

  // 候選棋子圈（提示第一步，1～3 隻不硬湊、不標名次）
  if (teach.stage === 'candidates') {
    for (const candidate of teach.candidates) {
      const [x, y] = xy(fileOf(candidate.square), rankOf(candidate.square));
      svg.appendChild(svgEl('circle', {
        cx: x, cy: y, r: 47, fill: 'none', stroke: '#0e7c86', 'stroke-width': 5,
      }));
    }
  }

  // 建議步高亮與箭頭（試走中不畫箭頭，只顯示文字對照）
  const hint = inTrial ? null : hintStore.current;
  if (hint) {
    const [x1, y1] = xy(fileOf(moveFrom(hint.move)), rankOf(moveFrom(hint.move)));
    const [x2, y2] = xy(fileOf(moveTo(hint.move)), rankOf(moveTo(hint.move)));
    for (const [x, y] of [[x1, y1], [x2, y2]]) {
      svg.appendChild(svgEl('circle', {
        cx: x, cy: y, r: 46, fill: 'none', stroke: '#1d5c38', 'stroke-width': 4,
      }));
    }
    svg.appendChild(svgEl('line', {
      x1, y1, x2, y2, stroke: '#1d5c38', 'stroke-width': 6,
      'marker-end': 'url(#hintArrow)', opacity: 0.85,
    }));
  }

  // 選取與合法步提示
  if (selected !== null && !gameOver() && isHumanTurn()) {
    const [sx, sy] = xy(fileOf(selected), rankOf(selected));
    svg.appendChild(svgEl('circle', {
      cx: sx, cy: sy, r: 46, fill: 'none', stroke: '#2050a0', 'stroke-width': 4,
    }));
    for (const move of game.legalMoves()) {
      if (moveFrom(move) !== selected) continue;
      const to = moveTo(move);
      const [x, y] = xy(fileOf(to), rankOf(to));
      const directMove =
        teach.stage !== 'idle' && trialLimiter.exhausted(positionId());
      const dotColor = directMove ? '#d42a1e' : teach.stage !== 'idle' ? '#666666' : '#2050a0';
      if (game.position.board[to]) {
        svg.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 46, fill: 'none', stroke: dotColor, 'stroke-width': 4,
        }));
      } else {
        svg.appendChild(svgEl('circle', {
          cx: x, cy: y, r: directMove ? 16 : 13, fill: dotColor,
          opacity: 0.8, ...(directMove ? { stroke: '#7a1008', 'stroke-width': 3 } : {}),
        }));
      }
    }
  }

  // 棋子
  const drawPiece = (
    x: number, y: number, piece: { color: Color; type: PieceType }, id?: string,
    trial = false,
  ): SVGElement => {
    const color = piece.color === 'red' ? '#b03a2e' : '#222222';
    const group = svgEl('g', {
      'pointer-events': 'none', ...(id ? { id } : {}),
      ...(trial ? { opacity: 0.65 } : {}),
    });
    group.appendChild(svgEl('circle', {
      cx: x, cy: y, r: 40, fill: '#f7e7c3', stroke: color, 'stroke-width': 3,
      ...(trial ? { 'stroke-dasharray': '7 5' } : {}),
    }));
    group.appendChild(svgEl('circle', {
      cx: x, cy: y, r: 33, fill: 'none', stroke: color, 'stroke-width': 1.5,
    }));
    const text = svgEl('text', {
      x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central',
      'font-size': 42, 'font-weight': 700, fill: color,
    });
    text.textContent = PIECE_CHARS[piece.color][piece.type];
    group.appendChild(text);
    svg.appendChild(group);
    return group;
  };
  const animDest = animating ? moveTo(animating.move) : -1;
  for (let index = 0; index < 90; index++) {
    const piece = pos.board[index];
    if (!piece || index === animDest) continue; // 動畫中終點棋子暫隱藏，由動畫圖層代畫
    const [x, y] = xy(fileOf(index), rankOf(index));
    drawPiece(x, y, piece, undefined, inTrial && index === moveTo(teach.trialMove!));
  }
  // 動畫圖層：被吃子留到動畫抵達才消失，移動棋子從起點滑向終點
  if (animating) {
    const [tx, ty] = xy(fileOf(animDest), rankOf(animDest));
    if (animating.captured) drawPiece(tx, ty, animating.captured);
    const [fx, fy] = xy(fileOf(moveFrom(animating.move)), rankOf(moveFrom(animating.move)));
    drawPiece(fx, fy, animating.piece, 'animPiece');
  }

  // 對手回應箭頭（試走觸發時，紅色）：畫在棋子之上，
  // 箭頭尖端與終點外圈不被棋子遮住，方向明確
  if (inTrial && teach.responseArrow) {
    const [x1, y1] = xy(fileOf(moveFrom(teach.responseArrow)), rankOf(moveFrom(teach.responseArrow)));
    const [x2, y2] = xy(fileOf(moveTo(teach.responseArrow)), rankOf(moveTo(teach.responseArrow)));
    svg.appendChild(svgEl('line', {
      x1, y1, x2, y2, stroke: '#d42a1e', 'stroke-width': 6, opacity: 0.85,
      'marker-end': 'url(#responseArrow)', 'pointer-events': 'none',
    }));
    svg.appendChild(svgEl('circle', {
      cx: x2, cy: y2, r: 46, fill: 'none', stroke: '#d42a1e', 'stroke-width': 5,
      'pointer-events': 'none',
    }));
  }

  // 點擊層（觸控目標夠大）
  for (let rank = 0; rank <= 9; rank++) {
    for (let file = 0; file <= 8; file++) {
      const index = indexOf(file, rank);
      const [x, y] = xy(file, rank);
      const hit = svgEl('circle', {
        cx: x, cy: y, r: 45, fill: 'transparent', cursor: 'pointer',
      });
      hit.addEventListener('click', () => onSquareClick(index));
      svg.appendChild(hit);
    }
  }

  boardDiv.replaceChildren(svg);

  // 啟動滑動動畫（只移動動畫圖層，不逐幀重繪整盤）；結束後還原終點棋子
  if (animating) {
    const current = animating;
    const node = boardDiv.querySelector('#animPiece') as SVGElement | null;
    const [fx, fy] = xy(fileOf(moveFrom(current.move)), rankOf(moveFrom(current.move)));
    const [tx, ty] = xy(fileOf(moveTo(current.move)), rankOf(moveTo(current.move)));
    const finish = () => {
      if (animating?.id !== current.id) return; // 已被悔棋／新局／翻轉取消
      animating = null;
      activeAnimation = null;
      render();
    };
    if (node && typeof node.animate === 'function') {
      activeAnimation = node.animate(
        [
          { transform: 'translate(0px, 0px)' },
          { transform: `translate(${tx - fx}px, ${ty - fy}px)` },
        ],
        { duration: 380, easing: 'ease-out', fill: 'forwards' },
      );
      activeAnimation.onfinish = finish;
      activeAnimation.oncancel = () => { /* 取消時由操作端重繪 */ };
    } else {
      setTimeout(finish, 380);
    }
  }
}

// ---------- 狀態與記譜 ----------

function colorName(color: Color): string {
  return color === 'red' ? '紅方' : '黑方';
}

/** 雙人滿版回合橫幅：近側（直向下／橫向右）是棋盤下方玩家、文字正向；
 * 遠側（直向上／橫向左）是上方玩家、CSS 旋轉 180 度給對面看。
 * 上下方顏色跟隨翻轉（未翻轉紅下黑上，翻轉後黑下紅上）。
 * 輪到的一方醒目（is-active）、等待方淡化；被將軍該方 is-check 紅底白字；
 * 終局勝方 is-active 顯示「X方勝」、敗方淡化；和棋／暫停裁決兩側同短句、
 * 底色中性。試走預覽中維持目前回合顯示，不另外標示試走。
 * 頁面底色由 body[data-turn] 控制（只在滿版 CSS 生效），完整狀態在面板內。 */
function renderTurnBanners(status: ReturnType<Game['status']>): void {
  const nearColor: Color = flipped ? 'black' : 'red';
  const farColor: Color = flipped ? 'red' : 'black';
  let activeColor: Color | null = null;
  let checkColor: Color | null = null;
  let neutralText: string | null = null;
  if (
    status.kind === 'checkmate' ||
    status.kind === 'stalemate' ||
    status.kind === 'perpetual-check-loss' ||
    status.kind === 'resigned'
  ) {
    activeColor = status.winner;
  } else if (status.kind === 'draw') {
    neutralText = '和棋';
  } else if (status.kind === 'needs-decision') {
    neutralText = '暫停裁決';
  } else {
    activeColor = game.sideToMove;
    if (status.inCheck) checkColor = game.sideToMove;
  }
  const finished =
    status.kind === 'checkmate' ||
    status.kind === 'stalemate' ||
    status.kind === 'perpetual-check-loss' ||
    status.kind === 'resigned';
  const paint = (bannerEl: HTMLDivElement, color: Color): void => {
    const isActive = color === activeColor;
    const isCheck = color === checkColor;
    bannerEl.className =
      `turn-banner ${bannerEl === turnBannerNearEl ? 'turn-banner-near' : 'turn-banner-far'}` +
      ` color-${color}` +
      (neutralText !== null
        ? ' is-neutral'
        : isActive
          ? ' is-active'
          : ' is-waiting') +
      (isCheck ? ' is-check' : '');
    const textEl = bannerEl.querySelector('.turn-banner-text') as HTMLSpanElement;
    textEl.textContent =
      neutralText ??
      (isCheck
        ? `${colorName(color)}被將軍`
        : finished
          ? isActive
            ? `${colorName(color)}勝`
            : colorName(color)
          : `輪到${colorName(color)}`);
  };
  paint(turnBannerNearEl, nearColor);
  paint(turnBannerFarEl, farColor);
  document.body.dataset.turn = activeColor ?? 'neutral';
  document.body.dataset.check = checkColor !== null ? 'true' : 'false';
}

function renderStatus(): void {
  const status = game.status();
  let text: string;
  if (status.kind === 'checkmate') {
    text = `將死，${colorName(status.winner)}勝`;
  } else if (status.kind === 'stalemate') {
    text = `困斃，${colorName(status.winner)}勝`;
  } else if (status.kind === 'perpetual-check-loss') {
    text = `${colorName(status.loser)}長將判負，${colorName(status.winner)}勝`;
  } else if (status.kind === 'resigned') {
    text = `${colorName(status.loser)}認輸，${colorName(status.winner)}勝`;
  } else if (status.kind === 'draw') {
    text = status.reason === 'agreed' ? '雙方協議和棋' : '重複局面，判和';
  } else if (status.kind === 'needs-decision') {
    text = mode === 'ai'
      ? `暫停裁決：${status.detail}。系統建議和棋，可按「同意和棋」接受，或悔棋續弈`
      : `暫停裁決：${status.detail}`;
  } else if (thinking) {
    text = mode === 'ai' && !isHumanTurn() ? '電腦思考中…' : '計算建議步中…';
  } else {
    text = `${colorName(game.sideToMove)}行棋`;
    if (status.inCheck) text += '（將軍）';
    if (mode === 'ai') text += isHumanTurn() ? '，輪到你' : '，輪到電腦';
  }
  // 自然限著達門檻僅提示協議和棋，不暫停對弈（R2-03）
  const noCaptureHint =
    status.kind === 'ongoing' && status.noCaptureLimitReached;
  if (status.kind === 'ongoing') {
    text += `｜未吃子 ${game.position.halfmove}/${NO_CAPTURE_LIMIT_HALFMOVES} 半步` +
      (noCaptureHint
        ? '（已達門檻，僅提示可協議和棋、不裁決，可繼續走棋；門檻待查證）'
        : '（達門檻僅提示協議和棋，不自動判和）');
  }
  statusEl.textContent = text;
  // 雙人滿版回合橫幅（近側正向、遠側旋轉 180 度）；非滿版時 CSS 隱藏，
  // 完整狀態在面板內的狀態列
  renderTurnBanners(status);
  drawBtn.hidden = !(status.kind === 'needs-decision' || aiNoMove || noCaptureHint);
  undoBtn.disabled = game.moves.length === 0;
  // 認輸停用條件比照西洋棋：已終局、尚無著法、試走中、動畫中停用；
  // 電腦思考中可認輸（handler 先 invalidateConditions 停止思考）。
  // needs-decision 暫停裁決未終局，仍可認輸結束
  resignBtn.disabled =
    gameFinished() || game.moves.length === 0 ||
    teach.stage === 'trial' || animating !== null;
  hintBtn.disabled =
    thinking || animating !== null || gameOver() || !isHumanTurn() || !hintAllowed() ||
    teach.stage === 'arrow' || (teach.stage === 'trial' && teach.trialArrow);
  hintBtn.textContent = teach.stage === 'idle' ? '提示' : '看箭頭';
  confirmTrialBtn.disabled = teach.stage !== 'trial' || thinking || animating !== null;
  retryTrialBtn.disabled = teach.stage !== 'trial' || thinking || animating !== null;
  cancelHintBtn.disabled = teach.stage === 'idle' || thinking || animating !== null;
  teachingLabel.textContent = `教學：${teachingOn() ? '開' : '關'}`;
  teachingStageEl.textContent = teachingStageText(
    teach.stage, trialLimiter.usedCount(positionId()), teach.responseText,
    undefined, teach.responsePending,
  );
  // 雙人教學鎖定：對局進行中鎖定（公平）；終局後解鎖，勾選顯示的是
  // 下一局偏好 teachingTwo，本局鎖定值 gameTeachingTwo 不被改掉
  const teachingLocked =
    mode === 'two' && twoPlayerGameStarted && !gameFinished();
  teachingCheckbox.checked = teachingLocked
    ? gameTeachingTwo
    : mode === 'two' ? teachingTwo : teachingAi;
  teachingCheckbox.disabled = teachingLocked;

  const hint = teach.stage === 'arrow' || teach.trialArrow ? hintStore.current : null;
  hintTextEl.textContent = hint
    ? `建議步：${hint.notation}` +
      (hint.followUp.length > 0 ? `，後續變化：${hint.followUp.join('、')}` : '')
    : '';

  const notations = game.notationList();
  notationListEl.replaceChildren();
  for (let i = 0; i < notations.length; i += 2) {
    const li = document.createElement('li');
    const pair = document.createElement('span');
    pair.className = 'pair';
    const red = document.createElement('span');
    red.textContent = notations[i];
    pair.appendChild(red);
    if (notations[i + 1]) {
      const black = document.createElement('span');
      black.textContent = notations[i + 1];
      pair.appendChild(black);
    }
    li.appendChild(pair);
    notationListEl.appendChild(li);
  }
  // 記譜記錄認輸結果（西洋棋記譜未記結果，此處照規格記錄，差異已回報）
  if (status.kind === 'resigned') {
    const li = document.createElement('li');
    li.className = 'result';
    li.textContent =
      `${colorName(status.loser)}認輸，${colorName(status.winner)}勝`;
    notationListEl.appendChild(li);
  }
  notationListEl.scrollTop = notationListEl.scrollHeight;
}

function render(): void {
  renderBoard();
  renderStatus();
}

// ---------- 控制項 ----------

function resetGame(newGame: Game): void {
  invalidateConditions();
  game = newGame;
  // 新局解除雙人教學鎖定；匯入已有著法的棋局視為已開始、維持鎖定。
  // 同模式連續開局不回模式預設：teachingAi／teachingTwo 手動設定保留，
  // 雙人終局後設定的下一局偏好在此套用為本局教學，不被預設洗掉
  twoPlayerGameStarted = newGame.moves.length > 0;
  gameTeachingTwo = teachingTwo;
  trialLimiter.clear();
  setMessage('');
  save();
  render();
  void maybeAiMove();
}

el<HTMLButtonElement>('newBtn').addEventListener('click', () => {
  if (!confirmOverwrite('目前棋局尚未結束，開新局會覆蓋它。確定嗎？')) return;
  resetGame(new Game());
});

undoBtn.addEventListener('click', () => {
  if (game.moves.length === 0 && !game.agreedDraw) return;
  invalidateConditions();
  game.undo();
  if (mode === 'ai') {
    while (game.moves.length > 0 && game.sideToMove !== humanColor) game.undo();
  }
  // 悔棋回到此局面：清除該局面的試走額度，可重新試走
  trialLimiter.clearPosition(positionId());
  setMessage('');
  save();
  render();
  // 玩家執黑悔棋回初始局面時輪到電腦，重新啟動 AI 避免卡局
  void maybeAiMove();
});

el<HTMLButtonElement>('flipBtn').addEventListener('click', () => {
  cancelAnimation();
  flipped = !flipped;
  save();
  render();
});

hintBtn.addEventListener('click', () => void requestHint());

confirmTrialBtn.addEventListener('click', () => {
  if (teach.stage !== 'trial' || !teach.trialMove) return;
  const move = teach.trialMove;
  applyAndRender(move);
  void maybeAiMove();
});

retryTrialBtn.addEventListener('click', () => {
  if (teach.stage !== 'trial' || !teach.trialMove) return;
  cancelPendingWorker('teaching'); // 取消背景回應搜尋
  selected = moveFrom(teach.trialMove); // 保留選棋，下一下直接換目的地
  teach.stage = teach.returnStage === 'idle' ? 'candidates' : teach.returnStage;
  teach.trialMove = null;
  teach.responseArrow = null;
  teach.responseText = '';
  teach.responsePending = false;
  teach.trialArrow = false;
  render();
});

cancelHintBtn.addEventListener('click', () => {
  cancelPendingWorker('teaching'); // 取消背景回應搜尋
  hintRequestSeq += 1;
  clearTeach();
  render();
});

drawBtn.addEventListener('click', () => {
  invalidateConditions();
  game.agreeDraw();
  save();
  render();
});

// 認輸（比照西洋棋）：人機玩家認輸、雙人目前回合方認輸；
// 有確認對話框（人機「確定要認輸嗎？」、雙人指明認輸方），
// 電腦思考中也可認輸，先停止思考與教學搜尋再終局。
// 悔棋可回到認輸前繼續下（core undo 清除認輸）
resignBtn.addEventListener('click', () => {
  if (gameFinished() || game.moves.length === 0) return;
  const color: Color = mode === 'ai' ? humanColor : game.sideToMove;
  const question = mode === 'ai'
    ? '確定要認輸嗎？'
    : `確定要讓${colorName(color)}認輸嗎？`;
  if (!window.confirm(question)) return;
  invalidateConditions();
  game.resign(color);
  save();
  render();
});

modeSelect.addEventListener('change', () => {
  // 覆蓋保護：取消則選單回復原模式，原棋局與設定完全不動
  if (!confirmOverwrite('目前棋局尚未結束，切換模式會重新開局並覆蓋它。確定嗎？')) {
    modeSelect.value = mode;
    return;
  }
  const hadMoves = game.moves.length > 0;
  invalidateConditions();
  mode = modeSelect.value === 'two' ? 'two' : 'ai';
  // 切換模式教學回到該模式預設（人機全開、雙人全關），覆蓋手動設定；
  // 確認取消已在上方 return，不會走到這裡，原教學設定不變
  resetTeachingToModeDefault();
  // 切換模式一律清除試走額度，不帶入舊紀錄
  trialLimiter.clear();
  // 對局中切換模式須重新開局，避免繞過雙人教學鎖定
  if (hadMoves) {
    game = new Game();
    twoPlayerGameStarted = false;
    gameTeachingTwo = teachingTwo;
  } else {
    // 無著法切模式（例如雙人悔棋回 0 步後切走再切回）：重設雙人鎖定，
    // 教學開關不應 disabled 到按新局；save() 會存續
    twoPlayerGameStarted = false;
  }
  // 切回人機恢復原版面；切到雙人（觸控裝置）進入滿版
  updateTwoFullscreen();
  save();
  render();
  if (hadMoves) setMessage('切換模式已重新開局。');
  void maybeAiMove();
});

teachingCheckbox.addEventListener('change', () => {
  if (mode === 'two') {
    // 雙人對局進行中鎖定，悔棋回零步不解鎖；終局後解鎖先設定下一局
    if (twoPlayerGameStarted && !gameFinished()) { render(); return; }
    teachingTwo = teachingCheckbox.checked;
    // 終局後只存下一局偏好，不改本局鎖定值（悔棋續弈仍照本局教學）；
    // 尚未開局時本局即將開始，兩者一起設定
    if (!twoPlayerGameStarted) gameTeachingTwo = teachingTwo;
  } else {
    teachingAi = teachingCheckbox.checked;
  }
  // 關教學（或改設定）取消教學搜尋，舊結果不得再出現候選圈；
  // 只取消 teaching 用途，不誤取消正常 AI 走子搜尋
  hintRequestSeq += 1;
  if (cancelPendingWorker('teaching')) thinking = false;
  clearTeach();
  save();
  render();
});

colorSelect.addEventListener('change', () => {
  invalidateConditions();
  humanColor = colorSelect.value === 'black' ? 'black' : 'red';
  flipped = humanColor === 'black';
  save();
  render();
  void maybeAiMove();
});

difficultySelect.addEventListener('change', () => {
  // 單一設定直接生效並記住，下次開啟沿用前一次等級
  difficultyLevel = difficultyByLevel(Number(difficultySelect.value)).level;
  save();
  render();
});

el<HTMLButtonElement>('exportFenBtn').addEventListener('click', () => {
  ioText.value = game.currentFen();
  ioText.select();
  setMessage('已匯出目前局面 FEN。');
});

el<HTMLButtonElement>('importFenBtn').addEventListener('click', () => {
  try {
    if (ioText.value.length > 1000) {
      throw new Error('FEN 輸入過長，請確認貼上的內容');
    }
    resetGame(new Game(ioText.value.trim()));
    setMessage('已匯入 FEN 局面。');
  } catch (err) {
    setMessage(err instanceof Error ? err.message : 'FEN 匯入失敗');
  }
});

el<HTMLButtonElement>('exportJsonBtn').addEventListener('click', () => {
  ioText.value = game.serialize();
  ioText.select();
  setMessage('已匯出棋局 JSON（含完整歷史）。');
});

el<HTMLButtonElement>('importJsonBtn').addEventListener('click', () => {
  try {
    resetGame(parseGameJson(ioText.value));
    setMessage('已匯入棋局 JSON。');
  } catch (err) {
    setMessage(err instanceof Error ? err.message : '棋局 JSON 匯入失敗');
  }
});

// ---------- 啟動 ----------

load();
// 存檔是雙人模式時，觸控裝置重新整理後直接進入滿版
updateTwoFullscreen();
modeSelect.value = mode;
colorSelect.value = humanColor;
difficultySelect.value = String(difficultyLevel);
render();
void maybeAiMove();

// ---------- PWA：Service Worker 註冊與安裝按鈕 ----------

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => {
      // 註冊失敗不影響對弈（例如本機 file:// 開啟）
    });
  });
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredInstall: BeforeInstallPromptEvent | null = null;
const installBtn = el<HTMLButtonElement>('installBtn');
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstall = event as BeforeInstallPromptEvent;
  installBtn.hidden = false;
});
installBtn.addEventListener('click', () => {
  if (!deferredInstall) return;
  const promptEvent = deferredInstall;
  deferredInstall = null;
  installBtn.hidden = true;
  void promptEvent.prompt();
});
window.addEventListener('appinstalled', () => {
  deferredInstall = null;
  installBtn.hidden = true;
});
