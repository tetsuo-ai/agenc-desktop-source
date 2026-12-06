// The settings search's index must not drift from the rows Settings draws
// (product decision, 2026-11-22). Every row a section draws carries the key of its entry
// (settingAttrs) or says it is not a setting (SETTING_NOTE); every entry is
// drawn, or the row it sits under is. Each section is drawn with the real
// components, server side: effects do not run, so the fixture bridge is never
// called.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseFragment } from "parse5";
import { describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
};
// Any bridge method a component asks for during a render answers nothing.
const agenc = new Proxy({ platform: "darwin", timeline: true, whisper: {}, gitWorkflowGet: async () => null } as Record<string, unknown>, {
  get: (target, name: string) => (name in target ? target[name] : async () => undefined),
});
vi.stubGlobal("window", {
  agenc,
  location: { search: "" },
  localStorage: storage,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
vi.stubGlobal("localStorage", storage);

const { SettingsView, SECTIONS, SETTINGS_SEARCH_ROWS, CrossProviderGroup } = await import("../src/renderer/src/components/SettingsView.js");
const { loadSettings } = await import("../src/renderer/src/settings.js");

/** What draws a row in Settings: its line, a compact line, a connections line, a provider's card, a label. */
const ROW_CLASSES = new Set(["setting-row", "advanced-row", "connections-row", "prov-card", "setting-title"]);

/**
 * Rows that only exist once their data has loaded, which a render without
 * effects never reaches. Each one is checked by the part that draws it below,
 * or named here with the reason.
 */
const DRAWN_AFTER_LOADING: Readonly<Record<string, string>> = {
  "general.acpAgents": "listed once the outside agents answered",
};

const snapshot = {
  status: "connected", statusDetail: null, agencHome: "/fixture/agenc", homeDir: "/fixture", socketPath: "/fixture/daemon.sock",
  appVersion: "0.1.0-test", sessions: [], agents: [], providers: [], uptimeMs: 1, defaultProvider: "grok", defaultModel: "grok-4.6",
  activeTurns: [], pendingPermissions: [], pendingElicitations: [],
};

function drawSettings(props: { initialSection?: string; initialSetting?: string }): string {
  return renderToStaticMarkup(createElement(SettingsView, {
    ...props,
    snapshot: snapshot as never,
    settings: { ...loadSettings(), defaultCwd: "/fixture/project" },
    avatarChoice: { kind: "default", index: 0 } as never,
    onChangeSettings: () => {}, onChangeAvatar: () => {},
    onReconnect: async () => {}, onReloadDaemon: async () => {}, projectCwd: "/fixture/project",
    onOpenPlugins: () => {}, onBack: () => {},
    openaiAuthMode: null, openaiAuthModeKnown: true, credentialGeneration: 0, openaiCredentialGeneration: 0,
    onProviderCredentialChanged: () => {}, onOpenAiAuthRefresh: async () => {},
  } as never));
}

/** The sub-agent providers group, which Settings draws once Core's setting is read. */
function drawSubagentGroup(): string {
  return renderToStaticMarkup(createElement(CrossProviderGroup, {
    settings: { enabled: true, auto: true, allowed: ["openai"] },
    choices: ["openai", "anthropic", "grok", "gemini", "deepseek", "kimi"],
    saving: false, error: null, notice: null,
    providerName: (provider: string) => provider,
    unavailableReason: () => undefined,
    onChange: () => {},
  }));
}

interface Node {
  readonly nodeName: string;
  readonly value?: string;
  readonly attrs?: readonly { readonly name: string; readonly value: string }[];
  readonly childNodes?: readonly Node[];
}

function textOf(node: Node): string {
  if (node.nodeName === "#text") return node.value ?? "";
  return (node.childNodes ?? []).map(textOf).join(" ").replace(/\s+/g, " ").trim();
}

/** Rows drawn outside any entry, and entries drawn that the section does not have. */
function driftIn(markup: string, keys: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const walk = (node: Node, owner: string | null): void => {
    const attrs = new Map((node.attrs ?? []).map((attr) => [attr.name, attr.value]));
    let covered = owner;
    const key = attrs.get("data-setting");
    if (key !== undefined) {
      if (!keys.has(key)) problems.push(`draws "${key}", which this section's index does not have`);
      covered = key;
    } else if (attrs.has("data-setting-note")) {
      covered = "note";
    }
    const classes = (attrs.get("class") ?? "").split(/\s+/);
    if (covered === null && classes.some((name) => ROW_CLASSES.has(name))) {
      problems.push(`draws "${textOf(node).slice(0, 80)}" (${attrs.get("class")}) without an entry in the index`);
    }
    for (const child of node.childNodes ?? []) walk(child, covered);
  };
  for (const node of (parseFragment(markup) as unknown as Node).childNodes ?? []) walk(node, null);
  return problems;
}

function keysDrawn(markup: string): Set<string> {
  return new Set([...markup.matchAll(/data-setting="([^"]+)"/g)].map((match) => match[1]!));
}

const allRows = Object.values(SETTINGS_SEARCH_ROWS).flat();

describe("settings search index", () => {
  it("lists every section of the nav", () => {
    expect(Object.keys(SETTINGS_SEARCH_ROWS).sort()).toEqual(SECTIONS.map((section) => section.id).sort());
  });

  it("names each row once, in its own section, in plain words", () => {
    const keys = allRows.map((row) => row.key);
    expect(new Set(keys).size, "a key is used twice").toBe(keys.length);
    for (const [section, rows] of Object.entries(SETTINGS_SEARCH_ROWS)) {
      const own = new Set(rows.map((row) => row.key));
      for (const row of rows) {
        expect(row.section, row.key).toBe(section);
        expect(row.key.startsWith(`${section}.`), row.key).toBe(true);
        expect(row.name.trim().length, row.key).toBeGreaterThan(0);
        if (row.under !== undefined) expect(own.has(row.under), `${row.key} sits under ${row.under}`).toBe(true);
        for (const words of [row.name, row.desc ?? "", ...(row.also ?? [])]) {
          expect(words, `${row.key}: no long dashes`).not.toMatch(/[\u2013\u2014]/);
        }
      }
    }
    for (const key of Object.keys(DRAWN_AFTER_LOADING)) expect(keys, key).toContain(key);
  });

  it("finds an entry for every row each section draws", () => {
    const problems = SECTIONS.flatMap(({ id }) => {
      const keys = new Set(SETTINGS_SEARCH_ROWS[id].map((row) => row.key));
      return driftIn(drawSettings({ initialSection: id }), keys).map((problem) => `Settings > ${id} ${problem}`);
    });
    const providers = new Set(SETTINGS_SEARCH_ROWS.providers.map((row) => row.key));
    problems.push(...driftIn(drawSubagentGroup(), providers).map((problem) => `Settings > providers ${problem}`));
    expect(problems).toEqual([]);
  });

  it("fails for a row drawn without an entry", () => {
    const keys = new Set(["market.ownConnection"]);
    const markup = '<div class="settings-group"><div class="setting-row market-connection"><div class="setting-text">'
      + '<div class="setting-title">Your own Solana connection</div></div></div></div>';
    expect(driftIn(markup, keys)).toEqual([
      'draws "Your own Solana connection" (setting-row market-connection) without an entry in the index',
      'draws "Your own Solana connection" (setting-title) without an entry in the index',
    ]);
    expect(driftIn(markup.replace('class="setting-row market-connection"', 'class="setting-row market-connection" data-setting="market.ownConnection"'), keys)).toEqual([]);
  });

  it("draws every entry when the search opens Settings on it, or the row it sits under", () => {
    const late = keysDrawn(drawSubagentGroup());
    const missing = allRows.filter((row) => {
      if (DRAWN_AFTER_LOADING[row.key] !== undefined || late.has(row.key)) return false;
      const drawn = keysDrawn(drawSettings({ initialSetting: row.key }));
      return !drawn.has(row.key) && !(row.under !== undefined && drawn.has(row.under));
    }).map((row) => `${row.key} ("${row.name}") is not drawn in Settings > ${row.section}`);
    expect(missing).toEqual([]);
  });

  it("opens a tab or a short list that hides the row the search picked", () => {
    const hidden = ["connections.ssh", "providers.provider-mistral"];
    for (const key of hidden) {
      const section = key.slice(0, key.indexOf("."));
      expect(keysDrawn(drawSettings({ initialSection: section })).has(key), `${key} hidden at first`).toBe(false);
      expect(keysDrawn(drawSettings({ initialSetting: key })).has(key), `${key} shown when picked`).toBe(true);
    }
  });
});
