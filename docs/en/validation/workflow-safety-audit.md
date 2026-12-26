# 審查與套用的安全檢核 · Workflow safety audit

[OpenFilm #172](https://github.com/bynanci/open-film/issues/172) · 2026-12-12 UTC · [main `0c50424b`](https://github.com/bynanci/open-film/commit/0c50424b8003c45ef5785de6838e81ea0dbe9187)

## 2026-12-26 修正紀錄 · Follow-up

以下四項回歸測試使用合成素材。原始稽核紀錄保留在下方，說明 12 月 12 日版本的行為。

The regression tests use synthetic inputs. The original audit below describes the December 12 revision.

- **A · 審查與交付**　等待審查時修改剪輯或替換來源，重新開啟後也不能沿用舊決定。
  [Pipeline tests](https://github.com/bynanci/open-film/blob/c08d95896598e6fb052865c620b67ecc70eac428/packages/application/tests/pipeline.test.ts) exercise changed and current cuts across reopen. A change to the cut or its source bytes invalidates the previous review before export.
- **B · 同大小檔案替換**　重用預覽及交付時核對內容雜湊。檔案長度相同也無法沿用已變更的結果。
  [Reuse tests](https://github.com/bynanci/open-film/blob/c08d95896598e6fb052865c620b67ecc70eac428/packages/application/tests/pipeline-change-impact.test.ts) and [delivery tests](https://github.com/bynanci/open-film/blob/c08d95896598e6fb052865c620b67ecc70eac428/tests/integration/pipeline-media-fail-closed.test.ts) cover preview and QA identity checks, including retry after a report with no findings.
- **C · 工作保留與復原**　將分析執行紀錄和第一筆工作放在同一筆交易。舊版留下的空白執行紀錄可重試。
  [Analysis tests](https://github.com/bynanci/open-film/blob/09ab9dbeceb57965364d0e4e5f0533fe69cae1d6/packages/application/tests/source-analysis.test.ts) inject a failure before and after the first Job write. Reopening exposes neither partial write, and retry can recover an older queued run without an attempt.
- **D · 提案重送**　重送相同提案會取回原始對應表。提交時會再次核對素材庫的內容識別碼，這一步不會掃描磁碟上的所有來源檔。
  [StoryPlan tests](https://github.com/bynanci/open-film/blob/52288a97a00db6fbcd83b3bd291d4c3d23976dfc/packages/application/tests/story-plan.test.ts) verify the saved mapping and timestamp after a lost response. Changed payloads or catalog content hashes invalidate the request. The publication check compares catalog identities and leaves full file verification to the media workflows.

## 2026-12-12 原始稽核 · Original audit

**應優先修正 Pipeline 接受過期審查的問題。** 在應用服務測試中，等待審查時將黑畫面換成藍畫面，再接受先前的審查結果。系統雖將流程標示為 `outdated`，仍匯出未經這次審查的藍畫面。

**Prioritize stale Pipeline reviews.** In an application-service test, we replaced a black image with blue while Pipeline awaited review. Accepting the earlier review marked the run `outdated` and still exported the unreviewed blue image.

## 可重用檢核表 · Reusable checklist

每條流程記錄版本、模擬故障的位置、重開後的狀態、證據連結及「已涵蓋／缺口／不適用」的理由。下表連到本次抽查的實作與測試。

For each flow, record the revision, failure point, state after reopening, evidence and rationale for **covered**, **gap** or **N/A**. The links identify the examples examined here.

| #   | 要驗證的行為 · What to check                                                                                                              | 實作 · Code                                                                                                | 測試 · Tests                                                                                          | 說明 · Guides                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | 同 ID 換檔或變更資料後，分析及規劃會停止嗎？ Does a changed source or context invalidate the input before use and publication?            | [Catalog][source-scope], [sampling][source-bytes], [publication][source-publish], [StoryPlan][plan-source] | [replacement and ownership][test-source], [stale plan][test-story]                                    | [Multi-source](../validation-multi-source-analysis.md), [StoryPlan](../validation-story-plan.md)        |
| 2   | 呼叫端改寫選項、版本不支援或目標過期時怎麼處理？ Are inputs copied and unsupported versions or stale targets rejected?                    | [Snapshot][snapshot], [target][target], [plan v1][plan-v1]                                                 | [mutation][test-copy], [target version][test-target], [plan version][test-plan-v1]                    | [Pipeline](../validation-pipeline-orchestration.md)                                                     |
| 3   | 同時送出兩次、執行者退出或保留舊回呼會怎樣？ Do concurrent requests reserve one Job? Can a displaced owner still publish?                 | [Reservation][reservation], [recovery][recovery], [attempts][attempts]                                     | [two processes][test-race], [interruption][test-reopen], [late callback][test-late]                   | [Jobs](../media-analysis-recovery.md)                                                                   |
| 4   | 寫入後遺失回應，能否確認結果而不重複套用？ After a lost acknowledgment, can the same request reconcile once and reject a changed payload? | [Decision][decision], [Apply][apply], [new cut][new-cut], [PNG][existing]                                  | [lost response][test-decision], [reopen][test-apply], [User Pin][test-pin], [still retry][test-still] | [Silence](../validation-silence-durable-jobs-2026-11-05.md), [Export](../validation-export-profiles.md) |
| 5   | 審查後改時間軸或換成大小相同的檔案，還能交付嗎？ Is the decision tied to the reviewed revision, sources and exact artifact?               | [Crop proof][crop], [QA hashes][hashes], [review][review], [reuse][reuse]                                  | [crop changes][test-crop], [QA failure][test-qa], [truncation][test-cache]                            | [Profiles](../export-profiles.md), [Workbench](../validation-pipeline-workbench.md)                     |
| 6   | 量測完成後，哪些仍須人工判斷？ Which decisions still require a person after automated checks finish?                                      | [Dark frames][dark], [QA and export][qa-export]                                                            | [intentional black][test-black]                                                                       | [Visual QA](../validation-visual-qa.md), [listening](../validation-silence-real-media.md)               |
| 7   | 測資、紀錄與可分享摘要會洩露路徑、內容或憑證嗎？ Do fixtures, logs and shared summaries exclude personal paths, content and credentials?  | [Synthetic media][generated], [summary][summary], [sample consent][consent]                                | [private text][test-private], [HTTP and CLI][test-cli], [provider payload][test-consent]              | [Render QA](../validation-render-qa.md), [Multi-source](../validation-multi-source-analysis.md)         |

## 已涵蓋的範圍 · Covered behavior

- **1–2 · 輸入。** Common Analysis 比對已驗證清單與目錄雜湊，發布前再核對輸入指紋。代表畫格另驗證實際檔案。Pipeline 複製建立時的選項，檢查目標格式版本和既有剪輯的修訂版。一般 StoryPlan 核對故事段落和圖中的節點與連線，拒絕非第 1 版。見下方缺口 D。

  Common Analysis compares manifest bindings with catalog hashes and rechecks the input fingerprint before publication. Representative sampling also verifies source bytes. Pipeline copies creation options and checks the [target revision][test-revision] and format version. Ordinary StoryPlan validates version 1 and checks beats and graph structure. See gap D.

- **3 · 執行權。** Silence 以同一筆交易處理重複要求與預約作業。只有確認舊程序已停止，且檢查點和執行者權杖相符，才能手動復原。Common Analysis 保護仍在執行的工作，復原須有可辨識的執行紀錄。一般 StoryPlan 預覽是同步呼叫，背景作業接管不適用。

  Silence checks duplicate requests and reserves work in one transaction. Manual recovery requires confirmation of a stopped process and matching checkpoint and owner token. Common Analysis [preserves live owners][test-live] and [checks the attempt token and generation][source-owner] before publishing results. Background Job takeover is **N/A** to synchronous StoryPlan preview.

- **5–6 · 成品。** 裁切須明確確認並提供有效的預覽憑證。它綁定專案修訂、剪輯、設定、影像來源及預覽圖檔雜湊，靜態圖另比對畫格。Visual QA 驗證自己的 MP4，會把疑似空白畫面列為人工判讀。未發現問題時，Pipeline 可略過人工審查，並不表示有人看過全片。

  Crop requires confirmation and a live token tied to project revision, composition, settings, visual sources and the preview PNG hash. Still delivery also checks the frame. Visual QA verifies its own MP4 and flags suspected blank frames for human judgment. Pipeline can skip review on zero findings. Neither flag nor token proves that a person watched the film.

- **7 · 隱私。** 合成素材可重建。Render QA 的失敗摘要只保留指定欄位。Visual QA 測試檢查來源路徑未出現在 CLI 輸出。遠端取樣須經同意，範例只送出有大小上限的影格及必要欄位。原始日誌與專案仍應留在本機。

  Render QA generates fixtures and limits failure summaries to selected fields. Visual QA checks that CLI output omits the source path. The mock remote provider receives a bounded frame and selected metadata only with consent. Keep raw logs and projects local. This selection cannot certify all diagnostics.

## 寫入後斷線 · Lost response after commit

**4 · 各流程的保障範圍 / Coverage by flow.** 先查閱同一專案的儲存紀錄，保留原始請求和識別碼。若結果仍不明，先檢查專案，避免改用新識別碼而重複套用。

Check saved state for the same project and retain the original request and identity. If the outcome cannot be established, preserve the evidence and inspect the project before sending another mutation.

| 流程 · Flow      | 能安全確認的結果 · Reconciliation boundary                                                                                                                                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source Review    | [本機收據][pending]可跨重載保留原請求。明確重試才會送出。 The [browser test][test-decision] drops a successful response, reloads and resends the same JSON on user action. One decision remains. Changed input under that ID conflicts.                                                                                       |
| Silence Apply    | 只接受與來源、修訂及已存提案相符的審查。回執與剪輯一併寫入，重送原請求可修復遺失的確認紀錄。 [Apply][apply] checks the saved proposal, source and revision. [Exact replay][test-apply] repairs a failed SQLite acknowledgment after reopen from the project receipt and returns the applied revision without a second ripple. |
| Pipeline new cut | 重試同一流程的同一步驟時，原有剪輯和後加的釘選均保留。 [An injected error after the project write][test-pin] leaves one cut with the later User Pin after reopening and retrying the same run. This covers adoption only.                                                                                                     |
| PNG              | 以相同請求核對設定、來源、成品雜湊與清單。缺檔時保留現場。 [Same-ID lookup][existing] verifies the fingerprint, sources and output hash. A partial pair blocks reuse. Crop still requires a valid preview. MP4 does not use this PNG receipt.                                                                                 |
| StoryPlan        | 故事段落和圖表未變時，重送同一提案可找回既有剪輯，場景對應仍有缺口 D。 [Identical retries][test-story] can find the existing cut while the base graph still matches. A new preview has a different plan ID.                                                                                                                   |

## 需另案處理的缺口 · Gaps for separate follow-up

以下均為應用服務層的合成測試。各項均附上建議的驗收條件。本次僅作稽核。

These are local application-service probes with synthetic inputs. Each ends with a proposed regression check for a separately scoped change. No workflow changes are included in the audit.

### A · 過期審查仍可匯出 · Stale review can export

在 `guided-story-to-video` 流程建立兩秒、無旁白、只有一個段落的黑畫面故事。步驟 7 等待審查時，用 `TimelineEditor.edit` 將來源換成藍色圖片。接受原審查後流程同時標示 `succeeded` 與 `outdated`，匯出清單只引用藍色圖片。將首幀縮成一個像素得到 RGB (0, 1, 255)。建議內容變更時停止匯出，要求重新檢查及審查。

Use `guided-story-to-video` with a two-second, one-beat black JPEG cut and no narration. At step 7 (`waiting-review`, one issue), replace the black JPEG with a generated blue JPEG using `TimelineEditor.edit`, then call `submitReview` with `accepted`. The run returned `succeeded` and `outdated`. The MP4 manifest listed only blue and its first frame scaled to 1×1 decoded as RGB (0, 1, 255). [Resume marks freshness][resume] while [step 7 records status and issue count][qa-export]. The existing [incomplete-report test][test-qa] covers an earlier boundary. Bind the decision to its QA report, revision, source and output hashes. If those inputs change, require fresh QA and review before step 8.

### B · 同大小檔案替換 · Same-size replacement

只改變預覽檔最後一個位元組中的一個位元，變更分析仍建議重用。清空檔案才要求重新算繪。此處只測了重用建議。建議重用前核對內容雜湊。

After a separate run with the blue JPEG, call `analyzeChangeImpact` with unchanged inputs and the same base run. Flip one bit in the last byte of the temporary step 6 preview MP4, then truncate it to zero in a third check. Results were `reuse`, `reuse`, `rerun`. The [size check][reuse] catches [truncation][test-cache]. This probe measured the reuse recommendation only. Require an output hash match for reuse and test a same-length change.

### C · 缺少執行紀錄 · Queued run with no attempt

建立分析紀錄後模擬第一筆 Job 寫入失敗。重開後仍為 `queued`，沒有執行紀錄且無法重試。建議在同一筆交易中寫入兩筆紀錄，或提供不影響現有執行者的復原方法。

Seal the [generated PNG fixture][sealed]. Make the first [`catalog.saveJob` for `analysis-run`][save-attempt] throw after [run insertion][insert]. Reopen and repeat [create][create] with the same inputs. The run stayed `queued` with zero attempts. [Retry][retry] returned `jobs.notRunning`. The [reopen test][test-reopen] seeds both records. Test atomic reservation or safe recovery of this partial state while preserving any live owner.

### D · 一般 StoryPlan 的來源與重送 · Ordinary StoryPlan identity and replay

預覽單一段落的提案後，只改素材目錄中的 `contentHash`，仍能套用。重開後重送同一提案，時間軸只有一條，但場景對段落和片段的兩份對應表都由一筆變成零筆。只改旁白再送仍回傳同一剪輯。此處未涵蓋預設範本的獨立流程。建議首次採用時驗證來源及完整提案，重送時取回原始對應。

Using the [one-beat fixture][test-story], change only catalog `contentHash` from 64 `a` characters to 64 `b` characters after preview. Acceptance succeeded. Reopen and replay the identical JSON. One timeline remained, but both scene maps fell from one entry to zero. Changing narration under the same key also returned the existing cut. The [source signature][plan-source] uses IDs and options. The [retry lookup][lookup] can synthesize empty maps. This excludes the [separate preset path][preset]. Require stale-source and changed-payload rejection and identical mapping recovery on exact replay.

## 驗證界線 · Evidence limits

Debian 13 · Node 24.19.0 · pnpm 11.19.0 · FFmpeg 7.1.5 · Vitest 5.0.3

下列三批本機測試依序通過 60、10、50 例。第二批另有 127 例未選取。上列四項情境另行驗證，未納入測試總數。瀏覽器案例只查閱既有紀錄。[實錄音訊](../validation-silence-real-media.md)的既有紀錄顯示，某段 MP4 依整格輸出規則省略了最後 24 ms 的音訊，仍需人工聆聽及[工作站驗收](../workstation-qa.md)。

The three commands passed 60, 10 and 50 tests respectively. The second selected 10 cases and filtered out 127. The four probes above ran separately. The linked browser test was inspected only. Prior [recorded dialogue and music measurements](../validation-silence-real-media.md) document a 24 ms audio tail excluded from one MP4. Human listening and [workstation acceptance](../workstation-qa.md) remain open.

```sh
pnpm exec vitest run --maxWorkers=1 \
  packages/core/tests/story-plan.test.ts \
  packages/application/tests/story-plan.test.ts \
  packages/application/tests/silence-jobs.test.ts \
  packages/application/tests/source-analysis.test.ts \
  packages/application/tests/export-request-lock.test.ts \
  tests/integration/visual-qa-adapters.test.ts

pnpm exec vitest run --maxWorkers=1 \
  packages/core/tests/pipeline.test.ts \
  packages/application/tests/pipeline.test.ts \
  packages/application/tests/pipeline-change-impact.test.ts \
  packages/application/tests/visual-qa.test.ts \
  tests/integration/export-profiles.test.ts \
  tests/integration/silence-jobs-http.test.ts \
  -t 'strictly validates closed versioned targets|resolve_requires_exact_target_revision|new run input snapshot is detached|retry_after_ambiguous_commit|detects disk tampering|reports legal black|requires a crop preview bound|deduplicates a still retry|reserves one Job|recovers a reserved Job'

pnpm exec vitest run --maxWorkers=1 \
  tests/unit/render-qa-finishing.test.ts \
  tests/unit/source-review-acceptance.test.ts \
  tests/integration/pipeline-media-fail-closed.test.ts
```

[source-scope]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L659-L674
[source-bytes]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/media/src/index.ts#L763-L801
[source-publish]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L483-L520
[plan-source]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/story/src/story-planner.ts#L550-L571
[test-source]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/source-analysis.test.ts#L429-L544
[test-story]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/story-plan.test.ts#L244-L305
[snapshot]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/pipeline-orchestrator.ts#L299-L368
[target]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/core/src/pipeline.ts#L98-L141
[plan-v1]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/core/src/story-plan.ts#L83-L132
[test-copy]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/pipeline.test.ts#L211-L222
[test-target]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/core/tests/pipeline.test.ts#L238-L256
[test-plan-v1]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/core/tests/story-plan.test.ts#L74-L81
[reservation]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/catalog/src/intelligence-store.ts#L335-L371
[recovery]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/intelligence.ts#L452-L500
[attempts]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L329-L364
[test-race]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/integration/silence-jobs-http.test.ts#L592-L750
[test-reopen]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/source-analysis.test.ts#L686-L744
[test-late]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/silence-jobs.test.ts#L480-L506
[decision]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis-review.ts#L179-L211
[apply]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/silence-jobs.ts#L955-L1050
[new-cut]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/pipeline-orchestrator.ts#L1442-L1454
[existing]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/export-profiles.ts#L1517-L1575
[test-decision]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/e2e/multi-source-review.spec.ts#L430-L519
[test-apply]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/silence-jobs.test.ts#L327-L395
[test-pin]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/pipeline.test.ts#L261-L311
[test-still]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/integration/export-profiles.test.ts#L2971-L3002
[crop]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/export-profiles.ts#L338-L436
[hashes]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/visual-qa.ts#L938-L970
[review]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/pipeline-orchestrator.ts#L1121-L1169
[reuse]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/pipeline-orchestrator.ts#L638-L675
[test-crop]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/integration/export-profiles.test.ts#L2479-L2573
[test-qa]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/integration/pipeline-media-fail-closed.test.ts#L127-L150
[test-cache]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/pipeline-change-impact.test.ts#L547-L579
[dark]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/visual-qa.ts#L1045-L1090
[qa-export]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/pipeline-orchestrator.ts#L1601-L1659
[test-black]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/visual-qa.test.ts#L1157-L1172
[generated]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/fixtures/render-qa.ts#L7-L48
[summary]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/scripts/ci/render-qa-finishing.ts#L70-L201
[consent]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L1080-L1139
[test-private]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/unit/render-qa-finishing.test.ts#L63-L93
[test-cli]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/tests/integration/visual-qa-adapters.test.ts#L115-L167
[test-consent]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/source-analysis.test.ts#L859-L924
[test-live]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/source-analysis.test.ts#L75-L131
[pending]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/apps/desktop/src/source-review-acceptance.ts#L127-L168
[resume]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/pipeline-orchestrator.ts#L977-L994
[sealed]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/source-analysis.test.ts#L29-L72
[insert]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/catalog/src/multi-source-store.ts#L1136-L1176
[create]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L175-L199
[retry]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L234-L271
[lookup]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/story-plan.ts#L405-L459
[preset]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/story-plan.ts#L298-L338
[test-revision]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/tests/pipeline.test.ts#L127-L140
[source-owner]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L864-L887
[save-attempt]: https://github.com/bynanci/open-film/blob/0c50424b8003c45ef5785de6838e81ea0dbe9187/packages/application/src/source-analysis.ts#L783-L813
