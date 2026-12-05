/**
 * Returns the `host.docker.internal` form of a loopback speech-service
 * address, or `null` when the address is not a complete loopback URL.
 * Inside a container a loopback address names the container itself.
 */
export function dockerHostAlternative(address: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(address.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  const loopback =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^127(?:\.\d{1,3}){3}$/u.test(host);
  if (!loopback) return null;
  parsed.hostname = "host.docker.internal";
  return parsed.toString().replace(/\/$/u, "");
}
