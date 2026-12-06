/**
 * AgenC's plugin catalog is read on the Plugins page and nowhere else (owner,
 * 2026-11-22). 0.1.13's first run read it while Core was getting ready, and
 * Core fetched it with every plugin's logo into a fresh home: 2.7 MB in
 * `plugins/known_marketplaces.json`, `plugins/marketplaces/agenc-plugins` and
 * `plugins/marketplaces/.logo-cache`, before the person asked for anything.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));

import { createPluginBridgeFields, pluginStatus } from "../src/main/daemon/plugins.js";
import { agencCatalogOnly } from "../src/main/pluginInventory.js";

type Call = readonly string[];

const CATALOG = ["plugin", "marketplace", "catalog", "--product", "desktop", "--json"];
const LOCAL_LIST = ["plugin", "list", "--json", "--no-refresh"];
const REFRESHING_LIST = ["plugin", "list", "--json"];
const OLD_CORE_REFUSAL = "agenc: plugin list does not accept argument '--no-refresh'\nUsage: agenc plugin <command> [options]";

const installed = { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder", source: "iot-builder@agenc-plugins", enabled: true }], errors: [] };
const catalog = {
  schemaVersion: 1,
  kind: "agenc.plugin.marketplace.catalog",
  product: "desktop",
  marketplaces: [
    { name: "agenc-plugins", sourceType: "url", source: "https://agenc.tech/plugins/marketplace.json",
      plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder", marketplace: "agenc-plugins", source: { type: "git", url: "https://github.com/tetsuo-ai/agenc-plugins" }, policy: { installation: "AVAILABLE" } },
        { id: "ledger-wallet@agenc-plugins", name: "ledger-wallet", marketplace: "agenc-plugins", source: { type: "git", url: "https://github.com/tetsuo-ai/agenc-plugins" }, policy: { installation: "AVAILABLE" } }] },
    { name: "someone-elses", sourceType: "github", source: "someone/claude-code-plugins",
      plugins: [{ id: "commit-helper@someone-elses", name: "commit-helper", marketplace: "someone-elses", source: { type: "git", url: "https://github.com/someone/claude-code-plugins" }, policy: { installation: "AVAILABLE" } }] },
  ],
  errors: [{ marketplace: "someone-elses", path: "/x/marketplace.json", message: "manifest unreadable" }],
};

function runner(options: {
  readonly oldCore?: boolean;
  readonly localFailure?: string;
  readonly installedErrors?: readonly string[];
} = {}) {
  const calls: Call[] = [];
  const list = { ...installed, errors: options.installedErrors ?? [] };
  const run = vi.fn(async (args: readonly string[]): Promise<string> => {
    calls.push([...args]);
    const key = args.join(" ");
    if (key === LOCAL_LIST.join(" ")) {
      if (options.oldCore === true) throw new Error(OLD_CORE_REFUSAL);
      if (options.localFailure !== undefined) throw new Error(options.localFailure);
      return JSON.stringify(list);
    }
    if (key === REFRESHING_LIST.join(" ")) return JSON.stringify(list);
    if (key === CATALOG.join(" ")) return JSON.stringify(catalog);
    if (key === "plugin marketplace list --json") return JSON.stringify({ marketplaces: [] });
    if (key === "mcp capabilities --json") return JSON.stringify({ schemaVersion: 1 });
    if (key.startsWith("mcp ")) return JSON.stringify({ servers: [] });
    if (key === "skills list --json") return JSON.stringify({ skills: [] });
    throw new Error(`unexpected command: ${key}`);
  });
  return { calls, bridge: createPluginBridgeFields(run as never) };
}

const has = (calls: readonly Call[], args: Call): boolean => calls.some((call) => call.join(" ") === args.join(" "));

let home = "";
beforeEach(async () => {
  // listPersonalSkills reads <AGENC_HOME>/skills: never the person's own home.
  home = await mkdtemp(join(tmpdir(), "agenc-plugin-catalog-"));
  vi.stubEnv("AGENC_HOME", home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("plugin status away from the Plugins page", () => {
  it("never reads the catalog and lists what is installed without a refresh", async () => {
    const { calls, bridge } = runner();
    const status = await pluginStatus(bridge);
    expect(has(calls, CATALOG)).toBe(false);
    expect(has(calls, REFRESHING_LIST)).toBe(false);
    expect(has(calls, LOCAL_LIST)).toBe(true);
    expect(calls.some((call) => call.includes("catalog") || call.includes("upgrade") || call.includes("add"))).toBe(false);
    expect(status.catalog).toEqual([]);
    expect(status.plugins.map((plugin) => plugin.id)).toEqual(["iot-builder@agenc-plugins"]);
    expect(status.errors).toEqual([]);
  });

  it("reads an older Core the old way once it refused the local listing", async () => {
    const { calls, bridge } = runner({ oldCore: true });
    const first = await pluginStatus(bridge);
    expect(first.errors).toEqual([]);
    expect(first.plugins).toHaveLength(1);
    expect(calls.filter((call) => call[0] === "plugin" && call[1] === "list")).toEqual([LOCAL_LIST, REFRESHING_LIST]);
    calls.length = 0;
    await pluginStatus(bridge);
    expect(calls.filter((call) => call[0] === "plugin" && call[1] === "list")).toEqual([REFRESHING_LIST]);
    expect(has(calls, CATALOG)).toBe(false);
  });

  it("reports any other failure of the local listing instead of falling back to a refresh", async () => {
    const { calls, bridge } = runner({ localFailure:
      "[agenc:config] invalid AGENC_MAX_TURNS\nthe plugin registry could not be read" });
    const status = await pluginStatus(bridge);
    expect(status.errors).toContain("Installed plugins unavailable: the plugin registry could not be read");
    expect(has(calls, REFRESHING_LIST)).toBe(false);
    expect(bridge.localListing).toBeUndefined();
  });
});

describe("plugin status on the Plugins page", () => {
  it("keeps Core config notices out of the cached inventory and the refreshed catalog", async () => {
    const notice = "AgenC accounts no longer provide models. Use your own provider credentials or a local server.";
    const installedErrors = [notice, "[agenc:config] invalid AGENC_MAX_TURNS; expected a positive integer"];
    const { bridge } = runner({ installedErrors });
    for (const catalog of [false, true]) {
      const status = await pluginStatus(bridge, { catalog });
      expect(status.plugins.map(plugin => plugin.id)).toEqual(["iot-builder@agenc-plugins"]);
      expect(status.errors).toEqual([]);
      expect(status.capabilities.reason).toBeUndefined();
    }

    const failure = "iot-builder: failed to inspect installed plugin snapshot";
    const mixed = runner({ installedErrors: [...installedErrors, failure] });
    expect((await pluginStatus(mixed.bridge, { catalog: true })).errors).toEqual([failure]);
  });

  it("reads the catalog, then the listing with its update check", async () => {
    const { calls, bridge } = runner();
    await pluginStatus(bridge, { catalog: true });
    expect(calls[0]).toEqual(["mcp", "capabilities", "--json"]);
    expect(calls.findIndex((call) => call.join(" ") === CATALOG.join(" ")))
      .toBeLessThan(calls.findIndex((call) => call.join(" ") === REFRESHING_LIST.join(" ")));
    expect(has(calls, LOCAL_LIST)).toBe(false);
  });

  it("offers AgenC's own catalog only, and none of another marketplace's rows or errors", async () => {
    const { bridge } = runner();
    const status = await pluginStatus(bridge, { catalog: true });
    expect(status.catalog.map((entry) => entry.id).sort()).toEqual(["iot-builder@agenc-plugins", "ledger-wallet@agenc-plugins"]);
    expect(status.catalog.every((entry) => entry.marketplace === "agenc-plugins")).toBe(true);
    expect(JSON.stringify(status)).not.toContain("commit-helper");
    expect(status.errors.join("\n")).not.toContain("someone-elses");
  });
});

describe("agencCatalogOnly", () => {
  it("keeps AgenC's marketplace in either document shape", () => {
    const nested = agencCatalogOnly(catalog) as typeof catalog;
    expect(nested.marketplaces.map((marketplace) => marketplace.name)).toEqual(["agenc-plugins"]);
    expect(nested.errors).toEqual([]);
    const flat = agencCatalogOnly({ plugins: [
      { id: "a@agenc-plugins", name: "a" },
      { id: "b@other", name: "b" },
      { name: "c", marketplace: "agenc-plugins" },
      { name: "d", marketplace: "other" },
      { id: "e", name: "e" },
    ] }) as { plugins: { name: string }[] };
    expect(flat.plugins.map((plugin) => plugin.name)).toEqual(["a", "c"]);
    const enveloped = agencCatalogOnly({ ok: true, schemaVersion: 1, result: catalog }) as { result: typeof catalog };
    expect(enveloped.result.marketplaces.map((marketplace) => marketplace.name)).toEqual(["agenc-plugins"]);
    expect(agencCatalogOnly(undefined)).toBeUndefined();
  });
});

describe("where the catalog may be read from", () => {
  const repo = resolve(import.meta.dirname, "..");

  async function sources(dir: string): Promise<string[]> {
    const entries = await readdir(join(repo, dir), { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name))
      .map((entry) => relative(repo, join(entry.parentPath, entry.name)));
  }

  it("asks for it from the Plugins page and nowhere else in the app", async () => {
    const askers: string[] = [];
    for (const file of await sources("src/renderer")) {
      const text = await readFile(join(repo, file), "utf8");
      if (/pluginStatus\(\s*\{[^}]*catalog/u.test(text)) askers.push(file);
    }
    expect(askers).toEqual(["src/renderer/src/components/plugins/PluginsSurface.tsx"]);
  });

  it("is never asked for while Core gets ready, in setup or at any start", async () => {
    const daemon = await readFile(join(repo, "src/main/daemon.ts"), "utf8");
    const hydrate = daemon.slice(daemon.indexOf("async #hydrateRuntimeOnce("), daemon.indexOf("async refresh(): Promise<boolean>"));
    expect(hydrate).toContain("await this.pluginStatus()");
    expect(hydrate).not.toMatch(/pluginStatus\(\s*\{/u);
    const main = await readFile(join(repo, "src/main/daemon/plugins.ts"), "utf8");
    expect(main).toMatch(/options\.catalog === true\s*\?\s*await json\("Plugin catalog/u);
  });
});
