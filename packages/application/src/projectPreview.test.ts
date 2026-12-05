import { describe, expect, it, vi } from "vitest";
import type { CachedSpeechResult } from "@studynarrator/rendering";
import type { SpeechBackendConnection } from "@studynarrator/shared-types";
import {
  createProjectPreviewService,
  type ProjectPreviewRepository,
} from "./projectPreview.js";
import {
  createSpeechCacheService,
  type CachedSpeechSynthesis,
} from "./cachedSpeech.js";
import { APPLICATION_SERVICE_MANIFEST } from "./serviceManifest.js";

const timestamp = "2026-08-13T12:00:00.000Z";
const projectId = "00000000-0000-4000-8000-000000000001";
const connection: SpeechBackendConnection = {
  serviceId: "speaches",
  shortName: "speaches",
  position: 0,
  backendId: "speaches",
  baseUrl: "http://127.0.0.1:8000",
  suppliedUrlForm: "root" as const,
  configured: true,
  defaultModelId: "model",
  defaultVoiceId: "voice-default",
  timeoutSeconds: 12,
  retryCount: 0,
  responseFormat: "wav" as const,
  lastTestedAt: null,
  lastSuccessfulTestAt: null,
  lastTestSummary: null,
  createdAt: timestamp,
  updatedAt: timestamp,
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
const project = {
  contractVersion: 1 as const,
  id: projectId,
  name: "Preview project",
  description: "",
  scriptSource:
    "[speaker_teacher] SQL indexes.\n\n[pause_short]\n\nSecond line.",
  scriptHash: "a".repeat(64),
  speakerMappings: [
    {
      speakerId: "teacher",
      displayName: "Teacher",
      voiceId: "voice-teacher",
      speed: 1.2,
      gainDb: 3,
      roleDescription: "",
      sampleText: "",
    },
  ],
  lexiconEntries: [
    {
      id: "project-sql",
      scope: "project" as const,
      entryType: "exactTerm" as const,
      displayText: "SQL",
      spokenText: "sequel",
      caseSensitive: false,
      wholeWord: true,
      priority: 0,
      enabled: true,
      notes: "",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ],
  createdAt: timestamp,
  updatedAt: timestamp,
};

function repository(
  services: SpeechBackendConnection[] = [connection, mlxService],
): ProjectPreviewRepository {
  return {
    getProject: vi.fn(() => project),
    listGlobalLexicon: vi.fn(() => []),
    listSpeechServices: vi.fn(() => services),
    getSpeechService: vi.fn((serviceId: string) => {
      const service = services.find(
        (candidate) => candidate.serviceId === serviceId,
      );
      if (!service) throw new Error("The speech service was not found.");
      return service;
    }),
    getVoiceCatalogOverrides: vi.fn(() => ({
      schemaVersion: 1,
      modelId: "model",
      entries: [
        {
          voiceId: "voice-teacher",
          label: "Teacher Voice",
          enabled: true,
          favorite: false,
          language: null,
          locale: null,
          accent: null,
          category: null,
          style: null,
          sampleText: null,
        },
      ],
    })),
  } as unknown as ProjectPreviewRepository;
}

function cached(bytes = Uint8Array.from([1, 2, 3])): CachedSpeechResult {
  return {
    key: "a".repeat(64),
    status: "miss",
    bytes,
    metadata: {
      schemaVersion: 1,
      normalizationVersion: 1,
      chunkingVersion: 1,
      adapterId: "adapter",
      adapterVersion: 1,
      serverIdentityHash: "b".repeat(64),
      modelId: "model",
      voiceId: "voice-teacher",
      speed: 1.2,
      textHash: "c".repeat(64),
      responseFormat: "wav",
      key: "a".repeat(64),
      audioChecksum: "d".repeat(64),
      byteLength: bytes.byteLength,
      createdAt: timestamp,
      lastUsedAt: timestamp,
      projectIds: [projectId],
      scratchpadUsed: false,
    },
  };
}

describe("project preview service", () => {
  it("matches the project preview and speech cache application-service manifests", () => {
    const preview = createProjectPreviewService({
      repository: repository(),
      speech: { synthesize: vi.fn() },
    });
    const cache = createSpeechCacheService({
      status: vi.fn(async () => ({
        entryCount: 0,
        totalBytes: 0,
        lastUsedAt: null,
        sessionHits: 0,
        sessionMisses: 0,
        sessionWrites: 0,
        sessionCorruptMisses: 0,
        inFlight: 0,
      })),
      clearAll: vi.fn(async () => ({ entriesRemoved: 0, bytesFreed: 0 })),
      clearProject: vi.fn(async () => ({ entriesRemoved: 0, bytesFreed: 0 })),
      clearEntry: vi.fn(async () => ({ entriesRemoved: 0, bytesFreed: 0 })),
      retainScratchpad: vi.fn(async () => ({
        entriesRemoved: 0,
        bytesFreed: 0,
      })),
    } as never);
    expect(Object.keys(preview).map((key) => `projectPreview.${key}`)).toEqual(
      APPLICATION_SERVICE_MANIFEST.filter((path) =>
        path.startsWith("projectPreview."),
      ),
    );
    expect(Object.keys(cache).map((key) => `speechCache.${key}`)).toEqual(
      APPLICATION_SERVICE_MANIFEST.filter((path) =>
        path.startsWith("speechCache."),
      ),
    );
  });

  it("recomputes and synthesizes the selected speech segment with cache metadata", async () => {
    const store = repository();
    const speech = { synthesize: vi.fn(async () => cached()) };
    const service = createProjectPreviewService({
      repository: store,
      speech,
      createId: () => "00000000-0000-4000-8000-000000000002",
      now: () => new Date(timestamp),
    });
    const result = await service.preview(projectId, {
      mode: "segment",
      nodeOrdinal: 1,
    });
    expect(speech.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "model",
        voiceId: "voice-teacher",
        speed: 1.2,
        text: "sequel indexes.",
        usage: { projectId },
      }),
    );
    expect(result).toMatchObject({
      projectId,
      mode: "segment",
      nodeOrdinal: 1,
      speakerId: "teacher",
      voiceLabel: "Teacher Voice",
      originalText: "SQL indexes.",
      transformedText: "sequel indexes.",
      cache: { status: "miss" },
      audio: { base64: "AQID", byteLength: 3 },
    });
    expect(store.getProject).toHaveBeenCalledTimes(1);
  });

  it("uses the connection default for a System narrator pronunciation sample", async () => {
    const speech = {
      synthesize: vi.fn(async () => ({
        ...cached(),
        metadata: { ...cached().metadata, voiceId: "voice-default", speed: 1 },
      })),
    };
    const service = createProjectPreviewService({
      repository: repository(),
      speech,
    });
    const result = await service.preview(projectId, {
      mode: "pronunciation",
      text: "SQL sample.",
    });
    expect(speech.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        voiceId: "voice-default",
        speed: 1,
        text: "sequel sample.",
      }),
    );
    expect(result).toMatchObject({
      mode: "pronunciation",
      nodeOrdinal: null,
      sourceRange: null,
      speakerId: "narrator",
      voiceId: "voice-default",
    });
  });

  it("uses a configured narrator voice at one-times speed", async () => {
    const store = repository();
    vi.mocked(store.getProject).mockReturnValue({
      ...project,
      speakerMappings: [
        {
          speakerId: "narrator",
          displayName: "System narrator",
          voiceId: "voice-narrator",
          speed: 1.8,
          gainDb: 0,
          roleDescription: "",
          sampleText: "",
        },
      ],
    });
    const speech = {
      synthesize: vi.fn(async () => ({
        ...cached(),
        metadata: { ...cached().metadata, voiceId: "voice-narrator", speed: 1 },
      })),
    };
    const service = createProjectPreviewService({ repository: store, speech });
    await service.preview(projectId, {
      mode: "pronunciation",
      text: "System sample.",
      speakerId: "narrator",
    });
    expect(speech.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({ voiceId: "voice-narrator", speed: 1 }),
    );
  });

  it("rejects pause rows and control-bearing pronunciation samples without synthesis", async () => {
    const speech = { synthesize: vi.fn() };
    const service = createProjectPreviewService({
      repository: repository(),
      speech,
    });
    await expect(
      service.preview(projectId, { mode: "segment", nodeOrdinal: 3 }),
    ).rejects.toMatchObject({ code: "PROJECT_PREVIEW_INVALID_SEGMENT" });
    await expect(
      service.preview(projectId, {
        mode: "pronunciation",
        text: "[pause_short]",
      }),
    ).rejects.toMatchObject({ code: "PROJECT_PREVIEW_INVALID_SEGMENT" });
    for (const text of [
      "[speaker_teacher] Sample.",
      "Sample [speaker_teacher|af_heart] with a voice hint.",
    ])
      await expect(
        service.preview(projectId, { mode: "pronunciation", text }),
      ).rejects.toMatchObject({ code: "PROJECT_PREVIEW_INVALID_SEGMENT" });
    expect(speech.synthesize).not.toHaveBeenCalled();
  });
  it("previews a segment on the speaker's service with the delivery it supports", async () => {
    // Arrange
    const store = repository();
    vi.mocked(store.getProject).mockReturnValue({
      ...project,
      scriptSource: "[speaker_teacher||whispering] SQL indexes.",
      speakerMappings: [
        {
          ...project.speakerMappings[0]!,
          voiceId: "vivian",
          serviceId: "mlx-service",
          delivery: "calm",
        },
      ],
    });
    const speech = { synthesize: vi.fn(async () => cached()) };
    const service = createProjectPreviewService({ repository: store, speech });

    // Act
    const result = await service.preview(projectId, {
      mode: "segment",
      nodeOrdinal: 1,
    });

    // Assert
    expect(speech.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceId: "mlx-service",
        modelId: "qwen3-tts",
        voiceId: "vivian",
        delivery: "whispering",
      }),
    );
    expect(result).toMatchObject({ modelId: "qwen3-tts", voiceId: "vivian" });
    expect(store.getVoiceCatalogOverrides).toHaveBeenCalledWith("qwen3-tts");
  });

  it("previews an unmapped speaker on the first service without a Speaches delivery", async () => {
    // Arrange
    const store = repository();
    vi.mocked(store.getProject).mockReturnValue({
      ...project,
      scriptSource: "[speaker_teacher||whispering] SQL indexes.",
    });
    const speech = {
      synthesize: vi.fn<CachedSpeechSynthesis["synthesize"]>(async () =>
        cached(),
      ),
    };
    const service = createProjectPreviewService({ repository: store, speech });

    // Act
    await service.preview(projectId, { mode: "segment", nodeOrdinal: 1 });

    // Assert
    expect(speech.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({ serviceId: "speaches", modelId: "model" }),
    );
    expect(speech.synthesize.mock.calls[0]?.[0]).not.toHaveProperty("delivery");
  });

  it("names an unconfigured speaker service without leaking its address", async () => {
    // Arrange
    const sentinel = "sentinel-preview-secret-55d1";
    const store = repository([
      connection,
      {
        ...mlxService,
        baseUrl: `http://${sentinel}.invalid:9000`,
        defaultModelId: null,
      },
    ]);
    vi.mocked(store.getProject).mockReturnValue({
      ...project,
      speakerMappings: [
        { ...project.speakerMappings[0]!, serviceId: "mlx-service" },
      ],
    });
    const speech = { synthesize: vi.fn() };
    const service = createProjectPreviewService({ repository: store, speech });

    // Act
    const failure = (await service
      .preview(projectId, { mode: "segment", nodeOrdinal: 1 })
      .catch((error: unknown) => error)) as Error;

    // Assert
    expect(failure).toMatchObject({
      code: "PROJECT_PREVIEW_CONFIGURATION",
      message: "Choose a speech model for the speech service mlx.",
    });
    expect(JSON.stringify(failure)).not.toContain(sentinel);
    expect(failure.message).not.toContain(sentinel);
    expect(speech.synthesize).not.toHaveBeenCalled();
  });
});
