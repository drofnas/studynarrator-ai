import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { SpeechCacheClient } from "@studynarrator/shared-types";
import { queryKeys } from "@/app/queryKeys.js";
import { useConnections } from "@/features/connections/ConnectionProvider.js";
import { SpeechServicesPanel } from "./SpeechServicesPanel.js";
import styles from "./SettingsPage.module.css";

function formatBytes(value: number): string {
  if (value < 1024) return `${value.toLocaleString()} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

export function GeneralSettingsPage({
  cacheClient,
}: {
  cacheClient: SpeechCacheClient;
}) {
  const workspace = useConnections();
  const cacheQuery = useQuery({
    queryKey: queryKeys.speechCache.status(),
    queryFn: () => cacheClient.status(),
    retry: false,
    refetchInterval: 5_000,
  });
  const cacheStatus = cacheQuery.isError ? undefined : cacheQuery.data;
  const projectRenders = cacheStatus?.projectRenders;
  const [cacheBusy, setCacheBusy] = useState(false);
  const [includeRenderedProjectClips, setIncludeRenderedProjectClips] =
    useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const clearAllCache = async () => {
    const cacheEstimate = cacheStatus
      ? `Cached speech: ${formatBytes(cacheStatus.totalBytes)}.`
      : "Cached speech size unavailable.";
    const renderEstimate = projectRenders
      ? `Eligible project audio: ${formatBytes(projectRenders.reclaimableBytes)}.`
      : "Project audio size unavailable.";
    if (
      !window.confirm(
        includeRenderedProjectClips
          ? `Clear cached speech and eligible rendered project clips? ${cacheEstimate} ${renderEstimate} Sizes may change before cleanup. Pinned and unfinished renders are protected. Projects and render history are preserved.`
          : `Clear every cached speech preview? ${cacheEstimate} Future previews will contact Speaches again. Project audio, projects, and render history are preserved.`,
      )
    )
      return;
    setCacheBusy(true);
    setStatus("");
    setError("");
    try {
      const removed = await cacheClient.clearAll({
        includeRenderedProjectClips,
      });
      setStatus(
        includeRenderedProjectClips
          ? `Cleared ${String(removed.entriesRemoved)} cached speech ${removed.entriesRemoved === 1 ? "entry" : "entries"} and audio for ${String(removed.renderedProjectClips.entriesRemoved)} project ${removed.renderedProjectClips.entriesRemoved === 1 ? "render" : "renders"} (${formatBytes(removed.renderedProjectClips.bytesFreed)}). Freed ${formatBytes(removed.bytesFreed)} total. Projects and render history were preserved.`
          : `Cleared ${String(removed.entriesRemoved)} cached speech ${removed.entriesRemoved === 1 ? "entry" : "entries"} and freed ${formatBytes(removed.bytesFreed)}.`,
      );
      await cacheQuery.refetch();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The speech cache could not be cleared.",
      );
    } finally {
      setCacheBusy(false);
    }
  };

  return (
    <div className={`${styles.page} ${styles.singleColumnPage}`}>
      <header>
        <h2>General</h2>
        <span>
          Manage speech services, connection diagnostics, and disposable preview
          and project audio.
        </span>
      </header>
      {error || workspace.error ? (
        <p className={styles.error} role="alert">
          {error || workspace.error}
        </p>
      ) : null}
      {status ? (
        <p className={styles.status} aria-live="polite">
          {status}
        </p>
      ) : null}

      <section
        className={styles.connections}
        aria-labelledby="speech-services-heading"
      >
        <div className={styles.sectionHeading}>
          <div>
            <h3 id="speech-services-heading">Speech services</h3>
          </div>
        </div>
        <SpeechServicesPanel />
      </section>

      <section className={styles.cache}>
        <div className={styles.sectionHeading}>
          <div>
            <h3>Speech cache</h3>
          </div>
          <button
            type="button"
            className={styles.secondary}
            disabled={cacheQuery.isFetching || cacheBusy}
            onClick={() => void cacheQuery.refetch()}
          >
            Refresh
          </button>
        </div>
        <div className={styles.cacheGrid}>
          {cacheStatus ? (
            <>
              <article>
                <span>Stored</span>
                <strong>
                  {cacheStatus.entryCount.toLocaleString()} entries
                </strong>
                <code>{formatBytes(cacheStatus.totalBytes)}</code>
              </article>
              <article>
                <span>This session</span>
                <strong>
                  {cacheStatus.sessionHits.toLocaleString()} hits ·{" "}
                  {cacheStatus.sessionMisses.toLocaleString()} misses
                </strong>
                <code>
                  {cacheStatus.sessionWrites.toLocaleString()} writes ·{" "}
                  {cacheStatus.sessionCorruptMisses.toLocaleString()} corrupt
                  misses
                </code>
              </article>
              <article>
                <span>Activity</span>
                <strong>
                  {cacheStatus.inFlight.toLocaleString()} in flight
                </strong>
                <code>
                  {cacheStatus.lastUsedAt
                    ? `Last used ${new Date(cacheStatus.lastUsedAt).toLocaleString()}`
                    : "Not used yet"}
                </code>
              </article>
            </>
          ) : (
            <p>
              {cacheQuery.isPending
                ? "Loading cache statistics…"
                : "Cache statistics unavailable. Try Refresh."}
            </p>
          )}
          <article aria-labelledby="project-render-storage">
            <span id="project-render-storage">Product Renders</span>
            {projectRenders ? (
              <>
                <strong>{formatBytes(projectRenders.totalBytes)} stored</strong>
                <code>
                  {formatBytes(projectRenders.reclaimableBytes)} reclaimable
                </code>
              </>
            ) : (
              <strong>
                {cacheQuery.isPending
                  ? "Loading render storage…"
                  : "Storage unavailable"}
              </strong>
            )}
          </article>
        </div>
        <p>
          Cached speech is disposable; future previews will contact Speaches
          again after cleanup. Include Rendered Project Clips also removes
          reclaimable project audio. Pinned and unfinished renders are
          protected. Cleanup preserves projects and render history.
        </p>
        <div className={styles.cacheControls}>
          <label>
            <input
              type="checkbox"
              checked={includeRenderedProjectClips}
              disabled={cacheBusy}
              onChange={(event) =>
                setIncludeRenderedProjectClips(event.target.checked)
              }
            />
            Include Rendered Project Clips
          </label>
          <button
            type="button"
            className={styles.danger}
            disabled={
              cacheBusy ||
              (cacheStatus?.entryCount === 0 && !includeRenderedProjectClips)
            }
            onClick={() => void clearAllCache()}
          >
            {cacheBusy ? "Clearing…" : "Clear all cached speech"}
          </button>
        </div>
      </section>
    </div>
  );
}
