/**
 * A short readable branch tail for a chat's worktree, from its first message:
 * "Fix the login redirect on Safari" becomes "fix-login-redirect-safari".
 * Plain ASCII words only, so the name is always a valid git branch part.
 */
const SKIP = new Set([
  "a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "with", "at", "by", "from", "is", "are", "be",
  "please", "can", "could", "would", "you", "me", "my", "i", "we", "our", "it", "this", "that", "some", "let", "lets",
]);

export function worktreeBranchSlug(hint: string): string {
  const words = hint
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0 && !SKIP.has(word));
  let slug = "";
  for (const word of words.slice(0, 5)) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > 32) break;
    slug = next;
  }
  if (!slug && words[0]) slug = words[0].slice(0, 32);
  return slug || "chat";
}
