# 第三方授權聲明

本專案自寫程式碼與第三方程式碼的邊界如下。

## Wukong Xiangqi（搜尋引擎核心）

- 位置：`src/engine/vendor/wukong.js`（授權全文見同目錄 `LICENSE`）
- 來源：https://github.com/maksimKorzh/wukong-xiangqi 的 `src/engine/wukong.js`
- 作者：Maksym Korzh（Code Monkey King）
- 鎖定版本：commit `9ef8db735e78ec640a64d50240698087b44c5294`（2021-03-27）
- 授權：MIT License，Copyright (c) 2021 Maksym Korzh
- 評估參數出處（上游程式註解明載）：取自 Mark Dirish 的 JavaScript 象棋引擎，其原始來源為 Yen et al. 2004《Computer Chinese Chess》ICGA Journal 的子力權重與 Li, Cuanqi 2008 UCLA 論文的 PST 權重。Mark Dirish 本人背景無法確認，屬學術文獻數值權重；若日後要求零疑慮，可自行重調權重取代。

### 本專案對 vendor 檔案的 patch

走法生成與評估邏輯未更動；搜尋邏輯僅停用一處上游自動和棋捷徑（第 4 項），其餘為介面層修改（檔案內以 `KiteXiangqi patch` 註解標示）：

1. `searchPosition()` 回傳 `{ bestMove, score, pv, depth, nodes }`，原版只回傳最佳步整數、分數與主要推演只印在 console；console 輸出已移除。
2. 新增 `searchCandidates(depth)`：根節點候選步與分數，供難度抽樣。逐層加深搜尋，逾時丟棄未完成層、回傳上一個完整深度的候選集合（連深度 1 都逾時則回傳靜態評估的完整集合），避免部分候選造成選招偏差；`searchPosition()` 的最佳步、評分、PV 與深度一律來自同一個最後完整迭代，逾時未完成迭代整層丟棄、不與完整迭代混用，無完整迭代時退回第一個合法步。
3. 新增 ES module export；補上隱含全域變數宣告（`hashKey`）、移除上游 GUI 專用分支，使檔案能在 ES module 嚴格模式（瀏覽器 Worker／Node ESM）執行。
4. 停用上游搜尋內部的自然限著自動和棋捷徑（`sixty >= 120` 直接回傳和棋分數）：本專案的未吃子門檻僅為協議和棋提示、不裁決，搜尋不得把達門檻局面當和棋評估。重複局面懲罰維持原樣。

未採用上游的 GUI、棋譜／題庫資料、圖片與字體（授權未查核，不隨站散布）。

## TypeScript（開發工具）

- 用途：編譯本專案 TypeScript 原始碼，不進網站執行階段。
- 來源：Microsoft，Apache License 2.0，經 npm 安裝為 devDependency。
