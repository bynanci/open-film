// SPDX-License-Identifier: Apache-2.0
export default {
  exportQuality: {
    heading: "輸出畫質",
    savedFrame: "影片尺寸與影格率",
    frame: "{width} × {height} · 每秒 {frameRate} 格",
    source: "素材來源",
    originals: "原始照片與影片",
    quality: "MP4 畫質",
    captionTrack: "燒錄字幕至 MP4",
    captionTrackAutomatic: "第一個已儲存的字幕軌",
    captionTrackNone: "不燒錄字幕",
    captionTrackHint: "SRT 與 WebVTT 仍可另外下載。",
    standard: "標準",
    highDetail: "高細節",
    standardHint: "兼顧檔案大小與輸出時間。",
    highDetailHint: "減少壓縮。輸出較費時，檔案通常也較大。",
    frameUnchanged: "畫質選項只調整壓縮，不會改變已儲存的畫框或剪輯。",
    limits: "無法補回原本缺少的細節，也無法還原照片放大時已流失的細節。",
  },
  exportProfiles: {
    heading: "輸出畫面規格",
    description:
      "選擇輸出比例，不會更動已儲存的 Composition。預覽使用實際算繪影格。",
    ratio: "畫面比例",
    framing: "畫面適配",
    contain: "完整保留並加黑邊",
    crop: "置中裁切",
    frameTime: "預覽時間（秒）",
    outputFrameRate: "每秒 {frameRate} 格",
    cropWarning:
      "置中裁切可能切到人物、圖卡或字幕安全區。請先預覽實際影格，再確認輸出。",
    letterboxWarning:
      "完整保留已儲存的 Composition 畫面，並以黑邊補足輸出比例。",
    alphaWarning: "PNG 輸出為不透明影像，不支援透明背景。",
    noAudioRoles:
      "目前沒有適用的旁白、音樂、環境音或對白片段，因此不會建立分軌檔案。",
    previewFrame: "預覽輸出影格",
    renderingPreview: "正在算繪預覽…",
    saveStill: "儲存 PNG 靜態影格",
    cancel: "取消輸出",
    confirmCrop: "我已檢查預覽，並確認要輸出此置中裁切畫面。",
    previewAlt: "{time} 秒的實際輸出影格",
    previewDetails: "{width} × {height} · {time} 秒 · 第 {frame} 格",
    stillSaved: "靜態影格已儲存",
    downloadStill: "下載 {filename}",
    downloadReceipt: "下載來源與算繪記錄",
    audioHeading: "音訊輸出",
    audioDescription:
      "WAV 混音與角色分軌沿用目前片段、淡入淡出、增益、靜音與閃避設定；檔案共用 Composition 時間範圍。",
    audioTailHeading: "檢查音訊結尾",
    audioTailWarning:
      "MP4 會在 {frameAlignedDuration} 秒結束；已儲存的 Composition 長 {compositionDuration} 秒。依完整影格輸出的音訊會省略最後 {lostTailSamples} 個樣本（共 {fullMixSampleCount} 個樣本中的 {lostTailMilliseconds} 毫秒）。剪輯內容不會被修改，WAV 會保留完整長度。",
    audioTailListenHint:
      "先在下方輸出完整混音 WAV，再試聽最後 1.5 秒後交付。這項時間警示仍需人工聆聽確認。",
    audioPreviewLabel: "完整混音 WAV 預聽",
    playAudioTail: "播放最後 1.5 秒",
    compareTail: "對照 WAV 結尾",
    stopTailComparison: "停止對照",
    compareTailHint:
      "先聽完整 WAV 結尾，再從同一起點播到 MP4 截止處，省略最後 {lostTailSamples} 個樣本。這是 PCM 對照，未經 AAC 編碼。交付前仍須親耳確認 MP4 成品。",
    audioPreviewError:
      "無法載入或播放 WAV 預聽。請重試完整混音輸出，或使用下載檔案播放。",
    audioTailReport:
      "MP4 依完整影格在 {frameAlignedDuration} 秒結束，Composition 長 {compositionDuration} 秒；編碼音訊不包含最後 {lostTailSamples} 個樣本（{lostTailMilliseconds} 毫秒）。",
    audioTailManualReview:
      "需要人工聆聽。這項影格時間量測不判斷爆音、語音保留或音樂結尾是否合宜。",
    saveMix: "儲存完整混音 WAV",
    saveStems: "儲存角色分軌",
    exportingAudio: "正在輸出音訊…",
    audioSaved: "音訊輸出已就緒",
    audioFile:
      "{role}：{filename} · {duration} 秒 · {sampleRate} Hz · {channels} 聲道 · {samples} 個樣本",
    roles: {
      mix: "完整混音",
      narration: "旁白",
      music: "音樂",
      ambience: "環境音",
      dialogue: "對白",
    },
  },
};
