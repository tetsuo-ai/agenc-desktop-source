/** Shared by signup and display of nicknames claimed before the reservation rule. */
export function isReservedName(input: string): boolean {
  const key = input.trim().toLowerCase().replace(/[-_]/g, "");
  return !key || /agenc|support/.test(key) || /^(help|admin|team|official|wallet|market|tetsuo|signerless)$/.test(key);
}

export function nickname(x: unknown): string | undefined {
  return typeof x === "string" && /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(x) && !isReservedName(x) ? x : undefined;
}

// Only ASCII names have case aliases. Validate before folding Unicode.
export const sameName = (x: unknown, typed: string) => nickname(x)?.toLowerCase() === typed.toLowerCase();
