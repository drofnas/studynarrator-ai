import type {
  SpeechCatalog,
  SpeechCatalogVoice,
} from "@studynarrator/shared-types";

/**
 * MLX Audio lists only loaded models and returns no voices for Qwen3-TTS,
 * and it synthesizes with a fallback speaker instead of rejecting an unknown
 * voice. StudyNarrator therefore ships the preset speakers of the models it
 * knows. The speaker IDs come from each model's `talker_config.spk_id`.
 */
const QWEN3_CUSTOM_VOICE_SPEAKERS: readonly SpeechCatalogVoice[] = [
  "serena",
  "vivian",
  "uncle_fu",
  "ryan",
  "aiden",
  "ono_anna",
  "sohee",
  "eric",
  "dylan",
].map((voiceId) => ({
  voiceId,
  name: voiceId
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" "),
  language:
    voiceId === "eric"
      ? "Chinese (Sichuan dialect)"
      : voiceId === "dylan"
        ? "Chinese (Beijing dialect)"
        : null,
  gender: null,
}));

const QWEN3_CUSTOM_VOICE_MODEL_IDS = ["0.6B", "1.7B"].flatMap((size) =>
  ["bf16", "8bit", "6bit", "5bit", "4bit"].map(
    (precision) =>
      `mlx-community/Qwen3-TTS-12Hz-${size}-CustomVoice-${precision}`,
  ),
);

export const KNOWN_MLX_AUDIO_MODEL_VOICES: ReadonlyMap<
  string,
  readonly SpeechCatalogVoice[]
> = new Map(
  QWEN3_CUSTOM_VOICE_MODEL_IDS.map((modelId) => [
    modelId,
    QWEN3_CUSTOM_VOICE_SPEAKERS,
  ]),
);

/** Known voices for a model, or `null` when StudyNarrator cannot list them. */
export function knownMlxAudioVoices(
  modelId: string,
): readonly SpeechCatalogVoice[] | null {
  return KNOWN_MLX_AUDIO_MODEL_VOICES.get(modelId) ?? null;
}

/**
 * Merges the models a server reports as loaded with the known catalog. Known
 * models come first in a stable order; other loaded models follow with an
 * empty voice list because their voices cannot be discovered.
 */
export function mlxAudioSpeechCatalog(
  loadedModelIds: readonly string[],
): SpeechCatalog {
  const models = [...KNOWN_MLX_AUDIO_MODEL_VOICES].map(([modelId, voices]) => ({
    modelId,
    voices: voices.map((voice) => ({ ...voice })),
  }));
  const known = new Set(KNOWN_MLX_AUDIO_MODEL_VOICES.keys());
  for (const modelId of new Set(loadedModelIds))
    if (!known.has(modelId)) models.push({ modelId, voices: [] });
  return { schemaVersion: 1, models };
}
