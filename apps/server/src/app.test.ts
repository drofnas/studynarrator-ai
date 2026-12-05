import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RenderDiskSpaceError,
  createConnectionService,
  createPersistenceService,
  createScriptGenerationService,
  createSpeechServiceService,
  createSystemService,
  createUnavailablePersistenceService,
  createVoiceCatalogService,
  type DiagnosticsContext,
  type RenderService,
} from "@studynarrator/application";
import {
  BackupRestoreError,
  openStudyNarratorRepository,
  type DatabaseConstructor,
} from "@studynarrator/persistence";
import {
  BoundaryErrorSchema,
  DEFAULT_SYSTEM_TIMING,
  GlobalLexiconStateSchema,
  HealthSchema,
  PersistenceBackupCollectionSchema,
  PersistenceBackupRestoreResultSchema,
  RetentionReclaimPreviewSchema,
  RetentionReclaimResultSchema,
  RetentionSettingsSchema,
  RetentionUsageSchema,
  ProjectDetailSchema,
  ProjectPreviewResultSchema,
  ProjectSummaryCollectionSchema,
  RenderEstimateContextResultSchema,
  RenderJobSchema,
  RuntimeSchema,
  SpeechCacheCleanupResultSchema,
  SpeechCacheStatusSchema,
  SpeechCatalogSchema,
  SpeechBackendConnectionSchema,
  SpeechServiceCollectionSchema,
  ConnectionTestSummarySchema,
  RedactedConnectionDiagnosticsSchema,
  SystemDiagnosticsSchema,
  type RenderJob,
} from "@studynarrator/shared-types";
import { attachStaticWebApplication, createExpressApp } from "./app.js";
import { REST_API_MANIFEST } from "./apiManifest.js";

const context: DiagnosticsContext = {
  client: "web",
  distribution: "development-web",
  transport: "rest",
  runtimeName: "node",
  runtimeVersion: "26.7.0",
  electronVersion: null,
  platform: "darwin",
  architecture: "arm64",
  dataDirectory: "/tmp/studynarrator",
  sourceRevision: "test-revision",
};

const WEB_SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy":
    "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
  "x-xss-protection": "0",
} as const;

const openServers = new Set<Server>();
const openServices = new Set<{ close(): void }>();

async function listen(
  app: ReturnType<typeof createExpressApp>,
): Promise<Server> {
  const server = createServer(app);
  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error) => rejectListen(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolveListen();
    });
  });
  openServers.add(server);
  return server;
}

function serverUrl(server: Server, path: string): string {
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected the test server to listen on TCP.");
  return `http://127.0.0.1:${String(address.port)}${path}`;
}

async function openEventStream(
  server: Server,
  path: string,
  signal?: AbortSignal,
) {
  const response = await fetch(serverUrl(server, path), {
    ...(signal ? { signal } : {}),
    headers: { accept: "text/event-stream" },
  });
  if (!response.body) throw new Error("Expected an SSE response body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const readNext = async (): Promise<boolean> => {
    const result = await reader.read();
    if (result.done) {
      text += decoder.decode();
      return false;
    }
    text += decoder.decode(result.value, { stream: true });
    return true;
  };
  return {
    response,
    async readUntil(fragment: string): Promise<string> {
      while (!text.includes(fragment)) {
        if (!(await readNext()))
          throw new Error(`SSE stream ended before ${fragment}.`);
      }
      return text;
    },
    async readToEnd(): Promise<string> {
      while (await readNext()) {
        // Read until the server closes the terminal stream.
      }
      return text;
    },
  };
}

function renderJobInState(
  job: RenderJob,
  state: RenderJob["state"],
): RenderJob {
  const terminal =
    state === "complete" || state === "failed" || state === "canceled";
  return RenderJobSchema.parse({
    ...job,
    state,
    progress: { ...job.progress, phase: state },
    error:
      state === "failed"
        ? {
            code: "RENDER_SYNTHESIS_FAILED",
            message: "Speech generation failed for the current segment.",
            retryable: true,
            phase: "synthesizing",
            entryOrdinal: null,
            chunkOrdinal: null,
            sourceRange: null,
            speakerId: null,
            voiceId: null,
          }
        : null,
    startedAt: state === "queued" ? null : job.startedAt,
    finishedAt: terminal ? job.finishedAt : null,
  });
}

function observedRenderService(
  base: RenderService,
  initial: RenderJob,
  reconcileAfterSubscribe?: RenderJob,
) {
  let current = initial;
  let observer: ((job: RenderJob) => void) | undefined;
  let resolveUnsubscribed: (() => void) | undefined;
  const unsubscribed = new Promise<void>((resolve) => {
    resolveUnsubscribed = resolve;
  });
  const unsubscribe = vi.fn(() => {
    observer = undefined;
    resolveUnsubscribed?.();
  });
  const get = vi.fn(async () => current);
  const subscribe = vi.fn(
    (_renderId: string, callback: (job: RenderJob) => void) => {
      observer = callback;
      if (reconcileAfterSubscribe) current = reconcileAfterSubscribe;
      return unsubscribe;
    },
  );
  const service: RenderService = { ...base, get, subscribe };
  return {
    service,
    get,
    subscribe,
    unsubscribe,
    unsubscribed,
    publish(job: RenderJob) {
      current = job;
      if (!observer) throw new Error("Expected an active render observer.");
      observer(job);
    },
  };
}

afterEach(async () => {
  await Promise.all(
    [...openServers].map(
      async (server) =>
        await new Promise<void>((resolveClose, rejectClose) => {
          server.close((error) => {
            if (error) rejectClose(error);
            else resolveClose();
          });
        }),
    ),
  );
  openServers.clear();
  for (const service of openServices) service.close();
  openServices.clear();
});

async function fixture(logger?: {
  error(bindings: Record<string, unknown>, message: string): void;
}) {
  const databasePath = join(
    mkdtempSync(join(tmpdir(), "studynarrator-server-")),
    "app.sqlite",
  );
  const repository = await openStudyNarratorRepository({
    Database: Database as unknown as DatabaseConstructor,
    databasePath,
  });
  const service = createSystemService({
    repository,
    ffmpegProbe: {
      run: async () => ({
        status: "pass",
        executable: "ffmpeg",
        version: "ffmpeg version test",
      }),
    },
  });
  const persistence = createPersistenceService(repository, {
    backups: {
      list: async () => [],
      restore: async (input) => ({
        restoredFrom: input.backupPath,
        safetyCopyPath:
          "/tmp/backups/pre-restore-2026-08-12T12-00-00-000Z.sqlite",
      }),
    },
    retention: {
      usage: async () => ({
        speechCache: { entries: 0, bytes: 0 },
        jobSnapshots: { entries: 0, bytes: 0 },
        renderArtifacts: { entries: 0, bytes: 0 },
      }),
      previewReclaim: async () => ({
        reclaimable: {
          speechCache: { entries: 0, bytes: 0 },
          jobSnapshots: { entries: 0, bytes: 0 },
          renderArtifacts: { entries: 0, bytes: 0 },
        },
        skipped: false,
      }),
      reclaim: async () => ({
        reclaimed: {
          speechCache: { entries: 0, bytes: 0 },
          jobSnapshots: { entries: 0, bytes: 0 },
          renderArtifacts: { entries: 0, bytes: 0 },
        },
        skipped: false,
      }),
    },
  });
  const diagnose: NonNullable<
    Parameters<typeof createConnectionService>[0]["diagnose"]
  > = async () => ({
    normalizedUrl: null,
    summary: {
      schemaVersion: 1,
      overall: "connected",
      testedAt: "2026-08-12T12:00:00.000Z",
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
        stage: stage as "url",
        status: "pass" as const,
        code: `${stage}-pass`,
        message: "Passed.",
        durationMs: 1,
      })),
      availableModelIds: ["model"],
      availableVoiceIds: ["voice"],
    },
  });
  const connection = createConnectionService({
    repository,
    context: { client: "web", nodeVersion: "26.7.0", electronVersion: null },
    diagnose,
    discoverCatalog: async () => ({
      schemaVersion: 1,
      models: [
        {
          modelId: "model",
          voices: [
            { voiceId: "voice", name: "Voice", language: null, gender: null },
          ],
        },
      ],
    }),
  });
  const speechServices = createSpeechServiceService({
    repository,
    context: { client: "web", nodeVersion: "26.7.0", electronVersion: null },
    diagnose,
  });
  const voiceCatalog = createVoiceCatalogService({
    repository,
    bundledCatalogs: new Map(),
  });
  const scriptGeneration = createScriptGenerationService({ repository });
  const scratchpad = {
    preview: async (input: {
      modelId: string;
      voiceId: string;
      speed: number;
      text: string;
      applyGlobalLexicon: boolean;
    }) => ({
      schemaVersion: 1 as const,
      id: "00000000-0000-4000-8000-000000000099",
      createdAt: "2026-08-12T12:00:00.000Z",
      modelId: input.modelId,
      voiceId: input.voiceId,
      voiceLabel: "Voice",
      speed: input.speed,
      originalText: input.text,
      readableText: input.text,
      transformedText: input.text,
      lexiconApplied: input.applyGlobalLexicon,
      warnings: [],
      cache: {
        key: "a".repeat(64),
        status: "hit" as const,
        byteLength: 3,
        createdAt: "2026-08-12T12:00:00.000Z",
        lastUsedAt: "2026-08-12T12:00:00.000Z",
      },
      audio: { mimeType: "audio/wav" as const, base64: "AQID", byteLength: 3 },
    }),
  };
  const projectPreview = {
    preview: async (
      requestedProjectId: string,
      input: { mode: "segment" | "pronunciation" },
    ) => ({
      schemaVersion: 1 as const,
      id: "00000000-0000-4000-8000-000000000098",
      createdAt: "2026-08-12T12:00:00.000Z",
      projectId: requestedProjectId,
      mode: input.mode,
      nodeOrdinal: input.mode === "segment" ? 1 : null,
      sourceRange:
        input.mode === "segment"
          ? { start: { line: 1, column: 1 }, end: { line: 1, column: 17 } }
          : null,
      modelId: "model",
      speakerId: "narrator" as const,
      voiceId: "voice",
      voiceLabel: "Voice",
      speed: 1,
      originalText: "Manifest speech.",
      readableText: "Manifest speech.",
      transformedText: "Manifest speech.",
      cache: {
        key: "a".repeat(64),
        status: "hit" as const,
        byteLength: 3,
        createdAt: "2026-08-12T12:00:00.000Z",
        lastUsedAt: "2026-08-12T12:00:00.000Z",
      },
      audio: { mimeType: "audio/wav" as const, base64: "AQID", byteLength: 3 },
    }),
  };
  const speechCache = {
    status: async () => ({
      contractVersion: 1 as const,
      entryCount: 1,
      totalBytes: 3,
      lastUsedAt: "2026-08-12T12:00:00.000Z",
      sessionHits: 1,
      sessionMisses: 0,
      sessionWrites: 0,
      sessionCorruptMisses: 0,
      inFlight: 0,
      projectRenders: {
        totalBytes: 8,
        reclaimableBytes: 8,
      },
    }),
    clearAll: async () => ({
      contractVersion: 1 as const,
      entriesRemoved: 1,
      bytesFreed: 3,
      renderedProjectClips: { entriesRemoved: 0, bytesFreed: 0 },
    }),
    clearProject: async (_projectId: string) => ({
      contractVersion: 1 as const,
      entriesRemoved: 1,
      bytesFreed: 3,
      renderedProjectClips: { entriesRemoved: 0, bytesFreed: 0 },
    }),
    clearEntry: async (_cacheKey: string) => ({
      contractVersion: 1 as const,
      entriesRemoved: 1,
      bytesFreed: 3,
      renderedProjectClips: { entriesRemoved: 0, bytesFreed: 0 },
    }),
  };
  const renderPlanId = "00000000-0000-4000-8000-000000000002";
  const renderFixture = {
    projectId: "00000000-0000-4000-8000-000000000001",
    planId: renderPlanId,
    createdAt: "2026-08-12T12:00:00.000Z",
  };
  const renderId = "00000000-0000-4000-8000-000000000003";
  const artifactId = "00000000-0000-4000-8000-000000000004";
  const renderJob = () => ({
    contractVersion: 1 as const,
    id: renderId,
    projectId: renderFixture.projectId,
    planId: renderFixture.planId,
    retryOfRenderId: null,
    pinned: false,
    state: "complete" as const,
    progress: {
      phase: "complete" as const,
      sectionTitle: null,
      sectionOrdinal: 0,
      sectionCount: 0,
      entryOrdinal: null,
      speechOrdinal: 0,
      speechCount: 0,
      chunkOrdinal: null,
      completedChunks: 0,
      totalChunks: 0,
      cacheHits: 0,
      cacheMisses: 0,
      ttsRequests: 0,
      speakerId: null,
      voiceId: null,
      excerpt: null,
      elapsedMs: 1,
    },
    error: null,
    createdAt: renderFixture.createdAt,
    startedAt: renderFixture.createdAt,
    finishedAt: renderFixture.createdAt,
  });
  const artifact = {
    contractVersion: 1 as const,
    id: artifactId,
    renderId,
    type: "projectSnapshot" as const,
    fileName: "project-snapshot.json",
    sizeBytes: 1,
    durationMs: null,
    createdAt: renderFixture.createdAt,
  };
  const renders = {
    startProject: async () => renderJob(),
    getEstimateContext: async () => ({
      freeSpaceBytes: 5_000_000,
      calibrations: [],
    }),
    list: async () => [renderJob()],
    get: async () => renderJob(),
    subscribe: () => () => undefined,
    cancel: async () => renderJob(),
    retry: async () => renderJob(),
    setPinned: async (_renderId: string, pinned: boolean) => ({
      ...renderJob(),
      pinned,
    }),
    reconcileProjectName: async () => undefined,
    listArtifacts: async () => [artifact],
    exportArtifact: async () => ({
      disposition: "download" as const,
      fileName: artifact.fileName,
    }),
    resolveArtifact: async () => ({
      artifact,
      path: join(import.meta.dirname, "../../../package.json"),
    }),
    resolveRenderAudio: async () => ({
      path: join(import.meta.dirname, "../../../package.json"),
      fileName: "fixture.mp3",
      mimeType: "audio/mpeg" as const,
      sizeBytes: 1,
    }),
    resolveDetailsArchive: async () => ({
      bytes: Uint8Array.from([1]),
      fileName: "fixture-render-details.zip",
      mimeType: "application/zip" as const,
    }),
    resolveSegmentAudio: async () => ({
      path: join(import.meta.dirname, "../../../package.json"),
      fileName: "000001.wav",
      mimeType: "audio/wav" as const,
      sizeBytes: 1,
    }),
    listSegments: async () => [],
    getWaveform: async () => ({
      status: "unavailable" as const,
      renderId,
      reason: "audioMissing" as const,
    }),
    exportSegment: async () => ({
      disposition: "download" as const,
      fileName: "000001.wav",
    }),
    close: async () => undefined,
  };
  openServices.add(service);
  return {
    service,
    persistence,
    connection,
    speechServices,
    voiceCatalog,
    scratchpad,
    projectPreview,
    speechCache,
    renders,
    scriptGeneration,
    app: await listen(
      createExpressApp({
        service,
        persistence,
        connection,
        speechServices,
        voiceCatalog,
        scratchpad,
        projectPreview,
        speechCache,
        renders,
        scriptGeneration,
        context,
        ...(logger === undefined ? {} : { logger }),
      }),
    ),
  };
}

describe("Express diagnostics API", () => {
  it("serves side-effect-free health and runtime contracts", async () => {
    const { app } = await fixture();
    HealthSchema.parse(
      (await request(app).get("/api/health").expect(200)).body,
    );
    RuntimeSchema.parse(
      (await request(app).get("/api/runtime").expect(200)).body,
    );
  });

  it("serves the shared diagnostics contract", async () => {
    const { app } = await fixture();
    const response = await request(app).get("/api/diagnostics").expect(200);
    const diagnostics = SystemDiagnosticsSchema.parse(response.body);
    expect(diagnostics.client).toBe("web");
    expect(diagnostics.transport).toBe("rest");
  });

  it("sanitizes an invalid boundary result", async () => {
    const service = {
      health: () => ({ status: "ok", applicationVersion: "0.1.0" }) as const,
      runtime: () =>
        ({
          ...context,
          schemaVersion: 1,
          applicationVersion: "0.1.0",
        }) as never,
      diagnostics: async () => ({ secret: "must-not-leak" }) as never,
      close: () => undefined,
    };
    const response = await request(
      await listen(createExpressApp({ service, context })),
    )
      .get("/api/diagnostics")
      .expect(500);
    expect(response.body).toEqual({
      error: {
        code: "DIAGNOSTICS_BOUNDARY_ERROR",
        message:
          "StudyNarrator AI could not validate the diagnostics response.",
      },
    });
    expect(JSON.stringify(response.body)).not.toContain("must-not-leak");
  });
});

describe("render start preflight boundary", () => {
  it("defaults and transports strict options and preserves the safe 507 message", async () => {
    const { app, renders } = await fixture();
    const startProject = vi.spyOn(renders, "startProject");
    const projectId = "00000000-0000-4000-8000-000000000001";

    await request(app).post(`/api/projects/${projectId}/renders`).expect(202);
    expect(startProject).toHaveBeenNthCalledWith(1, projectId, {
      diskSpaceCheckEnabled: true,
    });

    await request(app)
      .post(`/api/projects/${projectId}/renders`)
      .send({ diskSpaceCheckEnabled: false })
      .expect(202);
    expect(startProject).toHaveBeenNthCalledWith(2, projectId, {
      diskSpaceCheckEnabled: false,
    });

    await request(app)
      .post(`/api/projects/${projectId}/renders`)
      .send({ diskSpaceCheckEnabled: true, scriptLengthLimit: 1 })
      .expect(400);
    expect(startProject).toHaveBeenCalledTimes(2);

    startProject.mockRejectedValueOnce(
      new RenderDiskSpaceError(96_000, 100_000n, 90_000n),
    );
    const blocked = await request(app)
      .post(`/api/projects/${projectId}/renders`)
      .send({ diskSpaceCheckEnabled: true })
      .expect(507);
    expect(blocked.body).toEqual({
      error: {
        code: "RENDER_DISK_SPACE_INSUFFICIENT",
        message:
          "Render blocked: estimated peak disk use is 96000 bytes, but the data volume has 100000 free bytes and 90000 usable bytes after the required 10% reserve.",
      },
    });
    expect(JSON.stringify(blocked.body)).not.toContain(projectId);
  });
});

describe("Express boundary logging", () => {
  it("correlates known, validation, and unknown errors without logging request data", async () => {
    const logger = { error: vi.fn() };
    const { app } = await fixture(logger);
    const missingProjectId = "00000000-0000-4000-8000-000000000099";
    const secret = "private-request-value-must-not-leak";
    const sensitiveProjectPath = "PrivateProjectName";

    const known = await request(app)
      .get(`/api/projects/${missingProjectId}?secret=${secret}`)
      .expect(404);
    expect(known.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "The requested persistence record does not exist.",
      },
    });
    const pathValidation = await request(app)
      .get(`/api/projects/${sensitiveProjectPath}`)
      .expect(400);
    expect(BoundaryErrorSchema.parse(pathValidation.body).error.code).toBe(
      "VALIDATION_ERROR",
    );
    const validation = await request(app)
      .post("/api/projects")
      .send({ name: "", password: secret })
      .expect(400);
    expect(BoundaryErrorSchema.parse(validation.body).error.code).toBe(
      "VALIDATION_ERROR",
    );
    const unknown = await request(app)
      .post("/api/projects")
      .set("content-type", "application/json")
      .send(`{"name":"${secret}`)
      .expect(500);
    expect(unknown.body).toEqual({
      error: {
        code: "PERSISTENCE_BOUNDARY_ERROR",
        message:
          "StudyNarrator AI could not complete the persistence operation.",
      },
    });

    const responses = [known, pathValidation, validation, unknown];
    for (const response of responses)
      expect(response.headers).toMatchObject(WEB_SECURITY_HEADERS);
    const requestIds = responses.map(
      ({ headers }) => headers["x-request-id"] as string,
    );
    expect(requestIds).toEqual([
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      ),
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ]);
    expect(new Set(requestIds).size).toBe(4);
    const boundaryLogs = logger.error.mock.calls.map(
      ([bindings]) => bindings as Record<string, unknown>,
    );
    expect(boundaryLogs).toEqual([
      expect.objectContaining({
        event: "boundary-error",
        requestId: requestIds[0],
        method: "GET",
        path: "/api/projects/:projectId",
        status: 404,
        code: "NOT_FOUND",
        cause: { name: "Error", code: "PERSISTENCE_NOT_FOUND" },
      }),
      expect.objectContaining({
        event: "boundary-error",
        requestId: requestIds[1],
        method: "GET",
        path: "/api/projects/:projectId",
        status: 400,
        code: "VALIDATION_ERROR",
        cause: { name: "ZodError" },
      }),
      expect.objectContaining({
        event: "boundary-error",
        requestId: requestIds[2],
        method: "POST",
        path: "/api/projects",
        status: 400,
        code: "VALIDATION_ERROR",
        cause: { name: "ZodError" },
      }),
      expect.objectContaining({
        event: "boundary-error",
        requestId: requestIds[3],
        method: "POST",
        path: "[unmatched]",
        status: 500,
        code: "PERSISTENCE_BOUNDARY_ERROR",
        cause: { name: "SyntaxError" },
      }),
    ]);
    expect(JSON.stringify(boundaryLogs)).not.toContain(secret);
    expect(JSON.stringify(boundaryLogs)).not.toContain(sensitiveProjectPath);
    expect(JSON.stringify(boundaryLogs)).not.toContain("query");
    expect(JSON.stringify(boundaryLogs)).not.toContain("body");
  });
});

describe("production Web application", () => {
  const contentSecurityPolicy =
    "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; style-src-elem 'self' 'unsafe-inline'; style-src-attr 'none'";

  it("keeps API-only development responses free of the production CSP", async () => {
    const { app } = await fixture();
    const response = await request(app).get("/api/health").expect(200);
    expect(response.headers).not.toHaveProperty("content-security-policy");
  });

  it("serves assets and SPA routes without turning unknown API routes into HTML", async () => {
    const { service } = await fixture();
    const distributionDirectory = mkdtempSync(
      join(tmpdir(), "studynarrator-web-dist-"),
    );
    writeFileSync(
      join(distributionDirectory, "index.html"),
      "<!doctype html><title>StudyNarrator AI production</title>",
    );
    writeFileSync(
      join(distributionDirectory, "application.js"),
      "export const ready = true;",
    );
    const application = createExpressApp({ service, context });
    attachStaticWebApplication(application, distributionDirectory);
    const server = await listen(application);

    const secret = "csp-private-query-must-not-leak";
    const root = await request(server).get(`/?secret=${secret}`).expect(200);
    expect(JSON.stringify(root.headers)).not.toContain(secret);
    expect(root.text).toContain("StudyNarrator AI production");
    expect(root.headers["cache-control"]).toBe("no-cache");
    expect(root.headers).toMatchObject(WEB_SECURITY_HEADERS);
    const entry = await request(server).get("/projects/example").expect(200);
    expect(entry.text).toContain("StudyNarrator AI production");
    expect(entry.headers["cache-control"]).toBe("no-cache");
    expect(entry.headers).toMatchObject(WEB_SECURITY_HEADERS);
    const asset = await request(server).get("/application.js").expect(200);
    expect(asset.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(asset.headers).toMatchObject(WEB_SECURITY_HEADERS);
    const missingApi = await request(server)
      .get("/api/not-a-route")
      .expect(404);
    expect(missingApi.headers).toMatchObject(WEB_SECURITY_HEADERS);
    // Express's final 404 handler keeps its stricter policy for error HTML.
    expect(missingApi.headers["content-security-policy"]).toBe(
      "default-src 'none'",
    );
    for (const response of [root, entry, asset]) {
      expect(response.headers["content-security-policy"]).toBe(
        contentSecurityPolicy,
      );
    }
  });
});

describe("Express Scratchpad cancellation", () => {
  it("aborts privileged synthesis when the REST client disconnects", async () => {
    const { service } = await fixture();
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolveStarted) => {
      markStarted = resolveStarted;
    });
    let markAborted: (() => void) | undefined;
    const aborted = new Promise<void>((resolveAborted) => {
      markAborted = resolveAborted;
    });
    const scratchpad = {
      preview: async (_input: unknown, signal?: AbortSignal) =>
        await new Promise<never>((_resolve, reject) => {
          markStarted?.();
          signal?.addEventListener(
            "abort",
            () => {
              markAborted?.();
              reject(
                Object.assign(new Error("cancelled"), {
                  code: "SCRATCHPAD_ABORTED",
                }),
              );
            },
            { once: true },
          );
        }),
    };
    const app = await listen(
      createExpressApp({ service, scratchpad, context }),
    );
    const address = app.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a loopback address.");
    const controller = new AbortController();
    const pending = fetch(
      `http://127.0.0.1:${String(address.port)}/api/scratchpad/preview`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          modelId: "model",
          voiceId: "voice",
          speed: 1,
          text: "Speech.",
          applyGlobalLexicon: false,
        }),
        signal: controller.signal,
      },
    );
    await started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(aborted).resolves.toBeUndefined();
  });
});

describe("Express persistence API", () => {
  it("creates, replaces, reads, lists, and deletes complete project aggregates", async () => {
    const { app } = await fixture();
    const created = ProjectDetailSchema.parse(
      (
        await request(app)
          .post("/api/projects")
          .send({ name: "REST study" })
          .expect(201)
      ).body as unknown,
    );
    expect(created).toMatchObject({ name: "REST study" });
    expect(created).not.toHaveProperty("transitionPauses");

    const source = "Résumé\r\n\r\nSQL 🧠";
    const replaced = ProjectDetailSchema.parse(
      (
        await request(app)
          .put(`/api/projects/${created.id}`)
          .send({
            name: "REST study",
            description: "Restart-safe",
            scriptSource: source,
            speakerMappings: [],
            lexiconEntries: [
              {
                scope: "project",
                entryType: "exactTerm",
                displayText: "SQL",
                spokenText: "sequel",
              },
            ],
          })
          .expect(200)
      ).body as unknown,
    );
    expect(replaced.scriptSource).toBe(source);
    expect(replaced.scriptHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      ProjectDetailSchema.parse(
        (await request(app).get(`/api/projects/${created.id}`).expect(200))
          .body as unknown,
      ),
    ).toEqual(replaced);
    expect(
      ProjectSummaryCollectionSchema.parse(
        (await request(app).get("/api/projects").expect(200)).body as unknown,
      ),
    ).toHaveLength(1);
    const duplicate = ProjectDetailSchema.parse(
      (
        await request(app)
          .post(`/api/projects/${created.id}/duplicate`)
          .send({ name: "REST study copy" })
          .expect(201)
      ).body as unknown,
    );
    expect(duplicate).toMatchObject({
      name: "REST study copy",
      scriptSource: source,
    });
    expect(duplicate.id).not.toBe(created.id);
    expect(duplicate.lexiconEntries[0]?.id).not.toBe(
      replaced.lexiconEntries[0]?.id,
    );
    await request(app).delete(`/api/projects/${created.id}`).expect(204);
    await request(app).get(`/api/projects/${created.id}`).expect(404);
  });

  it("round-trips speaker voice overrides and rejects malformed override flags", async () => {
    const { app } = await fixture();
    const created = ProjectDetailSchema.parse(
      (
        await request(app)
          .post("/api/projects")
          .send({ name: "Override study" })
          .expect(201)
      ).body as unknown,
    );
    const mapping = (speakerId: string, extra: Record<string, unknown>) => ({
      speakerId,
      displayName: speakerId,
      voiceId: "af_sky",
      speed: 1,
      gainDb: 0,
      roleDescription: "",
      sampleText: "",
      ...extra,
    });
    const body = {
      name: "Override study",
      description: "",
      scriptSource: "[speaker_alice|af_heart] Hi. [speaker_bob] Yo.",
      lexiconEntries: [],
    };

    const replaced = ProjectDetailSchema.parse(
      (
        await request(app)
          .put(`/api/projects/${created.id}`)
          .send({
            ...body,
            speakerMappings: [
              mapping("alice", { voiceOverride: true }),
              mapping("bob", {}),
            ],
          })
          .expect(200)
      ).body as unknown,
    );
    expect(
      replaced.speakerMappings.map(({ speakerId, voiceOverride }) => ({
        speakerId,
        voiceOverride,
      })),
    ).toEqual([
      { speakerId: "alice", voiceOverride: true },
      { speakerId: "bob", voiceOverride: false },
    ]);
    expect(
      ProjectDetailSchema.parse(
        (await request(app).get(`/api/projects/${created.id}`).expect(200))
          .body as unknown,
      ),
    ).toEqual(replaced);

    for (const voiceOverride of ["yes", 1, null])
      await request(app)
        .put(`/api/projects/${created.id}`)
        .send({
          ...body,
          speakerMappings: [mapping("alice", { voiceOverride })],
        })
        .expect(400);
    await request(app)
      .put(`/api/projects/${created.id}`)
      .send({
        ...body,
        speakerMappings: [mapping("alice", { voiceHint: "af_heart" })],
      })
      .expect(400);
  });

  it("returns path-specific validation errors and sanitized conflicts", async () => {
    const { app } = await fixture();
    const invalidResponse = await request(app)
      .post("/api/projects")
      .send({ name: "", password: "must-not-leak" })
      .expect(400);
    const invalid = BoundaryErrorSchema.parse(invalidResponse.body as unknown);
    expect(invalid.error).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(
      invalid.error.issues?.some(
        (issue) => issue.path.startsWith("$.") && issue.message.length > 0,
      ),
    ).toBe(true);
    expect(JSON.stringify(invalid)).not.toContain("must-not-leak");

    await request(app)
      .put("/api/connection")
      .send({
        baseUrl: "javascript:unsafe",
        defaultModelId: null,
        defaultVoiceId: null,
      })
      .expect(400);
  });

  it("keeps diagnostics status available while degraded writes return 503", async () => {
    const { service } = await fixture();
    const persistence = createUnavailablePersistenceService({
      contractVersion: 1,
      state: "unavailable",
      databaseSchemaVersion: 8,
      targetDatabaseSchemaVersion: 8,
      databasePath: "/tmp/studynarrator.sqlite",
      latestBackupPath: "/tmp/backups/recovery.sqlite",
      code: "MIGRATION_FAILED",
      message: "Migration failed; restore the recovery backup.",
      availableBackups: [],
    });
    const app = await listen(
      createExpressApp({ service, persistence, context }),
    );
    await request(app).get("/api/persistence/status").expect(200);
    const response = BoundaryErrorSchema.parse(
      (
        await request(app)
          .post("/api/projects")
          .send({ name: "Unavailable" })
          .expect(503)
      ).body as unknown,
    );
    expect(response).toEqual({
      error: {
        code: "PERSISTENCE_UNAVAILABLE",
        message:
          "Persistence is unavailable until the database migration is repaired.",
      },
    });

    const catalogResponse = BoundaryErrorSchema.parse(
      (
        await request(app)
          .post("/api/connection/speech-catalog")
          .send({ baseUrl: "http://127.0.0.1:8000" })
          .expect(503)
      ).body as unknown,
    );
    expect(catalogResponse).toEqual({
      error: {
        code: "PERSISTENCE_UNAVAILABLE",
        message:
          "Persistence is unavailable until the database migration is repaired.",
      },
    });
  });

  it("returns a specific 422 when a selected backup cannot be restored", async () => {
    const { service } = await fixture();
    const backupPath =
      "/tmp/backups/studynarrator-v3-to-v3-2026-08-12T12-00-00-000Z.sqlite";
    const persistence = createUnavailablePersistenceService(
      {
        contractVersion: 1,
        state: "unavailable",
        databaseSchemaVersion: 99,
        targetDatabaseSchemaVersion: 3,
        databasePath: "/tmp/studynarrator.sqlite",
        latestBackupPath: backupPath,
        code: "SCHEMA_TOO_NEW",
        message: "This data was created by a newer version.",
        availableBackups: [
          {
            path: backupPath,
            fromVersion: 3,
            createdAt: "2026-08-12T12:00:00.000Z",
            sizeBytes: 4096,
            kind: "migration",
          },
        ],
      },
      {
        backups: {
          list: async () => [],
          restore: () => {
            throw new BackupRestoreError(
              "The selected backup could not be verified and was not restored.",
            );
          },
        },
      },
    );
    const app = await listen(
      createExpressApp({ service, persistence, context }),
    );
    const response = BoundaryErrorSchema.parse(
      (
        await request(app)
          .post("/api/persistence/backups/restore")
          .send({ backupPath })
          .expect(422)
      ).body as unknown,
    );
    expect(response).toEqual({
      error: {
        code: "BACKUP_RESTORE_FAILED",
        message:
          "The selected backup could not be verified and was not restored.",
      },
    });
  });
});

describe("Express connection API", () => {
  it("uses singular managed connection routes and rejects credential-shaped input", async () => {
    const { app } = await fixture();
    const secret = "test-secret-must-not-appear";
    const rejected = BoundaryErrorSchema.parse(
      (
        await request(app)
          .put("/api/connection")
          .send({
            baseUrl: "http://127.0.0.1:8000",
            defaultModelId: "model",
            defaultVoiceId: "voice",
            apiKey: secret,
          })
          .expect(400)
      ).body as unknown,
    );
    expect(rejected.error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(rejected)).not.toContain(secret);
    await request(app)
      .put("/api/connection")
      .send({
        baseUrl: "http://127.0.0.1:8000/v1",
        defaultModelId: "model",
        defaultVoiceId: "voice",
      })
      .expect(200);
    const connection = await request(app).get("/api/connection").expect(200);
    expect(connection.body).toEqual(
      expect.objectContaining({
        baseUrl: "http://127.0.0.1:8000",
        configured: true,
      }),
    );
    expect(connection.body).not.toHaveProperty("id");
    await request(app).get("/api/connections").expect(404);
  });
});

describe("Express speech services API", () => {
  it("returns stable sanitized conflict, missing, and configuration errors", async () => {
    const logger = { error: vi.fn() };
    const { app } = await fixture(logger);
    const secret = "test-secret-must-not-appear";
    const privateUrl = `http://${secret}.internal:8000`;
    const boundary = (response: { body: unknown }) =>
      BoundaryErrorSchema.parse(response.body).error;

    expect(
      boundary(
        await request(app).delete("/api/speech-services/speaches").expect(409),
      ),
    ).toMatchObject({ code: "CONFLICT" });
    const created = SpeechBackendConnectionSchema.parse(
      (
        await request(app)
          .post("/api/speech-services")
          .send({
            kind: "speaches",
            shortName: "second",
            baseUrl: privateUrl,
            defaultModelId: "model",
            defaultVoiceId: "voice",
          })
          .expect(201)
      ).body,
    );
    expect(
      boundary(
        await request(app)
          .post("/api/speech-services")
          .send({
            kind: "mlxAudio",
            shortName: "SECOND",
            baseUrl: privateUrl,
            defaultModelId: null,
            defaultVoiceId: null,
          })
          .expect(409),
      ),
    ).toMatchObject({ code: "CONFLICT" });
    expect(
      boundary(
        await request(app)
          .put(`/api/speech-services/${created.serviceId}`)
          .send({
            shortName: "speaches",
            baseUrl: privateUrl,
            defaultModelId: null,
            defaultVoiceId: null,
          })
          .expect(409),
      ),
    ).toMatchObject({ code: "CONFLICT" });
    expect(
      boundary(
        await request(app)
          .put("/api/speech-services/order")
          .send({ serviceIds: ["speaches"] })
          .expect(409),
      ),
    ).toMatchObject({ code: "CONFLICT" });
    expect(
      boundary(
        await request(app)
          .get(`/api/speech-services/${created.serviceId}/diagnostics`)
          .expect(409),
      ),
    ).toMatchObject({ code: "CONNECTION_CONFIGURATION" });
    const unknownId = "00000000-0000-4000-8000-0000000000ff";
    const missing = await Promise.all([
      request(app).put(`/api/speech-services/${unknownId}`).send({
        shortName: "missing",
        baseUrl: privateUrl,
        defaultModelId: null,
        defaultVoiceId: null,
      }),
      request(app).delete(`/api/speech-services/${unknownId}`),
      request(app).post(`/api/speech-services/${unknownId}/test`),
      request(app).get(`/api/speech-services/${unknownId}/diagnostics`),
    ]);
    for (const response of missing) {
      expect(response.status).toBe(404);
      expect(boundary(response)).toMatchObject({ code: "NOT_FOUND" });
    }
    const listed = await request(app).get("/api/speech-services").expect(200);
    expect(
      SpeechServiceCollectionSchema.parse(listed.body).map(
        ({ shortName }) => shortName,
      ),
    ).toEqual(["speaches", "second"]);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(secret);
    expect(
      JSON.stringify(missing.map((response) => response.body as unknown)),
    ).not.toContain(secret);
  });

  it("is unavailable while persistence is degraded", async () => {
    const { service } = await fixture();
    const degraded = await listen(createExpressApp({ service, context }));
    expect(
      BoundaryErrorSchema.parse(
        (await request(degraded).get("/api/speech-services").expect(503)).body,
      ).error.code,
    ).toBe("PERSISTENCE_UNAVAILABLE");
    await request(degraded).put("/api/speech-services/order").expect(503);
  });
});

describe("Express render review media", () => {
  it("supports full, HEAD, and single-range playback without exposing a path", async () => {
    const { app } = await fixture();
    const renderId = "00000000-0000-4000-8000-000000000003";
    const full = await request(app)
      .get(`/api/renders/${renderId}/audio`)
      .expect(200);
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(full.headers["content-type"]).toMatch(/^audio\/mpeg/u);
    expect(JSON.stringify(full.headers)).not.toContain(import.meta.dirname);
    const head = await request(app)
      .head(`/api/renders/${renderId}/audio`)
      .expect(200)
      .expect("content-length", "1");
    expect(head.headers).toMatchObject(WEB_SECURITY_HEADERS);
    const partial = await request(app)
      .get(`/api/renders/${renderId}/segments/1/audio`)
      .set("range", "bytes=0-0")
      .expect(206)
      .expect("content-range", "bytes 0-0/1")
      .expect("content-length", "1");
    expect(partial.headers).toMatchObject(WEB_SECURITY_HEADERS);
    const unsatisfiable = await request(app)
      .get(`/api/renders/${renderId}/audio`)
      .set("range", "bytes=2-3")
      .expect(416)
      .expect("content-range", "bytes */1");
    expect(unsatisfiable.headers).toMatchObject(WEB_SECURITY_HEADERS);
    await request(app)
      .post(`/api/renders/${renderId}/segments/1/export`)
      .expect(200)
      .expect("content-disposition", 'attachment; filename="000001.wav"');
  });
});

describe("Express render progress events", () => {
  const renderId = "00000000-0000-4000-8000-000000000003";

  it("streams progress, heartbeats, and one terminal event before ending", async () => {
    const base = await fixture();
    const completed = RenderJobSchema.parse(await base.renders.get());
    const queued = renderJobInState(completed, "queued");
    const synthesizing = renderJobInState(completed, "synthesizing");
    const observed = observedRenderService(base.renders, queued);
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    try {
      const server = await listen(
        createExpressApp({
          service: base.service,
          renders: observed.service,
          context,
        }),
      );
      const stream = await openEventStream(
        server,
        `/api/renders/${renderId}/events`,
      );

      expect(stream.response.status).toBe(200);
      expect(stream.response.headers.get("content-type")).toBe(
        "text/event-stream",
      );
      expect(stream.response.headers.get("cache-control")).toBe("no-cache");
      expect(stream.response.headers.get("connection")).toBe("keep-alive");
      expect(stream.response.headers.get("x-accel-buffering")).toBe("no");
      expect(
        Object.fromEntries(stream.response.headers.entries()),
      ).toMatchObject(WEB_SECURITY_HEADERS);
      await stream.readUntil('"state":"queued"');

      const intervalCallIndex = intervalSpy.mock.calls.findIndex(
        ([, delay]) => delay === 15_000,
      );
      expect(intervalCallIndex).toBeGreaterThanOrEqual(0);
      const intervalCall = intervalSpy.mock.calls[intervalCallIndex]!;
      const heartbeatTimer = intervalSpy.mock.results[intervalCallIndex]!
        .value as ReturnType<typeof setInterval>;
      expect(heartbeatTimer.hasRef()).toBe(false);
      intervalCall[0]();
      await stream.readUntil(": heartbeat\n\n");

      observed.publish(synthesizing);
      await stream.readUntil('"state":"synthesizing"');
      observed.publish(completed);
      const body = await stream.readToEnd();

      expect(body.match(/^event: progress$/gmu)).toHaveLength(2);
      expect(body.match(/^event: terminal$/gmu)).toHaveLength(1);
      expect(body).toContain('"state":"complete"');
      for (const frame of body.split("\n\n")) {
        const data = frame
          .split("\n")
          .find((line) => line.startsWith("data: "));
        if (data)
          RenderJobSchema.parse(
            JSON.parse(data.slice("data: ".length)) as unknown,
          );
      }
      expect(observed.get).toHaveBeenCalledTimes(2);
      expect(observed.subscribe).toHaveBeenCalledOnce();
      expect(observed.unsubscribe).toHaveBeenCalledOnce();
      expect(
        clearIntervalSpy.mock.calls.filter(
          ([timer]) => timer === heartbeatTimer,
        ),
      ).toHaveLength(1);
    } finally {
      clearIntervalSpy.mockRestore();
      intervalSpy.mockRestore();
    }
  });

  it("reconciles a terminal update that occurs before observer registration", async () => {
    const base = await fixture();
    const completed = RenderJobSchema.parse(await base.renders.get());
    const queued = renderJobInState(completed, "queued");
    const observed = observedRenderService(base.renders, queued, completed);
    const server = await listen(
      createExpressApp({
        service: base.service,
        renders: observed.service,
        context,
      }),
    );

    const stream = await openEventStream(
      server,
      `/api/renders/${renderId}/events`,
    );
    const body = await stream.readToEnd();

    expect(body.match(/^event: progress$/gmu)).toHaveLength(1);
    expect(body.match(/^event: terminal$/gmu)).toHaveLength(1);
    expect(body).toContain('"state":"queued"');
    expect(body).toContain('"state":"complete"');
    expect(observed.get).toHaveBeenCalledTimes(2);
    expect(observed.unsubscribe).toHaveBeenCalledOnce();
  });

  it("unsubscribes and clears the heartbeat when the client disconnects", async () => {
    const base = await fixture();
    const completed = RenderJobSchema.parse(await base.renders.get());
    const queued = renderJobInState(completed, "queued");
    const observed = observedRenderService(base.renders, queued);
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const controller = new AbortController();
    try {
      const server = await listen(
        createExpressApp({
          service: base.service,
          renders: observed.service,
          context,
        }),
      );
      const stream = await openEventStream(
        server,
        `/api/renders/${renderId}/events`,
        controller.signal,
      );
      await stream.readUntil('"state":"queued"');

      controller.abort();
      await observed.unsubscribed;

      expect(observed.unsubscribe).toHaveBeenCalledOnce();
      expect(clearIntervalSpy).toHaveBeenCalledOnce();
    } finally {
      controller.abort();
      clearIntervalSpy.mockRestore();
    }
  });

  it.each(["failed", "canceled"] as const)(
    "classifies an initial %s render as terminal without subscribing",
    async (state) => {
      const base = await fixture();
      const completed = RenderJobSchema.parse(await base.renders.get());
      const terminal = renderJobInState(completed, state);
      const observed = observedRenderService(base.renders, terminal);
      const server = await listen(
        createExpressApp({
          service: base.service,
          renders: observed.service,
          context,
        }),
      );

      const stream = await openEventStream(
        server,
        `/api/renders/${renderId}/events`,
      );
      const body = await stream.readToEnd();

      expect(body.match(/^event: progress$/gmu)).toBeNull();
      expect(body.match(/^event: terminal$/gmu)).toHaveLength(1);
      expect(body).toContain(`"state":"${state}"`);
      expect(observed.get).toHaveBeenCalledOnce();
      expect(observed.subscribe).not.toHaveBeenCalled();
    },
  );
});

interface ExpressRouteLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
  };
}

describe("REST API operation manifest", () => {
  it("matches every registered method and path exactly", async () => {
    const {
      service,
      persistence,
      connection,
      speechServices,
      voiceCatalog,
      scratchpad,
      projectPreview,
      speechCache,
      renders,
      scriptGeneration,
    } = await fixture();
    const application = createExpressApp({
      service,
      persistence,
      connection,
      speechServices,
      voiceCatalog,
      scratchpad,
      projectPreview,
      speechCache,
      renders,
      scriptGeneration,
      context,
    });
    const layers = (
      application as unknown as { router: { stack: ExpressRouteLayer[] } }
    ).router.stack;
    const registered = layers.flatMap((layer) =>
      layer.route
        ? Object.entries(layer.route.methods)
            .filter(([, enabled]) => enabled)
            .map(([method]) => `${method.toUpperCase()} ${layer.route!.path}`)
        : [],
    );
    const declared = REST_API_MANIFEST.map(
      ({ method, path }) => `${method} ${path}`,
    );
    expect(registered.sort()).toEqual([...declared].sort());
    expect(new Set(declared).size).toBe(70);
  });

  it("exercises a successful schema-valid response for all 70 operations", async () => {
    const { app } = await fixture();
    const covered = new Set<string>();
    const call = async (
      method: string,
      path: string,
      expected: number,
      body?: string | object,
    ) => {
      covered.add(
        `${method} ${path
          .replace(
            /^\/api\/render-artifacts\/[0-9a-f-]{36}$/u,
            "/api/render-artifacts/:artifactId",
          )
          .replace(
            /^\/api\/renders\/[0-9a-f-]{36}(?=\/|$)/u,
            "/api/renders/:renderId",
          )
          .replace(
            /^\/api\/lexicon\/global\/built-ins\/[^/]+\/enabled$/u,
            "/api/lexicon/global/built-ins/:entryId/enabled",
          )
          .replace(/\/segments\/\d+(?=\/|$)/u, "/segments/:ordinal")
          .replace(
            /^\/api\/speech-services\/(?!order$)[^/]+/u,
            "/api/speech-services/:serviceId",
          )
          .replace(/\/[0-9a-f-]{36}(?=\/|$)/gu, "/:projectId")
          .replace(/\/[a-f0-9]{64}(?=\/|$)/gu, "/:cacheKey")}`,
      );
      const agent = request(app)[method.toLowerCase() as "get"](path);
      if (body !== undefined) agent.send(body);
      const response = await agent.expect(expected);
      expect(response.headers).toMatchObject(WEB_SECURITY_HEADERS);
      return response;
    };

    await call("GET", "/api/health", 200);
    await call("GET", "/api/runtime", 200);
    SystemDiagnosticsSchema.parse(
      (await call("GET", "/api/diagnostics", 200)).body as unknown,
    );
    await call("GET", "/api/persistence/status", 200);
    PersistenceBackupCollectionSchema.parse(
      (await call("GET", "/api/persistence/backups", 200)).body as unknown,
    );
    PersistenceBackupRestoreResultSchema.parse(
      (
        await call("POST", "/api/persistence/backups/restore", 201, {
          backupPath:
            "/tmp/backups/studynarrator-v0003-to-v0004-2026-08-12T12-00-00-000Z.sqlite",
        })
      ).body as unknown,
    );
    ProjectSummaryCollectionSchema.parse(
      (await call("GET", "/api/projects", 200)).body as unknown,
    );
    const created = ProjectDetailSchema.parse(
      (await call("POST", "/api/projects", 201, { name: "Manifest project" }))
        .body as unknown,
    );
    ProjectDetailSchema.parse(
      (await call("GET", `/api/projects/${created.id}`, 200)).body as unknown,
    );
    const replacement = {
      name: created.name,
      description: "manifest",
      scriptSource: "Manifest source",
      speakerMappings: [],
      lexiconEntries: [],
    };
    ProjectDetailSchema.parse(
      (await call("PUT", `/api/projects/${created.id}`, 200, replacement))
        .body as unknown,
    );
    ProjectDetailSchema.parse(
      (
        await call("POST", `/api/projects/${created.id}/duplicate`, 201, {
          name: "Manifest copy",
        })
      ).body as unknown,
    );
    await call("GET", "/api/settings/pacing", 200);
    await call("PUT", "/api/settings/pacing", 200, DEFAULT_SYSTEM_TIMING);
    const retention = RetentionSettingsSchema.parse(
      (await call("GET", "/api/settings/retention", 200)).body as unknown,
    );
    RetentionSettingsSchema.parse(
      (
        await call("PUT", "/api/settings/retention", 200, {
          speechCacheTtl: retention.speechCacheTtl,
          jobSnapshotTtl: retention.jobSnapshotTtl,
          renderArtifactTtl: retention.renderArtifactTtl,
          speechCacheSizeCapBytes: retention.speechCacheSizeCapBytes,
        })
      ).body as unknown,
    );
    RetentionUsageSchema.parse(
      (await call("GET", "/api/settings/retention/usage", 200)).body as unknown,
    );
    RetentionReclaimPreviewSchema.parse(
      (await call("POST", "/api/settings/retention/reclaim-preview", 200))
        .body as unknown,
    );
    RetentionReclaimResultSchema.parse(
      (
        await call("POST", "/api/settings/retention/reclaim", 200, {
          confirm: true,
        })
      ).body as unknown,
    );
    await call("GET", "/api/preferences/ignored-diagnostics", 200);
    await call("PUT", "/api/preferences/ignored-diagnostics", 200, []);
    let globalLexicon = GlobalLexiconStateSchema.parse(
      (await call("GET", "/api/lexicon/global", 200)).body as unknown,
    );
    const builtIn = globalLexicon.builtIns[0];
    if (!builtIn) throw new Error("Expected a built-in global lexicon entry.");
    globalLexicon = GlobalLexiconStateSchema.parse(
      (
        await call("PUT", "/api/lexicon/custom", 200, [
          {
            scope: "global",
            entryType: "namedSense",
            displayText: "resume",
            senseId: "profile",
            spokenText: "rez oo may",
          },
        ])
      ).body as unknown,
    );
    expect(globalLexicon.custom).toMatchObject([
      {
        entryKind: "custom",
        entryType: "namedSense",
        displayText: "resume",
        senseId: "profile",
        spokenText: "rez oo may",
      },
    ]);
    globalLexicon = GlobalLexiconStateSchema.parse(
      (
        await call(
          "PATCH",
          `/api/lexicon/global/built-ins/${builtIn.id}/enabled`,
          200,
          { enabled: false },
        )
      ).body as unknown,
    );
    expect(
      globalLexicon.builtIns.find(({ id }) => id === builtIn.id),
    ).toMatchObject({
      enabled: false,
    });
    globalLexicon = GlobalLexiconStateSchema.parse(
      (await call("POST", "/api/lexicon/global/built-ins/reimport", 200, {}))
        .body as unknown,
    );
    expect(
      globalLexicon.builtIns.find(({ id }) => id === builtIn.id),
    ).toMatchObject({
      enabled: true,
    });
    expect(globalLexicon.custom).toHaveLength(1);
    await call("GET", "/api/connection", 200);
    await call("PUT", "/api/connection", 200, {
      baseUrl: "http://127.0.0.1:1/v1",
      defaultModelId: "model",
      defaultVoiceId: "voice",
    });
    SpeechCatalogSchema.parse(
      (
        await call("POST", "/api/connection/speech-catalog", 200, {
          baseUrl: "http://127.0.0.1:1/v1",
        })
      ).body as unknown,
    );
    await call("POST", "/api/connection/test", 200);
    await call("GET", "/api/connection/diagnostics", 200);
    SpeechServiceCollectionSchema.parse(
      (await call("GET", "/api/speech-services", 200)).body as unknown,
    );
    const mlx = SpeechBackendConnectionSchema.parse(
      (
        await call("POST", "/api/speech-services", 201, {
          kind: "mlxAudio",
          shortName: "mlx",
          baseUrl: "http://127.0.0.1:1/v1",
          defaultModelId: "model",
          defaultVoiceId: "voice",
        })
      ).body as unknown,
    );
    expect(mlx).toMatchObject({ position: 1, backendId: "mlxAudio" });
    SpeechBackendConnectionSchema.parse(
      (
        await call("PUT", `/api/speech-services/${mlx.serviceId}`, 200, {
          shortName: "qwen",
          baseUrl: "http://127.0.0.1:1",
          defaultModelId: "model",
          defaultVoiceId: "voice",
        })
      ).body as unknown,
    );
    expect(
      SpeechServiceCollectionSchema.parse(
        (
          await call("PUT", "/api/speech-services/order", 200, {
            serviceIds: [mlx.serviceId, "speaches"],
          })
        ).body as unknown,
      ).map(({ serviceId }) => serviceId),
    ).toEqual([mlx.serviceId, "speaches"]);
    ConnectionTestSummarySchema.parse(
      (await call("POST", `/api/speech-services/${mlx.serviceId}/test`, 200))
        .body as unknown,
    );
    RedactedConnectionDiagnosticsSchema.parse(
      (
        await call(
          "GET",
          `/api/speech-services/${mlx.serviceId}/diagnostics`,
          200,
        )
      ).body as unknown,
    );
    expect(
      SpeechServiceCollectionSchema.parse(
        (await call("DELETE", `/api/speech-services/${mlx.serviceId}`, 200))
          .body as unknown,
      ),
    ).toHaveLength(1);
    await call("GET", "/api/setup", 200);
    await call("POST", "/api/setup/complete", 200);
    await call("GET", "/api/voice-catalog?modelId=model", 200);
    covered.delete("GET /api/voice-catalog?modelId=model");
    covered.add("GET /api/voice-catalog");
    await call("PUT", "/api/voice-catalog", 200, {
      schemaVersion: 1,
      modelId: "model",
      entries: [],
    });
    await call("POST", "/api/scratchpad/preview", 200, {
      serviceId: "speaches",
      modelId: "model",
      voiceId: "voice",
      speed: 1,
      text: "Manifest speech.",
      applyGlobalLexicon: false,
    });
    ProjectPreviewResultSchema.parse(
      (
        await call("POST", `/api/projects/${created.id}/preview`, 200, {
          mode: "segment",
          nodeOrdinal: 1,
        })
      ).body as unknown,
    );
    await call("POST", "/api/script-generation/prompt-preview", 200, {
      kind: "creation",
    });
    expect(
      (
        await call("POST", "/api/script-generation/prompt-export", 200, {
          kind: "update",
          content: "Edited default prompt",
        })
      ).text,
    ).toBe("Edited default prompt");
    await call("POST", "/api/script-generation/skill-export", 200, {});
    await call("POST", `/api/projects/${created.id}/prompt-preview`, 200, {
      kind: "creation",
    });
    expect(
      (
        await call("POST", `/api/projects/${created.id}/prompt-export`, 200, {
          kind: "update",
          content: "Edited project prompt",
        })
      ).text,
    ).toBe("Edited project prompt");
    await call("POST", `/api/projects/${created.id}/skill-export`, 200, {});
    RenderEstimateContextResultSchema.parse(
      (
        await call("POST", "/api/renders/estimate-context", 200, {
          modelId: "model",
          voiceIds: ["voice"],
        })
      ).body as unknown,
    );
    const render = (
      await call("POST", `/api/projects/${created.id}/renders`, 202)
    ).body as { id: string };
    await call("GET", `/api/projects/${created.id}/renders`, 200);
    await call("GET", `/api/renders/${render.id}`, 200);
    const renderEvents = await call(
      "GET",
      `/api/renders/${render.id}/events`,
      200,
    );
    expect(renderEvents.headers["content-type"]).toMatch(
      /^text\/event-stream/u,
    );
    expect(renderEvents.text).toContain("event: terminal\n");
    const terminalData = renderEvents.text
      .split("\n")
      .find((line) => line.startsWith("data: "));
    expect(terminalData).toBeDefined();
    RenderJobSchema.parse(
      JSON.parse(terminalData!.slice("data: ".length)) as unknown,
    );
    await call("POST", `/api/renders/${render.id}/cancel`, 200);
    await call("POST", `/api/renders/${render.id}/retry`, 202);
    RenderJobSchema.parse(
      (
        await call("PUT", `/api/renders/${render.id}/pin`, 200, {
          pinned: true,
        })
      ).body as unknown,
    );
    const artifacts = (
      await call("GET", `/api/renders/${render.id}/artifacts`, 200)
    ).body as Array<{ id: string }>;
    await call("GET", `/api/renders/${render.id}/audio`, 200);
    await call("GET", `/api/renders/${render.id}/download`, 200);
    await call("GET", `/api/renders/${render.id}/details`, 200);
    await call("GET", `/api/renders/${render.id}/waveform`, 200);
    await call("GET", `/api/renders/${render.id}/segments`, 200);
    await call("GET", `/api/renders/${render.id}/segments/1/audio`, 200);
    await call("POST", `/api/renders/${render.id}/segments/1/export`, 200);
    await call("GET", `/api/render-artifacts/${artifacts[0]!.id}`, 200);
    SpeechCacheStatusSchema.parse(
      (await call("GET", "/api/speech-cache", 200)).body as unknown,
    );
    SpeechCacheCleanupResultSchema.parse(
      (await call("DELETE", `/api/projects/${created.id}/speech-cache`, 200))
        .body as unknown,
    );
    SpeechCacheCleanupResultSchema.parse(
      (await call("DELETE", `/api/speech-cache/${"a".repeat(64)}`, 200))
        .body as unknown,
    );
    SpeechCacheCleanupResultSchema.parse(
      (
        await call("DELETE", "/api/speech-cache", 200, {
          includeRenderedProjectClips: false,
        })
      ).body as unknown,
    );
    await call("DELETE", `/api/projects/${created.id}`, 204);

    expect([...covered].sort()).toEqual(
      REST_API_MANIFEST.map(({ method, path }) => `${method} ${path}`).sort(),
    );
  });

  it("rejects malformed path, query, body, policy, conflict, missing, and unavailable cases without credentials", async () => {
    const { app, service } = await fixture();
    const secret = "test-secret-must-not-appear";
    const invalidCases = [
      request(app)
        .post("/api/projects")
        .send({ name: "", password: secret })
        .expect(400),
      request(app).get("/api/projects/not-a-uuid").expect(400),
      request(app).put("/api/projects/not-a-uuid").send({}).expect(400),
      request(app)
        .post("/api/projects/not-a-uuid/duplicate")
        .send({})
        .expect(400),
      request(app).delete("/api/projects/not-a-uuid").expect(400),
      request(app)
        .put("/api/settings/pacing")
        .send({ durationMs: -1 })
        .expect(400),
      request(app).put("/api/settings/retention").send({}).expect(400),
      request(app)
        .post("/api/settings/retention/reclaim")
        .send({ confirm: false })
        .expect(400),
      request(app)
        .put("/api/preferences/ignored-diagnostics")
        .send({})
        .expect(400),
      request(app)
        .patch("/api/lexicon/global/built-ins/global-api/enabled")
        .send({})
        .expect(400),
      request(app).put("/api/lexicon/custom").send({}).expect(400),
      request(app)
        .post("/api/lexicon/global/built-ins/reimport")
        .send({ unexpected: true })
        .expect(400),
      request(app)
        .put("/api/connection")
        .send({ baseUrl: "http://127.0.0.1:8000", apiKey: secret })
        .expect(400),
      request(app)
        .post("/api/connection/speech-catalog")
        .send({ baseUrl: "file:///tmp/private" })
        .expect(400),
      request(app)
        .post("/api/speech-services")
        .send({
          kind: "speaches",
          shortName: "other",
          baseUrl: "http://127.0.0.1:8000",
          apiKey: secret,
        })
        .expect(400),
      request(app)
        .post("/api/speech-services")
        .send({ kind: "elevenlabs", shortName: "other", baseUrl: null })
        .expect(400),
      request(app)
        .put("/api/speech-services/speaches")
        .send({ shortName: "bad name", baseUrl: null, token: secret })
        .expect(400),
      request(app).put("/api/speech-services/order").send({}).expect(400),
      request(app)
        .put("/api/speech-services/order")
        .send({ serviceIds: ["speaches", "speaches"] })
        .expect(400),
      request(app).delete("/api/speech-services/.hidden").expect(400),
      request(app).post("/api/speech-services/.hidden/test").expect(400),
      request(app).get("/api/speech-services/.hidden/diagnostics").expect(400),
      request(app).get("/api/voice-catalog").expect(400),
      request(app)
        .put("/api/voice-catalog")
        .send({
          schemaVersion: 1,
          modelId: "model",
          entries: [{ voiceId: "same", label: secret, apiKey: secret }],
        })
        .expect(400),
      request(app)
        .post("/api/scratchpad/preview")
        .send({ text: secret })
        .expect(400),
      request(app)
        .post("/api/scratchpad/preview")
        .send({
          serviceId: `../${secret}`,
          modelId: "model",
          voiceId: "voice",
          speed: 1,
          text: "Hello.",
          applyGlobalLexicon: false,
        })
        .expect(400),
      request(app)
        .post("/api/projects/not-a-uuid/preview")
        .send({ mode: "segment", nodeOrdinal: 1 })
        .expect(400),
      request(app)
        .post("/api/projects/00000000-0000-4000-8000-000000000001/preview")
        .send({ mode: "pronunciation", text: "" })
        .expect(400),
      request(app)
        .post("/api/script-generation/prompt-preview")
        .send({ kind: "invalid", apiKey: secret })
        .expect(400),
      request(app)
        .post("/api/script-generation/skill-export")
        .send({ sourceMaterial: secret })
        .expect(400),
      request(app)
        .post("/api/projects/not-a-uuid/prompt-preview")
        .send({})
        .expect(400),
      request(app)
        .post(
          "/api/projects/00000000-0000-4000-8000-000000000001/prompt-export",
        )
        .send({ kind: "invalid", sourceMaterial: secret })
        .expect(400),
      request(app)
        .post("/api/projects/00000000-0000-4000-8000-000000000001/skill-export")
        .send({ sourceMaterial: secret })
        .expect(400),
      request(app)
        .post("/api/renders/estimate-context")
        .send({
          modelId: "model",
          voiceIds: ["voice", "voice"],
          apiKey: secret,
        })
        .expect(400),
      request(app).get("/api/projects/not-a-uuid/renders").expect(400),
      request(app).get("/api/renders/not-a-uuid").expect(400),
      request(app).get("/api/renders/not-a-uuid/events").expect(400),
      request(app).post("/api/renders/not-a-uuid/cancel").expect(400),
      request(app).post("/api/renders/not-a-uuid/retry").expect(400),
      request(app)
        .put("/api/renders/not-a-uuid/pin")
        .send({ pinned: true })
        .expect(400),
      request(app).get("/api/renders/not-a-uuid/artifacts").expect(400),
      request(app).get("/api/renders/not-a-uuid/audio").expect(400),
      request(app).get("/api/renders/not-a-uuid/waveform").expect(400),
      request(app).get("/api/renders/not-a-uuid/segments").expect(400),
      request(app)
        .get(
          "/api/renders/00000000-0000-4000-8000-000000000003/segments/zero/audio",
        )
        .expect(400),
      request(app)
        .post(
          "/api/renders/00000000-0000-4000-8000-000000000003/segments/0/export",
        )
        .expect(400),
      request(app).get("/api/render-artifacts/not-a-uuid").expect(400),
      request(app).delete("/api/projects/not-a-uuid/speech-cache").expect(400),
      request(app).delete("/api/speech-cache/not-a-key").expect(400),
      request(app)
        .delete("/api/speech-cache")
        .send({ includeRenderedProjectClips: "yes", secret })
        .expect(400),
      request(app)
        .delete("/api/speech-cache")
        .send({ includeRenderedProjectClips: false, unexpected: true, secret })
        .expect(400),
    ];
    const responses = await Promise.all(invalidCases);
    expect(
      JSON.stringify(responses.map((response) => response.body as unknown)),
    ).not.toContain(secret);

    const unavailable = createUnavailablePersistenceService({
      contractVersion: 1,
      state: "unavailable",
      databaseSchemaVersion: 1,
      targetDatabaseSchemaVersion: 3,
      databasePath: "/redacted/data.sqlite",
      latestBackupPath: null,
      code: "MIGRATION_FAILED",
      message: "Unavailable.",
      availableBackups: [],
    });
    const degraded = await listen(
      createExpressApp({ service, persistence: unavailable, context }),
    );
    await request(degraded)
      .post("/api/projects")
      .send({ name: "Blocked" })
      .expect(503);
  });
});
