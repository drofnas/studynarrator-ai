import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";
import type {
  SpeechBackendConnection,
  SpeechCatalog,
  SpeechServiceKind,
  VoiceCatalog,
  VoiceCatalogEntry,
} from "@studynarrator/shared-types";
import { queryKeys } from "@/app/queryKeys.js";
import { useConnections } from "@/features/connections/ConnectionProvider.js";
import {
  presentVoices,
  type PresentedVoice,
} from "@/features/connections/voicePresentation.js";
import { supportedProjectVoices } from "./projectAuthoring.js";

type ServiceVoiceState = "loading" | "ready" | "failed" | "unconfigured";

/** The voices one speech service can offer a project's speakers. */
export interface ServiceVoiceOptions {
  /** Null only for the first service before its identity has loaded. */
  serviceId: string | null;
  shortName: string;
  kind: SpeechServiceKind;
  /** The first link of the default chain for this service. */
  defaultVoiceId: string | null;
  /** Enabled voices the service's model offers. */
  voices: readonly VoiceCatalogEntry[];
  presented: readonly PresentedVoice[];
  state: ServiceVoiceState;
}

interface QueryState<T> {
  status: UseQueryResult<T>["status"];
  data: T | undefined;
}

function queryStates<T>(results: UseQueryResult<T>[]): QueryState<T>[] {
  return results.map(({ status, data }) => ({ status, data }));
}
// Stable references let useQueries keep each combined result between renders.
const combineSpeechCatalogs = queryStates<SpeechCatalog>;
const combineVoiceCatalogs = queryStates<VoiceCatalog>;

function usable(service: SpeechBackendConnection): boolean {
  return Boolean(
    service.configured && service.baseUrl && service.defaultModelId,
  );
}

function optionsFor(
  service: SpeechBackendConnection,
  speech: QueryState<SpeechCatalog> | undefined,
  catalog: QueryState<VoiceCatalog> | undefined,
): ServiceVoiceOptions {
  const base = {
    serviceId: service.serviceId,
    shortName: service.shortName,
    kind: service.backendId,
    defaultVoiceId: service.defaultVoiceId,
  };
  if (!usable(service))
    return { ...base, voices: [], presented: [], state: "unconfigured" };
  if (speech?.status === "error" || catalog?.status === "error")
    return { ...base, voices: [], presented: [], state: "failed" };
  if (!speech?.data || !catalog?.data)
    return { ...base, voices: [], presented: [], state: "loading" };
  const model = speech.data.models.find(
    ({ modelId }) => modelId === service.defaultModelId,
  );
  const voices = supportedProjectVoices(
    catalog.data.entries,
    model?.voices ?? [],
  );
  const selectable = new Set(voices.map(({ voiceId }) => voiceId));
  return {
    ...base,
    voices,
    presented: presentVoices(
      model?.voices.filter(({ voiceId }) => selectable.has(voiceId)) ?? [],
      voices,
    ),
    state: "ready",
  };
}

/**
 * Loads the voices of every service after the first. The first service keeps
 * the shared catalog state the rest of the workspace already uses.
 */
export function useAdditionalServiceVoiceOptions(
  services: readonly SpeechBackendConnection[],
): ServiceVoiceOptions[] {
  const workspace = useConnections();
  const speech = useQueries({
    queries: services.map((service) => {
      const input = {
        kind: service.backendId,
        baseUrl: service.baseUrl ?? "",
        timeoutSeconds: service.timeoutSeconds,
        retryCount: service.retryCount,
      };
      return {
        queryKey: queryKeys.connection.speechCatalog(input),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          workspace.discoverCatalog(input, signal),
        enabled: usable(service),
        retry: false,
        staleTime: 60_000,
      };
    }),
    combine: combineSpeechCatalogs,
  });
  const catalogs = useQueries({
    queries: services.map((service) => ({
      queryKey: queryKeys.connection.voiceCatalog(service.defaultModelId ?? ""),
      queryFn: () => workspace.getCatalog(service.defaultModelId ?? ""),
      enabled: usable(service),
      retry: false,
    })),
    combine: combineVoiceCatalogs,
  });
  return useMemo(
    () =>
      services.map((service, index) =>
        optionsFor(service, speech[index], catalogs[index]),
      ),
    [catalogs, services, speech],
  );
}
