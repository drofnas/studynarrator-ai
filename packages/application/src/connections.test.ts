import { describe, expect, it, vi } from "vitest";
import {
  SpeechBackendConnectionSchema,
  type ConnectionTestSummary,
  type SpeechBackendConnection,
  type SpeechBackendConnectionAuthoring,
  type SpeechCatalog,
  type SpeechServiceCreateInput,
  type SpeechServiceReorderInput,
  type SpeechServiceUpdateInput,
  type VoiceCatalog,
  type VoiceCatalogAuthoring,
} from "@studynarrator/shared-types";
import { SpeachesCatalogError } from "@studynarrator/speaches-adapter";
import {
  ConnectionCatalogError,
  classifyEndpoint,
  createConnectionService,
  createSpeechServiceService,
  createVoiceCatalogService,
  type ConnectionCatalogRunner,
  type ConnectionRepository,
  type SpeechServiceManagementRepository,
} from "./connections.js";
import { APPLICATION_SERVICE_MANIFEST } from "./serviceManifest.js";

const timestamp = "2026-08-12T12:00:00.000Z";
const connected: ConnectionTestSummary = {
  schemaVersion: 1,
  overall: "connected",
  testedAt: timestamp,
  httpStatus: 200,
  stages: [
    "url",
    "dns",
    "tcp",
    "http",
    "authentication",
    "model",
    "voice",
    "audio",
  ].map((stage) => ({
    stage: stage as ConnectionTestSummary["stages"][number]["stage"],
    status: "pass" as const,
    code: `${stage}-pass`,
    message: "Passed.",
    durationMs: 1,
  })),
  availableModelIds: ["model"],
  availableVoiceIds: ["voice"],
};

class MemoryRepository implements ConnectionRepository {
  setup = { onboardingCompletedAt: null as string | null };
  connection = SpeechBackendConnectionSchema.parse({
    serviceId: "speaches",
    shortName: "speaches",
    position: 0,
    backendId: "speaches",
    baseUrl: null,
    suppliedUrlForm: "unconfigured",
    configured: false,
    defaultModelId: null,
    defaultVoiceId: null,
    timeoutSeconds: 120,
    retryCount: 2,
    responseFormat: "wav",
    lastTestedAt: null,
    lastSuccessfulTestAt: null,
    lastTestSummary: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  overrides = new Map<string, VoiceCatalog>();

  getSpeechBackendConnection() {
    return this.connection;
  }
  replaceSpeechBackendConnection(
    input: SpeechBackendConnectionAuthoring,
    suppliedUrlForm: "root" | "v1" | "unconfigured",
  ) {
    this.connection = {
      ...this.connection,
      ...input,
      suppliedUrlForm,
      configured:
        input.baseUrl !== null &&
        input.defaultModelId !== null &&
        input.defaultVoiceId !== null,
      timeoutSeconds: input.timeoutSeconds ?? 120,
      retryCount: input.retryCount ?? 2,
      responseFormat: "wav",
      updatedAt: timestamp,
    };
    return this.connection;
  }
  recordConnectionTest(summary: ConnectionTestSummary) {
    this.connection = {
      ...this.connection,
      lastTestedAt: summary.testedAt,
      lastSuccessfulTestAt:
        summary.overall === "connected"
          ? summary.testedAt
          : this.connection.lastSuccessfulTestAt,
      lastTestSummary: summary,
    };
    return this.connection;
  }
  getConnectionSetup() {
    return { ...this.setup };
  }
  completeConnectionOnboarding() {
    this.setup.onboardingCompletedAt = timestamp;
    return this.getConnectionSetup();
  }
  getVoiceCatalogOverrides(modelId: string): VoiceCatalog {
    return (
      this.overrides.get(modelId) ?? {
        schemaVersion: 1 as const,
        modelId,
        entries: [],
      }
    );
  }
  replaceVoiceCatalogOverrides(input: VoiceCatalogAuthoring): VoiceCatalog {
    const catalog: VoiceCatalog = {
      schemaVersion: 1,
      modelId: input.modelId,
      entries: input.entries.map((entry) => ({
        voiceId: entry.voiceId,
        label: entry.label,
        enabled: entry.enabled ?? true,
        favorite: entry.favorite ?? false,
        language: entry.language ?? null,
        locale: entry.locale ?? null,
        accent: entry.accent ?? null,
        category: entry.category ?? null,
        style: entry.style ?? null,
        sampleText: entry.sampleText ?? null,
      })),
    };
    this.overrides.set(input.modelId, catalog);
    return catalog;
  }
}

function service(
  repository: MemoryRepository,
  discoverCatalog: (
    input: Parameters<ConnectionCatalogRunner>[0],
  ) => Promise<SpeechCatalog> = vi.fn(async () => ({
    schemaVersion: 1 as const,
    models: [
      {
        modelId: "model",
        voices: [
          { voiceId: "voice", name: "Voice", language: null, gender: null },
        ],
      },
    ],
  })),
) {
  return createConnectionService({
    repository,
    context: {
      client: "electron",
      nodeVersion: "26.0.0",
      electronVersion: "43.3.0",
    },
    diagnose: vi.fn(async () => ({ normalizedUrl: null, summary: connected })),
    discoverCatalog,
  });
}

describe("connection service", () => {
  it("executes every singular connection and voice-catalog service method", async () => {
    const repository = new MemoryRepository();
    const connection = service(repository);
    expect(
      Object.keys(connection)
        .map((key) => `connection.${key}`)
        .sort(),
    ).toEqual(
      APPLICATION_SERVICE_MANIFEST.filter((path) =>
        path.startsWith("connection."),
      ).sort(),
    );
    await connection.update({
      baseUrl: "http://127.0.0.1:8000/v1",
      defaultModelId: "model",
      defaultVoiceId: "voice",
    });
    await expect(connection.get()).resolves.toMatchObject({
      baseUrl: "http://127.0.0.1:8000",
      configured: true,
    });
    await expect(
      connection.discoverSpeechCatalog({ baseUrl: "http://127.0.0.1:8000/v1" }),
    ).resolves.toMatchObject({ models: [{ modelId: "model" }] });
    await expect(connection.test()).resolves.toEqual(connected);
    await expect(connection.exportDiagnostics()).resolves.toMatchObject({
      endpointClass: "loopback",
    });
    await expect(connection.completeOnboarding()).resolves.toMatchObject({
      onboardingCompletedAt: timestamp,
      client: "electron",
    });

    const catalog = createVoiceCatalogService({
      repository,
      bundledCatalogs: new Map(),
    });
    await catalog.replace({
      schemaVersion: 1,
      modelId: "model",
      entries: [
        {
          voiceId: "voice",
          label: "Voice",
          enabled: false,
          favorite: true,
          language: null,
          locale: null,
          accent: null,
          category: null,
          style: null,
          sampleText: null,
        },
      ],
    });
    await expect(catalog.get("model")).resolves.toMatchObject({
      entries: [{ voiceId: "voice", enabled: false, favorite: true }],
    });
  });

  it("discovers a draft without persisting it and preserves response order", async () => {
    const repository = new MemoryRepository();
    const discover = vi.fn(async () => ({
      schemaVersion: 1 as const,
      models: [
        {
          modelId: "second-by-name",
          voices: [
            { voiceId: "z-voice", name: null, language: null, gender: null },
          ],
        },
        {
          modelId: "first-by-name",
          voices: [
            { voiceId: "a-voice", name: null, language: null, gender: null },
          ],
        },
      ],
    }));
    const connection = service(repository, discover);
    const before = JSON.stringify(repository.connection);
    const result = await connection.discoverSpeechCatalog({
      baseUrl: "http://127.0.0.1:8000/v1",
      timeoutSeconds: 15,
      retryCount: 1,
    });
    expect(result.models.map(({ modelId }) => modelId)).toEqual([
      "second-by-name",
      "first-by-name",
    ]);
    expect(result.models[0]?.voices[0]?.voiceId).toBe("z-voice");
    expect(JSON.stringify(repository.connection)).toBe(before);
    expect(discover).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: "http://127.0.0.1:8000" }),
    );
  });

  it("reports empty catalogs and allows explicit offline onboarding", async () => {
    const repository = new MemoryRepository();
    const connection = service(
      repository,
      vi.fn(async () => ({ schemaVersion: 1 as const, models: [] })),
    );
    await expect(
      connection.discoverSpeechCatalog({ baseUrl: "http://127.0.0.1:8000" }),
    ).rejects.toMatchObject({ code: "CONNECTION_CATALOG_EMPTY" });
    await expect(connection.completeOnboarding()).resolves.toMatchObject({
      onboardingCompletedAt: timestamp,
    });
    expect(ConnectionCatalogError).toBeDefined();
  });

  it("names the service kind in catalog discovery errors", async () => {
    const repository = new MemoryRepository();
    const empty = service(
      repository,
      vi.fn(async () => ({ schemaVersion: 1 as const, models: [] })),
    );
    await expect(
      empty.discoverSpeechCatalog({
        kind: "mlxAudio",
        baseUrl: "http://127.0.0.1:8000",
      }),
    ).rejects.toThrow(
      "This MLX Audio server did not report any speech models.",
    );
    const unavailable = service(
      repository,
      vi.fn(async () => {
        throw new SpeachesCatalogError("unavailable", "upstream detail", true);
      }),
    );
    await expect(
      unavailable.discoverSpeechCatalog({
        kind: "mlxAudio",
        baseUrl: "http://127.0.0.1:8000",
      }),
    ).rejects.toThrow(
      "The MLX Audio server is unavailable. Check its address and try again.",
    );
    await expect(
      unavailable.discoverSpeechCatalog({ baseUrl: "http://127.0.0.1:8000" }),
    ).rejects.toThrow(
      "The Speaches server is unavailable. Check its address and try again.",
    );
  });

  it("normalizes URLs and emits redacted diagnostics", async () => {
    const repository = new MemoryRepository();
    const connection = service(repository);
    const updated = await connection.update({
      baseUrl: "http://127.0.0.1:8000/v1",
      defaultModelId: "model",
      defaultVoiceId: "voice",
    });
    expect(updated.baseUrl).toBe("http://127.0.0.1:8000");
    await connection.test();
    const exported = await connection.exportDiagnostics();
    expect(JSON.stringify(exported)).not.toContain("127.0.0.1");
  });
});

describe("endpoint redaction", () => {
  it.each([
    ["http://127.0.0.1:8000", "loopback"],
    ["http://localhost:8000", "loopback"],
    ["http://192.168.1.20:8000", "private"],
    ["http://speaches.home.arpa:8000", "private"],
    ["https://speech.example.test", "public"],
    [null, "unconfigured"],
  ] as const)(
    "classifies %s without returning a hostname",
    (url, classification) => {
      expect(classifyEndpoint(url)).toBe(classification);
    },
  );
});

class MemorySpeechServiceRepository implements SpeechServiceManagementRepository {
  services: SpeechBackendConnection[] = [
    { ...new MemoryRepository().connection },
  ];
  writes: Array<{ serviceId: string; suppliedUrlForm: string }> = [];
  private next = 1;

  private conflict(message: string) {
    return Object.assign(new Error(message), { code: "PERSISTENCE_CONFLICT" });
  }
  private renumber() {
    this.services = this.services.map((service, position) => ({
      ...service,
      position,
    }));
  }
  listSpeechServices() {
    return this.services.map((service) => ({ ...service }));
  }
  getSpeechService(serviceId: string) {
    const service = this.services.find(
      (candidate) => candidate.serviceId === serviceId,
    );
    if (!service)
      throw Object.assign(new Error("The speech service was not found."), {
        code: "PERSISTENCE_NOT_FOUND",
      });
    return { ...service };
  }
  createSpeechService(
    input: SpeechServiceCreateInput,
    suppliedUrlForm: "root" | "v1" | "unconfigured",
  ) {
    if (this.services.some(({ shortName }) => shortName === input.shortName))
      throw this.conflict("Duplicate short name.");
    const serviceId = `00000000-0000-4000-8000-00000000000${String(this.next++)}`;
    this.services.push(
      SpeechBackendConnectionSchema.parse({
        ...this.services[0],
        serviceId,
        shortName: input.shortName,
        backendId: input.kind,
        baseUrl: input.baseUrl ?? null,
        suppliedUrlForm,
        configured: false,
        defaultModelId: input.defaultModelId ?? null,
        defaultVoiceId: input.defaultVoiceId ?? null,
        lastTestSummary: null,
        lastTestedAt: null,
        lastSuccessfulTestAt: null,
      }),
    );
    this.renumber();
    this.writes.push({ serviceId, suppliedUrlForm });
    return this.getSpeechService(serviceId);
  }
  replaceSpeechService(
    serviceId: string,
    input: SpeechServiceUpdateInput,
    suppliedUrlForm: "root" | "v1" | "unconfigured",
  ) {
    const service = this.getSpeechService(serviceId);
    if (
      this.services.some(
        (candidate) =>
          candidate.shortName === input.shortName &&
          candidate.serviceId !== serviceId,
      )
    )
      throw this.conflict("Duplicate short name.");
    this.services = this.services.map((candidate) =>
      candidate.serviceId === serviceId
        ? {
            ...service,
            shortName: input.shortName,
            baseUrl: input.baseUrl ?? null,
            suppliedUrlForm,
            defaultModelId: input.defaultModelId ?? null,
            defaultVoiceId: input.defaultVoiceId ?? null,
          }
        : candidate,
    );
    this.writes.push({ serviceId, suppliedUrlForm });
    return this.getSpeechService(serviceId);
  }
  deleteSpeechService(serviceId: string) {
    this.getSpeechService(serviceId);
    if (this.services.length === 1)
      throw this.conflict("At least one speech service must remain.");
    this.services = this.services.filter(
      (candidate) => candidate.serviceId !== serviceId,
    );
    this.renumber();
    return this.listSpeechServices();
  }
  reorderSpeechServices(input: SpeechServiceReorderInput) {
    if (input.serviceIds.length !== this.services.length)
      throw this.conflict("Incomplete order.");
    this.services = input.serviceIds.map((id) => this.getSpeechService(id));
    this.renumber();
    return this.listSpeechServices();
  }
  recordSpeechServiceTest(serviceId: string, summary: ConnectionTestSummary) {
    this.services = this.services.map((candidate) =>
      candidate.serviceId === serviceId
        ? {
            ...candidate,
            lastTestedAt: summary.testedAt,
            lastTestSummary: summary,
          }
        : candidate,
    );
    return this.getSpeechService(serviceId);
  }
}

function speechServiceService(repository: MemorySpeechServiceRepository) {
  const diagnose = vi.fn(async (_input: { kind?: string | undefined }) => ({
    normalizedUrl: null,
    summary: connected,
  }));
  return {
    diagnose,
    client: createSpeechServiceService({
      repository,
      context: { client: "web", nodeVersion: "26.0.0", electronVersion: null },
      diagnose,
    }),
  };
}

describe("speech service management", () => {
  it("executes every speech service method listed in the manifest", async () => {
    const repository = new MemorySpeechServiceRepository();
    const { client, diagnose } = speechServiceService(repository);
    expect(
      Object.keys(client)
        .map((key) => `speechServices.${key}`)
        .sort(),
    ).toEqual(
      APPLICATION_SERVICE_MANIFEST.filter((path) =>
        path.startsWith("speechServices."),
      ).sort(),
    );

    const created = await client.create({
      kind: "mlxAudio",
      shortName: " MLX ",
      baseUrl: "http://127.0.0.1:8001/v1",
      defaultModelId: "mlx-model",
      defaultVoiceId: "vivian",
    });
    expect(created).toMatchObject({
      shortName: "mlx",
      backendId: "mlxAudio",
      baseUrl: "http://127.0.0.1:8001",
      suppliedUrlForm: "v1",
      position: 1,
    });
    const updated = await client.update(created.serviceId, {
      shortName: "qwen",
      baseUrl: "http://127.0.0.1:8001",
      defaultModelId: "mlx-model",
      defaultVoiceId: "ryan",
    });
    expect(updated).toMatchObject({
      shortName: "qwen",
      suppliedUrlForm: "root",
    });
    await expect(client.list()).resolves.toHaveLength(2);
    const reordered = await client.reorder({
      serviceIds: [created.serviceId, "speaches"],
    });
    expect(reordered.map(({ serviceId }) => serviceId)).toEqual([
      created.serviceId,
      "speaches",
    ]);
    await expect(client.test(created.serviceId)).resolves.toEqual(connected);
    expect(diagnose).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "mlxAudio",
        baseUrl: "http://127.0.0.1:8001",
        modelId: "mlx-model",
        voiceId: "ryan",
      }),
    );
    const diagnostics = await client.exportDiagnostics(created.serviceId);
    expect(diagnostics).toMatchObject({
      endpointClass: "loopback",
      modelId: "mlx-model",
    });
    expect(JSON.stringify(diagnostics)).not.toContain("127.0.0.1");
    await expect(client.remove(created.serviceId)).resolves.toMatchObject([
      { serviceId: "speaches", position: 0 },
    ]);
  });

  it("keeps stable persistence error codes and rejects malformed input", async () => {
    const repository = new MemorySpeechServiceRepository();
    const { client } = speechServiceService(repository);
    await expect(client.remove("speaches")).rejects.toMatchObject({
      code: "PERSISTENCE_CONFLICT",
    });
    await expect(
      client.create({
        kind: "speaches",
        shortName: "speaches",
        baseUrl: null,
        defaultModelId: null,
        defaultVoiceId: null,
      }),
    ).rejects.toMatchObject({ code: "PERSISTENCE_CONFLICT" });
    await expect(client.test("unknown")).rejects.toMatchObject({
      code: "PERSISTENCE_NOT_FOUND",
    });
    await expect(client.exportDiagnostics("speaches")).rejects.toMatchObject({
      code: "CONNECTION_CONFIGURATION",
    });
    await expect(client.remove("../escape")).rejects.toHaveProperty("issues");
    await expect(
      client.create({
        kind: "speaches",
        shortName: "with space",
        baseUrl: null,
        defaultModelId: null,
        defaultVoiceId: null,
      }),
    ).rejects.toHaveProperty("issues");
    await expect(
      client.update("speaches", {
        shortName: "speaches",
        baseUrl: null,
        defaultModelId: null,
        defaultVoiceId: null,
        apiKey: "test-secret-must-not-appear",
      } as never),
    ).rejects.toHaveProperty("issues");
    expect(repository.writes).toHaveLength(0);
  });

  it("tests the first service with its kind through the legacy connection API", async () => {
    const repository = new MemoryRepository();
    repository.connection = { ...repository.connection, backendId: "mlxAudio" };
    const diagnose = vi.fn(async () => ({
      normalizedUrl: null,
      summary: connected,
    }));
    const connection = createConnectionService({
      repository,
      context: { client: "web", nodeVersion: "26.0.0", electronVersion: null },
      diagnose,
    });
    await connection.test();
    expect(diagnose).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "mlxAudio" }),
    );
  });

  it("discovers a catalog with the requested kind", async () => {
    const discover = vi.fn(
      async (_input: Parameters<ConnectionCatalogRunner>[0]) => ({
        schemaVersion: 1 as const,
        models: [{ modelId: "model", voices: [] }],
      }),
    );
    const connection = service(new MemoryRepository(), discover);
    await connection.discoverSpeechCatalog({
      kind: "mlxAudio",
      baseUrl: "http://127.0.0.1:8001",
    });
    await connection.discoverSpeechCatalog({
      baseUrl: "http://127.0.0.1:8000",
    });
    expect(discover.mock.calls.map(([input]) => input.kind)).toEqual([
      "mlxAudio",
      "speaches",
    ]);
  });
});
