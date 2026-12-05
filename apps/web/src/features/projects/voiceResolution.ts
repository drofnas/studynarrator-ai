import {
  SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY,
  type SpeechServiceKind,
} from "@studynarrator/shared-types";
import { GLOBAL_VOICE_CATALOG_DEFAULT_VOICE_ID } from "./projectAuthoring.js";

/**
 * Speaker voice resolution across ordered speech services (ADR 0003). The
 * first entry of `services` is the first service in the user's order; a
 * mapping whose `serviceId` is null or absent belongs to it.
 */
export interface ResolutionService {
  serviceId: string | null;
  shortName: string;
  kind: SpeechServiceKind;
  defaultVoiceId: string | null;
  /** Usable voices: enabled and offered by the service's model. */
  voices: readonly { voiceId: string }[];
  state: "loading" | "ready" | "failed" | "unconfigured";
}

export interface SpeakerVoiceState {
  voiceId: string | null;
  serviceId?: string | null | undefined;
  voiceOverride?: boolean | undefined;
  voiceHint?: string | undefined;
  serviceHint?: string | undefined;
}

export interface ResolvedSpeakerVoice {
  serviceId: string | null;
  voiceId: string | null;
}

type ScriptHintResolution =
  | { status: "none" }
  /** A service the hint may use has not finished loading its voices. */
  | { status: "pending" }
  | { status: "unknownService" }
  | { status: "voiceNotOffered"; candidates: readonly ResolutionService[] }
  | {
      status: "available";
      service: ResolutionService;
      voiceId: string;
      /** Other services that offer an unprefixed voice, in order. */
      alsoOfferedBy: readonly ResolutionService[];
    };

function settled(service: ResolutionService): boolean {
  return service.state !== "loading";
}

function offers(service: ResolutionService, voiceId: string | null): boolean {
  return (
    voiceId !== null &&
    service.voices.some((voice) => voice.voiceId === voiceId)
  );
}

function sameService(
  services: readonly ResolutionService[],
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const first = services[0]?.serviceId ?? null;
  return (left ?? first) === (right ?? first);
}

/** The service a mapping renders on: its own, or the first service. */
export function effectiveService<T extends ResolutionService>(
  speaker: Pick<SpeakerVoiceState, "serviceId">,
  services: readonly T[],
): T | undefined {
  if (speaker.serviceId === null || speaker.serviceId === undefined)
    return services[0];
  return services.find(({ serviceId }) => serviceId === speaker.serviceId);
}

/** Resolves a speaker's script voice hint against the ordered services. */
export function resolveScriptHint(
  speaker: Pick<SpeakerVoiceState, "voiceHint" | "serviceHint">,
  services: readonly ResolutionService[],
): ScriptHintResolution {
  const voiceId = speaker.voiceHint;
  if (voiceId === undefined) return { status: "none" };
  if (speaker.serviceHint !== undefined) {
    const shortName = speaker.serviceHint.toLowerCase();
    const service = services.find(
      (candidate) => candidate.shortName.toLowerCase() === shortName,
    );
    if (!service) return { status: "unknownService" };
    if (!settled(service)) return { status: "pending" };
    return offers(service, voiceId)
      ? { status: "available", service, voiceId, alsoOfferedBy: [] }
      : { status: "voiceNotOffered", candidates: [service] };
  }
  // Without a prefix the first service in order offering the voice wins, so
  // every earlier service must have settled before a later one can win.
  for (const [index, service] of services.entries()) {
    if (!settled(service)) return { status: "pending" };
    if (offers(service, voiceId)) {
      const rest = services.slice(index + 1);
      return rest.some((candidate) => !settled(candidate))
        ? { status: "pending" }
        : {
            status: "available",
            service,
            voiceId,
            alsoOfferedBy: rest.filter((candidate) =>
              offers(candidate, voiceId),
            ),
          };
    }
  }
  return { status: "voiceNotOffered", candidates: services };
}

function storedServiceId(
  speaker: Pick<SpeakerVoiceState, "serviceId">,
  services: readonly ResolutionService[],
  serviceId: string | null,
): string | null | undefined {
  // Keep the saved form when it already means this service, so mappings saved
  // before ADR 0003 (no serviceId) are not rewritten by resolution alone.
  return sameService(services, speaker.serviceId, serviceId)
    ? speaker.serviceId
    : serviceId;
}

function defaultChain(
  services: readonly ResolutionService[],
): ResolvedSpeakerVoice {
  const first = services[0];
  if (!first) return { serviceId: null, voiceId: null };
  const voiceId = offers(first, first.defaultVoiceId)
    ? first.defaultVoiceId
    : (first.voices[0]?.voiceId ?? null);
  return { serviceId: first.serviceId, voiceId };
}

/**
 * The effective service and voice for one speaker: a usable saved override,
 * then a usable script hint, then the saved voice when its service still
 * offers it, then the first service's default voice and first enabled voice.
 * Never changes the override flag.
 */
export function resolveEffectiveSpeakerVoice(
  speaker: SpeakerVoiceState,
  services: readonly ResolutionService[],
): ResolvedSpeakerVoice & { serviceIdField: string | null | undefined } {
  const current = effectiveService(speaker, services);
  const keepCurrent = current !== undefined && offers(current, speaker.voiceId);
  const hint = resolveScriptHint(speaker, services);
  const resolved: ResolvedSpeakerVoice =
    speaker.voiceOverride === true && keepCurrent
      ? { serviceId: current.serviceId, voiceId: speaker.voiceId }
      : hint.status === "available"
        ? { serviceId: hint.service.serviceId, voiceId: hint.voiceId }
        : keepCurrent
          ? { serviceId: current.serviceId, voiceId: speaker.voiceId }
          : defaultChain(services);
  return {
    ...resolved,
    serviceIdField: storedServiceId(speaker, services, resolved.serviceId),
  };
}

/**
 * A manual choice in Settings. Choosing exactly what the script asks for
 * clears the override so the speaker follows the script again; any other
 * choice is stored, with its service, as an override.
 */
export function speakerVoiceSelection(
  speaker: SpeakerVoiceState,
  services: readonly ResolutionService[],
  serviceId: string | null,
  voiceId: string,
): { serviceId: string | null; voiceId: string; voiceOverride: boolean } {
  const hint = resolveScriptHint(speaker, services);
  const chosen = services.find(
    (service) => service.serviceId === serviceId,
  )?.shortName;
  const followsScript =
    hint.status === "available"
      ? hint.service.serviceId === serviceId && hint.voiceId === voiceId
      : speaker.voiceHint === voiceId &&
        (speaker.serviceHint === undefined ||
          speaker.serviceHint.toLowerCase() === chosen?.toLowerCase());
  return { serviceId, voiceId, voiceOverride: !followsScript };
}

/**
 * The voice a new service choice starts with: its default voice when it
 * offers it, otherwise its first usable voice.
 */
export function serviceStartingVoice(
  service: ResolutionService,
): string | null {
  return offers(service, service.defaultVoiceId)
    ? service.defaultVoiceId
    : (service.voices[0]?.voiceId ?? null);
}

/**
 * The "Reset Defaults" choice for one speaker: the usable script voice,
 * otherwise the bundled default voice (af_heart) on the first service, then
 * the first service's default chain. Resetting always clears the override.
 */
export function defaultSpeakerVoice(
  speaker: SpeakerVoiceState,
  services: readonly ResolutionService[],
): {
  serviceIdField: string | null | undefined;
  voiceId: string | null;
  voiceOverride: false;
} {
  const hint = resolveScriptHint(speaker, services);
  const first = services[0];
  const resolved: ResolvedSpeakerVoice =
    hint.status === "available"
      ? { serviceId: hint.service.serviceId, voiceId: hint.voiceId }
      : first && offers(first, GLOBAL_VOICE_CATALOG_DEFAULT_VOICE_ID)
        ? {
            serviceId: first.serviceId,
            voiceId: GLOBAL_VOICE_CATALOG_DEFAULT_VOICE_ID,
          }
        : defaultChain(services);
  return {
    serviceIdField: storedServiceId(speaker, services, resolved.serviceId),
    voiceId: resolved.voiceId,
    voiceOverride: false,
  };
}

export type ScriptVoiceStatus =
  "none" | "pending" | "following" | "overridden" | "unavailable";

/** Reports whether and how a speaker follows its script voice hint. */
export function scriptVoiceStatus(
  speaker: SpeakerVoiceState,
  services: readonly ResolutionService[],
): ScriptVoiceStatus {
  const hint = resolveScriptHint(speaker, services);
  if (hint.status === "none") return "none";
  if (speaker.voiceOverride === true) {
    const followsHint =
      hint.status === "available"
        ? sameService(services, speaker.serviceId, hint.service.serviceId) &&
          speaker.voiceId === hint.voiceId
        : speaker.voiceId === speaker.voiceHint;
    if (!followsHint) return "overridden";
  }
  if (hint.status === "pending") return "pending";
  return hint.status === "available" ? "following" : "unavailable";
}

export interface SpeakerVoiceIssue {
  code:
    | "SCRIPT_VOICE_UNAVAILABLE"
    | "SCRIPT_VOICE_AMBIGUOUS"
    | "SCRIPT_DELIVERY_UNSUPPORTED";
  message: string;
}

function hintLabel(
  speaker: Pick<SpeakerVoiceState, "voiceHint" | "serviceHint">,
): string {
  return speaker.serviceHint === undefined
    ? (speaker.voiceHint ?? "")
    : `${speaker.serviceHint}:${speaker.voiceHint ?? ""}`;
}

function voiceLabel(
  services: readonly ResolutionService[],
  speaker: SpeakerVoiceState,
): string {
  if (!speaker.voiceId) return "no voice";
  const service = effectiveService(speaker, services);
  return services.length > 1 && service
    ? `${service.shortName}:${speaker.voiceId}`
    : speaker.voiceId;
}

/**
 * Non-blocking warnings for one speaker once its voice has resolved:
 * an unusable script voice, an unprefixed script voice that several services
 * offer, and script deliveries its service cannot perform.
 */
export function speakerVoiceIssues(
  speaker: SpeakerVoiceState & { speakerId: string },
  services: readonly ResolutionService[],
  hasScriptDelivery: boolean,
): SpeakerVoiceIssue[] {
  const issues: SpeakerVoiceIssue[] = [];
  const hint = resolveScriptHint(speaker, services);
  const status = scriptVoiceStatus(speaker, services);
  const using = voiceLabel(services, speaker);
  if (status === "unavailable")
    issues.push({
      code: "SCRIPT_VOICE_UNAVAILABLE",
      message:
        hint.status === "unknownService"
          ? `Script voice ${hintLabel(speaker)} for speaker ${speaker.speakerId} names no speech service called ${speaker.serviceHint ?? ""}. Using ${using} instead.`
          : services.length > 1 || speaker.serviceHint !== undefined
            ? `Script voice ${hintLabel(speaker)} for speaker ${speaker.speakerId} is not offered by ${speaker.serviceHint === undefined ? "any speech service" : `speech service ${speaker.serviceHint}`}. Using ${using} instead.`
            : `Script voice ${hintLabel(speaker)} for speaker ${speaker.speakerId} is not available for the selected model. Using ${using} instead.`,
    });
  if (
    status === "following" &&
    hint.status === "available" &&
    hint.alsoOfferedBy.length > 0
  )
    issues.push({
      code: "SCRIPT_VOICE_AMBIGUOUS",
      message: `Script voice ${hintLabel(speaker)} for speaker ${speaker.speakerId} is offered by ${[hint.service, ...hint.alsoOfferedBy].map(({ shortName }) => shortName).join(", ")}. Using ${hint.service.shortName}, the first in order. Write ${hint.service.shortName}:${hint.voiceId} or another service's short name to choose explicitly.`,
    });
  const service = effectiveService(speaker, services);
  if (
    hasScriptDelivery &&
    service &&
    !SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY[service.kind]
  )
    issues.push({
      code: "SCRIPT_DELIVERY_UNSUPPORTED",
      message: `The script gives speaker ${speaker.speakerId} a delivery, but speech service ${service.shortName} cannot perform deliveries. They are ignored for this speaker.`,
    });
  return issues;
}
