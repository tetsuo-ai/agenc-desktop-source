/**
 * The notice after the app made a folder a git repository for a Goal: what
 * the first commit took, and what it left out (secrets, dependencies and
 * build output, through the new repository's own .git/info/exclude).
 */
export function goalInitNotice(cwd: string, leftOut: readonly string[]): string {
  const base = `Initialized a git repository in ${cwd} and committed its files, so the run starts from them.`;
  if (leftOut.length === 0) return base;
  const shown = leftOut.slice(0, 6).join(", ");
  const more = leftOut.length > 6 ? ` and ${leftOut.length - 6} more` : "";
  return `${base} Left out of that commit: ${shown}${more}.`;
}
