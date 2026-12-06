import { ownValue } from "./ownValue.js";

/** Words a slug spells in lower case that are written another way ("agenc-api" is "AgenC API", not "Agenc Api"). */
const WORD_CASE: Readonly<Record<string, string>> = {
  agenc: "AgenC", ai: "AI", api: "API", cli: "CLI", github: "GitHub", json: "JSON",
  llm: "LLM", mcp: "MCP", pr: "PR", sdk: "SDK", ssh: "SSH", tui: "TUI", ui: "UI", url: "URL",
};

/** A name made of a slug, for a skill, plugin, capability or marketplace that brings no display name of its own. */
export function slugName(value: string): string {
  return value
    .split(/[-_.\s]+/u)
    .filter(Boolean)
    .map((part) => ownValue(WORD_CASE, part.toLowerCase()) ?? `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}
