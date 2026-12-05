import { describe, expect, it, vi } from "vitest";
import type {
  ProjectReplaceInput,
  SpeechBackendConnection,
} from "@studynarrator/shared-types";
import type { SpeechCache } from "@studynarrator/rendering";
import { createSpeechCacheKey } from "@studynarrator/rendering";
import {
  type CachedSpeechSynthesisRunner,
  createCachedSpeechSynthesis,
  createProjectSpeechCacheKeyPlanner,
  createSpeechCacheService,
} from "./cachedSpeech.js";

function servicesRepository(services: SpeechBackendConnection[]) {
  return {
    listSpeechServices: () => services,
    getSpeechService: (serviceId: string) => {
      const service = services.find(
        (candidate) => candidate.serviceId === serviceId,
      );
      if (!service) throw new Error("The speech service was not found.");
      return service;
    },
  };
}

const connection: SpeechBackendConnection = {
  serviceId: "speaches",
  shortName: "speaches",
  position: 0,
  backendId: "speaches",
  baseUrl: "http://127.0.0.1:8000",
  suppliedUrlForm: "root",
  configured: true,
  defaultModelId: "model-a",
  defaultVoiceId: "voice-a",
  timeoutSeconds: 120,
  retryCount: 2,
  responseFormat: "wav",
  lastTestedAt: null,
  lastSuccessfulTestAt: null,
  lastTestSummary: null,
  createdAt: "2026-08-15T12:00:00.000Z",
  updatedAt: "2026-08-15T12:00:00.000Z",
};
const mlxService: SpeechBackendConnection = {
  ...connection,
  serviceId: "mlx-service",
  shortName: "mlx",
  position: 1,
  backendId: "mlxAudio",
  baseUrl: "http://127.0.0.1:9000",
  defaultModelId: "qwen3-tts",
  defaultVoiceId: "vivian",
};

const input: ProjectReplaceInput = {
  name: "Cache identity",
  description: "",
  scriptSource: "[speaker_teacher] ETA improves.",
  speakerMappings: [
    {
      speakerId: "teacher",
      displayName: "Teacher",
      voiceId: "voice-a",
      speed: 1,
      gainDb: 0,
      roleDescription: "",
      sampleText: "",
    },
  ],
  lexiconEntries: [],
};

describe("speech cache service", () => {
  it("uses coordinated rendered-clip cleanup only when selected", async () => {
    const clearAll = vi.fn(async () => ({ entriesRemoved: 1, bytesFreed: 3 }));
    const clearCacheAndRenderedProjectClips = vi.fn(async () => ({
      entriesRemoved: 2,
      bytesFreed: 5,
      renderedProjectClips: { entriesRemoved: 1, bytesFreed: 2 },
    }));
    const projectRenderStorage = vi.fn(async () => ({
      totalBytes: 9,
      reclaimableBytes: 6,
    }));
    const service = createSpeechCacheService(
      {
        status: vi.fn(async () => ({
          entryCount: 1,
          totalBytes: 3,
          lastUsedAt: null,
          sessionHits: 0,
          sessionMisses: 0,
          sessionWrites: 0,
          sessionCorruptMisses: 0,
          inFlight: 0,
        })),
        clearAll,
      } as never,
      {
        clearCacheAndRenderedProjectClips,
        projectRenderStorage,
      },
    );

    await expect(service.status()).resolves.toMatchObject({
      projectRenders: {
        totalBytes: 9,
        reclaimableBytes: 6,
      },
    });

    await expect(
      service.clearAll({ includeRenderedProjectClips: false }),
    ).resolves.toMatchObject({
      entriesRemoved: 1,
      bytesFreed: 3,
      renderedProjectClips: { entriesRemoved: 0, bytesFreed: 0 },
    });
    await expect(
      service.clearAll({ includeRenderedProjectClips: true }),
    ).resolves.toMatchObject({
      entriesRemoved: 2,
      bytesFreed: 5,
      renderedProjectClips: { entriesRemoved: 1, bytesFreed: 2 },
    });
    expect(clearAll).toHaveBeenCalledOnce();
    expect(clearCacheAndRenderedProjectClips).toHaveBeenCalledOnce();
    expect(projectRenderStorage).toHaveBeenCalledOnce();
    await expect(service.clearAll({} as never)).rejects.toThrow();
  });
});

describe("project speech cache key planning", () => {
  it("changes identity for voice, speed, and pronunciation text and restores the original key on reversion", () => {
    const plan = createProjectSpeechCacheKeyPlanner({
      ...servicesRepository([connection, mlxService]),
      listGlobalLexicon: () => [],
    });
    const [original] = plan(input)!;
    expect(
      plan({
        ...input,
        speakerMappings: [{ ...input.speakerMappings[0]!, voiceId: "voice-b" }],
      }),
    ).not.toContain(original);
    expect(
      plan({
        ...input,
        speakerMappings: [{ ...input.speakerMappings[0]!, speed: 1.2 }],
      }),
    ).not.toContain(original);
    expect(
      plan({
        ...input,
        lexiconEntries: [
          {
            scope: "project",
            entryType: "exactTerm",
            displayText: "ETA",
            spokenText: "estimated time of arrival",
          },
        ],
      }),
    ).not.toContain(original);
    expect(plan(input)).toEqual([original]);
  });

  it("defers reconciliation while synthesis identity is unavailable", () => {
    const plan = createProjectSpeechCacheKeyPlanner({
      ...servicesRepository([{ ...connection, defaultModelId: null }]),
      listGlobalLexicon: () => [],
    });
    expect(plan(input)).toBeUndefined();
  });

  it("keeps the pre-service key for a Speaches speaker without a delivery", () => {
    // Arrange: a key computed with the format used before ADR 0003.
    const preServiceKey =
      "faa2e18d4c54ed4a23842e1048d15b03cb18a04b7712fb195bcba92bd0a529bc";
    const plan = createProjectSpeechCacheKeyPlanner({
      ...servicesRepository([connection, mlxService]),
      listGlobalLexicon: () => [],
    });

    // Act
    const keys = plan({
      ...input,
      scriptSource: "[speaker_teacher||calm] ETA improves.",
      speakerMappings: [
        { ...input.speakerMappings[0]!, serviceId: null, delivery: "steady" },
      ],
    });

    // Assert
    expect(keys).toEqual([preServiceKey]);
    expect(plan(input)).toEqual([preServiceKey]);
  });

  it("plans a speaker's own service and the delivery it receives", () => {
    // Arrange
    const plan = createProjectSpeechCacheKeyPlanner({
      ...servicesRepository([connection, mlxService]),
      listGlobalLexicon: () => [],
    });
    const mlxMapping = {
      ...input.speakerMappings[0]!,
      voiceId: "vivian",
      serviceId: "mlx-service",
      delivery: "nervous",
    };

    // Act
    const keys = plan({ ...input, speakerMappings: [mlxMapping] });
    const missing = plan({
      ...input,
      speakerMappings: [{ ...mlxMapping, serviceId: "removed" }],
    });

    // Assert
    expect(keys).toEqual([
      createSpeechCacheKey({
        adapterId: "mlx-audio-openai-compatible",
        adapterVersion: 1,
        serverIdentity: "http://127.0.0.1:9000",
        modelId: "qwen3-tts",
        voiceId: "vivian",
        speed: 1,
        text: "ETA improves.",
        responseFormat: "wav",
        instruct: "nervous",
      }),
    ]);
    expect(missing).toBeUndefined();
  });
});

describe("cached speech synthesis", () => {
  function passthroughCache() {
    const getOrCreate = vi.fn(
      async (
        key: Parameters<SpeechCache["getOrCreate"]>[0],
        _usage: unknown,
        synthesize: (text: string, signal: AbortSignal) => Promise<Uint8Array>,
      ) => {
        const bytes = await synthesize(key.text, new AbortController().signal);
        return {
          key: createSpeechCacheKey(key),
          status: "miss" as const,
          bytes,
          metadata: {} as never,
        };
      },
    );
    return { cache: { getOrCreate } as unknown as SpeechCache, getOrCreate };
  }

  it("sends a delivery as instruct to MLX Audio and keys the entry with it", async () => {
    // Arrange
    const { cache, getOrCreate } = passthroughCache();
    const synthesize = vi.fn<CachedSpeechSynthesisRunner>(async () => ({
      bytes: Uint8Array.from([1]),
      mimeType: "audio/wav" as const,
      attempts: 1,
    }));
    const speech = createCachedSpeechSynthesis({
      repository: servicesRepository([connection, mlxService]),
      cache,
      synthesize,
    });

    // Act
    await speech.synthesize({
      serviceId: "mlx-service",
      modelId: "qwen3-tts",
      voiceId: "vivian",
      speed: 1,
      text: "Hello.",
      delivery: "nervous",
      usage: {},
    });

    // Assert
    expect(synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "mlxAudio",
        baseUrl: "http://127.0.0.1:9000",
        instruct: "nervous",
      }),
    );
    expect(getOrCreate.mock.calls[0]?.[0]).toMatchObject({
      adapterId: "mlx-audio-openai-compatible",
      serverIdentity: "http://127.0.0.1:9000",
      instruct: "nervous",
    });
  });

  it("drops a delivery for Speaches and uses the first service when none is named", async () => {
    // Arrange
    const { cache, getOrCreate } = passthroughCache();
    const synthesize = vi.fn<CachedSpeechSynthesisRunner>(async () => ({
      bytes: Uint8Array.from([1]),
      mimeType: "audio/wav" as const,
      attempts: 1,
    }));
    const speech = createCachedSpeechSynthesis({
      repository: servicesRepository([connection, mlxService]),
      cache,
      synthesize,
    });

    // Act
    const result = await speech.synthesize({
      modelId: "model-a",
      voiceId: "voice-a",
      speed: 1,
      text: "ETA improves.",
      delivery: "nervous",
      usage: {},
    });

    // Assert
    expect(synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "speaches",
        baseUrl: "http://127.0.0.1:8000",
      }),
    );
    expect(synthesize.mock.calls[0]?.[0]).not.toHaveProperty("instruct");
    expect(getOrCreate.mock.calls[0]?.[0]).not.toHaveProperty("instruct");
    expect(result.key).toBe(
      "faa2e18d4c54ed4a23842e1048d15b03cb18a04b7712fb195bcba92bd0a529bc",
    );
  });

  it("names a service without an address by short name only", async () => {
    // Arrange
    const sentinel = "sentinel-synthesis-secret-91c2";
    const { cache } = passthroughCache();
    const speech = createCachedSpeechSynthesis({
      repository: servicesRepository([
        { ...connection, baseUrl: `http://${sentinel}.invalid` },
        { ...mlxService, baseUrl: null },
      ]),
      cache,
      synthesize: vi.fn(),
    });

    // Act
    const failure = (await speech
      .synthesize({
        serviceId: "mlx-service",
        modelId: "qwen3-tts",
        voiceId: "vivian",
        speed: 1,
        text: "Hello.",
        usage: {},
      })
      .catch((error: unknown) => error)) as Error;

    // Assert
    expect(failure.message).toBe(
      "The speech service mlx needs a server address.",
    );
    expect(JSON.stringify(failure)).not.toContain(sentinel);
  });
});
