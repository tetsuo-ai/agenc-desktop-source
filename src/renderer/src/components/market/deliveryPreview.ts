// A room result's preview as plain text (rt12-a 3): the submit card showed
// raw markdown ("**", backticks) and an agenc://artifact link in the open.
// The words stay; the markers go; the links move behind Details. The job
// views and contest entries show a delivery the same way (rt13-a 3).

const LINK = /agenc:\/\/[^\s)\]>"'`]+/g;

export function plainPreview(raw: string): { readonly text: string; readonly links: readonly string[] } {
  const links = [...new Set(raw.match(LINK) ?? [])];
  const text = raw
    // [label](agenc://...) keeps its label; a bare agenc:// link goes.
    .replace(/\[([^\]]*)\]\(\s*agenc:\/\/[^)]*\)/g, "$1")
    .replace(/<?agenc:\/\/[^\s)\]>"'`]+>?/g, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    // <https://...> keeps the address; a line that is only a rule goes (rt13-a 3).
    .replace(/<(https:\/\/[^\s>]+)>/g, "$1")
    .replace(/^\s{0,3}([-*_])(\s*\1){2,}\s*$/gm, "")
    .replace(/^(\s*)[*+]\s+/gm, "$1- ")
    .replace(/```[^\n]*\n?/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/gm, "$1$2")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/\*\*|`/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, links };
}

/**
 * The room's result as the Submit card says it (rt14-c 3): the room's folder
 * means nothing to the person, so "name.txt (in /work/outbox)" reads
 * "name.txt" and "/work/outbox/name.txt" reads "name.txt".
 */
export function roomResultPreview(raw: string): { readonly text: string; readonly links: readonly string[] } {
  const plain = plainPreview(raw);
  const text = withoutOutbox(plain.text)
    // A list of the files whose addresses went behind Details leaves only its heading and bare marks.
    .replace(/^[ \t]*[-*+][ \t]*$/gm, "")
    .replace(/^[ \t]*Files with this delivery:[ \t]*(?:\n[ \t]*)*$(?![\s\S]*\S)/gm, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, links: plain.links };
}

/**
 * The room's folder said away (rt14-c 3, rt15-a 5), and a file named twice said once (rt16-a 6): "Saved in
 * /work/outbox/sea.txt (also placed in the outbox as sea.txt, 72 bytes)." reads "Saved in sea.txt (72 bytes)."
 */
function withoutOutbox(text: string): string {
  return text
    .replace(/[ \t]*\(\s*(?:in|from|at)\s+\/work\/outbox\/?\s*\)/g, "")
    // rt17-b 4: "(plain text, in /work/outbox)" keeps its first part: "(plain text)".
    .replace(/,[ \t]*(?:in|from|at)[ \t]+\/work\/outbox\/?[ \t]*(?=\))/g, "")
    .replace(/\/work\/outbox\/(?=[^\s/])/g, "")
    // rt15-a 5: "(Also saved as slogan.txt in the outbox.)" names the room's folder too.
    .replace(/[ \t]+in the (?:room's )?outbox\b/g, "")
    .replace(/([^\s(]+)([ \t]*)\((?:also )?(?:placed|saved|copied)[ \t]+as[ \t]+([^\s,)]+)(?:,[ \t]*([^)]*))?\)/giu,
      (whole, named: string, space: string, again: string, rest: string | undefined) => {
        if (named.replace(/[.,;:]+$/u, "") !== again) return whole;
        return rest !== undefined && rest.trim() !== "" ? `${named}${space}(${rest.trim()})` : named;
      });
}

/** A delivery the buyer reads (rt16-a 6): the same words as the provider's Submit card, without the room's folder. */
export function deliveryPreview(raw: string): { readonly text: string; readonly links: readonly string[] } {
  const plain = plainPreview(raw);
  return { text: withoutOutbox(plain.text).replace(/[ \t]+$/gm, ""), links: plain.links };
}
