# 用 Storytelling 檢查影片涵蓋範圍

在已儲存的剪輯中，哪些故事段落有明確的來源畫面？OpenFilm 可以把對應結果匯出為 Storytelling N-10 文件（`NarrativeVideoCoverageV1`）。這項檢查可自行選用，全程唯讀。即使沒有安裝 Storytelling，也能檢查並下載 JSON。

## 檢查已儲存的剪輯

1. 儲存時間軸，開啟「匯出」中的「Storytelling 影片涵蓋檢查」。
2. 選取「檢查影片涵蓋範圍」，查看已對應與未對應的段落數，以及未對應段落的標題。
3. 選取「下載涵蓋範圍 JSON」，將結果存為 `storytelling-coverage.json`。即使還有未對應的段落也能下載。若專案或已儲存的剪輯有變動，請重新檢查再下載。

**分享前請先檢查文字。** JSON 會帶出專案中的段落標題、已填寫的意圖和時間資訊。文件使用僅在這份快照內有效的別名，例如 `unit-1` 和 `video-1`。檔案不含來源 URI 或媒體，但文字仍可能透露人名和地點。

## 找出未對應的原因

每個段落都會依故事順序列出。標記為 `mapped` 的段落必須透過 `beatId` 明確連結到唯一可見的主影片片段，播放速度為 1×，且時間軸與來源區間都有效。系統也必須知道來源長度。例如，從原始影片第 0.5 秒起截取 1 秒，無論片段放在時間軸的哪裡，對應的來源區間都是第 0.5 至 1.5 秒。

同一段落若有兩個可見鏡頭、只有照片、連結了疊加片段、調整過速度，或裁切的入點與出點不一致，就會保留為 `unresolved`。含有 `coverage`、`layout` 或 `motion` 設定的片段也會保留為未對應。OpenFilm 不會從檔名或位置猜測。請檢查段落連結、軌道可見性和裁切區間。若刻意用多個鏡頭組成蒙太奇，可以保留未對應狀態。

若無法建立文件，請確認有 1 至 512 個段落，每段的 ID 唯一且標題非空白。標題和意圖請保持簡短，移除路徑與連結。緊湊格式的 JSON 上限為 1 MiB。

## 在本機執行檢查

在 OpenFilm 儲存庫根目錄執行下列指令，將專案路徑換成自己的路徑。CLI 預設選用專案清單中的最後一條時間軸。若要指定剪輯，請加上 `--composition id`，將 `id` 換成已儲存的時間軸 ID。標準輸出是緊湊格式的 JSON 輸入文件。

```sh
pnpm --silent cli storytelling coverage --project film.openfilm > storytelling-coverage.json
```

若需要報告，可另行建置 [Storytelling CLI 指定版本](https://github.com/bynanci/storytelling/tree/31e8b3777c540f241b845e711815d3847c04ca2e)（MIT 授權）。安裝 Rust 1.89.0 後，在該版本的 Storytelling 儲存庫根目錄執行以下指令。

```sh
cargo +1.89.0 build --release --locked -p storytelling-cli
```

將可信任的 `target/release/storytelling` 所在目錄加入 `PATH` 後，回到 OpenFilm 儲存庫根目錄。依實際檔案位置調整路徑，透過標準輸入傳入下載或由 CLI 產生的文件。

```sh
storytelling render-video-coverage - < storytelling-coverage.json
```

若要直接從 OpenFilm 取得報告，請同時提供執行檔的絕對路徑與預期的 SHA-256。將環境變數 `STORYTELLING_SHA256` 設為可信任建置的 64 位小寫十六進位雜湊值。請使用不超過 64 MiB 的一般執行檔。OpenFilm 核對雜湊值後，會在本機執行暫存副本，並確認報告與快照相符。雜湊值只能確認檔案身分，請只執行可信任的程式。

```sh
pnpm --silent cli storytelling coverage --project film.openfilm \
  --storytelling-bin /absolute/path/to/storytelling \
  --storytelling-sha256 "$STORYTELLING_SHA256"
```

## 判讀報告

**即使結束碼為 0，也要查看 `ready_for_planning` 和 `diagnostics`。** 有效文件仍可能回傳 `false`，並列出 `video_coverage.unresolved_required`。請檢查對應的段落，修改後再匯出。`true` 僅表示文件宣告的對應關係通過檢查。Storytelling 不會開啟素材核對畫面內容、修改時間軸或算繪影片。
