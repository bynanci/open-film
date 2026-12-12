// Modified by OpenFilm contributors on 2026-10-18. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.
/** Capability evidence is independent of translated product copy. */
export type NleFeatureId =
  | "cuts"
  | "sourceTiming"
  | "stillDuration"
  | "audio"
  | "mediaReferences"
  | "gaps"
  | "multipleTracks"
  | "fractionalFrameRate"
  | "speed"
  | "volumeMute"
  | "transform"
  | "look"
  | "primaryColor"
  | "chromaKey"
  | "crossfade"
  | "dip-to-black"
  | "dip-to-white"
  | "titles"
  | "photoLayout"
  | "photoMotion"
  | "titleStyle"
  | "audioAutomation"
  | "audioTiming"
  | "overlayTiming"
  | "clipLocks"
  | "userPins"
  | "overlappingClips";

export interface NleFeatureCompatibility {
  id: NleFeatureId;
  implementation: "native" | "metadata-only" | "unsupported";
  schemaValidated: boolean;
  parserValidated: boolean;
  realNleVerified: boolean;
  manualRecreation: boolean;
}

export interface NleVerificationEvidence {
  version: string;
  os: string;
  openFilmSha: string;
  fixture: string;
  features: NleFeatureId[];
  record: string;
}

const nativeFeatures: NleFeatureId[] = [
  "cuts",
  "sourceTiming",
  "stillDuration",
  "audio",
  "mediaReferences",
  "gaps",
  "multipleTracks",
  "fractionalFrameRate",
];
const metadataFeatures: NleFeatureId[] = [
  "speed",
  "volumeMute",
  "transform",
  "crossfade",
  "dip-to-black",
  "dip-to-white",
  "titles",
  "photoLayout",
  "photoMotion",
  "titleStyle",
  "audioAutomation",
  "overlayTiming",
  "clipLocks",
  "userPins",
];
const realNle: NleVerificationEvidence[] = [];

/** No Resolve application evidence has been recorded. Parser success is not NLE QA. */
export const resolveCompatibility = {
  id: "davinci-resolve" as const,
  format: "otio" as const,
  evidence: {
    parserVersion: "0.18.1",
    parserFixture: "tests/interchange/resolve/verify.py",
    parserCommand: "pnpm test:interchange",
    manualProcedure: "docs/nle-compatibility.md",
    realNle,
  },
  features: [
    ...nativeFeatures.map((id): NleFeatureCompatibility => ({
      id,
      implementation: "native",
      schemaValidated: true,
      parserValidated: true,
      realNleVerified: realNle.some((qa) => qa.features.includes(id)),
      manualRecreation: false,
    })),
    ...metadataFeatures.map((id): NleFeatureCompatibility => ({
      id,
      implementation: "metadata-only",
      schemaValidated: true,
      parserValidated: true,
      realNleVerified: false,
      manualRecreation: true,
    })),
    {
      id: "audioTiming",
      implementation: "metadata-only",
      schemaValidated: true,
      parserValidated: false,
      realNleVerified: false,
      manualRecreation: true,
    } satisfies NleFeatureCompatibility,
    {
      id: "chromaKey",
      implementation: "metadata-only",
      schemaValidated: true,
      parserValidated: false,
      realNleVerified: false,
      manualRecreation: true,
    } satisfies NleFeatureCompatibility,
    {
      id: "primaryColor",
      implementation: "metadata-only",
      schemaValidated: true,
      parserValidated: false,
      realNleVerified: false,
      manualRecreation: true,
    } satisfies NleFeatureCompatibility,
    {
      id: "look",
      implementation: "metadata-only",
      schemaValidated: true,
      parserValidated: false,
      realNleVerified: false,
      manualRecreation: true,
    } satisfies NleFeatureCompatibility,
    {
      id: "overlappingClips",
      implementation: "unsupported",
      schemaValidated: false,
      parserValidated: false,
      realNleVerified: false,
      manualRecreation: false,
    } satisfies NleFeatureCompatibility,
  ],
};
