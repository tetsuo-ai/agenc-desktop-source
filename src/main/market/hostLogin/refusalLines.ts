// The lines a refused login may keep in its refusal file (`keepRefusalLine` in paidAgent.ts), exactly: Desktop's own
// fixed lines for a login that signing in again cannot help. Settings says one only when the file holds exactly one of
// them; anything else in the file (another program's text, a planted line) is no line, and the row asks for the agent's
// own sign-in (review of 0.1.24: Settings forwarded the file's text to the window).
import { AGY_NEEDS_PROJECT, AGY_NEEDS_SECRET_TOOL, AGY_NOT_BUSINESS } from "./agy.js";
import { CLAUDE_OVERFLOW_LINE } from "./claude.js";
import { CODEX_KEYRING_LINE } from "./codex.js";
import { CLAUDE_CHOOSE_AGAIN, ANTIGRAVITY_ACCOUNT_CHANGED, ANTIGRAVITY_CHOOSE_AGAIN } from "../paidAgent.js";

export const KEPT_REFUSAL_LINES: ReadonlySet<string> = new Set([
  CLAUDE_CHOOSE_AGAIN, CLAUDE_OVERFLOW_LINE, CODEX_KEYRING_LINE, AGY_NOT_BUSINESS, AGY_NEEDS_PROJECT, AGY_NEEDS_SECRET_TOOL,
  ANTIGRAVITY_CHOOSE_AGAIN, ANTIGRAVITY_ACCOUNT_CHANGED,
]);

/** The kept line Settings may say: one of `KEPT_REFUSAL_LINES`, else null. */
export function keptRefusalLine(line: string | null): string | null {
  return line !== null && KEPT_REFUSAL_LINES.has(line) ? line : null;
}
