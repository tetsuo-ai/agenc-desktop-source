/**
 * Model discovery reports what the transport said: a bare HTTP status, or
 * the fetch layer's own words ("fetch failed", "This operation was
 * aborted"). The provider card says what that means instead.
 */
export type ProbeKind = "local" | "cloud";

export function describeProbeError(error: string | undefined, kind: ProbeKind): string {
  const text = (error ?? "").trim();
  if (text.length === 0) {
    return kind === "local" ? "No server answered there." : "The provider did not answer.";
  }
  const status = /^HTTP (\d{3})$/i.exec(text);
  if (status !== null) {
    const code = Number(status[1]);
    if (code === 401 || code === 403) return `The key was rejected (HTTP ${code}).`;
    if (code === 404) return "The server has no model list at this address (HTTP 404).";
    if (code === 429) return "The provider is limiting requests right now (HTTP 429).";
    if (code >= 500) return `The server had an error (HTTP ${code}).`;
    return `The server answered with HTTP ${code}.`;
  }
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|network error/i.test(text)) {
    return kind === "local"
      ? "No server answered at this address."
      : "The provider could not be reached. Check the network.";
  }
  if (/abort|timed out|timeout/i.test(text)) return "The server did not answer in time.";
  return text;
}
