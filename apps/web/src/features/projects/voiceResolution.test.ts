import { describe, expect, it } from "vitest";
import {
  defaultSpeakerVoice,
  resolveEffectiveSpeakerVoice,
  resolveScriptHint,
  scriptVoiceStatus,
  serviceStartingVoice,
  speakerVoiceIssues,
  speakerVoiceSelection,
  type ResolutionService,
} from "./voiceResolution.js";

function service(
  serviceId: string,
  shortName: string,
  voiceIds: string[],
  overrides: Partial<ResolutionService> = {},
): ResolutionService {
  return {
    serviceId,
    shortName,
    kind: "speaches",
    defaultVoiceId: voiceIds[0] ?? null,
    voices: voiceIds.map((voiceId) => ({ voiceId })),
    state: "ready",
    ...overrides,
  };
}

const kokoro = service("speaches", "speaches", [
  "voice-first",
  "voice-default",
  "af_heart",
  "shared",
]);
const mlx = service("mlx-1", "MLX", ["vivian", "ryan", "shared"], {
  kind: "mlxAudio",
  defaultVoiceId: "ryan",
});
const services = [kokoro, mlx];

describe("single-service resolution (ADR 0002 behavior)", () => {
  const only = [
    service("speaches", "speaches", ["voice-first", "voice-default"], {
      defaultVoiceId: "voice-default",
    }),
  ];
  const resolve = (
    speaker: Parameters<typeof resolveEffectiveSpeakerVoice>[0],
  ) => resolveEffectiveSpeakerVoice(speaker, only).voiceId;

  it("prefers a usable override, then a usable script hint, then the default chain", () => {
    expect(
      resolve({
        voiceId: "voice-first",
        voiceOverride: true,
        voiceHint: "voice-default",
      }),
    ).toBe("voice-first");
    expect(
      resolve({
        voiceId: "voice-first",
        voiceOverride: false,
        voiceHint: "voice-default",
      }),
    ).toBe("voice-default");
    expect(resolve({ voiceId: null, voiceHint: "voice-first" })).toBe(
      "voice-first",
    );
    expect(
      resolve({
        voiceId: "voice-disabled",
        voiceOverride: true,
        voiceHint: "voice-first",
      }),
    ).toBe("voice-first");
    expect(resolve({ voiceId: null, voiceHint: "missing" })).toBe(
      "voice-default",
    );
    expect(resolve({ voiceId: "voice-first", voiceHint: "missing" })).toBe(
      "voice-first",
    );
    expect(resolve({ voiceId: "legacy" })).toBe("voice-default");
    expect(
      resolveEffectiveSpeakerVoice({ voiceId: "legacy" }, [
        service("speaches", "speaches", ["only"], { defaultVoiceId: "gone" }),
      ]).voiceId,
    ).toBe("only");
    expect(resolveEffectiveSpeakerVoice({ voiceId: null }, []).voiceId).toBe(
      null,
    );
  });

  it("does not rewrite a legacy mapping's missing service", () => {
    expect(
      resolveEffectiveSpeakerVoice({ voiceId: "voice-first" }, only),
    ).toEqual({
      serviceId: "speaches",
      voiceId: "voice-first",
      serviceIdField: undefined,
    });
  });

  it("records an override unless the starred script voice is chosen", () => {
    expect(
      speakerVoiceSelection(
        { voiceId: null, voiceHint: "voice-first" },
        only,
        "speaches",
        "voice-default",
      ),
    ).toEqual({
      serviceId: "speaches",
      voiceId: "voice-default",
      voiceOverride: true,
    });
    expect(
      speakerVoiceSelection(
        { voiceId: null, voiceHint: "voice-first" },
        only,
        "speaches",
        "voice-first",
      ).voiceOverride,
    ).toBe(false);
    expect(
      speakerVoiceSelection({ voiceId: null }, only, "speaches", "voice-first")
        .voiceOverride,
    ).toBe(true);
  });

  it("reports whether a speaker follows, overrides, or cannot use its script voice", () => {
    expect(scriptVoiceStatus({ voiceId: "voice-first" }, only)).toBe("none");
    expect(
      scriptVoiceStatus(
        { voiceId: "voice-first", voiceHint: "voice-first" },
        only,
      ),
    ).toBe("following");
    expect(
      scriptVoiceStatus(
        {
          voiceId: "voice-default",
          voiceOverride: true,
          voiceHint: "voice-first",
        },
        only,
      ),
    ).toBe("overridden");
    expect(
      scriptVoiceStatus(
        { voiceId: "voice-default", voiceHint: "missing" },
        only,
      ),
    ).toBe("unavailable");
  });

  it("keeps the single-model warning wording", () => {
    expect(
      speakerVoiceIssues(
        { speakerId: "bob", voiceId: "voice-default", voiceHint: "missing" },
        only,
        false,
      ),
    ).toEqual([
      {
        code: "SCRIPT_VOICE_UNAVAILABLE",
        message:
          "Script voice missing for speaker bob is not available for the selected model. Using voice-default instead.",
      },
    ]);
  });
});

describe("multi-service script hints", () => {
  it("uses only the named service, matching its short name case-insensitively", () => {
    expect(
      resolveScriptHint({ voiceHint: "vivian", serviceHint: "mlx" }, services),
    ).toMatchObject({ status: "available", voiceId: "vivian", service: mlx });
    expect(
      resolveScriptHint({ voiceHint: "shared", serviceHint: "mlx" }, services),
    ).toMatchObject({ status: "available", service: mlx, alsoOfferedBy: [] });
    expect(
      resolveScriptHint(
        { voiceHint: "af_heart", serviceHint: "MLX" },
        services,
      ),
    ).toMatchObject({ status: "voiceNotOffered" });
    expect(
      resolveScriptHint({ voiceHint: "vivian", serviceHint: "nope" }, services),
    ).toEqual({ status: "unknownService" });
  });

  it("picks the first service in order for an unprefixed voice", () => {
    expect(resolveScriptHint({ voiceHint: "vivian" }, services)).toMatchObject({
      status: "available",
      service: mlx,
      alsoOfferedBy: [],
    });
    expect(resolveScriptHint({ voiceHint: "shared" }, services)).toMatchObject({
      status: "available",
      service: kokoro,
      alsoOfferedBy: [mlx],
    });
    expect(
      resolveScriptHint({ voiceHint: "shared" }, [mlx, kokoro]),
    ).toMatchObject({ service: mlx, alsoOfferedBy: [kokoro] });
    expect(resolveScriptHint({ voiceHint: "nobody" }, services)).toMatchObject({
      status: "voiceNotOffered",
    });
  });

  it("waits for services that could still change the outcome", () => {
    const loading = { ...mlx, state: "loading" as const, voices: [] };
    expect(
      resolveScriptHint({ voiceHint: "vivian", serviceHint: "mlx" }, [
        kokoro,
        loading,
      ]),
    ).toEqual({ status: "pending" });
    expect(
      resolveScriptHint({ voiceHint: "shared" }, [kokoro, loading]),
    ).toEqual({ status: "pending" });
    expect(
      resolveScriptHint({ voiceHint: "x", serviceHint: "other" }, [
        kokoro,
        loading,
      ]),
    ).toEqual({ status: "unknownService" });
    expect(
      resolveScriptHint({ voiceHint: "voice-first", serviceHint: "speaches" }, [
        kokoro,
        loading,
      ]),
    ).toMatchObject({ status: "available" });
    expect(
      scriptVoiceStatus({ voiceId: null, voiceHint: "shared" }, [
        kokoro,
        loading,
      ]),
    ).toBe("pending");
  });

  it("resolves a prefixed hint to its service and stores that service", () => {
    expect(
      resolveEffectiveSpeakerVoice(
        { voiceId: null, voiceHint: "vivian", serviceHint: "mlx" },
        services,
      ),
    ).toEqual({
      serviceId: "mlx-1",
      voiceId: "vivian",
      serviceIdField: "mlx-1",
    });
  });

  it("keeps a usable override on another service and treats null as the first service", () => {
    expect(
      resolveEffectiveSpeakerVoice(
        {
          voiceId: "ryan",
          serviceId: "mlx-1",
          voiceOverride: true,
          voiceHint: "voice-first",
        },
        services,
      ),
    ).toMatchObject({ serviceId: "mlx-1", voiceId: "ryan" });
    expect(
      resolveEffectiveSpeakerVoice(
        { voiceId: "ryan", serviceId: null, voiceOverride: true },
        services,
      ),
    ).toEqual({
      serviceId: "speaches",
      voiceId: "voice-first",
      serviceIdField: null,
    });
  });

  it("falls back to the first service when the saved service was removed", () => {
    expect(
      resolveEffectiveSpeakerVoice(
        { voiceId: "vivian", serviceId: "deleted", voiceOverride: true },
        services,
      ),
    ).toEqual({
      serviceId: "speaches",
      voiceId: "voice-first",
      serviceIdField: "speaches",
    });
  });

  it("uses the first service's default chain after reordering", () => {
    expect(
      resolveEffectiveSpeakerVoice({ voiceId: null }, [mlx, kokoro]),
    ).toEqual({
      serviceId: "mlx-1",
      voiceId: "ryan",
      serviceIdField: undefined,
    });
  });

  it("stores the service of a manual choice and follows the script for its exact target", () => {
    const speaker = { voiceId: null, voiceHint: "vivian", serviceHint: "mlx" };
    expect(speakerVoiceSelection(speaker, services, "mlx-1", "vivian")).toEqual(
      {
        serviceId: "mlx-1",
        voiceId: "vivian",
        voiceOverride: false,
      },
    );
    expect(
      speakerVoiceSelection(speaker, services, "speaches", "voice-first"),
    ).toMatchObject({ serviceId: "speaches", voiceOverride: true });
    expect(
      speakerVoiceSelection(
        { voiceId: null, voiceHint: "gone", serviceHint: "MLX" },
        services,
        "mlx-1",
        "gone",
      ).voiceOverride,
    ).toBe(false);
  });

  it("reports an override against a different service as overridden", () => {
    expect(
      scriptVoiceStatus(
        {
          voiceId: "shared",
          serviceId: "mlx-1",
          voiceOverride: true,
          voiceHint: "shared",
        },
        services,
      ),
    ).toBe("overridden");
    expect(
      scriptVoiceStatus(
        {
          voiceId: "shared",
          serviceId: null,
          voiceOverride: true,
          voiceHint: "shared",
        },
        services,
      ),
    ).toBe("following");
  });

  it("resets to the script voice, then af_heart on the first service, then its default chain", () => {
    expect(
      defaultSpeakerVoice(
        { voiceId: "voice-first", voiceHint: "vivian", serviceHint: "mlx" },
        services,
      ),
    ).toEqual({
      serviceIdField: "mlx-1",
      voiceId: "vivian",
      voiceOverride: false,
    });
    expect(
      defaultSpeakerVoice(
        { voiceId: "ryan", serviceId: "mlx-1", voiceOverride: true },
        services,
      ),
    ).toEqual({
      serviceIdField: "speaches",
      voiceId: "af_heart",
      voiceOverride: false,
    });
    expect(defaultSpeakerVoice({ voiceId: null }, [mlx, kokoro])).toEqual({
      serviceIdField: undefined,
      voiceId: "ryan",
      voiceOverride: false,
    });
  });

  it("starts a newly chosen service on its default, then first voice", () => {
    expect(serviceStartingVoice(mlx)).toBe("ryan");
    expect(serviceStartingVoice({ ...mlx, defaultVoiceId: "gone" })).toBe(
      "vivian",
    );
    expect(serviceStartingVoice({ ...mlx, voices: [] })).toBeNull();
  });
});

describe("speaker voice warnings", () => {
  it("names unknown services and voices a named service does not offer", () => {
    expect(
      speakerVoiceIssues(
        {
          speakerId: "alice",
          voiceId: "voice-first",
          voiceHint: "vivian",
          serviceHint: "nope",
        },
        services,
        false,
      ),
    ).toEqual([
      {
        code: "SCRIPT_VOICE_UNAVAILABLE",
        message:
          "Script voice nope:vivian for speaker alice names no speech service called nope. Using speaches:voice-first instead.",
      },
    ]);
    expect(
      speakerVoiceIssues(
        {
          speakerId: "alice",
          voiceId: "voice-first",
          voiceHint: "af_heart",
          serviceHint: "mlx",
        },
        services,
        false,
      )[0]?.message,
    ).toBe(
      "Script voice mlx:af_heart for speaker alice is not offered by speech service mlx. Using speaches:voice-first instead.",
    );
    expect(
      speakerVoiceIssues(
        { speakerId: "alice", voiceId: null, voiceHint: "nobody" },
        services,
        false,
      )[0]?.message,
    ).toBe(
      "Script voice nobody for speaker alice is not offered by any speech service. Using no voice instead.",
    );
  });

  it("notes an unprefixed voice that several services offer", () => {
    expect(
      speakerVoiceIssues(
        { speakerId: "bob", voiceId: "shared", voiceHint: "shared" },
        services,
        false,
      ),
    ).toEqual([
      {
        code: "SCRIPT_VOICE_AMBIGUOUS",
        message:
          "Script voice shared for speaker bob is offered by speaches, MLX. Using speaches, the first in order. Write speaches:shared or another service's short name to choose explicitly.",
      },
    ]);
    expect(
      speakerVoiceIssues(
        {
          speakerId: "bob",
          voiceId: "ryan",
          serviceId: "mlx-1",
          voiceOverride: true,
          voiceHint: "shared",
        },
        services,
        false,
      ),
    ).toEqual([]);
  });

  it("warns when script deliveries reach a service that cannot perform them", () => {
    expect(
      speakerVoiceIssues(
        { speakerId: "carol", voiceId: "voice-first" },
        services,
        true,
      ),
    ).toEqual([
      {
        code: "SCRIPT_DELIVERY_UNSUPPORTED",
        message:
          "The script gives speaker carol a delivery, but speech service speaches cannot perform deliveries. They are ignored for this speaker.",
      },
    ]);
    expect(
      speakerVoiceIssues(
        { speakerId: "carol", voiceId: "vivian", serviceId: "mlx-1" },
        services,
        true,
      ),
    ).toEqual([]);
  });
});
