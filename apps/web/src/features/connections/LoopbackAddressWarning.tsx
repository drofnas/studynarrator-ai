import { resolveSpeechServiceOrigin } from "@/services/connections/connectionsClient.js";
import { dockerHostAlternative } from "./loopbackAddress.js";
import styles from "./LoopbackAddressWarning.module.css";

/**
 * The `host.docker.internal` alternative to show for a loopback address, or
 * `null`. The desktop app reaches services from this computer, where a
 * loopback address works, so it never needs one.
 */
export function loopbackAlternative(
  address: string,
  origin: "desktop" | "server" = resolveSpeechServiceOrigin(),
): string | null {
  return origin === "server" ? dockerHostAlternative(address) : null;
}

/**
 * Warns that a loopback address reaches the server's own container when the
 * StudyNarrator AI server runs in Docker.
 */
export function LoopbackAddressWarning({
  id,
  alternative,
}: {
  id: string;
  alternative: string | null;
}) {
  if (!alternative) return null;
  return (
    <span id={id} className={styles.warning}>
      The StudyNarrator AI server connects to this address. If it runs in
      Docker, this address points to its own container, not this computer. Use{" "}
      <code>{alternative}</code> for a service running on this computer.
    </span>
  );
}
