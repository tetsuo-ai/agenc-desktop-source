/** External web links from plugin metadata or the shell renderer. */
export function httpsLink(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && url.hostname ? url.href : undefined;
  } catch { return undefined; }
}
