export default {
  storytelling: {
    title: "Storytelling の映像カバレッジ",
    help: "保存した編集で、各ビートが単一の映像ソース範囲に対応するか確認します。未対応のビートを含む JSON を Storytelling で確認できます。",
    privacy:
      "ファイルにはビートのタイトル、意図、時間情報が含まれます。共有前に文章を確認してください。メディアは含まれず、プロジェクトも変更されません。",
    prepare: "映像カバレッジを確認",
    download: "カバレッジ JSON をダウンロード",
    loading: "保存した編集を確認中…",
    failed:
      "カバレッジを準備できませんでした。保存した編集を確認し、ビートを 1～512 個にしてください。タイトルと意図は短くし、パスやリンクを除いてください。",
    stale:
      "プロジェクトまたは保存した編集が変わりました。再度確認してからダウンロードしてください。",
    summary: "対応済み {mapped} 件・未対応 {unresolved} 件",
    unresolved:
      "以下のビートには、ソースの時間範囲が明確な通常速度の映像クリップが 1 つ必要です。",
  },
  nleHandoff: {
    captionLanguage: "焼き込み字幕の言語",
    captionDefault: "最初の保存済み字幕トラック",
    captionNone: "字幕を焼き込まない",
    title: "NLE 受け渡し",
    description:
      "保存済みの各効果の受け渡し方法を確認します。元の素材と OpenFilm 編集は保持されます。",
    mode: "受け渡し方針",
    editability: "編集可能な状態を保持",
    fidelity: "見た目を保持 — 不透明プリコンポーズ",
    mix: "音声トラックをレンダリング済みの全体ミックスに置換",
    limits:
      "この版では透明オーバーレイと個別 stems は利用できません。TAR を展開してから timeline.otio を開いてください。",
    review: "受け渡し計画を確認",
    cancel: "受け渡しをキャンセル",
    working: "保存済みの編集を準備中…",
    failed:
      "受け渡しを完了できませんでした。保存または再度開き、素材を確認してから再確認してください。不完全なパッケージは公開されません。",
    cancelled: "キャンセルしました。再確認して再試行できます。",
    manual:
      "範囲は開始フレームを含み終了フレームを含みません。実際の NLE 検証は別途必要です。metadata は手動で再現してください。プリコンポーズは記載範囲のみ編集性を失います。",
    pages: "受け渡し機能",
    previous: "前へ",
    next: "次へ",
    publish: "確認済み交換パッケージを書き出す",
    download: "交換パッケージをダウンロード（.tar）",
    features: {
      embeddedAudio: "動画内の音声",
      layerTiming: "トラック時間",
      editingPolicy: "編集方針",
      sourceIdentity: "ソース識別",
      cut: "カット／トリム",
      lock: "ロック",
      speed: "速度",
      volume: "ゲイン／ミュート",
      audioAutomation: "音量曲線",
      audioTiming: "独立した音声タイミング",
      compositing: "合成",
      title: "タイトル",
      titleStyle: "文字組み",
      layout: "写真レイアウト",
      motion: "写真の動き",
      transition: "トランジション",
      transform: "位置と形状",
      look: "ルック",
      "user-pin": "ユーザー固定（外部では強制されません）",
      graphicScene: "グラフィック／アニメーション",
      caption: "字幕",
    },
    dispositions: {
      "native-editable": "ネイティブ編集 — 対象 NLE で確認が必要",
      "metadata-only": "metadata のみ — 記録から手動で再現",
      baked: "ベイク済み — メディアと元の効果の対応を保持",
      unsupported: "未対応 — 書き出しを停止",
    },
  },
};
