import { OLLAMA_CLOUD_API_BASE_URL, parseOllamaCloudModels } from "../shared/ollamaCloudProvider.js";

/** An account key can only reach Ollama's fixed HTTPS catalog endpoint. */
export async function discoverOllamaCloudModels(apiKey: string | null, fetchImpl: typeof fetch = fetch) {
  if (!apiKey?.trim()) return { ok: false, models: [], error: "Add your Ollama Cloud API key to load models." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetchImpl(`${OLLAMA_CLOUD_API_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      redirect: "error", credentials: "omit", signal: controller.signal,
    });
    if (!response.ok) {
      const error = response.status === 401 || response.status === 403
        ? "Ollama Cloud rejected this key. Check your API key and account access."
        : response.status === 429
          ? "Ollama Cloud is rate limiting requests. Try again shortly."
          : `Ollama Cloud model discovery failed (HTTP ${response.status}).`;
      return { ok: false, models: [], error };
    }
    // Bound the stream, including chunked responses without Content-Length.
    const reader = response.body?.getReader();
    if (!reader) throw new Error("missing body");
    let length = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 1_048_576) throw new Error("oversized body");
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    return { ok: true, models: parseOllamaCloudModels(data) };
  } catch {
    return { ok: false, models: [], error: controller.signal.aborted
      ? "Ollama Cloud did not respond in time. Try again."
      : "Could not load the Ollama Cloud model catalog. Try again." };
  } finally { clearTimeout(timer); }
}
