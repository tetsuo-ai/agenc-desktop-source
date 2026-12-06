/**
 * The real size of an Ollama model, read from the registry it downloads from.
 *
 * The recommenders size a model from its parameter count and quantization,
 * and for Ollama's own library that estimate runs low: the picker offered
 * deepseek-r1:7b, mistral:7b and qwen2.5-coder:7b as "3.5 GB download", and
 * the registry serves 4.68, 4.37 and 4.68 GB. The user agrees to the smaller
 * number before the larger one starts, and the memory check inherits the
 * same error.
 *
 * The manifest `ollama pull` itself fetches lists every layer with its size,
 * so the download size is known exactly, from the same host, before anything
 * is downloaded. Only the model's name leaves the machine.
 */

const REGISTRY = "https://registry.ollama.ai/v2";
const MANIFEST_ACCEPT = "application/vnd.docker.distribution.manifest.v2+json";
const MODEL_LAYER = "application/vnd.ollama.image.model";
/** A small JSON read on the way to a picker; not worth holding the scan for. */
export const MANIFEST_TIMEOUT_MS = 5_000;
const MANIFEST_MAX_BYTES = 256 * 1024;
const MANIFEST_MAX_LAYERS = 128;
const MANIFEST_MAX_REDIRECTS = 3;

export interface ModelDownload {
  /** Every layer: weights, template, license, parameters. What the pull fetches. */
  readonly totalBytes: number;
  /** The weights alone, which is what has to fit in memory. */
  readonly modelBytes: number;
}

const NAME = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?$/i;
const VERSION = /^[a-z0-9][a-z0-9._-]*$/i;

/**
 * Where the manifest for a tag lives, or null for a name this does not
 * recognise. Library models have no namespace ("deepseek-r1:7b"), others
 * carry one ("user/model:tag"); an untagged name is ":latest".
 */
export function manifestUrl(tag: string): string | null {
  const trimmed = tag.trim();
  const colon = trimmed.lastIndexOf(":");
  const name = colon < 0 ? trimmed : trimmed.slice(0, colon);
  const version = colon < 0 ? "latest" : trimmed.slice(colon + 1);
  if (!NAME.test(name) || !VERSION.test(version)) return null;
  const path = name.includes("/") ? name : `library/${name}`;
  return `${REGISTRY}/${path}/manifests/${version}`;
}

/**
 * The download for a tag, or null when it cannot be read: offline, unknown
 * name, an answer that is not a manifest. Null means "keep the estimate",
 * never "nothing to download".
 */
export async function readModelDownload(
  tag: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = MANIFEST_TIMEOUT_MS,
): Promise<ModelDownload | null> {
  const url = manifestUrl(tag);
  if (url === null) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = url;
    let response: Response;
    for (let redirects = 0;; redirects += 1) {
      response = await fetchImpl(currentUrl, {
        headers: { accept: MANIFEST_ACCEPT },
        signal: controller.signal,
        redirect: "manual",
      });
      // Also guard custom fetch implementations that follow despite manual.
      if (response.url && new URL(response.url).origin !== new URL(url).origin) return null;
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get("location");
      if (location === null || redirects >= MANIFEST_MAX_REDIRECTS) return null;
      const next = new URL(location, currentUrl);
      if (next.origin !== new URL(url).origin) return null;
      currentUrl = next.href;
    }
    if (!response.ok) return null;
    const declaredLength = Number(response.headers.get("content-length"));
    if (declaredLength > MANIFEST_MAX_BYTES || response.body === null) return null;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MANIFEST_MAX_BYTES) {
        controller.abort();
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const layers =
      typeof payload === "object" && payload !== null
        ? (payload as { layers?: unknown }).layers
        : undefined;
    if (!Array.isArray(layers) || layers.length === 0 || layers.length > MANIFEST_MAX_LAYERS) return null;
    let totalBytes = 0;
    let modelBytes = 0;
    for (const layer of layers) {
      const record =
        typeof layer === "object" && layer !== null
          ? (layer as { mediaType?: unknown; size?: unknown })
          : {};
      const size = record.size;
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return null;
      totalBytes += size;
      if (record.mediaType === MODEL_LAYER) modelBytes += size;
      if (!Number.isSafeInteger(totalBytes) || !Number.isSafeInteger(modelBytes)) return null;
    }
    return modelBytes > 0 ? { totalBytes, modelBytes } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
