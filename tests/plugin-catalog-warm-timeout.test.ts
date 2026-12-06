/**
 * Tester C (rt4, item 4): on a fresh profile the warm-up's catalog read timed
 * out while Core was still starting, and the Plugins page opened on "Plugin
 * catalog requires a newer AgenC Core: agenc plugin timed out". The page
 * shows its loading line instead, and a timeout is not called a version
 * problem.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));

import { createPluginBridgeFields, pluginStatus } from "../src/main/daemon/plugins.js";
import type { PluginStatusInfo } from "../src/shared/types.js";

let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "agenc-plugin-warm-"));
  vi.stubEnv("AGENC_HOME", home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  await rm(home, { recursive: true, force: true });
});

async function timedOutStatus(): Promise<PluginStatusInfo> {
  const run = vi.fn(async (args: readonly string[]): Promise<string> => {
    const key = args.join(" ");
    if (key.startsWith("plugin marketplace catalog")) throw new Error("agenc plugin timed out");
    if (key.startsWith("plugin list")) return JSON.stringify({ plugins: [], errors: [] });
    if (key === "plugin marketplace list --json") return JSON.stringify({ marketplaces: [] });
    if (key === "mcp capabilities --json") return JSON.stringify({ schemaVersion: 1 });
    if (key.startsWith("mcp ")) return JSON.stringify({ servers: [] });
    if (key === "skills list --json") return JSON.stringify({ skills: [] });
    throw new Error(`unexpected command: ${key}`);
  });
  return pluginStatus(createPluginBridgeFields(run as never), { catalog: true });
}

describe("the plugin catalog while Core is still starting", () => {
  it("does not word a timeout as a Core version problem", async () => {
    const status = await timedOutStatus();
    expect(status.capabilities.catalog).toBe(false);
    expect(status.capabilities.reason ?? "").not.toContain("requires a newer AgenC Core");
    expect(status.capabilities.reason ?? "").toContain("Plugin catalog did not load in time");
  });

  it("does not keep a warm-up read without the catalog, and the page opens on its loading line", async () => {
    const status = await timedOutStatus();
    const pluginStatusIpc = vi.fn(async () => status);
    vi.stubGlobal("window", { agenc: { pluginStatus: pluginStatusIpc } });
    const surface = await import("../src/renderer/src/components/plugins/PluginsSurface.js");
    surface.forgetPluginCatalog();
    // The warm-up reports failure, so it tries again later.
    expect(await surface.warmPluginCatalog()).toBe(false);
    const html = renderToStaticMarkup(createElement(surface.PluginsSurface, {}));
    expect(html).not.toContain("timed out");
    expect(html).not.toContain("requires a newer AgenC Core");
    expect(html).toContain("getting agenc&#x27;s plugins");
    // A later warm-up that gets the catalog is kept.
    pluginStatusIpc.mockResolvedValueOnce({ ...status, capabilities: { ...status.capabilities, catalog: true } });
    expect(await surface.warmPluginCatalog()).toBe(true);
    expect(await surface.warmPluginCatalog()).toBe(true);
    expect(pluginStatusIpc).toHaveBeenCalledTimes(2);
  });
});
