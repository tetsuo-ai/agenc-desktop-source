/** git config --get uses exit 1 with no output for an absent key. */
export function isMissingGitConfigValue(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const result = error as Record<string, unknown>;
  return result.code === 1 && result.killed !== true && !result.signal &&
    typeof result.stdout === "string" && result.stdout.trim() === "" &&
    typeof result.stderr === "string" && result.stderr.trim() === "";
}

/** Validate the entire identity before either of the sequential writes. */
export function parseGitIdentity(name: unknown, email: unknown): { readonly name: string; readonly email: string } {
  if (typeof name !== "string" || typeof email !== "string" || !name.trim() || !email.trim()) {
    throw new Error("Enter both a Git name and email.");
  }
  if (name.includes("\0") || email.includes("\0")) {
    throw new Error("Git name and email cannot contain a null character.");
  }
  return { name: name.trim(), email: email.trim() };
}
