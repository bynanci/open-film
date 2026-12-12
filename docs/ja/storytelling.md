# Storytelling で映像カバレッジを確認する

保存した編集のうち、どのビートに元の映像のどの部分が使われているかを確認できます。OpenFilm は対応関係を Storytelling の N-10 文書（`NarrativeVideoCoverageV1`）として書き出します。この確認は任意で、読み取り専用です。Storytelling をインストールしなくても、結果の確認と JSON のダウンロードができます。

## 保存した編集を確認する

1. タイムラインを保存し、「書き出し」の「Storytelling の映像カバレッジ」を開きます。
2. 「映像カバレッジを確認」を選び、対応済みと未対応の件数、未対応のビートのタイトルを確認します。
3. 「カバレッジ JSON をダウンロード」を選び、`storytelling-coverage.json` を保存します。未対応のビートがあってもダウンロードできます。プロジェクトや保存した編集が変わった場合は、もう一度確認してからダウンロードしてください。

**共有前に文章を確認してください。** JSON にはビートのタイトル、入力した意図、時間情報が書き出されます。識別子には `unit-1` や `video-1` など、このスナップショット内だけで有効な別名を使います。素材の URI やメディアは含まれませんが、文章から人物や場所が特定される場合があります。

## 未対応の理由を調べる

ビートはストーリーの順に並びます。`mapped` になるのは、`beatId` で明示的に関連付けた表示中のメイン映像クリップが 1 つだけあり、再生速度が 1 倍で、タイムラインと素材の時間範囲がどちらも有効な場合です。素材の長さも必要です。たとえば元の映像の 0.5 秒地点から 1 秒間を切り出すと、タイムラインのどこに置いても、素材の 0.5～1.5 秒に対応します。

同じビートに表示中のショットが 2 つあると、`unresolved` のままになります。静止画のみのビートや、オーバーレイの関連付け、再生速度の変更、トリミング範囲の矛盾があるビートも同様です。`coverage`、`layout`、`motion` が設定されたクリップも未対応になります。OpenFilm はファイル名や配置から対応を推測しません。ビートとの関連付け、トラックの表示設定、トリミング範囲を確認してください。意図的に複数のショットを組み合わせた場合は、未対応のままでも構いません。

文書を作成できない場合は、ビートが 1～512 個で、各 ID が一意であり、タイトルが空欄でないことを確認します。タイトルと意図は短くし、パスやリンクを除きます。空白や改行を省いた JSON の上限は 1 MiB です。

## ローカルで検証する

OpenFilm リポジトリのルートで、プロジェクトのパスを置き換えて実行します。既定ではプロジェクトの一覧の最後のタイムラインを使います。特定の編集を選ぶには `--composition id` を追加し、`id` に保存済みのタイムライン ID を指定します。標準出力には入力文書がコンパクトな JSON 形式で出力されます。

```sh
pnpm --silent cli storytelling coverage --project film.openfilm > storytelling-coverage.json
```

レポートが必要な場合は、[指定リビジョンの Storytelling CLI](https://github.com/bynanci/storytelling/tree/31e8b3777c540f241b845e711815d3847c04ca2e)（MIT ライセンス）を別途ビルドします。Rust 1.89.0 をインストールし、このリビジョンの Storytelling リポジトリのルートで実行します。

```sh
cargo +1.89.0 build --release --locked -p storytelling-cli
```

信頼できる `target/release/storytelling` のあるディレクトリを `PATH` に追加し、OpenFilm リポジトリのルートに戻ります。保存先に合わせてパスを変更し、ダウンロードした文書または CLI で生成した文書を標準入力から渡します。

```sh
storytelling render-video-coverage - < storytelling-coverage.json
```

OpenFilm から直接レポートを取得する場合は、実行ファイルの絶対パスと期待する SHA-256 の両方を指定します。環境変数 `STORYTELLING_SHA256` に、信頼できるビルドのハッシュ値を 64 桁の小文字の 16 進数で設定してください。実行ファイルには 64 MiB 以下の通常ファイルを指定します。OpenFilm はハッシュを照合した後、一時コピーをローカルで実行し、レポートがスナップショットと一致することを確認します。ハッシュの一致はファイルの同一性を示すだけなので、信頼できるプログラムだけを実行してください。

```sh
pnpm --silent cli storytelling coverage --project film.openfilm \
  --storytelling-bin /absolute/path/to/storytelling \
  --storytelling-sha256 "$STORYTELLING_SHA256"
```

## レポートの読み方

**終了コードが 0 でも `ready_for_planning` と `diagnostics` を確認してください。** 有効な文書でも `false` と `video_coverage.unresolved_required` が返る場合があります。該当するビートを確認し、編集後に再度書き出してください。`true` は文書で宣言した対応関係についての判定です。Storytelling は素材を開いて映像の内容を確かめたり、タイムラインを編集したり、動画をレンダリングしたりしません。
