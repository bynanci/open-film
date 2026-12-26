import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";

const guide = (label: string, path: string) => ({
  text: label,
  link: `/${path}`,
});
const group = (
  text: string,
  items: ReturnType<typeof guide>[],
  collapsed = true,
) => ({ text, collapsed, items });
const keepExisting = (items: ReturnType<typeof guide>[]) =>
  items.filter(({ link }) =>
    existsSync(new URL(`../${link.slice(1)}.md`, import.meta.url)),
  );
const tokenizeForSearch = (text: string) =>
  Array.from(
    new Intl.Segmenter("zh-TW", { granularity: "word" }).segment(
      text.toLocaleLowerCase("zh-TW"),
    ),
  )
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment);
const tokenizeForEnglish = (text: string) =>
  Array.from(
    new Intl.Segmenter("en", { granularity: "word" }).segment(
      text.toLocaleLowerCase("en-US"),
    ),
  )
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment);
const tokenizeForJapanese = (text: string) =>
  Array.from(
    new Intl.Segmenter("ja", { granularity: "word" }).segment(
      text.toLocaleLowerCase("ja-JP"),
    ),
  )
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment);

const gettingStarted = keepExisting([
  guide("安裝與開始使用", "getting-started"),
  guide("製作流程", "product-workflow"),
  guide("Collect Media 可攜套件", "collect-media"),
  guide("專案格式", "project-format"),
  guide("媒體搬移與重新連結", "media-portability"),
  guide("相機與來源支援", "source-support"),
]);

const editing = keepExisting([
  guide("故事模板", "creative-story-templates"),
  guide("精準剪輯", "precision-editing"),
  guide("標記與吸附", "markers-and-snapping"),
  guide("Film Looks", "en/film-looks"),
  guide("本機資料預設", "en/local-presets"),
  guide("PhotoDepth", "en/photo-depth"),
  guide("原生文字控制", "en/native-text-controls"),
  guide("音訊品質", "audio-quality"),
  guide("獨立聲音時間", "audio-policy"),
  guide("字幕", "en/composition-captions"),
  guide("逐字稿編輯", "en/transcript-editing"),
  guide("可審閱建議", "en/review-suggestions"),
  guide("命名版本", "en/named-versions"),
]);

const exportDocs = keepExisting([
  guide("輸出品質", "export-quality"),
  guide("Storytelling 畫面涵蓋檢查", "storytelling"),
  guide("輸出設定檔", "en/export-profiles"),
  guide("OpenTimelineIO 與 NLE", "en/nle-compatibility"),
  guide("NLE 交接", "en/nle-handoff"),
  guide("Collect Media 套件", "collect-media"),
]);

const intelligence = keepExisting([
  guide("媒體智慧", "en/media-intelligence"),
  guide("靜音審閱與工具整合", "media-intelligence-integrations"),
  guide("轉錄", "en/transcription"),
  guide("場景腳本規劃", "en/scene-script-planning"),
  guide("場景方向編輯", "en/scene-direction-editing"),
  guide("分析復原", "en/media-analysis-recovery"),
]);

const concepts = keepExisting([
  guide("架構", "en/architecture"),
  guide("設計系統", "en/design-system"),
  guide("國際化", "i18n"),
  guide("詞彙表", "en/glossary"),
  guide("授權", "en/licensing"),
  guide("第三方元件", "en/third-party"),
  guide("整合契約", "en/CONTRACTS"),
  guide("編輯契約", "en/EDITING_CONTRACTS"),
  guide("來源介接契約", "en/SOURCE_ADAPTER_CONTRACTS"),
]);

const validation = keepExisting([
  guide("分階段發行計畫", "en/roadmap/incremental-release-train"),
  guide("發佈門檻盤點", "en/validation-release-gates"),
  guide("穩定版驗證", "en/validation-stable-release"),
  guide("故事圖譜驗證", "en/validation-story-graph"),
  guide("故事提案驗證", "en/validation-story-plan"),
  guide("Pipeline 編排驗證", "en/validation-pipeline-orchestration"),
  guide("Pipeline 工作台驗證", "en/validation-pipeline-workbench"),
  guide(
    "故事圖譜與管線全流程驗收",
    "en/validation-story-graph-pipeline-acceptance",
  ),
  guide("變更影響與增量執行驗證", "en/validation-change-impact"),
  guide("創意方案驗證", "en/validation-creative-variants"),
  guide("視覺品質檢查", "en/validation-visual-qa"),
  guide("匯出設定驗證", "en/validation-export-profiles"),
  guide("PhotoDepth 驗證", "en/validation-photo-depth"),
  guide("Film Looks 驗證", "en/validation-film-looks"),
  guide("本機預設驗證", "en/validation-local-presets"),
  guide("音訊品質驗證", "en/validation-audio-quality"),
  guide("媒體復原驗證", "en/validation-media-analysis-recovery"),
  guide("NLE 交接驗證", "en/validation-nle-handoff"),
  guide("工作站 QA", "en/workstation-qa"),
]);

const englishGettingStarted = keepExisting([
  guide("Install and get started", "en/getting-started"),
  guide("Film-making workflow", "en/product-workflow"),
  guide("Collect Media packages", "en/collect-media"),
  guide("Project format", "en/project-format"),
  guide("Moving and reconnecting media", "en/media-portability"),
  guide("Camera sources and preview limits", "en/source-support"),
]);
const japaneseGettingStarted = keepExisting([
  guide("導入と使い始め方", "ja/getting-started"),
  guide("映画制作の流れ", "ja/product-workflow"),
  guide("Collect Media パッケージ", "ja/collect-media"),
  guide("プロジェクト形式", "ja/project-format"),
  guide("メディアの移動と再リンク", "ja/media-portability"),
  guide("カメラソースとプレビュー", "ja/source-support"),
]);
const englishAdditionalDocs = keepExisting([
  guide("Creative story templates", "en/creative-story-templates"),
  guide("Local data-only presets", "en/local-presets"),
  guide("Precision editing", "en/precision-editing"),
  guide("Source markers and snapping", "en/markers-and-snapping"),
  guide("Film looks", "en/film-looks"),
  guide("PhotoDepth", "en/photo-depth"),
  guide("Native text controls", "en/native-text-controls"),
  guide("Captions", "en/composition-captions"),
  guide("Transcript editing", "en/transcript-editing"),
  guide("Review suggestions", "en/review-suggestions"),
  guide("Named versions", "en/named-versions"),
  guide("Audio quality", "en/audio-quality"),
  guide("Independent sound timing", "en/audio-policy"),
  guide("MP4 compression quality", "en/export-quality"),
  guide("Storytelling video coverage", "en/storytelling"),
]);
const englishValidation = keepExisting([
  guide("Incremental release train", "en/roadmap/incremental-release-train"),
  guide("Release gate audit", "en/validation-release-gates"),
  guide("Stable release validation", "en/validation-stable-release"),
  guide("Story Graph validation", "en/validation-story-graph"),
  guide("Story proposal validation", "en/validation-story-plan"),
  guide(
    "Pipeline orchestration validation",
    "en/validation-pipeline-orchestration",
  ),
  guide("Pipeline workbench validation", "en/validation-pipeline-workbench"),
  guide(
    "Story Graph × Pipeline acceptance",
    "en/validation-story-graph-pipeline-acceptance",
  ),
  guide("Change impact validation", "en/validation-change-impact"),
  guide("Creative variants validation", "en/validation-creative-variants"),
  guide("Visual QA validation", "en/validation-visual-qa"),
  guide("Export profiles validation", "en/validation-export-profiles"),
  guide("PhotoDepth validation", "en/validation-photo-depth"),
  guide("Film looks validation", "en/validation-film-looks"),
  guide("Local presets validation", "en/validation-local-presets"),
  guide("Audio quality validation", "en/validation-audio-quality"),
  guide("Media recovery validation", "en/validation-media-analysis-recovery"),
  guide("NLE handoff validation", "en/validation-nle-handoff"),
  guide("Workstation QA", "en/workstation-qa"),
]);
const japaneseEditing = keepExisting([
  guide("クリエイティブストーリーテンプレート", "ja/creative-story-templates"),
  guide("精密編集", "ja/precision-editing"),
  guide("ソースマーカーとスナップ", "ja/markers-and-snapping"),
  guide("確認可能な音声品質", "ja/audio-quality"),
  guide("独立した音声タイミング", "ja/audio-policy"),
]);
const japaneseExportDocs = keepExisting([
  guide("MP4 圧縮品質", "ja/export-quality"),
  guide("Storytelling の映像カバレッジ", "ja/storytelling"),
]);
const englishReference = keepExisting([
  guide("Export quality", "en/export-quality"),
  guide("Export profiles", "en/export-profiles"),
  guide("NLE compatibility", "en/nle-compatibility"),
  guide("Media intelligence", "en/media-intelligence"),
  guide(
    "Silence review and tool integrations",
    "en/media-intelligence-integrations",
  ),
  guide("Architecture", "en/architecture"),
  guide("Internationalization", "en/i18n"),
  guide("Glossary", "en/glossary"),
  guide("Licensing", "en/licensing"),
]);

const listedDocumentation = {
  "zh-TW": [
    ...gettingStarted,
    ...editing,
    ...exportDocs,
    ...intelligence,
    ...concepts,
    ...validation,
  ],
  "en-US": [
    ...englishGettingStarted,
    ...englishAdditionalDocs,
    ...englishReference,
    ...englishValidation,
  ],
  "ja-JP": [
    ...japaneseGettingStarted,
    ...japaneseEditing,
    ...japaneseExportDocs,
    ...englishReference,
    ...englishValidation,
    guide("国際化", "ja/i18n"),
  ],
};
const docsRootPath = fileURLToPath(new URL("../", import.meta.url));
const localizedSlugs = new Set([
  "index.md",
  "getting-started.md",
  "product-workflow.md",
  "collect-media.md",
  "storytelling.md",
  "project-format.md",
  "media-portability.md",
  "source-support.md",
  "i18n.md",
  "creative-story-templates.md",
  "precision-editing.md",
  "markers-and-snapping.md",
  "export-quality.md",
  "audio-quality.md",
  "audio-policy.md",
]);
const sectionNames: Record<string, Record<string, string>> = {
  root: {
    "zh-TW": "產品指南與技術參考",
    "en-US": "Product guides and technical references",
    "ja-JP": "製品ガイドと技術資料",
  },
  contracts: {
    "zh-TW": "契約、格式與 schema",
    "en-US": "Contracts, formats and schemas",
    "ja-JP": "契約、形式、スキーマ",
  },
  adr: {
    "zh-TW": "架構決策紀錄",
    "en-US": "Architecture decisions",
    "ja-JP": "アーキテクチャ決定記録",
  },
  security: {
    "zh-TW": "安全文件",
    "en-US": "Security documents",
    "ja-JP": "セキュリティ資料",
  },
  "reference-workflows": {
    "zh-TW": "參考流程",
    "en-US": "Reference workflows",
    "ja-JP": "参考ワークフロー",
  },
  releases: {
    "zh-TW": "版本紀錄",
    "en-US": "Release notes",
    "ja-JP": "リリースノート",
  },
  roadmap: {
    "zh-TW": "路線圖",
    "en-US": "Roadmaps",
    "ja-JP": "ロードマップ",
  },
  validation: {
    "zh-TW": "驗證紀錄",
    "en-US": "Validation records",
    "ja-JP": "検証記録",
  },
};
const validationFileNames = new Set([
  "validation.md",
  "resolve-qa-record.md",
  "resolve-workstation-qa.md",
  "workstation-qa.md",
]);
const contractFileNames = new Set([
  "contracts.md",
  "editing_contracts.md",
  "source_adapter_contracts.md",
  "relink_contracts.md",
]);
const englishFallbackGroups = (locale: "zh-TW" | "en-US" | "ja-JP") => {
  const listed = new Set(
    listedDocumentation[locale].map(({ link }) =>
      link.slice(1).replace(/^(?:en|ja)\//, ""),
    ),
  );
  const grouped = new Map<string, ReturnType<typeof guide>[]>();
  const collect = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      const absolutePath = join(directory, entry.name);
      const relativePath = relative(docsRootPath, absolutePath)
        .split(sep)
        .join("/");
      if (entry.isDirectory()) {
        if (
          entry.name === "node_modules" ||
          [".vitepress", "en", "ja", "superpowers"].includes(relativePath)
        )
          continue;
        collect(absolutePath);
        continue;
      }
      if (
        !entry.isFile() ||
        !relativePath.endsWith(".md") ||
        relativePath === "PROJECT_BRIEF.md" ||
        localizedSlugs.has(relativePath)
      ) {
        continue;
      }
      const slug = relativePath.replace(/\.md$/, "");
      if (listed.has(slug)) continue;
      const directorySection = relativePath.includes("/")
        ? relativePath.split("/")[0]
        : "root";
      const filename = relativePath.split("/").at(-1)?.toLowerCase() ?? "";
      let section = directorySection;
      if (section === "root") {
        if (
          filename.startsWith("validation-") ||
          validationFileNames.has(filename)
        ) {
          section = "validation";
        } else if (filename.startsWith("security-")) {
          section = "security";
        } else if (contractFileNames.has(filename)) {
          section = "contracts";
        }
      }
      const items = grouped.get(section) ?? [];
      const source = readFileSync(absolutePath, "utf8");
      const title = source.match(/^#\s+(.+?)\s*$/m)?.[1] ?? slug;
      items.push(guide(title, `en/${slug}`));
      grouped.set(section, items);
    }
  };
  collect(docsRootPath);
  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([section, items]) => {
      const title = sectionNames[section]?.[locale] ?? section;
      return group(title, items);
    });
};

export default defineConfig({
  lang: "zh-TW",
  title: "OpenFilm",
  description: "OpenFilm 官方文件：從素材整理、故事規劃到剪輯與輸出。",
  locales: {
    root: {
      label: "繁體中文",
      lang: "zh-TW",
      themeConfig: {
        langMenuLabel: "切換語言",
        darkModeSwitchLabel: "外觀",
        lightModeSwitchTitle: "切換為淺色主題",
        darkModeSwitchTitle: "切換為深色主題",
        sidebarMenuLabel: "目錄",
        returnToTopLabel: "回到頂端",
        skipToContentLabel: "跳至主要內容",
      },
    },
    en: {
      label: "English",
      lang: "en-US",
      link: "/en/",
      description:
        "Official OpenFilm documentation for the story-first, local-first media editor.",
      themeConfig: {
        nav: [
          { text: "Get started", link: "/en/getting-started" },
          {
            text: "GitHub",
            link: "https://github.com/bynanci/open-film",
            target: "_blank",
            rel: "noreferrer",
          },
        ],
        sidebar: [
          group("Getting started", englishGettingStarted, false),
          group("Editing and export", englishAdditionalDocs),
          group("Technical references", englishReference),
          group("Validation records", englishValidation),
          ...englishFallbackGroups("en-US"),
        ],
        outline: { label: "On this page", level: [2, 3] },
        docFooter: { prev: "Previous page", next: "Next page" },
        editLink: {
          pattern: "https://github.com/bynanci/open-film/edit/main/docs/:path",
          text: "Edit this page on GitHub",
        },
        langMenuLabel: "Change language",
        darkModeSwitchLabel: "Appearance",
        lightModeSwitchTitle: "Switch to light theme",
        darkModeSwitchTitle: "Switch to dark theme",
        sidebarMenuLabel: "Menu",
        returnToTopLabel: "Return to top",
        skipToContentLabel: "Skip to content",
        lastUpdated: { text: "Last updated" },
      },
    },
    ja: {
      label: "日本語",
      lang: "ja-JP",
      link: "/ja/",
      description:
        "ストーリー重視、ローカルファーストのメディアエディター OpenFilm の公式ドキュメント。",
      themeConfig: {
        nav: [
          { text: "スタートガイド", link: "/ja/getting-started" },
          {
            text: "GitHub",
            link: "https://github.com/bynanci/open-film",
            target: "_blank",
            rel: "noreferrer",
          },
        ],
        sidebar: [
          group("スタートガイド", japaneseGettingStarted, false),
          group("編集", japaneseEditing),
          group("書き出し", japaneseExportDocs),
          group("言語と翻訳", keepExisting([guide("国際化", "ja/i18n")])),
          group("その他の技術資料", englishReference),
          group("検証記録", englishValidation),
          ...englishFallbackGroups("ja-JP"),
        ],
        outline: { label: "このページの内容", level: [2, 3] },
        docFooter: { prev: "前のページ", next: "次のページ" },
        editLink: {
          pattern: "https://github.com/bynanci/open-film/edit/main/docs/:path",
          text: "GitHub でこのページを編集",
        },
        langMenuLabel: "言語を変更",
        darkModeSwitchLabel: "外観",
        lightModeSwitchTitle: "ライトテーマに切り替え",
        darkModeSwitchTitle: "ダークテーマに切り替え",
        sidebarMenuLabel: "メニュー",
        returnToTopLabel: "トップに戻る",
        skipToContentLabel: "コンテンツへ移動",
        lastUpdated: { text: "最終更新" },
      },
    },
  },
  base: "/open-film/",
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ["PROJECT_BRIEF.md", "superpowers/**"],
  markdown: { html: false },
  themeConfig: {
    siteTitle: "OpenFilm",
    i18nRouting: false,
    nav: [
      { text: "開始使用", link: "/getting-started" },
      {
        text: "GitHub",
        link: "https://github.com/bynanci/open-film",
        target: "_blank",
        rel: "noreferrer",
      },
    ],
    sidebar: [
      group("開始使用", gettingStarted, false),
      group("剪輯與創作", editing),
      group("輸出與交接", exportDocs),
      group("媒體智慧", intelligence),
      group("架構與參考", concepts),
      group("驗證紀錄", validation),
      ...englishFallbackGroups("zh-TW"),
    ],
    outline: { label: "本頁目錄", level: [2, 3] },
    docFooter: { prev: "上一頁", next: "下一頁" },
    editLink: {
      pattern: "https://github.com/bynanci/open-film/edit/main/docs/:path",
      text: "在 GitHub 編輯此頁",
    },
    search: {
      provider: "local",
      options: {
        miniSearch: { options: { tokenize: tokenizeForSearch } },
        locales: {
          root: {
            translations: {
              button: { buttonText: "搜尋文件", buttonAriaLabel: "搜尋文件" },
              modal: {
                noResultsText: "找不到符合的結果",
                resetButtonTitle: "清除搜尋",
                footer: {
                  selectText: "選擇",
                  navigateText: "切換",
                  closeText: "關閉",
                },
              },
            },
          },
          en: {
            miniSearch: { options: { tokenize: tokenizeForEnglish } },
            translations: {
              button: {
                buttonText: "Search docs",
                buttonAriaLabel: "Search documentation",
              },
              modal: {
                noResultsText: "No results found",
                resetButtonTitle: "Clear search",
                footer: {
                  selectText: "Select",
                  navigateText: "Navigate",
                  closeText: "Close",
                },
              },
            },
          },
          ja: {
            miniSearch: { options: { tokenize: tokenizeForJapanese } },
            translations: {
              button: {
                buttonText: "ドキュメントを検索",
                buttonAriaLabel: "ドキュメントを検索",
              },
              modal: {
                noResultsText: "検索結果がありません",
                resetButtonTitle: "検索をクリア",
                footer: {
                  selectText: "選択",
                  navigateText: "移動",
                  closeText: "閉じる",
                },
              },
            },
          },
        },
      },
    },
    socialLinks: [
      { icon: "github", link: "https://github.com/bynanci/open-film" },
    ],
  },
});
