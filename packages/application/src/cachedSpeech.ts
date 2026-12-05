import { resolve } from "node:path";
import {
  SPEECH_CACHE_CONTRACT_VERSION,
  ProjectIdSchema,
  SpeechCacheClearAllInputSchema,
  SpeechCacheKeyInputSchema,
  SpeechCacheCleanupResultSchema,
  SpeechCacheStatusSchema,
  type ProjectRenderStorageStatus,
  type SpeechCacheClient,
} from "@studynarrator/shared-types";
import {
  createSpeechCache,
  createSpeechCacheKey,
  type CachedSpeechResult,
  type SpeechCache,
  type SpeechCacheActivityGate,
  type SpeechCacheUsage,
} from "@studynarrator/rendering";
import {
  parseScript,
  transformScript,
  type LexiconEntry,
} from "@studynarrator/core";
import type { ProjectReplaceInput } from "@studynarrator/shared-types";
import {
  probeAudioWithFfprobe,
  synthesizeSpeech,
  type SpeachesSynthesisInput,
  type SpeachesSynthesisResult,
} from "@studynarrator/speaches-adapter";
import {
  SPEACHES_CACHE_ADAPTER_ID,
  SPEACHES_CACHE_ADAPTER_VERSION,
  requireConfiguredSpeechService,
  SpeechServiceUnavailableError,
  sentDelivery,
  speakerSpeechService,
  speechCacheAdapterId,
  type ConfiguredSpeechService,
  type SpeechServiceRepository,
} from "./speechServices.js";

export { SPEACHES_CACHE_ADAPTER_ID, SPEACHES_CACHE_ADAPTER_VERSION };

/** Resolve a speaker's configured service, or undefined when it is unusable. */
function usableSpeakerService(
  repository: SpeechServiceRepository,
  serviceId: string | null | undefined,
  resolved: Map<string, ConfiguredSpeechService | undefined>,
): ConfiguredSpeechService | undefined {
  const cacheId = serviceId ?? "";
  if (resolved.has(cacheId)) return resolved.get(cacheId);
  let service: ConfiguredSpeechService | undefined;
  try {
    service = requireConfiguredSpeechService(
      speakerSpeechService(repository, serviceId),
    );
  } catch {
    service = undefined;
  }
  resolved.set(cacheId, service);
  return service;
}

export function createProjectSpeechCacheKeyPlanner(
  repository: SpeechServiceRepository & {
    listGlobalLexicon(): LexiconEntry[];
  },
) {
  return (input: ProjectReplaceInput): readonly string[] | undefined => {
    const services = new Map<string, ConfiguredSpeechService | undefined>();
    if (!usableSpeakerService(repository, null, services)) return undefined;
    const parsed = parseScript({ source: input.scriptSource });
    const timestamp = "2000-01-01T00:00:00.000Z";
    const projectLexicon: LexiconEntry[] = input.lexiconEntries.map(
      (entry, index) => ({
        id: entry.id ?? `cache-planner-${String(index + 1).padStart(4, "0")}`,
        scope: entry.scope,
        entryType: entry.entryType ?? "exactTerm",
        displayText: entry.displayText,
        spokenText: entry.spokenText,
        caseSensitive: entry.caseSensitive ?? true,
        wholeWord: entry.wholeWord ?? true,
        priority: entry.priority ?? 0,
        enabled: entry.enabled ?? true,
        notes: entry.notes ?? "",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    const transformed = transformScript({
      parsedScript: parsed,
      entries: [...repository.listGlobalLexicon(), ...projectLexicon],
    });
    if (
      parsed.errors.length > 0 ||
      transformed.errors.length > 0 ||
      !transformed.synthesisReady
    )
      return undefined;
    const keys = new Set<string>();
    for (const node of parsed.nodes) {
      if (node.type !== "speech") continue;
      const segment = transformed.segments.find(
        (candidate) => candidate.nodeOrdinal === node.ordinal,
      );
      const speaker = input.speakerMappings.find(
        (candidate) => candidate.speakerId === node.speakerId,
      );
      if (!segment || !speaker?.voiceId) return undefined;
      const service = usableSpeakerService(
        repository,
        speaker.serviceId,
        services,
      );
      if (!service) return undefined;
      const instruct = sentDelivery(
        service.backendId,
        node.delivery,
        speaker.delivery,
      );
      keys.add(
        createSpeechCacheKey({
          adapterId: speechCacheAdapterId(service.backendId),
          adapterVersion: SPEACHES_CACHE_ADAPTER_VERSION,
          serverIdentity: service.baseUrl,
          modelId: service.defaultModelId,
          voiceId: speaker.voiceId,
          speed: speaker.speed,
          text: segment.ttsText,
          responseFormat: "wav",
          ...(instruct === undefined ? {} : { instruct }),
        }),
      );
    }
    return [...keys].sort();
  };
}

interface CachedSpeechSynthesisInput {
  /** The service to synthesize with; absent means the first service. */
  serviceId?: string;
  modelId: string;
  voiceId: string;
  speed: number;
  text: string;
  /**
   * The requested delivery. It is sent, and enters the cache key, only when
   * the service kind supports deliveries.
   */
  delivery?: string;
  usage: SpeechCacheUsage;
  signal?: AbortSignal;
}

export interface CachedSpeechSynthesis {
  synthesize(input: CachedSpeechSynthesisInput): Promise<CachedSpeechResult>;
}

export type CachedSpeechSynthesisRunner = (
  input: SpeachesSynthesisInput,
) => Promise<SpeachesSynthesisResult>;

export function createApplicationSpeechCache(
  dataDirectory: string,
  activityGate?: SpeechCacheActivityGate,
): SpeechCache {
  return createSpeechCache({
    rootDirectory: resolve(dataDirectory, "cache/speech"),
    ...(activityGate ? { activityGate } : {}),
    validateAudio: async (bytes, signal) => {
      const result = await probeAudioWithFfprobe(bytes, signal);
      return result.decodable && result.formatName?.includes("wav") === true;
    },
  });
}

export function createCachedSpeechSynthesis(dependencies: {
  repository: SpeechServiceRepository;
  cache: SpeechCache;
  synthesize?: CachedSpeechSynthesisRunner;
}): CachedSpeechSynthesis {
  const runSynthesis =
    dependencies.synthesize ?? ((input) => synthesizeSpeech(input));
  return {
    async synthesize(input) {
      const service = speakerSpeechService(
        dependencies.repository,
        input.serviceId,
      );
      const baseUrl = service.baseUrl;
      if (!baseUrl)
        throw new SpeechServiceUnavailableError(
          "baseUrl",
          `The speech service ${service.shortName} needs a server address.`,
        );
      const kind = service.backendId;
      const instruct = sentDelivery(kind, input.delivery, undefined);
      return await dependencies.cache.getOrCreate(
        {
          adapterId: speechCacheAdapterId(kind),
          adapterVersion: SPEACHES_CACHE_ADAPTER_VERSION,
          serverIdentity: baseUrl,
          modelId: input.modelId,
          voiceId: input.voiceId,
          speed: input.speed,
          text: input.text,
          responseFormat: "wav",
          ...(instruct === undefined ? {} : { instruct }),
        },
        input.usage,
        async (normalizedText, signal) => {
          const result = await runSynthesis({
            kind,
            baseUrl,
            modelId: input.modelId,
            voiceId: input.voiceId,
            speed: input.speed,
            text: normalizedText,
            ...(instruct === undefined ? {} : { instruct }),
            timeoutSeconds: service.timeoutSeconds,
            retryCount: service.retryCount,
            signal,
          });
          return result.bytes;
        },
        input.signal,
      );
    },
  };
}

export function createSpeechCacheService(
  cache: SpeechCache,
  options: {
    projectRenderStorage?: () => Promise<ProjectRenderStorageStatus>;
    clearCacheAndRenderedProjectClips?: () => Promise<{
      entriesRemoved: number;
      bytesFreed: number;
      renderedProjectClips: {
        entriesRemoved: number;
        bytesFreed: number;
      };
    }>;
  } = {},
): SpeechCacheClient {
  const cleanup = (result: Awaited<ReturnType<SpeechCache["clearAll"]>>) =>
    SpeechCacheCleanupResultSchema.parse({
      contractVersion: SPEECH_CACHE_CONTRACT_VERSION,
      ...result,
      renderedProjectClips: { entriesRemoved: 0, bytesFreed: 0 },
    });
  return {
    async status() {
      return SpeechCacheStatusSchema.parse({
        contractVersion: SPEECH_CACHE_CONTRACT_VERSION,
        ...(await cache.status()),
        projectRenders: options.projectRenderStorage
          ? await options.projectRenderStorage()
          : null,
      });
    },
    async clearAll(input) {
      const { includeRenderedProjectClips } =
        SpeechCacheClearAllInputSchema.parse(input);
      if (includeRenderedProjectClips) {
        if (!options.clearCacheAndRenderedProjectClips)
          throw new Error("Rendered project clip cleanup is unavailable.");
        return SpeechCacheCleanupResultSchema.parse({
          contractVersion: SPEECH_CACHE_CONTRACT_VERSION,
          ...(await options.clearCacheAndRenderedProjectClips()),
        });
      }
      return cleanup(await cache.clearAll());
    },
    async clearProject(projectId) {
      return cleanup(
        await cache.clearProject(ProjectIdSchema.parse(projectId)),
      );
    },
    async clearEntry(cacheKey) {
      return cleanup(
        await cache.clearEntry(
          SpeechCacheKeyInputSchema.parse({ cacheKey }).cacheKey,
        ),
      );
    },
  };
}
