# KiteXiangqi

個人用中國象棋網頁程式：雙人同裝置對弈、人機對弈（四級難度）、自建小型開局庫、建議步提示。純靜態網站，預計部署於 Cloudflare Pages，AI 搜尋在瀏覽器 Web Worker 執行，無後端、無帳號、無資料庫。

目前進度：第二批可試玩版完成（棋盤介面、雙人／人機、四級難度、開局庫、建議步、存局續局、FEN 與棋局 JSON 匯入匯出）。尚未部署，部署待 Gavin 醒來後決定。

## 玩法

- 點選己方棋子顯示合法步提示，再點目標格走子；最後一步與將軍有高亮提示。
- 模式：人機對弈（可選執紅／執黑與四級難度）或雙人同裝置輪流。
- 新局、悔棋（人機模式一次悔兩步回到你的回合）、翻轉棋盤。
- 「建議步」請電腦給目前行棋方的最佳 1 步，高亮起訖格與箭頭，附中文記譜與後續變化；走子／悔棋／新局後自動清除。
- 中文記譜列表即時更新；棋局自動存入 localStorage，重新整理可續局（資料損壞時降級為新局並提示）。
- 匯入／匯出：文字框可複製貼上 FEN（目前局面）或棋局 JSON（含完整歷史）。

## 難度

四級難度只從「容許評分落差內」的候選步選，不亂下。參數為初始值，待試玩手感調整（`src/core/difficulty.ts`）：

| 等級 | 搜尋深度 | 時間上限 | 候選數 | 容許落差（厘兵） | 非最佳機率 |
| --- | --- | --- | --- | --- | --- |
| 1 入門 | 2 | 500ms | 8 | 300 | 0.70 |
| 2 休閒 | 3 | 1000ms | 5 | 150 | 0.45 |
| 3 進階 | 4 | 2000ms | 4 | 80 | 0.25 |
| 4 高手 | 5 | 3000ms | 3 | 30 | 0.10 |

## 開局庫

自建整理的小型開局庫（`src/core/opening-book.ts`），不抓外部棋譜資料庫：中炮、屏風馬、順炮、列炮、仙人指路、飛相共 6 種開局，每種 2–3 條變化。以正規化 FEN（棋盤＋行棋方）查表，AI 在庫內優先走庫步（仍經裁決層過濾），脫離後交引擎搜尋。每條變化有自動測試驗證步步合法。

## 開發

需要 Node.js。唯一開發相依套件是 TypeScript（Microsoft），網站執行階段零第三方套件、無外部字體與圖檔。

```sh
npm install   # 安裝 TypeScript
npm run build # 編譯並組裝靜態網站到 dist/（含產物檢查）
npm test      # build 後以 node:test 跑全部測試
```

本機預覽（任一靜態伺服器指向 `dist/` 即可，不需新增套件）：

```sh
python3 -m http.server 8765 --directory dist
# 開 http://127.0.0.1:8765/
```

## 架構

- `src/core/board.ts`：自有棋盤模型、走法生成、將軍判定、FEN 匯入匯出（自寫）、perft。
- `src/core/game.ts`：自有裁決層。棋局歷史、勝負／困斃／重複／長將裁決、AI 根步過濾、棋局 JSON 序列化與損壞降級。裁決與搜尋分離，引擎不宣告勝負。
- `src/core/notation.ts`：ICCS 座標轉中文記譜（含前／後、同縱線多兵編號）。
- `src/core/difficulty.ts`：四級難度參數表與候選步抽樣（純函式）。
- `src/core/opening-book.ts`：自建開局庫與查表。
- `src/engine/engine.ts`：搜尋引擎封裝（最佳步、分數、主要推演、根節點候選分數）。
- `src/engine/vendor/wukong.js`：vendor 的 Wukong Xiangqi 搜尋核心（MIT），patch 清單見 `THIRD_PARTY_NOTICES.md`。
- `src/ui/main.ts`：棋盤介面（原生 DOM／SVG，響應式、觸控目標加大）。
- `src/ui/engine-worker.ts`／`worker-protocol.ts`：引擎 Web Worker 與訊息協定（requestId、過期結果忽略、逾時 terminate 重建）。
- `index.html`／`src/ui/styles.css`：靜態頁面（含 noindex），build 時複製到 `dist/`。

## 規則簡化明示（休閒規則）

本程式採休閒規則，與正式競賽規則有以下簡化，介面有明示：

- 困斃判負（與正式規則相同）。
- 單方在重複循環中步步將軍（長將）判負；一般重複判和。
- 雙方都長將、或疑似長捉（窄啟發式偵測）：不自動裁決，暫停提示悔棋或協議和棋。正式長捉／交替將捉裁決不在第一版範圍。
- 連續未吃子達 120 半步判和，介面顯示計數。門檻待查證：此數值沿用上游引擎搜尋內部的自然限著計數，正式競賽標準尚未定案，程式常數為 `NO_CAPTURE_LIMIT_HALFMOVES`。

## 部署（待 Gavin 醒來決定）

`dist/` 為純靜態產物，可直接放 Cloudflare Pages（build command `npm run build`、output directory `dist`），頁面已含 noindex。是否部署、網址與存取保護方式待 Gavin 決定，本批未部署。

## 第三方授權

見 `THIRD_PARTY_NOTICES.md`。自寫程式碼與 vendor 引擎的授權邊界分開標示；未採用授權未查核的棋譜、題庫、圖片與字體。
