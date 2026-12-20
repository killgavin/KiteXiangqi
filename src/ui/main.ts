// KiteXiangqi 棋盤介面（原生 TypeScript + SVG，零第三方套件）
// 裁決一律走 core/game.ts；引擎搜尋在 Web Worker，AI 步經裁決層過濾後才走。

import {
  Color, Move, PieceType, applyMove, fileOf, indexOf, kingIndex,
  makeMoveString, moveFrom, moveTo, rankOf,
} from '../core/board.js';
import {
  Game, NO_CAPTURE_LIMIT_HALFMOVES, deserializeGame, parseGameJson,
  validateHint,
} from '../core/game.js';
import { toChineseNotation } from '../core/notation.js';
import {
  difficultyByLevel, migrateDifficultyLevel, pickCandidate,
} from '../core/difficulty.js';
import { bookMoves } from '../core/opening-book.js';
import {
  EpochGuard, HintStore, RequestTracker, WorkerRequest, WorkerResponse,
} from './worker-protocol.js';

const SAVE_KEY = 'kite-xiangqi-save-v1';
const HINT_DEPTH = 6;
const HINT_TIME_MS = 1500;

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
const hintBtn = el<HTMLButtonElement>('hintBtn');
const undoBtn = el<HTMLButtonElement>('undoBtn');

let game = new Game();
let mode: Mode = 'ai';
let humanColor: Color = 'red';
let difficultyLevel = 1; // 預設新手（試玩回饋：新手過不了舊休閒）；已存選擇在 load() 還原（含舊四級遷移）
let flipped = false;
let selected: number | null = null;
let thinking = false;
/** AI 無步可走（所有候選都被裁決過濾）時提示協議和棋／悔棋，不卡死 */
let aiNoMove = false;

const epochGuard = new EpochGuard();
const hintStore = new HintStore();
const tracker = new RequestTracker();
let worker: Worker | null = null;
let pendingResolve: ((response: WorkerResponse | null) => void) | null = null;

function setMessage(text: string): void {
  messageEl.textContent = text;
}

function isHumanTurn(): boolean {
  return mode === 'two' || game.sideToMove === humanColor;
}

function gameOver(): boolean {
  return game.status().kind !== 'ongoing';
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
    // 舊四級存檔（version 1）難度語意位移一級，遷移後存回 version 2
    difficultyLevel = migrateDifficultyLevel(saved.difficultyLevel, saved.version);
    flipped = saved.flipped === true;
    const result = deserializeGame(JSON.stringify(saved.game ?? {}));
    game = result.game;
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
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve?.(event.data);
    };
    const onWorkerFailure = () => {
      if (worker !== self) return; // 舊實例的錯誤不影響新實例與進行中請求
      // Worker 初始化失敗或例外：解除思考狀態、丟棄並可重建
      worker.terminate();
      worker = null;
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve?.({
        requestId: tracker.pendingId,
        kind: 'error',
        message: '引擎 Worker 發生錯誤，已重置，請再試一次。',
      });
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
  epochGuard.invalidate();
  tracker.invalidate();
  thinking = false;
  aiNoMove = false;
  hintStore.clear();
  selected = null;
  if (worker) {
    worker.terminate();
    worker = null;
  }
  const resolve = pendingResolve;
  pendingResolve = null;
  resolve?.(null);
}

function requestWorker(
  kind: WorkerRequest['kind'],
  depth: number,
  timeMs: number,
): Promise<WorkerResponse | null> {
  const requestId = tracker.next();
  const request: WorkerRequest = {
    requestId, kind, fen: game.currentFen(), depth, timeMs,
  };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (response: WorkerResponse | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(response);
    };
    pendingResolve = finish;
    // 逾時保護：超過搜尋上限仍未回應就 terminate 重建並回報錯誤
    const timer = setTimeout(() => {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      tracker.invalidate();
      pendingResolve = null;
      finish({
        requestId,
        kind: 'error',
        message: '引擎回應逾時，Worker 已重置。',
      });
    }, timeMs + 4000);
    const active = ensureWorker();
    if (!active) {
      finish({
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

function applyAndRender(move: Move): void {
  game.move(move);
  aiNoMove = false;
  hintStore.clear();
  selected = null;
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
    applyAndRender(book[Math.floor(Math.random() * book.length)].move);
    return;
  }

  const response = await requestWorker('candidates', difficulty.depth, difficulty.timeMs);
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
  if (stillCurrent()) applyAndRender(move);
  else render();
}

function onSquareClick(index: number): void {
  if (thinking || gameOver() || !isHumanTurn()) return;
  const piece = game.position.board[index];
  if (selected !== null) {
    const move = makeMoveString(selected, index);
    if (game.legalMoves().includes(move)) {
      applyAndRender(move);
      void maybeAiMove();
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

// ---------- 建議步 ----------

async function requestHint(): Promise<void> {
  if (thinking || gameOver() || !isHumanTurn()) return;
  const snap = epochGuard.snapshot(mode, game.sideToMove, game.moves.length);
  const stillCurrent = () =>
    epochGuard.isCurrent(snap, mode, game.sideToMove, game.moves.length) &&
    isHumanTurn() &&
    game.status().kind === 'ongoing';
  thinking = true;
  render();
  const response = await requestWorker('hint', HINT_DEPTH, HINT_TIME_MS);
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
    const fallback = await requestWorker('candidates', HINT_DEPTH - 1, HINT_TIME_MS);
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

  const pos = game.position;
  const status = game.status();

  // 最後一步高亮
  const lastMove = game.moves[game.moves.length - 1];
  if (lastMove) {
    for (const index of [moveFrom(lastMove), moveTo(lastMove)]) {
      const [x, y] = xy(fileOf(index), rankOf(index));
      svg.appendChild(svgEl('rect', {
        x: x - 42, y: y - 42, width: 84, height: 84, rx: 10,
        fill: 'none', stroke: '#b03a2e', 'stroke-width': 3, opacity: 0.75,
      }));
    }
  }

  // 將軍提示：被將的將帥紅圈
  if (status.kind === 'ongoing' && status.inCheck) {
    const king = kingIndex(pos, pos.side);
    if (king >= 0) {
      const [x, y] = xy(fileOf(king), rankOf(king));
      svg.appendChild(svgEl('circle', {
        cx: x, cy: y, r: 46, fill: 'none', stroke: '#d42a1e', 'stroke-width': 5,
      }));
    }
  }

  // 建議步高亮與箭頭
  const hint = hintStore.current;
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
      if (pos.board[to]) {
        svg.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 46, fill: 'none', stroke: '#2050a0', 'stroke-width': 4,
        }));
      } else {
        svg.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 13, fill: '#2050a0', opacity: 0.65,
        }));
      }
    }
  }

  // 棋子
  for (let index = 0; index < 90; index++) {
    const piece = pos.board[index];
    if (!piece) continue;
    const [x, y] = xy(fileOf(index), rankOf(index));
    const color = piece.color === 'red' ? '#b03a2e' : '#222222';
    const group = svgEl('g', { 'pointer-events': 'none' });
    group.appendChild(svgEl('circle', {
      cx: x, cy: y, r: 40, fill: '#f7e7c3', stroke: color, 'stroke-width': 3,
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
}

// ---------- 狀態與記譜 ----------

function colorName(color: Color): string {
  return color === 'red' ? '紅方' : '黑方';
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
  drawBtn.hidden = !(status.kind === 'needs-decision' || aiNoMove || noCaptureHint);
  undoBtn.disabled = game.moves.length === 0;
  hintBtn.disabled = thinking || gameOver() || !isHumanTurn();

  const hint = hintStore.current;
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
  setMessage('');
  save();
  render();
  void maybeAiMove();
}

el<HTMLButtonElement>('newBtn').addEventListener('click', () => {
  resetGame(new Game());
});

undoBtn.addEventListener('click', () => {
  if (game.moves.length === 0 && !game.agreedDraw) return;
  invalidateConditions();
  game.undo();
  if (mode === 'ai') {
    while (game.moves.length > 0 && game.sideToMove !== humanColor) game.undo();
  }
  setMessage('');
  save();
  render();
  // 玩家執黑悔棋回初始局面時輪到電腦，重新啟動 AI 避免卡局
  void maybeAiMove();
});

el<HTMLButtonElement>('flipBtn').addEventListener('click', () => {
  flipped = !flipped;
  save();
  render();
});

hintBtn.addEventListener('click', () => void requestHint());

drawBtn.addEventListener('click', () => {
  invalidateConditions();
  game.agreeDraw();
  save();
  render();
});

modeSelect.addEventListener('change', () => {
  invalidateConditions();
  mode = modeSelect.value === 'two' ? 'two' : 'ai';
  save();
  render();
  void maybeAiMove();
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
  invalidateConditions();
  difficultyLevel = difficultyByLevel(Number(difficultySelect.value)).level;
  save();
  render();
  void maybeAiMove();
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
modeSelect.value = mode;
colorSelect.value = humanColor;
difficultySelect.value = String(difficultyLevel);
render();
void maybeAiMove();
