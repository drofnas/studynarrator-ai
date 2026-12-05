import { isIP } from "node:net";
import {
  APPLICATION_VERSION,
  CONNECTION_DIAGNOSTIC_SCHEMA_VERSION,
  ConnectionSetupStateSchema,
  ConnectionTestSummarySchema,
  RedactedConnectionDiagnosticsSchema,
  SpeechCatalogDiscoveryInputSchema,
  SpeechBackendConnectionAuthoringSchema,
  SpeechCatalogSchema,
  SpeechServiceCreateInputSchema,
  SpeechServiceIdSchema,
  SpeechServiceReorderInputSchema,
  SpeechServiceUpdateInputSchema,
  VoiceCatalogSchema,
  SPEECH_SERVICE_KIND_LABELS,
  type ConnectionSetupState,
  type ConnectionTestSummary,
  type RedactedConnectionDiagnostics,
  type SpeechBackendConnection,
  type SpeechBackendConnectionAuthoring,
  type SpeechBackendConnectionClient,
  type SpeechCatalog,
  type SpeechServiceClient,
  type SpeechServiceCreateInput,
  type SpeechServiceKind,
  type SpeechServiceReorderInput,
  type SpeechServiceUpdateInput,
  type VoiceCatalog,
  type VoiceCatalogAuthoring,
  type VoiceCatalogClient,
} from "@studynarrator/shared-types";
import {
  SpeachesCatalogError,
  diagnoseSpeaches,
  discoverSpeachesSpeechCatalog,
  normalizeSpeachesUrl,
  type SpeachesCatalogInput,
  type SpeachesDiagnosticResult,
} from "@studynarrator/speaches-adapter";

export interface ConnectionRepository {
  getSpeechBackendConnection(): SpeechBackendConnection;
  replaceSpeechBackendConnection(
    input: SpeechBackendConnectionAuthoring,
    suppliedUrlForm: "root" | "v1" | "unconfigured",
  ): SpeechBackendConnection;
  recordConnectionTest(summary: ConnectionTestSummary): SpeechBackendConnection;
  getConnectionSetup(): { onboardingCompletedAt: string | null };
  completeConnectionOnboarding(): { onboardingCompletedAt: string | null };
  getVoiceCatalogOverrides(modelId: string): VoiceCatalog;
  replaceVoiceCatalogOverrides(input: VoiceCatalogAuthoring): VoiceCatalog;
}

/** Ordered speech-service management. See ADR 0003. */
export interface SpeechServiceManagementRepository {
  listSpeechServices(): SpeechBackendConnection[];
  getSpeechService(serviceId: string): SpeechBackendConnection;
  createSpeechService(
    input: SpeechServiceCreateInput,
    suppliedUrlForm: "root" | "v1" | "unconfigured",
  ): SpeechBackendConnection;
  replaceSpeechService(
    serviceId: string,
    input: SpeechServiceUpdateInput,
    suppliedUrlForm: "root" | "v1" | "unconfigured",
  ): SpeechBackendConnection;
  deleteSpeechService(serviceId: string): SpeechBackendConnection[];
  reorderSpeechServices(
    input: SpeechServiceReorderInput,
  ): SpeechBackendConnection[];
  recordSpeechServiceTest(
    serviceId: string,
    summary: ConnectionTestSummary,
  ): SpeechBackendConnection;
}

interface ConnectionRuntimeContext {
  client: "web" | "electron";
  nodeVersion: string;
  electronVersion: string | null;
}

interface ConnectionDiagnosticRunner {
  (
    input: Parameters<typeof diagnoseSpeaches>[0],
  ): Promise<SpeachesDiagnosticResult>;
}
export interface ConnectionCatalogRunner {
  (input: SpeachesCatalogInput): Promise<SpeechCatalog>;
}

class ConnectionConfigurationError extends Error {
  readonly code = "CONNECTION_CONFIGURATION";
}
type ConnectionCatalogErrorCode =
  | "CONNECTION_CATALOG_ABORTED"
  | "CONNECTION_CATALOG_AUTHENTICATION"
  | "CONNECTION_CATALOG_CONFIGURATION"
  | "CONNECTION_CATALOG_EMPTY"
  | "CONNECTION_CATALOG_INVALID_RESPONSE"
  | "CONNECTION_CATALOG_UNAVAILABLE";

export class ConnectionCatalogError extends Error {
  constructor(
    readonly code: ConnectionCatalogErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function safeCatalogError(
  error: unknown,
  kind: SpeechServiceKind,
): ConnectionCatalogError {
  if (error instanceof ConnectionCatalogError) return error;
  const label = SPEECH_SERVICE_KIND_LABELS[kind];
  if (error instanceof SpeachesCatalogError) {
    switch (error.code) {
      case "aborted":
        return new ConnectionCatalogError(
          "CONNECTION_CATALOG_ABORTED",
          "Speech catalog discovery was cancelled.",
        );
      case "authenticationRequired":
        return new ConnectionCatalogError(
          "CONNECTION_CATALOG_AUTHENTICATION",
          `This ${label} server requires authentication, which StudyNarrator AI does not support.`,
        );
      case "configurationError":
        return new ConnectionCatalogError(
          "CONNECTION_CATALOG_CONFIGURATION",
          `Enter a valid HTTP(S) ${label} address.`,
        );
      case "invalidResponse":
        return new ConnectionCatalogError(
          "CONNECTION_CATALOG_INVALID_RESPONSE",
          `${label} returned invalid speech-model metadata.`,
        );
      case "unavailable":
        return new ConnectionCatalogError(
          "CONNECTION_CATALOG_UNAVAILABLE",
          `The ${label} server is unavailable. Check its address and try again.`,
        );
    }
  }
  return new ConnectionCatalogError(
    "CONNECTION_CATALOG_UNAVAILABLE",
    "StudyNarrator AI could not load speech models and voices from this server.",
  );
}

function normalizeAuthoring(inputValue: SpeechBackendConnectionAuthoring) {
  const input = SpeechBackendConnectionAuthoringSchema.parse(inputValue);
  const normalized =
    input.baseUrl === null ? null : normalizeSpeachesUrl(input.baseUrl);
  return {
    connection: {
      baseUrl: normalized?.rootUrl ?? null,
      defaultModelId: input.defaultModelId,
      defaultVoiceId: input.defaultVoiceId,
      timeoutSeconds: input.timeoutSeconds,
      retryCount: input.retryCount,
      responseFormat: input.responseFormat,
    },
    suppliedUrlForm: normalized?.suppliedForm ?? "unconfigured",
  } as const;
}

function setupState(
  state: { onboardingCompletedAt: string | null },
  context: ConnectionRuntimeContext,
): ConnectionSetupState {
  return ConnectionSetupStateSchema.parse({ ...state, client: context.client });
}

function privateIpv4(hostname: string): boolean {
  const parts = hostname.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  )
    return false;
  const [first = -1, second = -1] = parts;
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

export function classifyEndpoint(
  baseUrl: string | null,
): "loopback" | "private" | "public" | "unconfigured" {
  if (!baseUrl) return "unconfigured";
  const hostname = new URL(baseUrl).hostname
    .toLowerCase()
    .replace(/^\[|\]$/gu, "");
  if (
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname.startsWith("127.")
  )
    return "loopback";
  const ipVersion = isIP(hostname);
  if (ipVersion === 4) return privateIpv4(hostname) ? "private" : "public";
  if (ipVersion === 6)
    return /^(fc|fd|fe8|fe9|fea|feb)/u.test(hostname) ? "private" : "public";
  return hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa")
    ? "private"
    : "public";
}

function requestCounts(summary: ConnectionTestSummary) {
  const status = (name: ConnectionTestSummary["stages"][number]["stage"]) =>
    summary.stages.find((candidate) => candidate.stage === name)?.status;
  return {
    health: status("http") === "skipped" ? 0 : 1,
    models: status("authentication") === "skipped" ? 0 : 1,
    voices:
      status("voice") === "skipped" &&
      summary.stages.find((candidate) => candidate.stage === "voice")?.code ===
        "not-run"
        ? 0
        : 1,
    speech: status("audio") === "skipped" ? 0 : 1,
  };
}

function redactedDiagnostics(
  connection: SpeechBackendConnection,
  context: ConnectionRuntimeContext,
): RedactedConnectionDiagnostics {
  if (!connection.lastTestSummary)
    throw new ConnectionConfigurationError(
      "Test this connection before exporting diagnostics.",
    );
  return RedactedConnectionDiagnosticsSchema.parse({
    schemaVersion: CONNECTION_DIAGNOSTIC_SCHEMA_VERSION,
    applicationVersion: APPLICATION_VERSION,
    runtimeVersions: {
      node: context.nodeVersion,
      electron: context.electronVersion,
    },
    endpointClass: classifyEndpoint(connection.baseUrl),
    suppliedUrlForm: connection.suppliedUrlForm,
    modelId: connection.defaultModelId,
    voiceId: connection.defaultVoiceId,
    requestCounts: requestCounts(connection.lastTestSummary),
    result: connection.lastTestSummary,
  });
}

async function runConnectionTest(
  diagnose: ConnectionDiagnosticRunner,
  connection: SpeechBackendConnection,
): Promise<ConnectionTestSummary> {
  const diagnostic = await diagnose({
    kind: connection.backendId,
    baseUrl: connection.baseUrl ?? "",
    modelId: connection.defaultModelId,
    voiceId: connection.defaultVoiceId,
    timeoutSeconds: connection.timeoutSeconds,
  });
  return ConnectionTestSummarySchema.parse(diagnostic.summary);
}

export function createConnectionService(dependencies: {
  repository: ConnectionRepository;
  context: ConnectionRuntimeContext;
  diagnose?: ConnectionDiagnosticRunner;
  discoverCatalog?: ConnectionCatalogRunner;
}): SpeechBackendConnectionClient {
  const diagnose =
    dependencies.diagnose ?? ((input) => diagnoseSpeaches(input));
  const discoverCatalog =
    dependencies.discoverCatalog ??
    ((input) => discoverSpeachesSpeechCatalog(input));
  return {
    get: () =>
      Promise.resolve(dependencies.repository.getSpeechBackendConnection()),
    update(inputValue) {
      return Promise.resolve().then(() => {
        const normalized = normalizeAuthoring(inputValue);
        return dependencies.repository.replaceSpeechBackendConnection(
          normalized.connection,
          normalized.suppliedUrlForm,
        );
      });
    },
    async test() {
      const summary = await runConnectionTest(
        diagnose,
        dependencies.repository.getSpeechBackendConnection(),
      );
      dependencies.repository.recordConnectionTest(summary);
      return summary;
    },
    async discoverSpeechCatalog(inputValue, signal) {
      let kind: SpeechServiceKind = "speaches";
      try {
        const input = SpeechCatalogDiscoveryInputSchema.parse(inputValue);
        kind = input.kind;
        const normalized = normalizeSpeachesUrl(input.baseUrl);
        const catalog = SpeechCatalogSchema.parse(
          await discoverCatalog({
            kind: input.kind,
            baseUrl: normalized.rootUrl,
            timeoutSeconds: input.timeoutSeconds,
            retryCount: input.retryCount,
            ...(signal === undefined ? {} : { signal }),
          }),
        );
        if (catalog.models.length === 0)
          throw new ConnectionCatalogError(
            "CONNECTION_CATALOG_EMPTY",
            `This ${SPEECH_SERVICE_KIND_LABELS[kind]} server did not report any speech models.`,
          );
        return catalog;
      } catch (error) {
        throw safeCatalogError(error, kind);
      }
    },
    exportDiagnostics(): Promise<RedactedConnectionDiagnostics> {
      return Promise.resolve().then(() =>
        redactedDiagnostics(
          dependencies.repository.getSpeechBackendConnection(),
          dependencies.context,
        ),
      );
    },
    getSetupState: () =>
      Promise.resolve(
        setupState(
          dependencies.repository.getConnectionSetup(),
          dependencies.context,
        ),
      ),
    completeOnboarding() {
      return Promise.resolve(
        setupState(
          dependencies.repository.completeConnectionOnboarding(),
          dependencies.context,
        ),
      );
    },
  };
}

/**
 * Manages the ordered list of speech services (ADR 0003). Persistence
 * not-found and conflict errors (unknown service, duplicate short name,
 * removing the last service, incomplete reorder) propagate with their stable
 * PERSISTENCE_NOT_FOUND / PERSISTENCE_CONFLICT codes for the boundaries.
 */
export function createSpeechServiceService(dependencies: {
  repository: SpeechServiceManagementRepository;
  context: ConnectionRuntimeContext;
  diagnose?: ConnectionDiagnosticRunner;
}): SpeechServiceClient {
  const diagnose =
    dependencies.diagnose ?? ((input) => diagnoseSpeaches(input));
  const { repository } = dependencies;
  const serviceIdOf = (value: string) => SpeechServiceIdSchema.parse(value);
  return {
    list: () => Promise.resolve().then(() => repository.listSpeechServices()),
    create(inputValue) {
      return Promise.resolve().then(() => {
        const { kind, shortName, ...authoring } =
          SpeechServiceCreateInputSchema.parse(inputValue);
        const normalized = normalizeAuthoring(authoring);
        return repository.createSpeechService(
          { ...normalized.connection, kind, shortName },
          normalized.suppliedUrlForm,
        );
      });
    },
    update(serviceIdValue, inputValue) {
      return Promise.resolve().then(() => {
        const serviceId = serviceIdOf(serviceIdValue);
        const { shortName, ...authoring } =
          SpeechServiceUpdateInputSchema.parse(inputValue);
        const normalized = normalizeAuthoring(authoring);
        return repository.replaceSpeechService(
          serviceId,
          { ...normalized.connection, shortName },
          normalized.suppliedUrlForm,
        );
      });
    },
    remove(serviceIdValue) {
      return Promise.resolve().then(() =>
        repository.deleteSpeechService(serviceIdOf(serviceIdValue)),
      );
    },
    reorder(inputValue) {
      return Promise.resolve().then(() =>
        repository.reorderSpeechServices(
          SpeechServiceReorderInputSchema.parse(inputValue),
        ),
      );
    },
    async test(serviceIdValue) {
      const service = repository.getSpeechService(serviceIdOf(serviceIdValue));
      const summary = await runConnectionTest(diagnose, service);
      repository.recordSpeechServiceTest(service.serviceId, summary);
      return summary;
    },
    exportDiagnostics(serviceIdValue) {
      return Promise.resolve().then(() =>
        redactedDiagnostics(
          repository.getSpeechService(serviceIdOf(serviceIdValue)),
          dependencies.context,
        ),
      );
    },
  };
}

export function createVoiceCatalogService(dependencies: {
  repository: ConnectionRepository;
  bundledCatalogs: ReadonlyMap<string, VoiceCatalog>;
}): VoiceCatalogClient {
  const merge = (modelId: string): VoiceCatalog => {
    const bundled =
      dependencies.bundledCatalogs.get(modelId) ??
      VoiceCatalogSchema.parse({
        schemaVersion: CONNECTION_DIAGNOSTIC_SCHEMA_VERSION,
        modelId,
        entries: [],
      });
    const overrides = dependencies.repository.getVoiceCatalogOverrides(modelId);
    const entries = new Map(
      bundled.entries.map((entry) => [entry.voiceId, entry]),
    );
    for (const entry of overrides.entries) entries.set(entry.voiceId, entry);
    return VoiceCatalogSchema.parse({
      schemaVersion: CONNECTION_DIAGNOSTIC_SCHEMA_VERSION,
      modelId,
      entries: [...entries.values()],
    });
  };
  return {
    get(modelId) {
      return Promise.resolve(merge(modelId));
    },
    replace(inputValue) {
      const input = VoiceCatalogSchema.parse(inputValue);
      dependencies.repository.replaceVoiceCatalogOverrides(input);
      return Promise.resolve(merge(input.modelId));
    },
  };
}
