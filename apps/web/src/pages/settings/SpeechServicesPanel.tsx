import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  SPEECH_SERVICE_KIND_LABELS,
  SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY,
  type SpeechBackendConnection,
  type SpeechCatalog,
  type SpeechServiceKind,
} from "@studynarrator/shared-types";
import { queryKeys } from "@/app/queryKeys.js";
import { useConnections } from "@/features/connections/ConnectionProvider.js";
import {
  LoopbackAddressWarning,
  loopbackAlternative,
} from "@/features/connections/LoopbackAddressWarning.js";
import { VoiceSelect } from "@/features/connections/VoiceSelect.js";
import { presentVoices } from "@/features/connections/voicePresentation.js";
import styles from "./SettingsPage.module.css";

const SHORT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const NEW_SERVICE = "new";

interface ServiceDraft {
  kind: SpeechServiceKind;
  shortName: string;
  baseUrl: string;
  defaultModelId: string;
  defaultVoiceId: string;
  timeoutSeconds: number;
  retryCount: number;
}

type CatalogState =
  | { status: "idle" | "loading"; catalog: null }
  | { status: "ready"; catalog: SpeechCatalog }
  | { status: "failed"; catalog: null };

function draftFor(service: SpeechBackendConnection | null): ServiceDraft {
  return service
    ? {
        kind: service.backendId,
        shortName: service.shortName,
        baseUrl: service.baseUrl ?? "",
        defaultModelId: service.defaultModelId ?? "",
        defaultVoiceId: service.defaultVoiceId ?? "",
        timeoutSeconds: service.timeoutSeconds,
        retryCount: service.retryCount,
      }
    : {
        kind: "mlxAudio",
        shortName: "",
        baseUrl: "",
        defaultModelId: "",
        defaultVoiceId: "",
        timeoutSeconds: 120,
        retryCount: 2,
      };
}

function failureMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message : fallback;
}

function isConflict(reason: unknown): boolean {
  return (
    typeof reason === "object" &&
    reason !== null &&
    "code" in reason &&
    reason.code === "CONFLICT"
  );
}

function suggestedShortName(
  kind: SpeechServiceKind,
  services: readonly SpeechBackendConnection[],
): string {
  const base = kind === "mlxAudio" ? "mlx" : "speaches";
  const taken = new Set(services.map(({ shortName }) => shortName));
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1)
    if (!taken.has(`${base}${String(index)}`)) return `${base}${String(index)}`;
}

function downloadJson(value: unknown, fileName: string): void {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * Ordered speech services (ADR 0003): list, reorder, remove, and the add or
 * edit form for one service with catalog discovery and per-service tests.
 */
export function SpeechServicesPanel() {
  const workspace = useConnections();
  const { services } = workspace;
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const selectedService =
    selected === NEW_SERVICE
      ? null
      : (services.find(({ serviceId }) => serviceId === selected) ??
        services[0] ??
        null);
  const editorKey =
    selected === NEW_SERVICE
      ? NEW_SERVICE
      : (selectedService?.serviceId ?? "none");

  const run = async (operation: () => Promise<string>, fallback: string) => {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      setStatus(await operation());
    } catch (reason) {
      setError(failureMessage(reason, fallback));
    } finally {
      setBusy(false);
    }
  };

  const move = (service: SpeechBackendConnection, offset: -1 | 1) =>
    void run(async () => {
      const ids = services.map(({ serviceId }) => serviceId);
      const from = ids.indexOf(service.serviceId);
      const to = from + offset;
      if (from < 0 || to < 0 || to >= ids.length) return "";
      [ids[from], ids[to]] = [ids[to]!, ids[from]!];
      try {
        await workspace.reorderServices(ids);
      } catch (reason) {
        if (isConflict(reason))
          throw new Error(
            "The service list changed while reordering. Reload the page and try again.",
            { cause: reason },
          );
        throw reason;
      }
      return `Moved ${service.shortName} ${offset < 0 ? "up" : "down"}. It is now number ${String(to + 1)} in order.`;
    }, "The speech services could not be reordered.");

  const remove = (service: SpeechBackendConnection) => {
    if (
      !window.confirm(
        `Remove speech service ${service.shortName}? Speakers that use it will need a new voice, and scripts that name ${service.shortName}: will warn until it is added again.`,
      )
    )
      return;
    void run(async () => {
      try {
        await workspace.removeService(service.serviceId);
      } catch (reason) {
        if (isConflict(reason))
          throw new Error("At least one speech service is required.", {
            cause: reason,
          });
        throw reason;
      }
      if (selected === service.serviceId) setSelected(null);
      return `Removed ${service.shortName}.`;
    }, "The speech service could not be removed.");
  };

  if (services.length === 0 || !workspace.connection)
    return (
      <div
        className={styles.connectionLoading}
        role="status"
        aria-label="Restoring connection settings"
      >
        <strong>Restoring saved connection settings…</strong>
        <span>
          The speech services will return when the application service is
          available.
        </span>
      </div>
    );

  const lastService = services.length === 1;
  return (
    <>
      <p className={styles.serviceOrderNote}>
        The order decides which service a script uses for a voice written
        without a service name, such as <code>[speaker_alice|vivian]</code>: the
        first service in this list that offers the voice wins. Write the short
        name to choose a service, as in <code>[speaker_alice|mlx:vivian]</code>.
        Speakers without a voice use the first service.
      </p>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {status ? (
        <p className={styles.status} aria-live="polite">
          {status}
        </p>
      ) : null}
      <ol className={styles.serviceList} aria-label="Speech services">
        {services.map((service, index) => {
          const current = service.serviceId === selectedService?.serviceId;
          return (
            <li
              key={service.serviceId}
              aria-current={current ? "true" : undefined}
            >
              <b>{String(index + 1).padStart(2, "0")}</b>
              <div className={styles.serviceSummary}>
                <strong>{service.shortName}</strong>
                <span>
                  {SPEECH_SERVICE_KIND_LABELS[service.backendId]}
                  {SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY[service.backendId]
                    ? " · supports delivery"
                    : ""}
                </span>
                <code>
                  {service.configured
                    ? (service.defaultModelId ?? "No model")
                    : "Not configured"}
                  {" · "}
                  {service.lastTestSummary?.overall ?? "not tested"}
                </code>
              </div>
              <div className={styles.serviceActions}>
                <button
                  type="button"
                  className={styles.secondary}
                  aria-label={`Edit ${service.shortName}`}
                  aria-pressed={current}
                  onClick={() => {
                    setSelected(service.serviceId);
                    setStatus("");
                    setError("");
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  aria-label={`Move ${service.shortName} up`}
                  disabled={busy || index === 0}
                  onClick={() => move(service, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  aria-label={`Move ${service.shortName} down`}
                  disabled={busy || index === services.length - 1}
                  onClick={() => move(service, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className={styles.danger}
                  aria-label={`Remove ${service.shortName}`}
                  aria-describedby={
                    lastService ? "last-service-note" : undefined
                  }
                  disabled={busy || lastService}
                  onClick={() => remove(service)}
                >
                  Remove
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      {lastService ? (
        <p id="last-service-note" className={styles.serviceOrderNote}>
          The last speech service cannot be removed. Add another service first.
        </p>
      ) : null}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.secondary}
          disabled={busy || selected === NEW_SERVICE || services.length >= 50}
          onClick={() => {
            setSelected(NEW_SERVICE);
            setStatus("");
            setError("");
          }}
        >
          Add speech service
        </button>
      </div>
      <ServiceEditor
        key={editorKey}
        service={selectedService}
        services={services}
        onStatus={setStatus}
        onError={setError}
        onCreated={(serviceId) => setSelected(serviceId)}
        onCancel={() => setSelected(null)}
      />
    </>
  );
}

function ServiceEditor({
  service,
  services,
  onStatus,
  onError,
  onCreated,
  onCancel,
}: {
  service: SpeechBackendConnection | null;
  services: readonly SpeechBackendConnection[];
  onStatus: (message: string) => void;
  onError: (message: string) => void;
  onCreated: (serviceId: string) => void;
  onCancel: () => void;
}) {
  const workspace = useConnections();
  const adding = service === null;
  const [draft, setDraft] = useState<ServiceDraft>(() =>
    adding
      ? {
          ...draftFor(null),
          shortName: suggestedShortName("mlxAudio", services),
        }
      : draftFor(service),
  );
  const [catalog, setCatalog] = useState<CatalogState>({
    status: "idle",
    catalog: null,
  });
  const [testAttempted, setTestAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const voiceCatalogQuery = useQuery({
    queryKey: queryKeys.connection.voiceCatalog(draft.defaultModelId),
    queryFn: () => workspace.getCatalog(draft.defaultModelId),
    enabled: Boolean(draft.defaultModelId),
    retry: false,
  });

  // Keep the form in step with saved values when this service changes
  // elsewhere, such as after a test or onboarding.
  useEffect(() => {
    if (service) setDraft(draftFor(service));
  }, [service]);

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const discover = async (input: ServiceDraft) =>
    await workspaceRef.current.discoverCatalog({
      kind: input.kind,
      baseUrl: input.baseUrl,
      timeoutSeconds: input.timeoutSeconds,
      retryCount: input.retryCount,
    });

  // Load the saved service's catalog; Refresh catalog loads a changed draft.
  const savedKind = service?.backendId;
  const savedBaseUrl = service?.baseUrl;
  const savedTimeout = service?.timeoutSeconds;
  const savedRetry = service?.retryCount;
  useEffect(() => {
    if (!savedKind || !savedBaseUrl) return;
    let active = true;
    setCatalog({ status: "loading", catalog: null });
    void workspaceRef.current
      .discoverCatalog({
        kind: savedKind,
        baseUrl: savedBaseUrl,
        ...(savedTimeout === undefined ? {} : { timeoutSeconds: savedTimeout }),
        ...(savedRetry === undefined ? {} : { retryCount: savedRetry }),
      })
      .then((discovered) => {
        if (active) setCatalog({ status: "ready", catalog: discovered });
      })
      .catch(() => {
        if (active) setCatalog({ status: "failed", catalog: null });
      });
    return () => {
      active = false;
    };
  }, [savedBaseUrl, savedKind, savedRetry, savedTimeout]);

  const models = catalog.status === "ready" ? catalog.catalog.models : [];
  const selectedModel = models.find(
    ({ modelId }) => modelId === draft.defaultModelId,
  );
  const presented = useMemo(
    () =>
      presentVoices(
        selectedModel?.voices ?? [],
        voiceCatalogQuery.data?.entries ?? [],
      ).filter(({ availableOnServer }) => availableOnServer),
    [selectedModel, voiceCatalogQuery.data],
  );
  const addressAlternative = loopbackAlternative(draft.baseUrl);
  const kindLabel = SPEECH_SERVICE_KIND_LABELS[draft.kind];
  const shortName = draft.shortName.trim().toLowerCase();
  const shortNameValid = SHORT_NAME_PATTERN.test(shortName);
  const summary = service?.lastTestSummary;
  const showDiagnostics = Boolean(
    summary &&
    summary.overall !== "connected" &&
    (service?.configured || testAttempted),
  );
  const testing =
    saving ||
    (service !== null && workspace.testingServiceId === service.serviceId);

  const refreshCatalog = async () => {
    onError("");
    setCatalog({ status: "loading", catalog: null });
    try {
      const discovered = await discover(draft);
      setCatalog({ status: "ready", catalog: discovered });
      const model =
        discovered.models.find(
          ({ modelId }) => modelId === draft.defaultModelId,
        ) ?? discovered.models[0];
      if (!model)
        throw new Error(
          `This ${kindLabel} server did not report any speech models.`,
        );
      const voice =
        model.voices.find(({ voiceId }) => voiceId === draft.defaultVoiceId) ??
        model.voices[0];
      if (!voice)
        throw new Error(`Model ${model.modelId} did not report any voices.`);
      setDraft((current) => ({
        ...current,
        defaultModelId: model.modelId,
        defaultVoiceId: voice.voiceId,
      }));
      onStatus(
        `Loaded ${String(discovered.models.length)} speech ${discovered.models.length === 1 ? "model" : "models"}.`,
      );
    } catch (reason) {
      setCatalog((current) =>
        current.status === "loading"
          ? { status: "failed", catalog: null }
          : current,
      );
      onError(
        failureMessage(reason, "The speech catalog could not be loaded."),
      );
    }
  };

  const save = async () => {
    setTestAttempted(true);
    setSaving(true);
    onError("");
    onStatus("");
    const fields = {
      shortName,
      baseUrl: draft.baseUrl || null,
      defaultModelId: draft.defaultModelId || null,
      defaultVoiceId: draft.defaultVoiceId || null,
      timeoutSeconds: draft.timeoutSeconds,
      retryCount: draft.retryCount,
      responseFormat: "wav" as const,
    };
    try {
      let serviceId: string;
      try {
        serviceId = adding
          ? (await workspace.createService({ ...fields, kind: draft.kind }))
              .serviceId
          : (await workspace.updateService(service.serviceId, fields))
              .serviceId;
      } catch (reason) {
        if (isConflict(reason))
          throw new Error(
            adding
              ? `The service could not be added. Another service may already use the short name ${shortName}, or the limit of 50 services is reached.`
              : `Another service already uses the short name ${shortName}.`,
            { cause: reason },
          );
        throw reason;
      }
      if (adding) onCreated(serviceId);
      const result = await workspace.testService(serviceId);
      onStatus(
        `${adding ? `Added ${shortName}. ` : ""}Connection test: ${result.overall}.`,
      );
    } catch (reason) {
      onError(
        failureMessage(
          reason,
          `The ${kindLabel} service could not be saved and tested.`,
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const exportDiagnostics = async () => {
    if (!service) return;
    try {
      downloadJson(
        await workspace.exportServiceDiagnostics(service.serviceId),
        "studynarrator-connection-diagnostics.json",
      );
    } catch (reason) {
      onError(failureMessage(reason, "Diagnostics could not be exported."));
    }
  };

  return (
    <section
      className={styles.serviceEditor}
      aria-labelledby="speech-service-editor-heading"
    >
      <div className={styles.sectionHeading}>
        <div>
          <h4 id="speech-service-editor-heading">
            {adding
              ? "Add a speech service"
              : `Edit ${service.shortName} (${kindLabel})`}
          </h4>
        </div>
        <button
          type="button"
          className={styles.secondary}
          disabled={!draft.baseUrl || catalog.status === "loading"}
          onClick={() => void refreshCatalog()}
        >
          {catalog.status === "loading" ? "Loading…" : "Refresh catalog"}
        </button>
      </div>
      <div className={styles.connectionForm}>
        {adding ? (
          <label>
            Kind
            <select
              value={draft.kind}
              onChange={(event) => {
                const kind =
                  event.target.value === "speaches" ? "speaches" : "mlxAudio";
                setCatalog({ status: "idle", catalog: null });
                setDraft((current) => ({
                  ...current,
                  kind,
                  shortName:
                    current.shortName ===
                    suggestedShortName(current.kind, services)
                      ? suggestedShortName(kind, services)
                      : current.shortName,
                  defaultModelId: "",
                  defaultVoiceId: "",
                }));
              }}
            >
              <option value="mlxAudio">
                {SPEECH_SERVICE_KIND_LABELS.mlxAudio}
              </option>
              <option value="speaches">
                {SPEECH_SERVICE_KIND_LABELS.speaches}
              </option>
            </select>
          </label>
        ) : null}
        <div className={styles.fieldGroup}>
          <label>
            Short name
            <input
              value={draft.shortName}
              aria-invalid={!shortNameValid}
              aria-describedby="speech-service-short-name-help"
              onChange={(event) =>
                setDraft({ ...draft, shortName: event.target.value })
              }
              placeholder="mlx"
            />
          </label>
          <span
            id="speech-service-short-name-help"
            className={styles.fieldHelp}
          >
            {shortNameValid
              ? `Scripts choose this service with [speaker_name|${shortName}:voice].`
              : "Use 1–32 lowercase letters, numbers, underscores, or hyphens, starting with a letter or number."}
          </span>
        </div>
        <div className={styles.fieldGroup}>
          <label>
            Address
            <input
              type="url"
              value={draft.baseUrl}
              aria-describedby={
                addressAlternative
                  ? "speech-service-address-warning"
                  : undefined
              }
              onChange={(event) => {
                setCatalog({ status: "idle", catalog: null });
                setDraft({
                  ...draft,
                  baseUrl: event.target.value,
                  defaultModelId: "",
                  defaultVoiceId: "",
                });
              }}
              placeholder={
                draft.kind === "mlxAudio"
                  ? "http://127.0.0.1:8001"
                  : "http://127.0.0.1:8000"
              }
            />
          </label>
          <LoopbackAddressWarning
            id="speech-service-address-warning"
            alternative={addressAlternative}
          />
        </div>
        <label>
          Model
          <select
            value={draft.defaultModelId}
            disabled={models.length === 0}
            onChange={(event) => {
              const modelId = event.target.value;
              setDraft({
                ...draft,
                defaultModelId: modelId,
                defaultVoiceId:
                  models.find((model) => model.modelId === modelId)?.voices[0]
                    ?.voiceId ?? "",
              });
            }}
          >
            <option value="">Load catalog to choose</option>
            {models.map((model) => (
              <option key={model.modelId} value={model.modelId}>
                {model.modelId}
              </option>
            ))}
          </select>
        </label>
        <label>
          Default Voice
          <VoiceSelect
            value={draft.defaultVoiceId}
            voices={presented}
            disabled={!selectedModel}
            emptyOption="Choose a voice"
            onChange={(defaultVoiceId) =>
              setDraft({ ...draft, defaultVoiceId })
            }
          />
        </label>
        <div className={styles.inline}>
          <label>
            Timeout (seconds)
            <input
              type="number"
              min="1"
              max="600"
              value={draft.timeoutSeconds}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  timeoutSeconds: Number(event.target.value),
                })
              }
            />
          </label>
          <label>
            Retries
            <input
              type="number"
              min="0"
              max="5"
              value={draft.retryCount}
              onChange={(event) =>
                setDraft({ ...draft, retryCount: Number(event.target.value) })
              }
            />
          </label>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            disabled={
              testing ||
              !shortNameValid ||
              !draft.baseUrl ||
              !draft.defaultModelId ||
              !draft.defaultVoiceId
            }
            onClick={() => void save()}
          >
            {testing ? "Testing…" : adding ? "Add and Test" : "Save and Test"}
          </button>
          {adding ? (
            <button
              type="button"
              className={styles.secondary}
              disabled={saving}
              onClick={onCancel}
            >
              Cancel
            </button>
          ) : null}
        </div>
      </div>
      {showDiagnostics && summary ? (
        <div className={styles.diagnostics}>
          <div className={styles.diagnosticHeader}>
            <div>
              <h4>{summary.overall}</h4>
            </div>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => void exportDiagnostics()}
            >
              Export redacted JSON
            </button>
          </div>
          <ol>
            {summary.stages.map((item, index) => (
              <li data-status={item.status} key={item.stage}>
                <b>{String(index + 1).padStart(2, "0")}</b>
                <div>
                  <strong>{item.stage}</strong>
                  <code>
                    {item.code} · {item.durationMs} ms
                  </code>
                  <span>{item.message}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
