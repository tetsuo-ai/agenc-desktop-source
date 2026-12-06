/** A plugin hint is display text, never draft or command content. */
export function displayPluginArgumentHint(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const bounded = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/gu, " ").trim().slice(0, 120);
  return bounded.length > 0 ? bounded : undefined;
}
