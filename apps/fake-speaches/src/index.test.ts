import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  diagnoseSpeaches,
  discoverSpeachesSpeechCatalog,
  synthesizeSpeech,
} from "@studynarrator/speaches-adapter";
import {
  FAKE_MLX_AUDIO_MODEL_ID,
  FAKE_SPEACHES_MODEL_ID,
  FAKE_SPEACHES_SECONDARY_MODEL_ID,
  FAKE_SPEACHES_SECONDARY_VOICE_ID,
  FAKE_SPEACHES_VOICE_ID,
  startFakeSpeachesServer,
  type FakeSpeachesServer,
} from "./index.js";

let current: FakeSpeachesServer | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

async function diagnose(baseUrl: string, timeoutSeconds = 2) {
  return await diagnoseSpeaches({
    baseUrl,
    modelId: FAKE_SPEACHES_MODEL_ID,
    voiceId: FAKE_SPEACHES_VOICE_ID,
    apiKey: "test-secret-must-not-appear",
    timeoutSeconds,
  });
}

describe("fake MLX Audio dialect", () => {
  it("serves loaded models, a root health response, and instructed speech", async () => {
    current = await startFakeSpeachesServer({ dialect: "mlxAudio" });
    const catalog = await discoverSpeachesSpeechCatalog({
      kind: "mlxAudio",
      baseUrl: current.baseUrl,
      timeoutSeconds: 2,
      retryCount: 0,
    });
    expect(
      catalog.models
        .find(({ modelId }) => modelId === FAKE_MLX_AUDIO_MODEL_ID)
        ?.voices.map(({ voiceId }) => voiceId),
    ).toContain("vivian");

    const output = await diagnoseSpeaches({
      kind: "mlxAudio",
      baseUrl: current.baseUrl,
      modelId: FAKE_MLX_AUDIO_MODEL_ID,
      voiceId: "vivian",
      timeoutSeconds: 2,
    });
    expect(output.summary.overall).toBe("connected");

    const speech = await synthesizeSpeech({
      kind: "mlxAudio",
      baseUrl: current.baseUrl,
      modelId: FAKE_MLX_AUDIO_MODEL_ID,
      voiceId: "vivian",
      speed: 1,
      text: "Hello there.",
      instruct: "nervous, whispering",
      timeoutSeconds: 2,
      retryCount: 0,
    });
    expect(speech.mimeType).toBe("audio/wav");

    const state = current.getState();
    expect(state.dialect).toBe("mlxAudio");
    expect(state.counters["/"]).toBe(1);
    expect(state.counters["/health"]).toBeUndefined();
    expect(state.requests.at(-1)).toMatchObject({
      path: "/v1/audio/speech",
      model: FAKE_MLX_AUDIO_MODEL_ID,
      voice: "vivian",
      instruct: "nervous, whispering",
    });
  });

  it("does not serve the Speaches-only catalog routes", async () => {
    current = await startFakeSpeachesServer({ dialect: "mlxAudio" });
    expect((await fetch(`${current.baseUrl}/health`)).status).toBe(404);
    expect((await fetch(`${current.baseUrl}/v1/audio/models`)).status).toBe(
      404,
    );
    const speaches = await startFakeSpeachesServer();
    try {
      expect((await fetch(`${speaches.baseUrl}/`)).status).toBe(404);
    } finally {
      await speaches.close();
    }
  });
});

describe("fake Speaches diagnostic scenarios", () => {
  it("can bind on all interfaces for Docker host-gateway acceptance", async () => {
    current = await startFakeSpeachesServer({ host: "0.0.0.0" });
    expect((await fetch(`${current.baseUrl}/__control/state`)).status).toBe(
      200,
    );
  });

  it("reports disjoint model-scoped voice lists", async () => {
    current = await startFakeSpeachesServer();
    const catalog = await discoverSpeachesSpeechCatalog({
      baseUrl: current.baseUrl,
      timeoutSeconds: 2,
      retryCount: 0,
    });
    expect(
      catalog.models
        .find(({ modelId }) => modelId === FAKE_SPEACHES_MODEL_ID)
        ?.voices.map(({ voiceId }) => voiceId),
    ).toEqual(["af_heart", "af_sky"]);
    expect(
      catalog.models
        .find(({ modelId }) => modelId === FAKE_SPEACHES_SECONDARY_MODEL_ID)
        ?.voices.map(({ voiceId }) => voiceId),
    ).toEqual([FAKE_SPEACHES_SECONDARY_VOICE_ID]);
  });

  it("returns deterministic, decodable WAV audio and sanitized logs", async () => {
    current = await startFakeSpeachesServer();
    const output = await diagnose(current.baseUrl);
    expect(output.summary.overall).toBe("connected");
    expect(output.summary.stages.map(({ status }) => status)).toEqual(
      Array(8).fill("pass"),
    );
    expect(output.summary.stages[7]).toMatchObject({ code: "audio-valid-wav" });

    const state = current.getState();
    expect(state.counters).toMatchObject({
      "/health": 1,
      "/v1/models": 1,
      "/v1/audio/models": 1,
      "/v1/audio/speech": 1,
    });
    expect(state.requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/audio/speech",
      status: 200,
      model: FAKE_SPEACHES_MODEL_ID,
      voice: FAKE_SPEACHES_VOICE_ID,
      speed: null,
      inputLength: 34,
    });
    expect(state.requests.at(-1)?.inputHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(state)).not.toContain("test-secret-must-not-appear");
    expect(JSON.stringify(state)).not.toContain(
      "StudyNarrator AI connection check",
    );
  });

  it.each([
    ["unauthorized", "authenticationRequired", "authentication-required"],
    ["missing-model", "modelUnavailable", "model-unavailable"],
    ["rejected-voice", "voiceUnavailable", "voice-rejected-422"],
    ["empty-body", "invalidAudio", "audio-empty"],
    ["invalid-content-type", "invalidAudio", "audio-content-type-invalid"],
    ["corrupt-audio", "invalidAudio", "audio-undecodable"],
    ["redirected-voice-catalog", "disconnected", "redirect-rejected"],
  ] as const)("classifies %s", async (scenario, overall, code) => {
    current = await startFakeSpeachesServer({ scenario });
    const output = await diagnose(current.baseUrl);
    expect(output.summary.overall).toBe(overall);
    expect(
      output.summary.stages.some((candidate) => candidate.code === code),
    ).toBe(true);
    expect(JSON.stringify(output)).not.toContain("test-secret-must-not-appear");
    expect(current.getState().requests.length).toBeGreaterThan(0);
    if (scenario === "redirected-voice-catalog") {
      expect(current.getState().counters).toEqual({
        "/health": 1,
        "/v1/models": 1,
        "/v1/audio/models": 1,
      });
      expect(JSON.stringify(output.summary)).not.toContain(
        "private-redirect-target",
      );
    }
    for (const request of current.getState().requests) {
      expect(Object.keys(request).sort()).toEqual(
        [
          "inputHash",
          "inputLength",
          "instruct",
          "method",
          "model",
          "path",
          "speed",
          "status",
          "voice",
        ].sort(),
      );
    }
  });

  it("times out once with no retry", async () => {
    current = await startFakeSpeachesServer({ scenario: "timeout" });
    const output = await diagnose(current.baseUrl, 0.03);
    expect(output.summary.overall).toBe("disconnected");
    expect(output.summary.stages[3]).toMatchObject({
      status: "fail",
      code: "request-timeout",
    });
    expect(current.getState().counters["/health"]).toBe(1);
    expect(current.getState().requests).toEqual([
      expect.objectContaining({ method: "GET", path: "/health", status: 0 }),
    ]);
  });

  it("accepts root and /v1 inputs without ever requesting /v1/v1", async () => {
    current = await startFakeSpeachesServer();
    await diagnose(current.baseUrl);
    await diagnose(`${current.baseUrl}/v1`);
    const state = current.getState();
    expect(state.counters["/v1/models"]).toBe(2);
    expect(
      Object.keys(state.counters).some((path) => path.includes("/v1/v1")),
    ).toBe(false);
  });

  it("classifies a known closed port as a TCP refusal", async () => {
    const reservation = createServer();
    await new Promise<void>((resolve) =>
      reservation.listen(0, "127.0.0.1", resolve),
    );
    const address = reservation.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a reserved port.");
    await new Promise<void>((resolve, reject) =>
      reservation.close((error) => (error ? reject(error) : resolve())),
    );
    const output = await diagnose(`http://127.0.0.1:${address.port}`);
    expect(output.summary.overall).toBe("disconnected");
    expect(output.summary.stages[2]).toMatchObject({
      status: "fail",
      code: "econnrefused",
    });
  });

  it("changes scenarios and clears counters through loopback controls", async () => {
    current = await startFakeSpeachesServer();
    const changed = await fetch(`${current.baseUrl}/__control/scenario`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "missing-model" }),
    });
    expect(changed.status).toBe(200);
    expect((await diagnose(current.baseUrl)).summary.overall).toBe(
      "modelUnavailable",
    );
    const reset = await fetch(`${current.baseUrl}/__control/reset`, {
      method: "DELETE",
    });
    expect(reset.status).toBe(200);
    expect(current.getState().requests).toHaveLength(0);
  });
});
