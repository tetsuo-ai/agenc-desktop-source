/** Shorten a displayed project path without changing the input being approved. */
export function approvalPath(path: string, cwd?: string): string {
  if (!cwd) return path;
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd);
  const root = (windows ? cwd.replaceAll("\\", "/") : cwd).replace(/\/+$/, "");
  const target = windows ? path.replaceAll("\\", "/") : path;
  const prefix = root + "/";
  if (target === root) return ".";
  if (!(windows ? target.toLowerCase().startsWith(prefix.toLowerCase()) : target.startsWith(prefix))) return path;
  return target.slice(prefix.length) || ".";
}
