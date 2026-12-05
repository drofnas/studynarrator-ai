import {
  BoundaryErrorSchema,
  ConnectionSetupStateSchema,
  ConnectionTestSummarySchema,
  RedactedConnectionDiagnosticsSchema,
  SpeechBackendConnectionSchema,
  SpeechCatalogSchema,
  SpeechServiceCollectionSchema,
  VoiceCatalogSchema,
  type SpeechBackendConnectionClient,
  type SpeechServiceClient,
  type StudyNarratorBridge,
  type VoiceCatalogClient,
} from "@studynarrator/shared-types";

declare global {
  interface Window {
    studyNarrator?: StudyNarratorBridge;
  }
}
interface RuntimeSchema<T> {
  parse(value: unknown): T;
}

class ConnectionClientError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function createRequest(fetchInput: typeof fetch) {
  return async <T>(
    path: string,
    schema: RuntimeSchema<T>,
    init?: RequestInit,
  ): Promise<T> => {
    const response = await fetchInput(path, {
      ...init,
      headers: {
        accept: "application/json",
        ...(init?.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...init?.headers,
      },
    });
    if (!response.ok) {
      let boundary;
      try {
        boundary = BoundaryErrorSchema.parse(await response.json());
      } catch {
        /* stable fallback */
      }
      throw new ConnectionClientError(
        boundary?.error.message ??
          "The connection service returned an invalid response.",
        boundary?.error.code ?? "INVALID_BOUNDARY_RESPONSE",
        response.status,
      );
    }
    return schema.parse(await response.json());
  };
}

export function createRestConnectionClient(
  fetchInput: typeof fetch = fetch,
): SpeechBackendConnectionClient {
  const request = createRequest(fetchInput);
  return {
    get: async () =>
      await request("/api/connection", SpeechBackendConnectionSchema),
    update: async (input) =>
      await request("/api/connection", SpeechBackendConnectionSchema, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    test: async () =>
      await request("/api/connection/test", ConnectionTestSummarySchema, {
        method: "POST",
      }),
    discoverSpeechCatalog: async (input, signal) =>
      await request("/api/connection/speech-catalog", SpeechCatalogSchema, {
        method: "POST",
        body: JSON.stringify(input),
        ...(signal === undefined ? {} : { signal }),
      }),
    exportDiagnostics: async () =>
      await request(
        "/api/connection/diagnostics",
        RedactedConnectionDiagnosticsSchema,
      ),
    getSetupState: async () =>
      await request("/api/setup", ConnectionSetupStateSchema),
    completeOnboarding: async () =>
      await request("/api/setup/complete", ConnectionSetupStateSchema, {
        method: "POST",
      }),
  };
}

/**
 * REST client for ordered speech-service management (ADR 0003). Failures
 * reject with a ConnectionClientError carrying the boundary `code`
 * (`NOT_FOUND`, `CONFLICT`, `VALIDATION_ERROR`, `CONNECTION_CONFIGURATION`)
 * and HTTP `status`.
 */
export function createRestSpeechServiceClient(
  fetchInput: typeof fetch = fetch,
): SpeechServiceClient {
  const request = createRequest(fetchInput);
  const servicePath = (serviceId: string) =>
    `/api/speech-services/${encodeURIComponent(serviceId)}`;
  return {
    list: async () =>
      await request("/api/speech-services", SpeechServiceCollectionSchema),
    create: async (input) =>
      await request("/api/speech-services", SpeechBackendConnectionSchema, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    update: async (serviceId, input) =>
      await request(servicePath(serviceId), SpeechBackendConnectionSchema, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    remove: async (serviceId) =>
      await request(servicePath(serviceId), SpeechServiceCollectionSchema, {
        method: "DELETE",
      }),
    reorder: async (input) =>
      await request(
        "/api/speech-services/order",
        SpeechServiceCollectionSchema,
        { method: "PUT", body: JSON.stringify(input) },
      ),
    test: async (serviceId) =>
      await request(
        `${servicePath(serviceId)}/test`,
        ConnectionTestSummarySchema,
        { method: "POST" },
      ),
    exportDiagnostics: async (serviceId) =>
      await request(
        `${servicePath(serviceId)}/diagnostics`,
        RedactedConnectionDiagnosticsSchema,
      ),
  };
}

export function createRestVoiceCatalogClient(
  fetchInput: typeof fetch = fetch,
): VoiceCatalogClient {
  const request = createRequest(fetchInput);
  return {
    get: async (modelId) =>
      await request(
        `/api/voice-catalog?modelId=${encodeURIComponent(modelId)}`,
        VoiceCatalogSchema,
      ),
    replace: async (input) =>
      await request("/api/voice-catalog", VoiceCatalogSchema, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
  };
}

export function resolveConnectionClient(
  browserWindow: Window = window,
): SpeechBackendConnectionClient {
  return (
    browserWindow.studyNarrator?.connection ?? createRestConnectionClient()
  );
}

export function resolveSpeechServiceClient(
  browserWindow: Window = window,
): SpeechServiceClient {
  return (
    browserWindow.studyNarrator?.speechServices ??
    createRestSpeechServiceClient()
  );
}

export function resolveVoiceCatalogClient(
  browserWindow: Window = window,
): VoiceCatalogClient {
  return (
    browserWindow.studyNarrator?.voiceCatalog ?? createRestVoiceCatalogClient()
  );
}

/**
 * Where speech services are reached from: the Electron main process on this
 * computer, or the StudyNarrator AI server, which may run in a container.
 */
export function resolveSpeechServiceOrigin(
  browserWindow: Window = window,
): "desktop" | "server" {
  return browserWindow.studyNarrator?.speechServices ? "desktop" : "server";
}
