/** Only session-owned configuration is authority; never use process defaults. */
export function coreSessionEffort(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const row = value as Record<string, unknown>;
  // Canonical runtime settings outrank unversioned compatibility fields.
  const runtime = coreSessionEffort(row.runtimeSettings);
  if (runtime !== undefined) return runtime;
  if (typeof row.reasoningEffort === "string") return row.reasoningEffort;
  if (typeof row.reasoning_effort === "string") return row.reasoning_effort;
  for (const key of ["sessionConfiguration", "config", "collaborationMode", "metadata"]) {
    const effort = coreSessionEffort(row[key]);
    if (effort !== undefined) return effort;
  }
  return undefined;
}
