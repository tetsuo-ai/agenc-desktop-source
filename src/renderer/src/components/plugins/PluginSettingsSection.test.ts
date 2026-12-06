import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PluginSettingsSection, savePluginSettings, resetPluginSettings } from "./PluginSettingsSection.js";
import { PluginDetailView } from "./PluginDetailView.js";
import { PluginsPane } from "./PluginsPane.js";
import type { PluginUiActions } from "./pluginUiTypes.js";
import type { PluginSettingsResult } from "../../../../shared/types.js";

const settings: PluginSettingsResult = {
  pluginId: "stonks",
  schema: {
    edgarContact: { type: "string", title: "EDGAR contact", description: "Requester contact", required: true },
    count: { type: "number", title: "Count", description: "Count" },
    active: { type: "boolean", title: "Active", description: "Enabled" },
    token: { type: "string", title: "Token", description: "Secret", sensitive: true },
  },
  values: { count: 2, active: false },
  sensitiveSet: { token: true },
  needsSetup: ["edgarContact"],
};

describe("plugin settings form", () => {
  it("renders schema fields and never renders a saved secret", () => {
    const markup = renderToStaticMarkup(createElement(PluginSettingsSection, { settings, onSave: async () => settings, onReset: async () => settings }));
    expect(markup).toContain("EDGAR contact");
    expect(markup).toContain("Requester contact");
    expect(markup).toContain('type="number"');
    expect(markup).toContain('type="checkbox"');
    expect(markup).toContain('type="password"');
    expect(markup).toContain("Save");
    expect(markup).toContain("Reset");
    expect(markup).not.toContain("private-phrase");
    expect(markup).toContain("Set");
    expect(markup).toContain("Needs setup");
    expect(markup).toContain("Reset all settings");
    expect(markup).not.toContain('aria-label="Show Token"');
  });

  it("sends string arrays and bounded numbers in the Core wire shape", async () => {
    const save = vi.fn(async () => settings);
    await savePluginSettings({ ...settings, schema: {
      tags: { type: "string", title: "Tags", description: "Tags", multiple: true, pattern: "^[a-z]+$" },
      count: { type: "number", title: "Count", description: "Count", min: 1, max: 4 },
    }, values: {} }, { tags: "alpha\nbeta", count: "3" }, save);
    expect(save).toHaveBeenCalledWith({ tags: ["alpha", "beta"], count: 3 });
    await expect(savePluginSettings({ ...settings, schema: {
      count: { type: "number", title: "Count", description: "Count", min: 1, max: 4 },
    }, values: {} }, { count: "5" }, save)).rejects.toThrow("at most 4");
  });

  it("leaves a saved sensitive boolean undisclosed until the user chooses a replacement", () => {
    const secretBoolean = { ...settings, schema: {
      flag: { type: "boolean" as const, title: "Flag", description: "Private flag", sensitive: true },
    }, values: {}, sensitiveSet: { flag: true }, needsSetup: [] };
    const markup = renderToStaticMarkup(createElement(PluginSettingsSection, { settings: secretBoolean, onSave: async () => secretBoolean, onReset: async () => secretBoolean }));
    expect(markup).toContain('type="radio"');
    expect(markup).not.toContain('type="checkbox"');
    expect(markup).not.toContain('checked=""');
    expect(markup).toContain("Set");
  });

  it("masks each replacement for a sensitive string array", async () => {
    const multiple = { ...settings, schema: {
      tokens: { type: "string" as const, title: "Tokens", description: "Secret tokens", multiple: true, sensitive: true },
    }, values: {}, sensitiveSet: { tokens: false }, needsSetup: [] };
    const markup = renderToStaticMarkup(createElement(PluginSettingsSection, { settings: multiple, onSave: async () => multiple, onReset: async () => multiple }));
    expect(markup).toContain('type="password"');
    expect(markup).not.toContain('type="text"');
    expect(markup).toContain("Not set");
    const save = vi.fn(async () => multiple);
    await savePluginSettings(multiple, { tokens: ["first", "second"] }, save);
    expect(save).toHaveBeenCalledWith({ tokens: ["first", "second"] });
  });

  it("passes Core's error text through without replacing it", async () => {
    const failure = new Error("Native secure storage is unavailable");
    await expect(savePluginSettings({ ...settings, values: { ...settings.values, edgarContact: "owner@example.test" } }, { token: "replacement" }, async () => { throw failure; })).rejects.toBe(failure);
  });

  it("does not overwrite a saved secret when its replacement field is blank", async () => {
    const save = vi.fn(async () => settings);
    await savePluginSettings({ ...settings, values: { ...settings.values, edgarContact: "owner@example.test" } }, { token: "" }, save);
    expect(save).toHaveBeenCalledWith({});
  });

  it("passes only changed values to save and delegates reset", async () => {
    const save = vi.fn(async () => settings);
    const reset = vi.fn(async () => settings);
    await savePluginSettings(settings, { edgarContact: "owner@example.test", token: "private-phrase" }, save);
    expect(save).toHaveBeenCalledWith({ edgarContact: "owner@example.test", token: "private-phrase" });
    await resetPluginSettings(reset);
    expect(reset).toHaveBeenCalledOnce();
  });
  it("links the needs setup badge to the detail settings section", () => {
    const markup = renderToStaticMarkup(createElement(PluginDetailView, {
      plugin: { id: "stonks", name: "Stonks", description: "SEC research", source: "Local", scope: "public", category: "Productivity", icon: "agenc", installed: true, enabled: true, needsSetup: ["edgarContact"] },
      busy: false, onBack: () => {}, onInstall: () => {}, onTry: () => {}, onUninstall: () => {},
      settingsSupported: true,
      onSettingsGet: async () => settings, onSettingsSet: async () => settings, onSettingsReset: async () => settings,
    }));
    expect(markup).toContain('class="plugin-needs-setup plugin-needs-setup-link"');
    expect(markup).not.toContain('href="#plugin-settings"');
    expect(markup).toContain('id="plugin-settings"');
  });
  it("hides settings and its deep link when the daemon lacks the capability", () => {
    const markup = renderToStaticMarkup(createElement(PluginDetailView, {
      plugin: { id: "stonks", name: "Stonks", description: "SEC research", source: "Local", scope: "public", category: "Productivity", icon: "agenc", installed: true, enabled: true, needsSetup: ["edgarContact"] },
      busy: false, onBack: () => {}, onInstall: () => {}, onTry: () => {}, onUninstall: () => {},
      settingsSupported: false,
      onSettingsGet: async () => settings, onSettingsSet: async () => settings, onSettingsReset: async () => settings,
    }));
    expect(markup).not.toContain('id="plugin-settings"');
    expect(markup).not.toContain('href="#plugin-settings"');
  });
  it("shows a needs setup badge on the plugin card", () => {
    const markup = renderToStaticMarkup(createElement(PluginsPane, {
      initialSnapshot: { plugins: [{ id: "stonks", name: "Stonks", description: "SEC research", source: "Local", scope: "public", category: "Productivity", icon: "agenc", installed: true, enabled: true, needsSetup: ["edgarContact"] }], skills: [], apps: [], mcps: [], marketplaces: [] },
      actions: {} as PluginUiActions,
    }));
    expect(markup).toContain("plugin-needs-setup");
    expect(markup).toContain("Needs setup");
  });
});
