# 用 Storytelling 檢查影片涵蓋範圍

在已儲存的剪輯中，哪些故事段落有明確的來源畫面？OpenFilm 可以把對應結果匯出為 Storytelling N-10 文件（`NarrativeVideoCoverageV1`）。這項檢查可自行選用，全程唯讀。即使沒有安裝 Storytelling，也能檢查並下載 JSON。

## 檢查已儲存的剪輯

1. 儲存剪輯後，在「故事」的「大綱」展開「Storytelling 影片涵蓋檢查」，即可檢查目前選取的剪輯。也能在「匯出」開啟同一面板，選取「檢查影片涵蓋範圍」。
2. 逐段查看對應結果。若同一段落有多個鏡頭，可依時間軸位置與來源區間，選一個代表鏡頭。點「開啟段落」可以回到大綱的對應位置。未對應的段落會顯示原因，也可以一起下載。
3. 選取「下載涵蓋範圍 JSON」，將結果存為 `storytelling-coverage.json`。代表鏡頭只用於這次檢查。關閉面板、離開工作區或重新檢查都會清除選擇。若剪輯有變動，請重新檢查。

**分享前請先檢查文字。** 每一列都會顯示將寫入 JSON 的段落標題和意圖。檔案也會包含時間資訊。文件使用僅在這份快照內有效的別名，例如 `unit-1` 和 `video-1`。檔案不含來源 URI 或媒體，但文字仍可能透露人名和地點。

### 選代表鏡頭時核對取景

例如「列車進站」剪了兩個角度，可以先選一個代表鏡頭，按「查看鏡頭」，再用「開頭」、「中段」與「結尾」看來源區間約 10%、50% 和 90% 的畫面。若主角在結尾已離開畫面，就選另一個鏡頭再查看。

OpenFilm 一次只載入一個鏡頭的本機預覽，停在指定時間，保持靜音。畫面不含時間軸效果。更換鏡頭或收起面板會關閉預覽。若無法讀取，先確認素材連結和預覽狀態，再收起並重新查看。查看不會修改剪輯，也不會把畫面加入下載檔。

### 帶著清單回去補拍

按「下一個待處理段落」依序查看缺少的畫面、尚未選定的代表鏡頭與需要調整的片段。到最後一項後會回到第一項。選好代表鏡頭後，這一段就會從待辦清單移除。

按「下載補拍與剪輯清單」取得 `storytelling-checklist.txt`。例如，`[ ] unit-2  列車進站` 對應同一次檢查中 Storytelling 的 `unit-2`。每一項附有下一步建議。清單只含未對應段落的編號、標題與處理方式，分享前請檢查標題中的人名。若剪輯已變更，請重新檢查並下載新的檔案。

## 找出未對應的原因

涵蓋檢查會查看所有可見的非疊加影片軌。段落若透過 `beatId` 明確連結到其中唯一一個合格片段，且沒有其他連結的畫面，就可自動標記為 `mapped`。片段須為正常速度，時間軸與來源區間都有效，且來源片長已知。例如，從原始影片第 0.5 秒起截取 1 秒，無論片段放在時間軸的哪裡，對應的來源區間都是第 0.5 至 1.5 秒。

同一段落有多個鏡頭時，在你選定一個有效鏡頭前，狀態會維持 `unresolved`。命令列工具會保留這些段落讓你決定。若段落連結了疊加片段，整段都無法對應。照片、變速、裁切範圍不一致或含有 `coverage`、`layout`、`motion` 設定的片段都不能當代表鏡頭。請檢查段落連結、軌道可見性與裁切區間。選擇代表鏡頭不會改動原剪輯。

若無法建立文件，請確認有 1 至 512 個段落，每段的 ID 唯一且標題非空白。標題和意圖請保持簡短，移除路徑與連結。緊湊格式的 JSON 上限為 1 MiB。

## 先核對對白，再寫旁白

例如，訪談中只有一句地名需要確認。選取「逐字稿」裡的那一段，開啟「建議」。若已設定語言審閱供應者，請確認開始時間，再按「只校對所選段落」。這次請求包含該段文字與識別碼、語言和詞彙表。使用遠端供應者仍須先同意。

刪除線和底線分別標出刪除與新增的文字。先按「聆聽原始素材」確認原意。若要把這句話用在故事旁白，請另外編輯該段落的旁白。接受逐字稿建議不會改寫故事。更新旁白後，請一併重新下載旁白稿和錄音提示單。

## 試讀旁白與交接錄音

在段落編輯器寫好旁白並儲存剪輯。於涵蓋檢查面板選「試讀旁白與下載錄音提示單」。只有填過旁白的段落會出現。按「開始試讀」並朗讀，讀完按「結束試讀」。畫面會顯示還剩多少時間或超出多久。試讀只計時，不使用麥克風。預設會在切換段落時清除計時結果。試讀結束後，選「回到大綱修改這段旁白」，游標會移到對應段落的旁白欄。改好並儲存後，再重新檢查。

**畫面和旁白的編號可能不同。** 例如第 2 段是無旁白的月台時鐘，第 3 段才有人說話。試讀第 2 句時會看到「旁白稿 `unit-2` 對應畫面清單 `unit-3`」。用畫面編號找補拍清單，用旁白稿編號核對同次下載的提示單。這項對照只在目前畫面顯示。

有多段旁白時，勾選「保留各段用時，直到關閉試讀」即可分段排練。每段只保留最近一次完成的用時。按「下一段超時旁白」可跳到需要縮短的段落，時間待確認的段落不計入超時。取消勾選、關閉試讀或換一版剪輯時，所有用時都會清除。

例如，鏡頭長 2 秒，旁白讀了 3 秒，會顯示超出 1 秒。你可以自行縮短旁白或調整剪輯。試讀只採用主要影片軌上的連續片段。即使其他軌有代表鏡頭，主要影片軌隱藏時仍會顯示時間待確認。沒有對應畫面、片段不連續或互相重疊時，時間會標示為待確認，仍可試讀。

選「下載錄音包（ZIP）」可一次取得同一版的兩份 Storytelling JSON 和一份可列印的 `storytelling-reading.txt`。解壓縮後，錄音者可直接照文字檔逐段朗讀，錄完一段便在方框打勾。待確認的段落會保留原文，不會填入推測的時間。只需要個別 JSON 時，仍可分開下載。

錄音包含已儲存的原文，可能含有姓名，分享前請先檢查。錄音提示單參照旁白稿並列出預估時間。檔案不含素材、畫面指示或試讀結果。影片涵蓋範圍 JSON 仍會排除旁白。

依下文安裝選用的 Storytelling 命令列工具後，在解壓縮後的目錄執行以下指令。第二個指令會拒絕不相符的檔案。修改旁白或畫面區間後，請重新下載兩份檔案。

```sh
storytelling render-narrative storytelling-script.json
storytelling render-cue-sheet storytelling-script.json storytelling-cues.json
```

## 在本機執行檢查

在 OpenFilm 儲存庫根目錄執行下列指令，將專案路徑換成自己的路徑。CLI 預設選用專案清單中的最後一條時間軸。若要指定剪輯，請加上 `--composition id`，將 `id` 換成已儲存的時間軸 ID。標準輸出是緊湊格式的 JSON 輸入文件。

```sh
pnpm --silent cli storytelling coverage --project film.openfilm > storytelling-coverage.json
```

若需要報告，可另行建置 [Storytelling CLI 指定版本](https://github.com/bynanci/storytelling/tree/2966e57d09d8c4704e63fe0d13c444166bae9f4f)（MIT 授權）。安裝 Rust 1.89.0 後，在該版本的 Storytelling 儲存庫根目錄執行以下指令。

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

若要交給另一位剪輯師，可在同一版 Storytelling 原始碼中建置[唯讀交接工具](https://github.com/bynanci/storytelling/blob/2966e57d09d8c4704e63fe0d13c444166bae9f4f/examples/consumer-sdk-v1/HANDOFF.zh-TW.md)。將涵蓋範圍與解壓縮的旁白稿放在一起，從下列指令查看缺少的鏡頭和旁白來源。兩份文件會分開檢查，清單的編號各自獨立。例如沒有旁白的段落仍可有畫面。

請先在 Storytelling 儲存庫根目錄建置工具，將 `examples/consumer-sdk-v1/target/release` 加入 `PATH`，再切換至下載目錄。

```sh
cargo +1.89.0 build --release --locked --manifest-path examples/consumer-sdk-v1/Cargo.toml --bin storytelling-handoff
```

```sh
storytelling-handoff --zh-tw --coverage storytelling-coverage.json --narrative storytelling-script.json
```

## 判讀報告

**即使結束碼為 0，也要查看 `ready_for_planning` 和 `diagnostics`。** 有效文件仍可能回傳 `false`，並列出 `video_coverage.unresolved_required`。請檢查對應的段落，修改後再匯出。`true` 僅表示文件宣告的對應關係通過檢查。Storytelling 不會開啟素材核對畫面內容、修改時間軸或算繪影片。
