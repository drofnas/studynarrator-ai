import { Link } from "react-router";
import {
  SPEECH_SERVICE_KIND_LABELS,
  SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY,
} from "@studynarrator/shared-types";
import { VoiceSelect } from "@/features/connections/VoiceSelect.js";
import { LexiconEditor } from "@/features/lexicon/LexiconEditor.js";
import { SpeakerDeliveryInput } from "@/features/projects/SpeakerDeliveryInput.js";
import {
  effectiveService,
  resolveScriptHint,
  serviceStartingVoice,
  speakerVoiceSelection,
} from "@/features/projects/voiceResolution.js";
import styles from "./ProjectsPage.module.css";
import type { ProjectPageController } from "./useProjectsPageController.js";

export function ProjectConfigurationPanel({
  controller,
}: {
  controller: ProjectPageController;
}) {
  const {
    configuration,
    displayedSpeakers,
    speakerSort,
    setSpeakerSort,
    beginSpeakerNameEdit,
    endSpeakerNameEdit,
    updateSpeaker,
    resetSpeakerVoices,
    enabledVoices,
    presentedEnabledVoices,
    voiceSelectionState,
    serviceOptions,
    selectedConnection,
    speechCatalogState,
    discover,
    navigate,
  } = controller;

  // A service column appears once there is a choice of service, and a
  // delivery column once any service can perform deliveries (ADR 0003).
  const chooseService = serviceOptions.length > 1;
  const showDelivery = serviceOptions.some(
    ({ kind }) => SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY[kind],
  );
  const columnCount = 4 + (chooseService ? 1 : 0) + (showDelivery ? 1 : 0);

  return (
    <aside className={styles.configRail} aria-label="Project configuration">
      <section>
        <div className={styles.sectionHeading}>
          <div className={styles.speakerTitle}>
            <h3>Speakers</h3>
            <b aria-label="Speakers in script">
              {
                configuration.speakers.filter(({ discovered }) => discovered)
                  .length
              }
            </b>
          </div>
          <button
            type="button"
            disabled={
              enabledVoices.length === 0 || configuration.speakers.length === 0
            }
            onClick={resetSpeakerVoices}
          >
            Reset Defaults
          </button>
        </div>
        <label className={styles.speakerSort}>
          Sort speakers
          <select
            value={speakerSort}
            onChange={(event) =>
              setSpeakerSort(
                event.target.value === "script" ? "script" : "name",
              )
            }
          >
            <option value="name">Name (A–Z)</option>
            <option value="script">Script order</option>
          </select>
        </label>
        <p className={styles.overflowHint}>
          Scroll horizontally for voice, speed, and gain controls →
        </p>
        <div
          className={styles.speakerTableScroll}
          role="region"
          aria-label="Project speakers"
          tabIndex={0}
        >
          <table
            className={`${styles.speakerTable} ${chooseService || showDelivery ? styles.speakerTableServices : ""}`}
          >
            <thead>
              <tr>
                <th scope="col">Name</th>
                {chooseService ? <th scope="col">Service</th> : null}
                <th scope="col">Voice</th>
                {showDelivery ? <th scope="col">Delivery</th> : null}
                <th scope="col">Speed</th>
                <th scope="col">Gain dB</th>
              </tr>
            </thead>
            <tbody>
              {configuration.speakers.length === 0 ? (
                <tr>
                  <td colSpan={columnCount}>No speakers discovered.</td>
                </tr>
              ) : (
                displayedSpeakers.map((row) => {
                  const rowService =
                    effectiveService(row, serviceOptions) ?? serviceOptions[0]!;
                  const hint = resolveScriptHint(row, serviceOptions);
                  const hintService =
                    hint.status === "available"
                      ? hint.service.serviceId
                      : undefined;
                  const rowVoices = rowService.voices;
                  const supportsDelivery =
                    SPEECH_SERVICE_KIND_SUPPORTS_DELIVERY[rowService.kind];
                  return (
                    <tr
                      className={!row.discovered ? styles.unused : ""}
                      key={row.speakerId}
                    >
                      <td>
                        <input
                          aria-label={`Name for speaker ${row.speakerId}`}
                          value={row.displayName}
                          onFocus={beginSpeakerNameEdit}
                          onBlur={endSpeakerNameEdit}
                          onChange={(event) =>
                            updateSpeaker(row.speakerId, {
                              displayName: event.target.value,
                            })
                          }
                        />
                      </td>
                      {chooseService ? (
                        <td>
                          <select
                            aria-label={`Service for speaker ${row.speakerId}`}
                            aria-describedby={
                              hintService === undefined
                                ? undefined
                                : "script-voice-legend"
                            }
                            value={rowService.serviceId ?? ""}
                            onChange={(event) => {
                              const next = serviceOptions.find(
                                ({ serviceId }) =>
                                  (serviceId ?? "") === event.target.value,
                              );
                              if (!next) return;
                              const voiceId =
                                hintService === next.serviceId &&
                                hint.status === "available"
                                  ? hint.voiceId
                                  : serviceStartingVoice(next);
                              if (voiceId === null) return;
                              updateSpeaker(
                                row.speakerId,
                                speakerVoiceSelection(
                                  row,
                                  serviceOptions,
                                  next.serviceId,
                                  voiceId,
                                ),
                              );
                            }}
                          >
                            {serviceOptions.map((service) => {
                              const label = `${service.shortName} (${SPEECH_SERVICE_KIND_LABELS[service.kind]})`;
                              return (
                                <option
                                  key={service.serviceId ?? ""}
                                  value={service.serviceId ?? ""}
                                  disabled={
                                    service !== rowService &&
                                    service.voices.length === 0
                                  }
                                >
                                  {service.serviceId === hintService
                                    ? `* ${label} (script default)`
                                    : service.voices.length === 0
                                      ? `${label} — no voices available`
                                      : label}
                                </option>
                              );
                            })}
                          </select>
                        </td>
                      ) : null}
                      <td>
                        <VoiceSelect
                          aria-label={`Voice for speaker ${row.speakerId}`}
                          aria-describedby={
                            row.voiceHint === undefined
                              ? undefined
                              : "script-voice-legend"
                          }
                          disabled={rowVoices.length === 0}
                          value={
                            rowVoices.some(
                              ({ voiceId }) => voiceId === row.voiceId,
                            )
                              ? (row.voiceId ?? "")
                              : ""
                          }
                          voices={
                            rowService === serviceOptions[0]
                              ? presentedEnabledVoices
                              : rowService.presented
                          }
                          scriptDefaultVoiceId={
                            hintService === undefined
                              ? chooseService
                                ? undefined
                                : row.voiceHint
                              : hintService === rowService.serviceId
                                ? row.voiceHint
                                : undefined
                          }
                          emptyOption={
                            rowVoices.length === 0
                              ? (
                                  rowService === serviceOptions[0]
                                    ? voiceSelectionState === "loading"
                                    : rowService.state === "loading"
                                )
                                ? "Loading supported voices…"
                                : "No supported voices"
                              : undefined
                          }
                          onChange={(voiceId) => {
                            updateSpeaker(
                              row.speakerId,
                              speakerVoiceSelection(
                                row,
                                serviceOptions,
                                rowService.serviceId,
                                voiceId,
                              ),
                            );
                          }}
                        />
                      </td>
                      {showDelivery ? (
                        <td>
                          {supportsDelivery ? (
                            <SpeakerDeliveryInput
                              label={`Delivery for speaker ${row.speakerId}`}
                              value={row.delivery ?? null}
                              onCommit={(delivery) =>
                                updateSpeaker(row.speakerId, { delivery })
                              }
                            />
                          ) : (
                            <span className={styles.deliveryUnsupported}>
                              Not supported by{" "}
                              {SPEECH_SERVICE_KIND_LABELS[rowService.kind]}
                            </span>
                          )}
                        </td>
                      ) : null}
                      <td>
                        <input
                          aria-label={`Speed for speaker ${row.speakerId}`}
                          type="number"
                          step="0.05"
                          min="0.01"
                          max="4"
                          value={row.speed}
                          onChange={(event) =>
                            updateSpeaker(row.speakerId, {
                              speed: Number(event.target.value),
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          aria-label={`Gain dB for speaker ${row.speakerId}`}
                          type="number"
                          min="-60"
                          max="24"
                          value={row.gainDb}
                          onChange={(event) =>
                            updateSpeaker(row.speakerId, {
                              gainDb: Number(event.target.value),
                            })
                          }
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {configuration.speakers.some(
          ({ voiceHint }) => voiceHint !== undefined,
        ) ? (
          <p id="script-voice-legend" className={styles.scriptVoiceNote}>
            * Default voice set in the script.
          </p>
        ) : null}
        {enabledVoices.length === 0 ? (
          <p className={styles.voiceFieldMessage}>
            {!selectedConnection?.configured && voiceSelectionState === "ready"
              ? "The global voice catalog has no enabled voices."
              : voiceSelectionState === "failed"
                ? speechCatalogState?.status === "failed"
                  ? speechCatalogState.error
                  : "The global voice catalog could not be loaded."
                : voiceSelectionState === "modelUnavailable"
                  ? "The selected model was not reported by Speaches."
                  : voiceSelectionState === "noSupportedVoices"
                    ? "Speaches reported no voices for the selected model."
                    : voiceSelectionState === "ready"
                      ? "The supported voices are disabled in Settings."
                      : "Loading the selected model's supported voices."}{" "}
            {selectedConnection?.baseUrl ? (
              <button
                type="button"
                onClick={() =>
                  void discover({
                    baseUrl: selectedConnection.baseUrl!,
                    timeoutSeconds: selectedConnection.timeoutSeconds,
                    retryCount: selectedConnection.retryCount,
                  }).catch(() => undefined)
                }
              >
                Retry supported voices
              </button>
            ) : null}{" "}
            <button
              type="button"
              onClick={() => void navigate("/settings/voices")}
            >
              Open Settings
            </button>
          </p>
        ) : null}
      </section>
    </aside>
  );
}

export function ProjectLexiconPanel({
  controller,
}: {
  controller: ProjectPageController;
}) {
  const { projectLexicon, changeProjectLexicon } = controller;

  return (
    <section
      className={styles.lexiconPanel}
      aria-labelledby="project-lexicon-heading"
    >
      <div className={styles.sectionHeading}>
        <div>
          <h3 id="project-lexicon-heading">Project lexicon</h3>
        </div>
        <b>{projectLexicon.length} entries</b>
      </div>
      <p className={styles.lexiconNote}>
        Script Text matches complete words regardless of capitalization. These
        pronunciations apply only to this project.{" "}
        <Link to="/settings/lexicon">
          Manage global lexicon in application Settings.
        </Link>
      </p>
      <LexiconEditor
        value={projectLexicon.map(
          ({ id, displayText, spokenText, enabled }) => ({
            ...(id ? { id } : {}),
            displayText,
            spokenText,
            enabled: enabled ?? true,
          }),
        )}
        onChange={changeProjectLexicon}
        searchLabel="Search project lexicon"
        emptyMessage="No matching project lexicon entries."
        hideSearchWhenEmpty
      />
    </section>
  );
}
