export default {
  storytelling: {
    title: "Storytelling video coverage",
    help: "Check which story beats have one clear video source range in the saved cut. Storytelling can review the JSON, including unresolved beats.",
    privacy:
      "The file includes beat titles, intent and timing. Review this text before sharing. No media is included, and the project stays unchanged.",
    prepare: "Review video coverage",
    download: "Download coverage JSON",
    loading: "Checking the saved cut…",
    failed:
      "Could not prepare coverage. Check the saved cut and use 1–512 beats with short titles and notes free of paths or links.",
    stale:
      "The project or saved cut changed. Review coverage again before downloading.",
    summary: "{mapped} mapped · {unresolved} unresolved",
    unresolved:
      "These beats need a single video clip at normal speed with known source timing.",
  },
  nleHandoff: {
    captionLanguage: "Caption burn-in language",
    captionDefault: "First saved caption track",
    captionNone: "No burned-in captions",
    title: "NLE handoff",
    description:
      "Review how each saved effect reaches your editor. Originals and the OpenFilm edit stay intact.",
    mode: "Handoff preference",
    editability: "Preserve editability",
    fidelity: "Preserve visual fidelity — opaque precomps",
    mix: "Replace audio tracks with the rendered full mix",
    limits:
      "Transparent overlays and individual stems are unavailable on this version. Unpack the TAR before opening timeline.otio.",
    review: "Review handoff plan",
    cancel: "Cancel handoff",
    working: "Preparing the saved edit…",
    failed:
      "Handoff could not finish. Save or reopen the current project, check sources and review again. No partial package is published.",
    cancelled: "Handoff cancelled. Review again to retry.",
    manual:
      "Frame ranges are half-open. Native effects still require real NLE workstation verification; metadata needs manual recreation. Baking sacrifices editability only in listed ranges.",
    pages: "Handoff features",
    previous: "Previous",
    next: "Next",
    publish: "Export reviewed exchange package",
    download: "Download exchange package (.tar)",
    features: {
      embeddedAudio: "Embedded video audio",
      layerTiming: "Track timing",
      editingPolicy: "Editing policy",
      sourceIdentity: "Source identity",
      cut: "Cut / trim",
      lock: "Lock",
      speed: "Speed",
      volume: "Gain / mute",
      audioAutomation: "Audio envelope",
      audioTiming: "Independent sound timing",
      compositing: "Compositing",
      title: "Title",
      titleStyle: "Typography",
      layout: "Photo layout",
      motion: "Photo motion",
      transition: "Transition",
      transform: "Geometry",
      look: "Look",
      "user-pin": "User pin (external enforcement unsupported)",
      graphicScene: "Graphic scene / animation",
      caption: "Caption",
    },
    dispositions: {
      "native-editable": "Native editable — confirm in the target NLE",
      "metadata-only": "Metadata only — recreate manually from provenance",
      baked: "Baked — rendered media plus original effect mapping",
      unsupported: "Unsupported — export blocked",
    },
  },
};
