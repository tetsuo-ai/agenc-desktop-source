/**
 * Core's llm/registry/model-catalog.ts marks these Grok routes
 * supportsToolUse: false. The generated Desktop catalog does not carry that
 * flag, and the daemon model-list protocol does not expose it yet.
 */
export function modelAppToolNote(provider: string | undefined, model: string): string | null {
  if (provider !== "grok") return null;
  if (model === "grok-4.20-multi-agent-0309") return "No app tools. This model uses xAI server tools.";
  if (model === "grok-composer-2.5-fast") return "No app tools. Composer runs its own tools.";
  return null;
}
