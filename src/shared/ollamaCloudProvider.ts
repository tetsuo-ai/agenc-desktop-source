/** Direct Ollama Cloud account, independent of local Ollama and custom endpoints. */
export const OLLAMA_CLOUD_PROVIDER_ID = "ollama-cloud";
export const OLLAMA_CLOUD_PROVIDER_NAME = "Ollama Cloud";
export const OLLAMA_CLOUD_API_KEY_ENV = "OLLAMA_API_KEY";
export const OLLAMA_CLOUD_API_BASE_URL = "https://ollama.com/v1";
export const OLLAMA_CLOUD_DEFAULT_MODEL = "deepseek-v4.1-flash";

/** Keep real API ids, including parameter tags and dated snapshots. */
export function parseOllamaCloudModels(value: unknown): string[] {
  if (typeof value !== "object" || value === null || !Array.isArray((value as { data?: unknown }).data)) {
    throw new Error("Ollama Cloud returned an invalid model catalog.");
  }
  const rows = (value as { data: unknown[] }).data;
  if (rows.length > 1000) throw new Error("Ollama Cloud returned an oversized model catalog.");
  const models = new Set<string>();
  for (const row of rows) {
    if (typeof row !== "object" || row === null || !("id" in row) ||
      typeof row.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/.test(row.id)) {
      throw new Error("Ollama Cloud returned an invalid model identifier.");
    }
    if (!/(?:embed|rerank)/i.test(row.id)) models.add(row.id);
  }
  return [...models];
}
