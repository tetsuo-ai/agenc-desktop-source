export interface ResolvedMessagePath { readonly path: string; readonly media: boolean }
export const looksLikeFilePath = (value: string): boolean =>
  !/^[a-z]+:\/\//i.test(value) && (value.startsWith("/") || value.startsWith("./") || value.startsWith("../") || /^[a-z]:\\/i.test(value) || /\.[a-z0-9]{1,12}$/i.test(value));

/**
 * The local path a markdown link's `file://` address names ("file:///Users/a/My%20b.txt" gives
 * "/Users/a/My b.txt"), or null for any other address. Agents link files this way; the path then
 * reads as the same path written plainly, and the address itself never opens anything.
 */
export function fileUrlPath(target: string): string | null {
  const value = target.trim().replace(/^<(.*)>$/, "$1");
  if (!/^file:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.host !== "" && url.host !== "localhost") return null;
    const path = decodeURIComponent(url.pathname);
    if (path.length < 2 || path.includes("\0")) return null;
    return /^\/[a-z]:\//i.test(path) ? path.slice(1) : path;
  } catch { return null; }
}

/** A bounded lexical pass; main decides whether each candidate exists and is safe. */
export function filePathAt(text: string, index: number): string | null {
  if (index > 0 && !/[\s([`'"=]/.test(text[index - 1] ?? "")) return null;
  const match = /^(?:(?:[a-z]:[\\/]|\.\.?\\)[^\s`'"<>()[\]{}]+?\.[a-z0-9]{1,12}(?![\w\\/]|\.\w)|(?:\/|\.\.?\/|[\w.-]+\/)[^\s`'"<>()[\]{}]+?\.[a-z0-9]{1,12}|[\w.-]+\.[a-z0-9]{1,12})/i.exec(text.slice(index));
  if (!match) return null;
  return match[0].replace(/[.,;:!?]+$/, "");
}

export function candidatePathsFromText(text: string): readonly string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const value = match[1]?.trim();
    if (value && looksLikeFilePath(value)) found.add(value);
  }
  for (const match of text.matchAll(/\[[^\]]+\]\(<?([^)>]+)>?\)/g)) {
    const value = match[1]?.trim();
    const local = value ? fileUrlPath(value) : null;
    if (local) found.add(local);
    else if (value && looksLikeFilePath(value)) found.add(value);
  }
  for (let index = 0; index < text.length && found.size < 24; index++) {
    const path = filePathAt(text, index);
    if (path) { found.add(path); index += path.length - 1; }
  }
  return [...found].slice(0, 24);
}

export function activateMessagePath(file: ResolvedMessagePath, cwd: string, onMedia: (path: string) => void,
  reveal: (cwd: string, path: string) => Promise<unknown>): void {
  if (file.media) onMedia(file.path);
  else void reveal(cwd, file.path);
}
