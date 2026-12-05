import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ConnectionTestSummarySchema,
  SpeechCatalogSchema,
} from "@studynarrator/shared-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  diagnoseSpeaches,
  discoverSpeachesSpeechCatalog,
  knownMlxAudioVoices,
  mlxAudioSpeechCatalog,
  synthesizeSpeech,
} from "./index.js";

const QWEN = "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16";
const probeAudio = vi.fn(async () => ({ decodable: true, formatName: "wav" }));

interface Recorded {
  method: string;
  url: string;
  body: string;
}

let server: Server | undefined;

async function mlxFixture(loadedModels: string[] = [QWEN]) {
  const requests: Recorded[] = [];
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        body,
      });
      if (request.url === "/") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ message: "Welcome" }));
      } else if (request.url === "/v1/models") {
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            object: "list",
            data: loadedModels.map((id) => ({ id, object: "model" })),
          }),
        );
      } else if (request.url === "/v1/audio/speech") {
        response
          .writeHead(200, { "Content-Type": "audio/wav" })
          .end(new Uint8Array([82, 73, 70, 70]));
      } else {
        response.writeHead(404).end();
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${String(port)}`, requests };
}

afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

describe("MLX Audio known models", () => {
  it("lists the Qwen3-TTS CustomVoice speakers for every known variant", () => {
    const voices = knownMlxAudioVoices(QWEN)?.map(({ voiceId }) => voiceId);

    expect(voices).toEqual([
      "serena",
      "vivian",
      "uncle_fu",
      "ryan",
      "aiden",
      "ono_anna",
      "sohee",
      "eric",
      "dylan",
    ]);
    expect(
      knownMlxAudioVoices("mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit"),
    ).toHaveLength(9);
    expect(knownMlxAudioVoices("mlx-community/unknown")).toBeNull();
  });

  it("merges loaded models after the known ones without duplicates", () => {
    const catalog = mlxAudioSpeechCatalog([
      QWEN,
      "custom/model",
      "custom/model",
    ]);

    expect(SpeechCatalogSchema.parse(catalog)).toEqual(catalog);
    expect(
      catalog.models.filter(({ modelId }) => modelId === QWEN),
    ).toHaveLength(1);
    expect(catalog.models.at(-1)).toEqual({
      modelId: "custom/model",
      voices: [],
    });
    expect(catalog.models[0]?.voices[2]).toEqual({
      voiceId: "uncle_fu",
      name: "Uncle Fu",
      language: null,
      gender: null,
    });
  });
});

describe("MLX Audio discovery", () => {
  it("reads loaded models from /v1/models and adds the known catalog", async () => {
    const fixture = await mlxFixture(["custom/loaded"]);

    const catalog = await discoverSpeachesSpeechCatalog({
      kind: "mlxAudio",
      baseUrl: fixture.baseUrl,
      timeoutSeconds: 2,
      retryCount: 0,
    });

    expect(fixture.requests.map(({ url }) => url)).toEqual(["/v1/models"]);
    expect(catalog.models.map(({ modelId }) => modelId)).toContain(QWEN);
    expect(catalog.models.at(-1)).toEqual({
      modelId: "custom/loaded",
      voices: [],
    });
  });
});

describe("MLX Audio diagnostics", () => {
  it("checks the root, accepts a known model that is not loaded, and verifies speech", async () => {
    const fixture = await mlxFixture([]);

    const { summary } = await diagnoseSpeaches(
      {
        kind: "mlxAudio",
        baseUrl: fixture.baseUrl,
        modelId: QWEN,
        voiceId: "ryan",
        timeoutSeconds: 2,
      },
      { probeAudio },
    );

    expect(ConnectionTestSummarySchema.parse(summary).overall).toBe(
      "connected",
    );
    expect(summary.stages.map(({ code }) => code)).toEqual([
      "url-valid",
      "dns-ip-literal",
      "tcp-connected",
      "http-reachable",
      "authentication-accepted",
      "model-available",
      "voice-listed-for-model",
      "audio-valid-wav",
    ]);
    expect(summary.stages[3]?.message).toBe(
      "The MLX Audio HTTP service responded.",
    );
    expect(summary.availableVoiceIds).toContain("vivian");
    expect(
      fixture.requests.map(({ method, url }) => `${method} ${url}`),
    ).toEqual(["GET /", "GET /v1/models", "POST /v1/audio/speech"]);
  });

  it("leaves an unknown, unloaded model to the speech stage", async () => {
    const fixture = await mlxFixture([]);

    const { summary } = await diagnoseSpeaches(
      {
        kind: "mlxAudio",
        baseUrl: fixture.baseUrl,
        modelId: "custom/model",
        voiceId: "anyone",
        timeoutSeconds: 2,
      },
      { probeAudio },
    );

    expect(summary.overall).toBe("connected");
    expect(summary.stages[5]?.code).toBe("model-loads-on-demand");
    expect(summary.stages[6]).toMatchObject({
      status: "skipped",
      code: "voice-list-unavailable",
    });
    expect(summary.availableModelIds).toContain("custom/model");
  });

  it("rejects a voice the known model does not offer before synthesizing", async () => {
    const fixture = await mlxFixture();

    const { summary } = await diagnoseSpeaches(
      {
        kind: "mlxAudio",
        baseUrl: fixture.baseUrl,
        modelId: QWEN,
        voiceId: "af_heart",
        timeoutSeconds: 2,
      },
      { probeAudio },
    );

    expect(summary.overall).toBe("voiceUnavailable");
    expect(summary.stages[6]).toMatchObject({
      stage: "voice",
      status: "fail",
      code: "voice-not-offered",
    });
    expect(summary.stages[7]?.status).toBe("skipped");
    expect(fixture.requests.some(({ url }) => url === "/v1/audio/speech")).toBe(
      false,
    );
  });
});

describe("MLX Audio synthesis", () => {
  const input = {
    kind: "mlxAudio" as const,
    modelId: QWEN,
    voiceId: "vivian",
    speed: 1,
    text: "Is anybody in there?",
    timeoutSeconds: 2,
    retryCount: 0,
  };

  it("sends a trimmed delivery as instruct", async () => {
    const fixture = await mlxFixture();

    const result = await synthesizeSpeech(
      {
        ...input,
        baseUrl: fixture.baseUrl,
        instruct: "  nervous, whispering ",
      },
      { probeAudio },
    );

    expect(result.mimeType).toBe("audio/wav");
    expect(JSON.parse(fixture.requests[0]!.body)).toEqual({
      model: QWEN,
      voice: "vivian",
      speed: 1,
      input: "Is anybody in there?",
      response_format: "wav",
      instruct: "nervous, whispering",
    });
  });

  it("omits instruct when there is no delivery and for Speaches", async () => {
    const fixture = await mlxFixture();

    await synthesizeSpeech(
      { ...input, baseUrl: fixture.baseUrl, instruct: "   " },
      { probeAudio },
    );
    await synthesizeSpeech(
      {
        ...input,
        kind: "speaches",
        baseUrl: fixture.baseUrl,
        instruct: "angry",
      },
      { probeAudio },
    );

    for (const { body } of fixture.requests)
      expect(JSON.parse(body)).not.toHaveProperty("instruct");
  });

  it("names MLX Audio in failures", async () => {
    const failure = await synthesizeSpeech(
      { ...input, baseUrl: "http://127.0.0.1:1" },
      {
        fetch: vi.fn(
          async () => new Response("", { status: 503 }),
        ) as typeof fetch,
        probeAudio,
      },
    ).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: "unavailable",
      message: "MLX Audio is temporarily unavailable for synthesis.",
    });
  });
});
