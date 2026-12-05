import { describe, expect, it, vi } from "vitest";
import {
  createRestConnectionClient,
  createRestSpeechServiceClient,
  createRestVoiceCatalogClient,
  resolveConnectionClient,
  resolveSpeechServiceClient,
  resolveSpeechServiceOrigin,
  resolveVoiceCatalogClient,
} from "./connectionsClient.js";

const connection = {
  serviceId: "speaches",
  shortName: "speaches",
  position: 0,
  backendId: "speaches",
  baseUrl: "http://127.0.0.1:8000",
  suppliedUrlForm: "root",
  configured: true,
  defaultModelId: "model",
  defaultVoiceId: "voice",
  timeoutSeconds: 120,
  retryCount: 2,
  responseFormat: "wav",
  lastTestedAt: null,
  lastSuccessfulTestAt: null,
  lastTestSummary: null,
  createdAt: "2026-08-12T12:00:00.000Z",
  updatedAt: "2026-08-12T12:00:00.000Z",
};

describe("connection REST clients", () => {
  it("prefers the narrow Electron clients", () => {
    const electronConnection = { get: vi.fn() };
    const voiceCatalog = { get: vi.fn() };
    const browser = {
      studyNarrator: { connection: electronConnection, voiceCatalog },
    } as never;
    expect(resolveConnectionClient(browser)).toBe(electronConnection);
    expect(resolveVoiceCatalogClient(browser)).toBe(voiceCatalog);
  });

  it("updates the singular connection route", async () => {
    const fetchInput = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(connection), { status: 200 }),
    );
    await createRestConnectionClient(fetchInput).update({
      baseUrl: "http://127.0.0.1:8000",
      defaultModelId: "model",
      defaultVoiceId: "voice",
      timeoutSeconds: 120,
      retryCount: 2,
      responseFormat: "wav",
    });
    expect(fetchInput.mock.calls[0]?.[0]).toBe("/api/connection");
    expect(fetchInput.mock.calls[0]?.[1]).toMatchObject({ method: "PUT" });
  });

  it("discovers a draft speech catalog without persisting it", async () => {
    const catalog = {
      schemaVersion: 1,
      models: [
        {
          modelId: "model",
          voices: [
            { voiceId: "voice", name: null, language: null, gender: null },
          ],
        },
      ],
    };
    const fetchInput = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(catalog), { status: 200 }),
    );
    const draft = {
      baseUrl: "http://127.0.0.1:8000",
      timeoutSeconds: 120,
      retryCount: 2,
    };
    await expect(
      createRestConnectionClient(fetchInput).discoverSpeechCatalog(draft),
    ).resolves.toEqual(catalog);
    expect(fetchInput.mock.calls[0]?.[0]).toBe(
      "/api/connection/speech-catalog",
    );
    expect(fetchInput.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify(draft),
    });
  });

  it("rejects malformed connection output", async () => {
    const fetchInput = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            ...connection,
            apiKey: "test-secret-must-not-appear",
          }),
          { status: 200 },
        ),
    );
    await expect(
      createRestConnectionClient(fetchInput).get(),
    ).rejects.toThrow();
  });

  it("encodes model IDs as a query value", async () => {
    const catalog = { schemaVersion: 1, modelId: "org/model", entries: [] };
    const fetchInput = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(catalog), { status: 200 }),
    );
    await expect(
      createRestVoiceCatalogClient(fetchInput).get("org/model"),
    ).resolves.toEqual(catalog);
    expect(fetchInput.mock.calls[0]?.[0]).toBe(
      "/api/voice-catalog?modelId=org%2Fmodel",
    );
  });
});

describe("speech service REST client", () => {
  const summary = {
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
      stage,
      status: "pass",
      code: `${stage}-pass`,
      message: "Passed.",
      durationMs: 1,
    })),
    availableModelIds: [],
    availableVoiceIds: [],
  };
  const respond = (body: unknown, status = 200) =>
    vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(body), { status }),
    );

  it("prefers the narrow Electron speech service client", () => {
    const speechServices = { list: vi.fn() };
    const browser = { studyNarrator: { speechServices } } as never;
    expect(resolveSpeechServiceClient(browser)).toBe(speechServices);
  });

  it("reports where speech services are reached from", () => {
    const desktop = { studyNarrator: { speechServices: {} } } as never;
    const browser = {} as never;
    expect(resolveSpeechServiceOrigin(desktop)).toBe("desktop");
    expect(resolveSpeechServiceOrigin(browser)).toBe("server");
  });

  it("calls every speech service route with the expected method", async () => {
    const mlx = {
      ...connection,
      serviceId: "00000000-0000-4000-8000-000000000001",
      shortName: "mlx",
      position: 1,
      backendId: "mlxAudio",
    };
    const calls: Array<[string, string | undefined, unknown]> = [];
    const responses: unknown[] = [
      [connection, mlx],
      mlx,
      mlx,
      [mlx, connection],
      summary,
      [connection],
    ];
    const fetchInput = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push([
          input as string,
          init?.method,
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        ]);
        return new Response(JSON.stringify(responses.shift()), {
          status: 200,
        });
      },
    );
    const client = createRestSpeechServiceClient(fetchInput);
    await expect(client.list()).resolves.toHaveLength(2);
    await client.create({
      kind: "mlxAudio",
      shortName: "mlx",
      baseUrl: "http://127.0.0.1:8001",
      defaultModelId: "model",
      defaultVoiceId: null,
    });
    await client.update(mlx.serviceId, {
      shortName: "mlx",
      baseUrl: "http://127.0.0.1:8001",
      defaultModelId: "model",
      defaultVoiceId: null,
    });
    await client.reorder({ serviceIds: [mlx.serviceId, "speaches"] });
    await client.test(mlx.serviceId);
    await client.remove(mlx.serviceId);
    expect(calls.map(([path, method]) => `${method ?? "GET"} ${path}`)).toEqual(
      [
        "GET /api/speech-services",
        "POST /api/speech-services",
        `PUT /api/speech-services/${mlx.serviceId}`,
        "PUT /api/speech-services/order",
        `POST /api/speech-services/${mlx.serviceId}/test`,
        `DELETE /api/speech-services/${mlx.serviceId}`,
      ],
    );
    expect(calls[3]?.[2]).toEqual({ serviceIds: [mlx.serviceId, "speaches"] });
  });

  it("requests per-service diagnostics with an encoded ID", async () => {
    const fetchInput = respond({});
    await expect(
      createRestSpeechServiceClient(fetchInput).exportDiagnostics("a/b"),
    ).rejects.toThrow();
    expect(fetchInput.mock.calls[0]?.[0]).toBe(
      "/api/speech-services/a%2Fb/diagnostics",
    );
  });

  it("surfaces the boundary code and status of a conflict", async () => {
    const fetchInput = respond(
      {
        error: {
          code: "CONFLICT",
          message: "The persistence operation conflicts with existing data.",
        },
      },
      409,
    );
    await expect(
      createRestSpeechServiceClient(fetchInput).remove("speaches"),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
  });

  it("rejects credential-shaped speech service output", async () => {
    const fetchInput = respond([
      { ...connection, apiKey: "test-secret-must-not-appear" },
    ]);
    await expect(
      createRestSpeechServiceClient(fetchInput).list(),
    ).rejects.toThrow();
  });
});
