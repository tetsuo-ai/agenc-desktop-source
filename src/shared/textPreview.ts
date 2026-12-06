/**
 * A transcript message whose full text Core stored as an artifact that
 * Desktop could not read. Only Core's bounded start of the message is left.
 */

/** Core's caption after the preview (journal-reconstruction.ts). It asks older clients to upgrade, which a 1.18 client cannot do. */
const CORE_ARTIFACT_CAPTION = "\n\n[Answer truncated; update to a protocol 1.18 client to read the full message.]";

const NOTICE = {
  assistant: "Full answer could not be loaded.",
  user: "Full message could not be loaded.",
} as const;

/** The preview as shown: Core's start of the message and a notice for its author. */
export function textPreviewText(text: string, role: string): string {
  const preview = text.endsWith(CORE_ARTIFACT_CAPTION)
    ? text.slice(0, -CORE_ARTIFACT_CAPTION.length)
    : text;
  return `${preview}\n\n${role === "user" ? NOTICE.user : NOTICE.assistant}`;
}

/**
 * The start of the message a shown preview carries, without its notice. Core
 * cuts the preview at a byte limit, so a character split there decodes as
 * replacement characters, which are not part of the message.
 */
export function textPreviewStart(text: string): string {
  const notice = Object.values(NOTICE).find(value => text.endsWith(`\n\n${value}`));
  const preview = notice === undefined ? text : text.slice(0, -(notice.length + 2));
  return preview.replace(/�+$/u, "");
}
