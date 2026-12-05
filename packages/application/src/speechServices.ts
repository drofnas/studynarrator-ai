import {
  SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY,
  type SpeechBackendConnection,
  type SpeechServiceKind,
} from "@studynarrator/shared-types";

/** Read access to the ordered speech services (ADR 0003). */
export interface SpeechServiceRepository {
  listSpeechServices(): SpeechBackendConnection[];
  getSpeechService(serviceId: string): SpeechBackendConnection;
}

/**
 * Why a speech service cannot be used. Messages name the service by its
 * short name only and never include its address.
 */
export class SpeechServiceUnavailableError extends Error {
  constructor(
    readonly reason: "missing" | "baseUrl" | "model",
    message: string,
  ) {
    super(message);
    this.name = "SpeechServiceUnavailableError";
  }
}

export const SPEACHES_CACHE_ADAPTER_ID = "speaches-openai-compatible";
export const MLX_AUDIO_CACHE_ADAPTER_ID = "mlx-audio-openai-compatible";
export const SPEACHES_CACHE_ADAPTER_VERSION = 1;

/**
 * The cache adapter identity for a service kind. Speaches keeps the identity
 * it had before ADR 0003 so existing cache entries stay valid.
 */
export function speechCacheAdapterId(kind: SpeechServiceKind): string {
  return kind === "mlxAudio"
    ? MLX_AUDIO_CACHE_ADAPTER_ID
    : SPEACHES_CACHE_ADAPTER_ID;
}

export function firstSpeechService(
  repository: Pick<SpeechServiceRepository, "listSpeechServices">,
): SpeechBackendConnection {
  const [first] = repository.listSpeechServices();
  if (!first)
    throw new SpeechServiceUnavailableError(
      "missing",
      "Add a speech service before generating speech.",
    );
  return first;
}

/**
 * The service a speaker renders with: its mapped service, or the first
 * service when the mapping names none (every mapping saved before ADR 0003).
 */
export function speakerSpeechService(
  repository: SpeechServiceRepository,
  serviceId: string | null | undefined,
): SpeechBackendConnection {
  if (!serviceId) return firstSpeechService(repository);
  try {
    return repository.getSpeechService(serviceId);
  } catch {
    throw new SpeechServiceUnavailableError(
      "missing",
      "A speaker uses a speech service that no longer exists. Choose its voice again.",
    );
  }
}

/** A configured service: one with an address and a model. */
export type ConfiguredSpeechService = SpeechBackendConnection & {
  baseUrl: string;
  defaultModelId: string;
};

export function requireConfiguredSpeechService(
  service: SpeechBackendConnection,
): ConfiguredSpeechService {
  if (!service.baseUrl)
    throw new SpeechServiceUnavailableError(
      "baseUrl",
      `The speech service ${service.shortName} needs a server address.`,
    );
  if (!service.defaultModelId)
    throw new SpeechServiceUnavailableError(
      "model",
      `Choose a speech model for the speech service ${service.shortName}.`,
    );
  return service as ConfiguredSpeechService;
}

/**
 * The delivery actually sent to a service: the script directive's delivery,
 * else the speaker's default, and only when the service kind accepts one.
 */
export function sentDelivery(
  kind: SpeechServiceKind,
  nodeDelivery: string | null | undefined,
  mappingDelivery: string | null | undefined,
): string | undefined {
  if (!SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY[kind]) return undefined;
  const delivery = (nodeDelivery ?? mappingDelivery ?? "").trim();
  return delivery.length > 0 ? delivery : undefined;
}
