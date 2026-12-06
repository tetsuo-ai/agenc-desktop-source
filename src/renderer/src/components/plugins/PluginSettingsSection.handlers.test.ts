import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginSettingsResult } from "../../../../shared/types.js";
import type { PluginUiActions, PluginUiSnapshot } from "./pluginUiTypes.js";

class HookHarness {
  private values: unknown[] = [];
  private index = 0;
  render<T>(component: () => T): T { this.index = 0; active = this; try { return component(); } finally { active = null; } }
  state<T>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] {
    const index = this.index++;
    if (!(index in this.values)) this.values[index] = typeof initial === "function" ? (initial as () => T)() : initial;
    return [this.values[index] as T, (next) => { this.values[index] = typeof next === "function" ? (next as (previous: T) => T)(this.values[index] as T) : next; }];
  }
  ref<T>(initial: T): { current: T } {
    const index = this.index++;
    if (!(index in this.values)) this.values[index] = { current: initial };
    return this.values[index] as { current: T };
  }
}
let active: HookHarness | null = null;
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual,
    useState: <T,>(initial: T | (() => T)) => active!.state(initial),
    useRef: <T,>(initial: T) => active!.ref(initial),
    useEffect: () => {},
    useMemo: <T,>(calculate: () => T) => calculate(),
  };
});

import { PluginSettingsSection } from "./PluginSettingsSection.js";
import { PluginDetailView } from "./PluginDetailView.js";
import { PluginsPane } from "./PluginsPane.js";

const base: PluginSettingsResult = {
  pluginId: "stonks",
  schema: {
    contact: { type: "string", title: "Contact", description: "Email", required: true },
    token: { type: "string", title: "Token", description: "Credential", sensitive: true },
    count: { type: "number", title: "Count", description: "Count" },
  },
  values: { count: 2 }, sensitiveSet: { token: false }, needsSetup: ["contact"],
};
const plugin = { id: "stonks", name: "Stonks", description: "SEC research", source: "Local", scope: "public" as const, category: "Productivity" as const, icon: "agenc" as const, installed: true, enabled: true, needsSetup: ["contact"] };
const snapshot: PluginUiSnapshot = { plugins: [plugin], skills: [], apps: [], mcps: [], marketplaces: [], settingsSupported: true };
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function elements(node: ReactNode): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (node === null || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ReactElement<{ children?: ReactNode }>;
  return [element, ...elements(element.props.children)];
}
function find(node: ReactNode, match: (element: ReactElement) => boolean): ReactElement {
  const result = elements(node).find(match);
  if (!result) throw new Error("Element missing");
  return result;
}
function byId(node: ReactNode, id: string): ReactElement { return find(node, element => (element.props as { id?: string }).id === id); }
function byText(node: ReactNode, text: string): ReactElement { return find(node, element => typeof element.props === "object" && (element.props as { children?: ReactNode }).children === text); }
function byAriaLabel(node: ReactNode, label: string): ReactElement { return find(node, element => (element.props as { "aria-label"?: string })["aria-label"] === label); }
function secretIndicator(node: ReactNode): string {
  const span = find(node, element => (element.props as { className?: string }).className === "plugin-settings-set");
  return (span.props as { children: string[] }).children.join("");
}
function form(harness: HookHarness, settings: PluginSettingsResult, onSave: (values: Record<string, string | number | boolean | readonly string[]>) => Promise<PluginSettingsResult>, onReset = async () => settings) {
  return harness.render(() => PluginSettingsSection({ settings, onSave, onReset }));
}
function edit(node: ReactNode, id: string, value: string) {
  (byId(node, id).props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value } });
}
function submit(node: ReactNode) {
  return (find(node, element => element.type === "form").props as { onSubmit: (event: { preventDefault: () => void }) => void }).onSubmit({ preventDefault: () => {} });
}
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

beforeEach(() => { vi.stubGlobal("window", { confirm: vi.fn(() => true), requestAnimationFrame: () => 0 }); });

describe("plugin settings component handlers", () => {
  it("shows an unset required boolean and sends false on the first explicit choice", async () => {
    const settings: PluginSettingsResult = { ...base, schema: { enabled: { type: "boolean", title: "Enabled", description: "Required choice", required: true } }, values: {}, sensitiveSet: {}, needsSetup: ["enabled"] };
    const onSave = vi.fn(async () => settings);
    const harness = new HookHarness();
    let tree = form(harness, settings, onSave);
    const choices = elements(tree).filter(element => element.type === "input" && (element.props as { name?: string }).name === "plugin-setting-enabled");
    expect(choices).toHaveLength(2);
    expect(choices.map(element => (element.props as { checked?: boolean }).checked)).toEqual([false, false]);
    expect(byText(tree, "Not chosen")).toBeDefined();
    (choices[1].props as { onChange: () => void }).onChange();
    tree = form(harness, settings, onSave);
    expect((byAriaLabel(tree, "False").props as { checked: boolean }).checked).toBe(true);
    submit(tree);
    await tick();
    expect(onSave).toHaveBeenCalledWith({ enabled: false });
  });

  it("removes secret and plain array rows while preserving retained text exactly", async () => {
    for (const sensitive of [true, false]) {
      const settings: PluginSettingsResult = { ...base, schema: { tokens: { type: "string", title: "Tokens", description: "Values", multiple: true, sensitive } }, values: sensitive ? {} : { tokens: ["  first  ", "  discarded  "] }, sensitiveSet: { tokens: false }, needsSetup: [] };
      const onSave = vi.fn(async () => settings);
      const harness = new HookHarness();
      let tree = form(harness, settings, onSave);
      if (sensitive) {
        edit(tree, "plugin-setting-tokens", "  first  ");
        tree = form(harness, settings, onSave);
        (byText(tree, "Add value").props as { onClick: () => void }).onClick();
        tree = form(harness, settings, onSave);
        (byAriaLabel(tree, "Tokens value 2").props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: "  discarded  " } });
        tree = form(harness, settings, onSave);
      }
      (byAriaLabel(tree, "Remove Tokens value 2").props as { onClick: () => void }).onClick();
      tree = form(harness, settings, onSave);
      expect(elements(tree).filter(element => element.type === "input" && (element.props as { "aria-label"?: string })["aria-label"]?.startsWith("Tokens value "))).toHaveLength(1);
      submit(tree);
      await tick();
      expect(onSave).toHaveBeenCalledWith({ tokens: ["  first  "] });
    }
  });

  it.each([
    ["a saved scalar", { tags: "alpha" }, undefined],
    ["a scalar default", {}, "alpha"],
  ])("keeps %s as the first row of a multiple-value field", async (_case, values, fallback) => {
    const settings: PluginSettingsResult = { ...base, schema: { tags: { type: "string", title: "Tags", description: "Tags", multiple: true, ...(fallback !== undefined ? { default: fallback } : {}) } }, values, sensitiveSet: {}, needsSetup: [] };
    const onSave = vi.fn(async () => settings);
    const harness = new HookHarness();
    let tree = form(harness, settings, onSave);
    expect((byAriaLabel(tree, "Tags value 1").props as { value: string }).value).toBe("alpha");
    (byText(tree, "Add value").props as { onClick: () => void }).onClick();
    tree = form(harness, settings, onSave);
    (byAriaLabel(tree, "Tags value 2").props as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value: "beta" } });
    tree = form(harness, settings, onSave);
    submit(tree);
    await tick();
    expect(onSave).toHaveBeenCalledWith({ tags: ["alpha", "beta"] });
  });

  it("handles inherited setting names as own draft and saved values", async () => {
    for (const key of ["toString", "constructor", "__proto__"]) {
      const settings: PluginSettingsResult = { ...base,
        schema: Object.fromEntries([[key, { type: "string", title: key, description: "Special name" }], ["count", { type: "number", title: "Count", description: "Count" }]]),
        values: Object.fromEntries([[key, "saved"]]), sensitiveSet: {}, needsSetup: [] };
      const onSave = vi.fn(async () => settings);
      const harness = new HookHarness();
      let tree = form(harness, settings, onSave);
      expect((byId(tree, `plugin-setting-${key}`).props as { value: string }).value).toBe("saved");
      edit(tree, "plugin-setting-count", "3");
      tree = form(harness, settings, onSave);
      submit(tree);
      await tick();
      expect(onSave).toHaveBeenCalledWith({ count: 3 });

      const secondSave = vi.fn(async (_values: Record<string, string | number | boolean | readonly string[]>) => settings);
      const secondHarness = new HookHarness();
      tree = form(secondHarness, settings, secondSave);
      edit(tree, `plugin-setting-${key}`, "replacement");
      tree = form(secondHarness, settings, secondSave);
      submit(tree);
      await tick();
      const sent = secondSave.mock.calls[0]?.[0];
      expect(Object.prototype.hasOwnProperty.call(sent, key)).toBe(true);
      expect(sent?.[key]).toBe("replacement");

      const secretSettings: PluginSettingsResult = { ...settings,
        schema: Object.fromEntries([[key, { type: "string", title: key, description: "Secret", sensitive: true }]]),
        values: {}, sensitiveSet: {} };
      tree = form(new HookHarness(), secretSettings, async () => secretSettings);
      expect(secretIndicator(tree)).toMatch(/^Not set\./u);
    }
  });

  it("clears a submitted secret after a successful write even when inventory refresh fails", async () => {
    const refresh = deferred<PluginUiSnapshot>();
    const configured = { ...base, values: { ...base.values, contact: "owner@example.test" } };
    const actions = { refresh: vi.fn(() => refresh.promise), settingsGet: vi.fn(async () => configured), settingsSet: vi.fn(async () => ({ ...configured, sensitiveSet: { token: true } })), settingsReset: vi.fn(async () => configured) } as unknown as PluginUiActions;
    const pane = new HookHarness();
    let tree = pane.render(() => PluginsPane({ initialSnapshot: snapshot, actions }));
    const row = find(tree, element => (element.props as { name?: string }).name === "Stonks" && typeof (element.props as { onOpen?: unknown }).onOpen === "function");
    (row.props as { onOpen: () => void }).onOpen();
    tree = pane.render(() => PluginsPane({ initialSnapshot: snapshot, actions }));
    const detail = find(tree, element => element.type === PluginDetailView);
    const onSave = (detail.props as { onSettingsSet: (values: Record<string, string | number | boolean | readonly string[]>) => Promise<PluginSettingsResult> }).onSettingsSet;
    const formHarness = new HookHarness();
    let section = form(formHarness, configured, onSave);
    edit(section, "plugin-setting-token", "private");
    section = form(formHarness, configured, onSave);
    submit(section);
    await tick();
    section = form(formHarness, configured, onSave);
    expect((byId(section, "plugin-setting-token").props as { value: string }).value).toBe("");
    expect(elements(section).some(element => (element.props as { role?: string }).role === "status")).toBe(true);
    refresh.reject(new Error("inventory unavailable"));
    await tick();
    section = form(formHarness, configured, onSave);
    expect((byId(section, "plugin-setting-token").props as { value: string }).value).toBe("");
    submit(section);
    await tick();
    expect(actions.settingsSet).toHaveBeenNthCalledWith(2, "stonks", {});
  });

  it("confirms reset with saved secret names and sends nothing on cancel", async () => {
    const onReset = vi.fn(async () => base);
    const settings = { ...base, sensitiveSet: { token: true } };
    const harness = new HookHarness();
    const tree = form(harness, settings, async () => settings, onReset);
    vi.mocked(window.confirm).mockReturnValue(false);
    (byText(tree, "Reset all settings").props as { onClick: () => void }).onClick();
    await tick();
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Token"));
    expect(onReset).not.toHaveBeenCalled();
  });

  it("keeps the real replacement placeholder and Set/Not set indicators after save and reset", async () => {
    const configured = { ...base, values: { ...base.values, contact: "owner@example.test" } };
    const saved = { ...configured, sensitiveSet: { token: true } };
    const harness = new HookHarness();
    let tree = form(harness, configured, async () => saved, async () => configured);
    expect(secretIndicator(tree)).toMatch(/^Not set\./u);
    edit(tree, "plugin-setting-token", "private");
    tree = form(harness, configured, async () => saved, async () => configured);
    submit(tree);
    await tick();
    tree = form(harness, configured, async () => saved, async () => configured);
    expect(byId(tree, "plugin-setting-token").props).toMatchObject({ value: "", placeholder: "Enter replacement" });
    expect(secretIndicator(tree)).toMatch(/^Set\./u);
    (byText(tree, "Reset all settings").props as { onClick: () => void }).onClick();
    await tick();
    tree = form(harness, configured, async () => saved, async () => configured);
    expect(byId(tree, "plugin-setting-token").props).toMatchObject({ value: "", placeholder: "Enter replacement" });
    expect(secretIndicator(tree)).toMatch(/^Not set\./u);
  });

  it("locks every editing control during save and unlocks them on failure with draft intact", async () => {
    const pending = deferred<PluginSettingsResult>();
    const harness = new HookHarness();
    const onSave = vi.fn(() => pending.promise);
    let tree = form(harness, { ...base, values: { ...base.values, contact: "old" } }, onSave);
    edit(tree, "plugin-setting-contact", "new");
    tree = form(harness, base, onSave);
    submit(tree);
    await tick();
    tree = form(harness, base, onSave);
    const controls = elements(tree).filter(element => ["input", "textarea", "button"].includes(String(element.type)));
    expect(controls.length).toBeGreaterThan(2);
    expect(controls.every(element => (element.props as { disabled?: boolean }).disabled === true)).toBe(true);
    submit(tree);
    (byText(tree, "Reset all settings").props as { onClick: () => void }).onClick();
    expect(onSave).toHaveBeenCalledOnce();
    pending.reject(new Error("write failed"));
    await tick();
    tree = form(harness, base, onSave);
    expect((byId(tree, "plugin-setting-contact").props as { value: string; disabled?: boolean }).value).toBe("new");
    expect((byId(tree, "plugin-setting-contact").props as { disabled?: boolean }).disabled).toBe(false);
    expect(elements(tree).some(element => (element.props as { role?: string; children?: string }).role === "alert" && (element.props as { children?: string }).children === "write failed")).toBe(true);
  });

  it("rejects concurrent mutations and restores reset controls after a reset failure", async () => {
    const pending = deferred<PluginSettingsResult>();
    const onSave = vi.fn(async () => base);
    const onReset = vi.fn(() => pending.promise);
    const harness = new HookHarness();
    let tree = form(harness, base, onSave, onReset);
    (byText(tree, "Reset all settings").props as { onClick: () => void }).onClick();
    tree = form(harness, base, onSave, onReset);
    expect((byId(tree, "plugin-setting-contact").props as { disabled?: boolean }).disabled).toBe(true);
    submit(tree);
    (byText(tree, "Reset all settings").props as { onClick: () => void }).onClick();
    await tick();
    expect(onReset).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    pending.reject(new Error("reset failed"));
    await tick();
    tree = form(harness, base, onSave, onReset);
    expect((byId(tree, "plugin-setting-contact").props as { disabled?: boolean }).disabled).toBe(false);
    expect(elements(tree).some(element => (element.props as { role?: string; children?: string }).role === "alert" && (element.props as { children?: string }).children === "reset failed")).toBe(true);
  });

  it("sends sensitive array entries exactly as entered, including spaces and blank rows", async () => {
    const settings: PluginSettingsResult = { ...base, schema: { tokens: { type: "string", title: "Tokens", description: "Secrets", sensitive: true, multiple: true } }, values: {}, sensitiveSet: { tokens: false }, needsSetup: [] };
    const onSave = vi.fn(async () => settings);
    const harness = new HookHarness();
    let tree = form(harness, settings, onSave);
    edit(tree, "plugin-setting-tokens", "  password  ");
    tree = form(harness, settings, onSave);
    (byText(tree, "Add value").props as { onClick: () => void }).onClick();
    tree = form(harness, settings, onSave);
    submit(tree);
    await tick();
    expect(onSave).toHaveBeenCalledWith({ tokens: ["  password  ", ""] });
  });

  it("sends changed fields past stale required values and displays Core errors", async () => {
    const onSave = vi.fn(async () => { throw new Error("Core requires a current contact"); });
    const harness = new HookHarness();
    let tree = form(harness, base, onSave);
    edit(tree, "plugin-setting-count", "3");
    tree = form(harness, base, onSave);
    submit(tree);
    await tick();
    expect(onSave).toHaveBeenCalledWith({ count: 3 });
    tree = form(harness, base, onSave);
    expect(elements(tree).some(element => (element.props as { role?: string; children?: string }).role === "alert" && (element.props as { children?: string }).children === "Core requires a current contact")).toBe(true);
  });

  it("opens detail from the manager row and its Needs setup badge", () => {
    for (const badge of [false, true]) {
      const pane = new HookHarness();
      let tree = pane.render(() => PluginsPane({ initialSnapshot: snapshot, initialManagerTab: "plugins", actions: {} as PluginUiActions }));
      const row = find(tree, element => (element.props as { name?: string }).name === "Stonks" && typeof (element.props as { onOpen?: unknown }).onOpen === "function");
      if (badge) {
        const rowTree = (row.type as (props: unknown) => ReactNode)(row.props);
        (byText(rowTree, "Needs setup").props as { onClick: (event: { stopPropagation: () => void }) => void }).onClick({ stopPropagation: () => {} });
      } else (row.props as { onOpen: () => void }).onOpen();
      tree = pane.render(() => PluginsPane({ initialSnapshot: snapshot, initialManagerTab: "plugins", actions: {} as PluginUiActions }));
      const detail = find(tree, element => element.type === PluginDetailView);
      (detail.props as { onBack: () => void }).onBack();
      tree = pane.render(() => PluginsPane({ initialSnapshot: snapshot, initialManagerTab: "plugins", actions: {} as PluginUiActions }));
      expect(elements(tree).some(element => (element.props as { className?: string }).className === "plugin-manager-header")).toBe(true);
    }
  });
});
