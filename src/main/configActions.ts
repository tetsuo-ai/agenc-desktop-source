import { isAbsolute } from "node:path";

/** Electron resolves openPath with an error string, rather than rejecting. */
export async function openSettingsPath(path: string, open: (path: string) => Promise<string>): Promise<void> {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error("Choose an absolute path");
  const error = await open(path);
  if (error) throw new Error(error);
}
