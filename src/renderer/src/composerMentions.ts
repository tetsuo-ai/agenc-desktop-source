import type { PluginStatusInfo } from "../../shared/types.js";
import type { OutsideCommand } from "../../shared/outsideAgents.js";
import { displayPluginArgumentHint } from "../../shared/pluginArgumentHint.js";

/** One @/-invocable capability shown in the composer mention menu. */
export interface ComposerMentionItem {
  readonly slug: string;
  readonly label: string;
  readonly kind: "plugin" | "skill" | "command" | "file";
  readonly action?: "model" | "attach" | "stop" | "compact";
  readonly detail?: string;
  readonly argumentHint?: string;
  /** One of an outside chat's agent's own commands: sent to the agent as the message's text. */
  readonly source?: "agent";
}

export interface ComposerMentionCatalog {
  readonly items: readonly ComposerMentionItem[];
  /** Every slug, for highlighting known mentions in the typed text. */
  readonly slugs: ReadonlySet<string>;
}

const MENTION_SLUG_RE = /^[a-z0-9][a-z0-9:_-]*$/iu;
const EMPTY_CATALOG: ComposerMentionCatalog = { items: [], slugs: new Set() };
const catalogs = new WeakMap<PluginStatusInfo, ComposerMentionCatalog>();

/** Validate Core's registered command namespace against the installed identity. */
function pluginCommandNamespace(pluginId: string): string | undefined {
  if (!/^[a-z0-9][-a-z0-9._]*(?:@[a-z][a-z0-9._-]*)?$/u.test(pluginId)) return undefined;
  return /^[a-z][a-z0-9-]*$/u.test(pluginId)
    ? pluginId
    : `p_${[...new TextEncoder().encode(pluginId)].map((byte) =>
      (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39)
        ? String.fromCharCode(byte) : `_${byte.toString(16).padStart(2, "0")}`).join("")}`;
}

/**
 * Installed plugins and every skill the runtime serves, as mentionable
 * tokens, built once per plugin status. The composer re-renders on every
 * keystroke and used to rebuild this list twice per render: with a shared
 * catalog of 1,835 skills that was about 0.35 ms per keystroke with the
 * menu closed and 0.77 ms with it open, for a list that only changes when
 * the plugin status is refreshed.
 */
export function composerMentionCatalog(
  status: PluginStatusInfo | null,
): ComposerMentionCatalog {
  if (status === null) return EMPTY_CATALOG;
  const cached = catalogs.get(status);
  if (cached !== undefined) return cached;
  const items: ComposerMentionItem[] = [];
  const seen = new Set<string>();
  const seenPluginMentions = new Set<string>();
  const seenCommands = new Set<string>();
  for (const plugin of status.plugins) {
    if (!plugin.installed) continue;
    if (MENTION_SLUG_RE.test(plugin.name) && !seenPluginMentions.has(plugin.name)) {
      seenPluginMentions.add(plugin.name);
      seen.add(plugin.name);
      items.push({
        slug: plugin.name,
        label: plugin.displayName,
        kind: "plugin",
        detail: "Plugin",
      });
    }
    if (!plugin.enabled) continue;
    // Core's registered-name inventory adds verificationState to every
    // installed row. Older rows describe declarations, not registered names.
    if (plugin.verificationState === undefined) continue;
    const namespace = pluginCommandNamespace(plugin.installedId ?? plugin.id);
    if (namespace === undefined) continue;
    for (const command of plugin.commands ?? []) {
      const name = command.name;
      if (!name.startsWith(`${namespace}:`) || !MENTION_SLUG_RE.test(name) || seenCommands.has(name)) continue;
      seenCommands.add(name);
      seen.add(name);
      const hint = displayPluginArgumentHint(command.argumentHint);
      items.push({ slug: name, label: name, kind: "command",
        ...(hint !== undefined ? { argumentHint: hint } : {}) });
    }
  }
  for (const skill of status.skills) {
    const raw = skill.id.split(":skill:").pop() ?? skill.name;
    if (!MENTION_SLUG_RE.test(raw) || seen.has(raw)) continue;
    seen.add(raw);
    items.push({
      slug: raw,
      label: skill.name,
      kind: "skill",
      detail: skill.source,
    });
  }
  const catalog = { items, slugs: seen };
  catalogs.set(status, catalog);
  return catalog;
}

/** A click or key press may land before React paints a refreshed menu. */
export function currentComposerMention(
  item: ComposerMentionItem,
  catalog: ComposerMentionCatalog,
): boolean {
  return catalog.items.some((current) =>
    current.kind === item.kind && current.slug === item.slug &&
    current.argumentHint === item.argumentHint,
  );
}

export function insertComposerMention(
  text: string,
  start: number,
  caret: number,
  trigger: "@" | "/" | "$",
  item: ComposerMentionItem,
): { readonly value: string; readonly selectionStart: number; readonly selectionEnd: number } {
  const inserted = item.kind === "file"
    ? `[file: ${JSON.stringify(item.slug)}] `
    : `${trigger}${item.slug} `;
  const selectionEnd = start + inserted.length;
  return {
    value: `${text.slice(0, start)}${inserted}${text.slice(caret)}`,
    selectionStart: selectionEnd,
    selectionEnd,
  };
}

/** Display-only hint for an exact command draft, never part of its value. */
export function composerArgumentHint(value: string, catalog: ComposerMentionCatalog): string | undefined {
  if (!value.startsWith("/") || !value.endsWith(" ")) return undefined;
  const slug = value.slice(1, -1);
  return catalog.items.find((item) => item.kind === "command" && item.slug === slug)?.argumentHint;
}

export function moveComposerMentionIndex(
  current: number,
  length: number,
  direction: "ArrowUp" | "ArrowDown",
): number {
  return (current + (direction === "ArrowDown" ? 1 : -1) + length) % length;
}

function startsAtWord(text: string, query: string): boolean {
  let index = text.indexOf(query);
  while (index > 0) {
    if (/[\s:_-]/u.test(text[index - 1] ?? "")) return true;
    index = text.indexOf(query, index + 1);
  }
  return index === 0;
}

/**
 * The menu entries for what follows `@` or `/`, best first: the exact slug,
 * then slugs and labels that start with the query, then those with a word
 * that starts with it, then any other match. Ties keep catalog order. The
 * menu used to show the first eight substring matches in catalog order, so
 * with 1,835 skills "/test" opened on "a-b-test-config-creator" and eleven
 * other names before any "test-..." skill.
 */
export function matchComposerMentions(
  items: readonly ComposerMentionItem[],
  query: string,
  limit = 8,
): ComposerMentionItem[] {
  const needle = query.toLowerCase();
  if (needle.length === 0) return items.slice(0, limit);
  const tiers: ComposerMentionItem[][] = [[], [], [], [], []];
  for (const item of items) {
    const slug = item.slug.toLowerCase();
    const label = item.label.toLowerCase();
    if (!slug.includes(needle) && !label.includes(needle)) continue;
    const tier =
      slug === needle ? 0
        : slug.startsWith(needle) ? 1
          : label.startsWith(needle) ? 2
            : startsAtWord(slug, needle) || startsAtWord(label, needle) ? 3
              : 4;
    tiers[tier]!.push(item);
  }
  return tiers.flat().slice(0, limit);
}


export interface ComposerMentionState {
  readonly start: number;
  readonly trigger: "@" | "/" | "$";
  readonly query: string;
}

/** Keep the legacy detector byte-compatible unless the switch is on. */
export function detectComposerMention(text: string, caret: number, parity = false, options: { readonly skills?: boolean } = {}): ComposerMentionState | null {
  const before = text.slice(0, caret);
  const match = (parity ? /([@$])([^\s@$]{0,256})$|(^|\n)(\/)([a-z0-9:._-]{0,128})$/iu
    : /([@/])([a-z0-9:_-]{0,48})$/iu).exec(before);
  if (match === null) return null;
  const trigger = (match[4] ?? match[1]) as ComposerMentionState["trigger"];
  const query = match[5] ?? match[2] ?? "";
  const start = caret - query.length - 1;
  const previous = start === 0 ? "" : before[start - 1];
  // "$" names a Core skill: never a price ("$1.00", real test 5 bug 2), and nothing in an outside agent's chat.
  if (trigger === "$" && (options.skills === false || /^[0-9.,]/u.test(query))) return null;
  if (trigger === "@" || trigger === "$") {
    if (previous !== "" && !/\s|\(/u.test(previous ?? "")) return null;
  } else if (previous !== "" && previous !== "\n") return null;
  return { start, trigger, query };
}

/** An outside agent's own commands as menu rows: the name, its description under it, its hint once typed. */
export function agentCommandItems(commands: readonly OutsideCommand[] | null | undefined): ComposerMentionItem[] {
  return (commands ?? []).map((command): ComposerMentionItem => ({ slug: command.name, label: command.name, kind: "command", source: "agent",
    ...(command.description !== undefined ? { detail: command.description } : {}),
    ...(command.hint !== undefined ? { argumentHint: command.hint } : {}) }));
}

export type ComposerAction = NonNullable<ComposerMentionItem["action"]>;

/** One handler per Desktop action, picked from "/" or typed whole: none falls through to another. */
export function runComposerAction(action: ComposerAction, handlers: Readonly<Record<ComposerAction, () => void>>): void {
  handlers[action]();
}

/**
 * Desktop actions use existing controls; plugin commands retain Core's names.
 * `compact`: a Core chat whose Core advertised session.compact, while no turn runs.
 */
export function composerDesktopCommands(options: { model: boolean; stop: boolean; compact?: boolean }): ComposerMentionItem[] {
  return [
    ...(options.model ? [{ slug: "model", label: "model", kind: "command" as const, detail: "Choose the model for this chat", action: "model" as const }] : []),
    ...(options.compact === true ? [{ slug: "compact", label: "compact", kind: "command" as const, detail: "Compact the conversation to make room", action: "compact" as const }] : []),
    { slug: "attach", label: "attach", kind: "command", detail: "Choose a file to attach", action: "attach" },
    ...(options.stop ? [{ slug: "stop", label: "stop", kind: "command" as const, detail: "Stop the current turn", action: "stop" as const }] : []),
  ];
}
