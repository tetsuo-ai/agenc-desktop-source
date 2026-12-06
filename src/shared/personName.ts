/**
 * The name the person gives in Settings > Profile (product decision, 2026-11-22): optional,
 * kept only in Desktop's own settings, and told to the AI so it can greet them
 * by it. Nothing is sent when it is empty.
 */

/** The longest name kept, in characters (code points, so no emoji is cut in half). */
export const PERSON_NAME_MAX_LENGTH = 60;

// Bidirectional embeddings, overrides and isolates: they reorder the text around
// them, so a name could show differently from what it says.
const BIDI_CONTROLS = /[‪-‮⁦-⁩]/gu;
// Control characters, line breaks among them, become spaces: the name is one line.
const CONTROLS = /\p{Cc}/gu;

/**
 * The name as kept and sent: one line, no control characters, spaces collapsed,
 * trimmed, at most PERSON_NAME_MAX_LENGTH characters. Anything that is not a
 * string is no name.
 */
export function cleanPersonName(value: unknown): string {
  if (typeof value !== "string") return "";
  const line = value
    .replace(BIDI_CONTROLS, "")
    .replace(CONTROLS, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return [...line].slice(0, PERSON_NAME_MAX_LENGTH).join("").trim();
}

/**
 * The one sentence the AI gets with a new chat's first message, or null when
 * there is no name.
 */
export function personNameNote(value: unknown): string | null {
  const name = cleanPersonName(value);
  return name.length > 0 ? `The person you are working with is called ${name}.` : null;
}
