import { isCustomAgentId, type BuiltinAgentId, type OutsideAgentId } from "./outsideAgents.js";

/** Inclusive bounds from CLI handshakes and recorded turns. Version is informational. */
export const testedAgentVersions: Record<BuiltinAgentId, readonly [string, string]> = {
  "claude-code": ["2.1.321", "2.1.321"],
  codex: ["0.162.1", "0.169.0"],
  grok: ["1.0.5", "1.0.88"],
  antigravity: ["1.5.10", "1.5.10"],
  gemini: ["0.68.0", "0.68.0"],
  opencode: ["1.19.6", "1.19.6"],
  hermes: ["0.23.2", "0.23.2"],
  pi: ["1.5.2", "1.5.2"],
};

export function newerThanTested(id: OutsideAgentId, version: string | null): { newerThanTested?: string } {
  if (isCustomAgentId(id)) return {};
  const actual = version?.match(/\b(?:v)?(\d+\.\d+\.\d+)\b/)?.[1]?.split(".").map(Number);
  if (!actual) return {};
  const last = testedAgentVersions[id][1];
  const maximum = last.split(".").map(Number);
  const different = actual.findIndex((n, i) => n !== maximum[i]);
  return different >= 0 && actual[different]! > maximum[different]! ? { newerThanTested: last } : {};
}
