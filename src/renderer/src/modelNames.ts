/**
 * Short display names for the composer pill and its menus.
 *
 * The catalog's labels carry the vendor for disambiguation in wide lists
 * ("Claude Opus 4.8", "GPT-5.6 Sol", "Gemini 3.1 Pro"); the pill is a
 * tight per-provider context where the vendor is noise. The Codex desktop
 * sets the format: "5.6 Sol", "Sonnet 4.6" — family word or number only,
 * the way people actually say the names.
 *
 * Aggregator ids ("moonshotai/kimi-k3") drop the vendor path and brand-case
 * the model itself: "Kimi K3". Unknown shapes pass through with the first
 * letter capitalized, so a freshly fetched id is never shown raw-lowercase.
 */

import { ownValue } from "../../shared/ownValue.js";

const BRAND_CASE: Readonly<Record<string, string>> = {
  deepseek: "DeepSeek",
  kimi: "Kimi",
  qwen: "Qwen",
  llama: "Llama",
  codellama: "CodeLlama",
  nemotron: "Nemotron",
  dolphin: "Dolphin",
  mistral: "Mistral",
  mixtral: "Mixtral",
  codestral: "Codestral",
  gemma: "Gemma",
  phi: "Phi",
  minimax: "MiniMax",
  glm: "GLM",
  grok: "Grok",
  instruct: "Instruct",
  chat: "Chat",
  vision: "Vision",
  reasoner: "Reasoner",
  thinking: "Thinking",
  coder: "Coder",
  mini: "Mini",
  nano: "Nano",
  flash: "Flash",
  pro: "Pro",
  lite: "Lite",
  ultra: "Ultra",
  turbo: "Turbo",
  preview: "Preview",
  exp: "Exp",
};

function capitalizeFirst(value: string): string {
  return value.length === 0 ? value : value[0]!.toUpperCase() + value.slice(1);
}

/** "kimi-k3" → "Kimi K3"; "deepseek-v4-flash" → "DeepSeek V4 Flash". */
function brandCaseSlug(slug: string): string {
  return slug
    .split(/[-_]+/u)
    .filter((part) => part.length > 0)
    .map((part) => {
      const known = ownValue(BRAND_CASE, part.toLowerCase());
      if (known !== undefined) return known;
      // Version-ish tokens read uppercased: k3, v4, r2, 8b, 70b, a12b.
      if (/^[a-z]\d+(?:\.\d+)?$/iu.test(part)) return part.toUpperCase();
      if (/^\d+(?:\.\d+)?[a-z]$/iu.test(part)) return part.toUpperCase();
      if (/^[a-z]\d+[a-z]$/iu.test(part)) return part.toUpperCase();
      if (/^\d/u.test(part)) return part;
      return capitalizeFirst(part);
    })
    .join(" ");
}

/**
 * The pill-and-menu name for a model, from its catalog label (preferred)
 * or raw id. One function so the pill, the menu value, and the submenu
 * rows can never disagree.
 */
export function shortModelName(labelOrId: string): string {
  const value = labelOrId.trim();
  if (value.length === 0) return value;

  // Vendor-path ids from aggregators: keep only the model, brand-cased.
  if (value.includes("/")) {
    const tail = value.slice(value.lastIndexOf("/") + 1);
    // ":free"-style routing suffixes are billing detail, not identity.
    const bare = tail.split(":")[0] ?? tail;
    return brandCaseSlug(bare);
  }

  // "Claude Sonnet 4.6" → "Sonnet 4.6" (and the id form "claude-sonnet-4-6").
  const claude = /^claude[ -](.+)$/iu.exec(value);
  if (claude !== null) {
    const rest = claude[1]!;
    return /[ ]/u.test(rest) ? capitalizeFirst(rest) : brandCaseSlug(rest);
  }

  // "GPT-5.6 Sol" → "5.6 Sol"; "gpt-5.4-mini" → "5.4 Mini".
  const gpt = /^(?:chat)?gpt-?(.+)$/iu.exec(value);
  if (gpt !== null) {
    const rest = gpt[1]!;
    return /[ ]/u.test(rest) ? rest : brandCaseSlug(rest);
  }

  // "Gemini 3.1 Pro" → "3.1 Pro" (and "gemini-3.6-flash" → "3.6 Flash").
  const gemini = /^gemini[ -](.+)$/iu.exec(value);
  if (gemini !== null) {
    const rest = gemini[1]!;
    return /[ ]/u.test(rest) ? rest : brandCaseSlug(rest);
  }

  // Meta's official catalog labels include the umbrella brand —
  // "Muse Spark 1.3" — but the compact control has enough provider context
  // to read simply as "Spark 1.3". Keep this shape-based so newly discovered
  // Spark releases and variants are shortened before they reach the catalog.
  // Other Muse families retain their complete name.
  const museSpark = /^muse[ _-]+(spark(?:[ _-].+)?)$/iu.exec(value);
  if (museSpark !== null) {
    const rest = museSpark[1]!;
    return /[ ]/u.test(rest) ? capitalizeFirst(rest) : brandCaseSlug(rest);
  }

  // Grok and other single-brand families keep their name — "4.6" alone
  // would be ambiguous beside OpenAI's numbers.
  if (/^[a-z]/u.test(value) && !value.includes(" ")) {
    return brandCaseSlug(value);
  }
  return capitalizeFirst(value);
}
