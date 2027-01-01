import { isReservedName } from "../../shared/contactLink.js";
export { isReservedName };

export function nickname(x: unknown): string | undefined {
  return typeof x === "string" && /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(x) && !isReservedName(x) ? x : undefined;
}

// Only ASCII names have case aliases. Validate before folding Unicode.
export const sameName = (x: unknown, typed: string) => nickname(x)?.toLowerCase() === typed.toLowerCase();
