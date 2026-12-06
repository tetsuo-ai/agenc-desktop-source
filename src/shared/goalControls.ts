/** A version alone does not prove the workflow service was installed. */
export function supportsGoalControls(version: string | null | undefined, capabilities: unknown): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
  const versionSupported = match !== null && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= 23));
  if (!versionSupported || capabilities === null || typeof capabilities !== "object") return false;
  const methods = (capabilities as Record<string, unknown>)["daemon.methods"];
  if (methods === null || typeof methods !== "object" || Array.isArray(methods)) return false;
  const entries = methods as Record<string, unknown>;
  return entries["run.pause"] === true && entries["run.resume"] === true;
}


/** Continuation extends run.start, so method presence alone is insufficient. */
export function supportsGoalContinuation(version: string | null | undefined, capabilities: unknown): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
  const supported = match !== null && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= 25));
  if (!supported || capabilities === null || typeof capabilities !== "object") return false;
  const values = capabilities as Record<string, unknown>;
  const methods = values["daemon.methods"];
  return values["workflow.continuation.v1"] === true && methods !== null && typeof methods === "object"
    && !Array.isArray(methods) && (methods as Record<string, unknown>)["run.start"] === true;
}
