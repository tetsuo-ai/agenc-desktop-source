import { describe, expect, it } from "vitest";

import { buildPluginStatus, pluginSettingsCapability, skillProblemsFromInventory, skillsFromInventory } from "./pluginInventory.js";
import { slugName } from "../shared/slugName.js";

function iotCatalog(marketplace = "agenc-plugins") {
  return {
    plugins: [{
      id: `iot-builder@${marketplace}`,
      name: "iot-builder",
      marketplace,
      interface: { displayName: "IoT Builder" },
    }],
  };
}

describe("buildPluginStatus", () => {
  it("preserves Core's update check and Git source path fields", () => {
    const status = buildPluginStatus({ installed: { plugins: [{
      id: "iot-builder", name: "iot-builder", sourceKind: "git",
      sourceLocation: "https://example.test/plugins.git", sourcePath: "packages/iot",
      updateVerificationState: "unavailable", updateAvailable: false,
    }] } });
    expect(status.plugins[0]).toMatchObject({
      sourcePath: "packages/iot", updateVerificationState: "unavailable", updateAvailable: false,
    });
  });

  it("does not replace Core's unavailable update check with a catalog comparison", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder", name: "iot-builder", version: "0.2.5",
        payloadDigest: "sha256:old", verificationState: "verified",
        updateVerificationState: "unavailable", updateAvailable: false }] },
      catalog: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder",
        marketplace: "agenc-plugins", version: "0.2.6", payloadDigest: "sha256:new" }] },
    });
    expect(status.plugins[0]).toMatchObject({ updateVerificationState: "unavailable", updateAvailable: false });
    expect(status.catalog[0]).toMatchObject({ updateAvailable: false });
  });

  it("keeps unknown checks and inventory errors from claiming verification", () => {
    const status = buildPluginStatus({ installed: {
      plugins: [{ id: "iot-builder", name: "iot-builder",
        verificationState: "pending", updateVerificationState: "failed",
        updateAvailable: true }],
      errors: ["iot-builder: failed to inspect installed plugin snapshot"],
    } });
    expect(status.plugins[0]).not.toHaveProperty("verificationState");
    expect(status.plugins[0]).toMatchObject({ updateVerificationState: "unavailable" });
    expect(status.errors).toContain("iot-builder: failed to inspect installed plugin snapshot");
  });

  it("does not infer a newer Core update check for an older inventory", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder", name: "iot-builder", version: "1.0.0" }] },
      catalog: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder",
        marketplace: "agenc-plugins", version: "2.0.0" }] },
    });
    expect(status.plugins[0]).not.toHaveProperty("updateAvailable");
    expect(status.plugins[0]).not.toHaveProperty("updateVerificationState");
  });

  it("keeps command hints tied to the installed inventory", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder", name: "iot-builder", enabled: true }] },
      catalog: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder",
        marketplace: "agenc-plugins", commands: [{ name: "iot:run", argumentHint: "<catalog hint>" }] }] },
    });
    expect(status.plugins[0]?.commands).toBeUndefined();
  });

  it("preserves the current inventory marker and exact registered command names", () => {
    const current = buildPluginStatus({ installed: { plugins: [{
      id: "sample", name: "sample", enabled: true, verificationState: "unsigned-local",
      commands: [{ name: "sample:deploy" },
        { name: "sample:admin:deploy", argumentHint: "<target>" }],
    }] } });
    expect(current.plugins[0]).toMatchObject({ verificationState: "unsigned-local", commands: [
      { name: "sample:deploy" }, { name: "sample:admin:deploy", argumentHint: "<target>" },
    ] });

    const legacy = buildPluginStatus({ installed: { plugins: [{
      id: "sample", name: "sample", enabled: true,
      commands: [{ name: "commands" }, { name: "deploy" }],
    }] } });
    expect(legacy.plugins[0]).not.toHaveProperty("verificationState");
    expect(legacy.plugins[0]?.commands?.map((command) => command.name)).toEqual(["commands", "deploy"]);
  });

  it("keeps installed commit and last refresh absent when only the catalog has them", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder", name: "iot-builder" }] },
      catalog: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder",
        marketplace: "agenc-plugins", sourceCommit: "catalog-commit",
        lastRefreshTime: "2026-09-23T00:00:00Z" }] },
    });
    expect(status.plugins[0]).not.toHaveProperty("sourceCommit");
    expect(status.plugins[0]).not.toHaveProperty("lastRefreshTime");
  });

  it("retains Core's verified signed-payload update at the same version", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder", name: "iot-builder", version: "0.2.5",
        verificationState: "verified", publisherKeyId: "tetsuo-ai", payloadDigest: "sha256:aaaa",
        updateVerificationState: "verified", updateAvailable: true,
        sourceKind: "marketplace", sourceCommit: "abc123", lastRefreshTime: "2026-09-23T00:00:00Z" }] },
      catalog: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder", marketplace: "agenc-plugins",
        version: "0.2.5", payloadDigest: "sha256:bbbb" }] },
    });
    expect(status.plugins[0]).toMatchObject({ verificationState: "verified", publisherKeyId: "tetsuo-ai",
      payloadDigest: "sha256:aaaa", sourceKind: "marketplace", sourceCommit: "abc123",
      updateAvailable: true });
  });
  it("advertises settings only when all three daemon methods were negotiated", () => {
    expect(pluginSettingsCapability({ "daemon.methods": {
      "plugin.settings.get": true,
      "plugin.settings.set": true,
      "plugin.settings.reset": true,
    } })).toBe(true);
    expect(pluginSettingsCapability({ "daemon.methods": { "plugin.settings.get": true } })).toBe(false);
    expect(pluginSettingsCapability(undefined)).toBe(false);
    expect(buildPluginStatus({ settingsSupported: true }).capabilities.settings).toBe(true);
    expect(buildPluginStatus({}).capabilities.settings).toBe(false);
  });
  it("carries Core's missing setting keys into installed and catalog rows", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder", source: "iot-builder@agenc-plugins", needsSetup: ["edgarContact"] }] },
      catalog: iotCatalog(),
    });
    expect(status.plugins[0]?.needsSetup).toEqual(["edgarContact"]);
    expect(status.catalog[0]?.needsSetup).toEqual(["edgarContact"]);
  });
  it("keeps the exact installed identity when catalog metadata qualifies a plain Core id", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder", name: "iot-builder", source: "iot-builder", enabled: true }] },
      catalog: iotCatalog(),
    });

    for (const entry of [status.plugins[0], status.catalog[0]]) {
      expect(entry).toMatchObject({
        id: "iot-builder@agenc-plugins",
        installedId: "iot-builder",
        displayName: "IoT Builder",
        installed: true,
      });
      expect(entry).not.toHaveProperty("scope");
    }
  });

  it.each(["user", "project", "local"])("retains a qualified operation id and explicit %s scope", (scope) => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder", source: "iot-builder@agenc-plugins", scope }] },
      catalog: iotCatalog(),
    });

    for (const entry of [status.plugins[0], status.catalog[0]]) {
      expect(entry).toMatchObject({ id: "iot-builder@agenc-plugins", installedId: "iot-builder@agenc-plugins", scope });
    }
  });

  it("uses the legacy raw name without fabricating a qualified operation id", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ name: "iot-builder", source: "/plugins/iot-builder", root: "/plugins/iot-builder" }] },
      catalog: iotCatalog(),
    });

    expect(status.plugins[0]).toMatchObject({ id: "iot-builder@agenc-plugins", installedId: "iot-builder" });
    expect(status.catalog[0]).toMatchObject({ id: "iot-builder@agenc-plugins", installedId: "iot-builder" });
    expect(status.plugins[0]).not.toHaveProperty("scope");
  });

  it.each([
    { id: "iot-builder@other-market", source: "iot-builder@other-market" },
    { id: "iot-builder", source: "iot-builder@other-market" },
    { id: "iot-builder", source: "iot-builder", marketplace: "other-market" },
  ])("does not relabel an explicit installation from another marketplace", (identity) => {
    const status = buildPluginStatus({
      installed: { plugins: [{ ...identity, name: "iot-builder" }] },
      catalog: iotCatalog(),
    });

    expect(status.plugins[0]).toMatchObject({ id: identity.id, installedId: identity.id, installed: true });
    expect(status.catalog[0]).toMatchObject({ id: "iot-builder@agenc-plugins", installed: false });
    expect(status.catalog[0]).not.toHaveProperty("installedId");
  });

  it("does not choose an operation identity from ambiguous installed names", () => {
    const status = buildPluginStatus({
      installed: { plugins: [
        { id: "first-install", name: "iot-builder", source: "first-install" },
        { id: "second-install", name: "iot-builder", source: "second-install" },
      ] },
      catalog: iotCatalog(),
    });

    expect(status.plugins.map((entry) => entry.id)).toEqual(["first-install", "second-install"]);
    expect(status.catalog[0]).toMatchObject({ installed: false });
    expect(status.catalog[0]).not.toHaveProperty("installedId");
  });

  it("does not attribute a plain install to one of multiple same-name catalogs", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "iot-builder", name: "iot-builder", source: "iot-builder" }] },
      catalog: { plugins: [...iotCatalog().plugins, ...iotCatalog("other-market").plugins] },
    });

    expect(status.plugins[0]).toMatchObject({ id: "iot-builder", installedId: "iot-builder" });
    expect(status.catalog.every((entry) => !entry.installed && entry.installedId === undefined)).toBe(true);
  });

  it("merges installed plugins with a versioned marketplace catalog", () => {
    const status = buildPluginStatus({
      installed: {
        plugins: [
          {
            name: "iot-builder",
            version: "1.0.0",
            description: "Build embedded projects",
            enabled: true,
            source: "iot-builder@agenc-official",
          },
        ],
        errors: [],
      },
      catalog: {
        schemaVersion: 1,
        skills: [
          {
            id: "iot-builder@agenc-official:skill:iot-builder",
            name: "IoT Builder",
            description: "Build embedded projects",
            pluginId: "iot-builder@agenc-official",
            source: "agenc-official",
            enabled: true,
          },
        ],
        marketplaces: [
          {
            name: "agenc-official",
            plugins: [
              {
                pluginId: "iot-builder@agenc-official",
                pluginName: "iot-builder",
                category: "hardware",
                source: { type: "local", path: "/plugins/iot-builder" },
                policy: {
                  installation: "AVAILABLE",
                  authentication: "ON_USE",
                },
                manifest: {
                  version: "1.0.0",
                  description: "Build embedded projects",
                  skills: "./skills",
                  interface: {
                    displayName: "IoT Builder",
                    developerName: "Tetsuo AI",
                    category: "hardware",
                    capabilities: ["skills"],
                    brandColor: "#ff9d42",
                  },
                },
              },
            ],
          },
        ],
      },
      marketplaces: {
        marketplaces: [
          {
            name: "agenc-official",
            sourceType: "git",
            source: "https://example.test/plugins.git",
            ref: "main",
            installedPath: "/marketplaces/agenc-official",
          },
        ],
      },
    });

    expect(status.schemaVersion).toBe(1);
    expect(status.capabilities.catalog).toBe(true);
    expect(status.plugins[0]).toMatchObject({
      id: "iot-builder@agenc-official",
      displayName: "IoT Builder",
      installed: true,
      enabled: true,
    });
    expect(status.catalog[0]).toMatchObject({
      id: "iot-builder@agenc-official",
      displayName: "IoT Builder",
      category: "hardware",
      authentication: "on-use",
      installed: true,
      components: { skills: 1 },
    });
    expect(status.marketplaces[0]).toMatchObject({
      name: "agenc-official",
      pluginCount: 1,
      sourceType: "git",
    });
    expect(status.skills).toHaveLength(1);
  });

  it("keeps only locally mediated artwork for installed plugins", () => {
    const status = buildPluginStatus({
      installed: {
        plugins: [
          {
            name: "trusted-artwork",
            logo: "agenc-media://plugin-logo/trusted",
          },
          {
            name: "remote-artwork",
            logo: "https://example.test/tracker.svg",
          },
        ],
        errors: [],
      },
    });

    expect(status.plugins.find((plugin) => plugin.name === "trusted-artwork")?.logo)
      .toBe("agenc-media://plugin-logo/trusted");
    expect(status.plugins.find((plugin) => plugin.name === "remote-artwork")?.logo)
      .toBeUndefined();
  });

  it("projects structured MCP doctor reports without parsing display text", () => {
    const status = buildPluginStatus({
      mcp: {
        servers: [
          {
            serverName: "figma",
            definitions: [
              {
                sourceType: "user",
                sourcePath: "/tmp/config.json",
                transport: "http",
                runtimeActive: false,
                disabled: true,
              },
            ],
            liveCheck: { result: "needs-auth" },
          },
        ],
      },
    });

    expect(status.mcpServers).toEqual([
      expect.objectContaining({
        name: "figma",
        source: "/tmp/config.json",
        transport: "http",
        enabled: false,
        authenticated: false,
        needsAuthentication: true,
        editable: true,
      }),
    ]);
  });

  it("accepts the Core catalog component array and exposes honest component packs", () => {
    const status = buildPluginStatus({
      catalog: {
        schemaVersion: 1,
        kind: "agenc.plugin.marketplace.catalog",
        product: "desktop",
        marketplaces: [{
          name: "agenc-first-party",
          sourceType: "local",
          source: "/repo/marketplace.json",
          plugins: [{
            id: "ledger-wallet-cli@agenc-first-party",
            name: "ledger-wallet-cli",
            marketplace: "agenc-first-party",
            source: { source: "git-subdir", path: "plugins/ledger-wallet-cli" },
            version: "0.1.0",
            description: "Optional Wallet CLI integration",
            components: ["skills", "mcp"],
            interface: {
              displayName: "Ledger Wallet CLI",
              category: "finance",
              capabilities: ["skills", "mcp"],
            },
            policy: {
              installation: "AVAILABLE",
              authentication: "ON_USE",
              products: ["desktop"],
            },
          }],
        }],
        errors: [],
      },
    });

    expect(status.catalog[0]).toMatchObject({
      id: "ledger-wallet-cli@agenc-first-party",
      components: { apps: 0, skills: 1, mcpServers: 1 },
    });
    expect(status.skills).toEqual([
      expect.objectContaining({
        id: "ledger-wallet-cli@agenc-first-party:skills",
        name: "Ledger Wallet CLI skill pack",
        pluginId: "ledger-wallet-cli@agenc-first-party",
        installed: false,
        enabled: false,
      }),
    ]);
    expect(status.plugins).toEqual([]);
  });

  it("keeps catalog component packs disabled until Core reports the plugin installed", () => {
    const status = buildPluginStatus({
      catalog: {
        schemaVersion: 1,
        marketplaces: [{
          name: "untrusted-market",
          plugins: [{
            id: "catalog-only@untrusted-market",
            name: "catalog-only",
            components: ["skills", "unknown-component"],
            enabled: true,
          }],
        }],
      },
    });

    expect(status.catalog[0]).toMatchObject({
      components: { apps: 0, skills: 1, mcpServers: 0 },
      installed: false,
      enabled: false,
    });
    expect(status.skills).toEqual([
      expect.objectContaining({
        id: "catalog-only@untrusted-market:skills",
        installed: false,
        enabled: false,
      }),
    ]);
  });

  it("does not mark same-named entries from another marketplace as installed", () => {
    const status = buildPluginStatus({
      installed: {
        plugins: [{ name: "shared", source: "shared@market-a", enabled: true }],
        errors: [],
      },
      catalog: {
        schemaVersion: 1,
        marketplaces: [
          {
            name: "market-a",
            plugins: [{ id: "shared@market-a", name: "shared", components: [] }],
          },
          {
            name: "market-b",
            plugins: [{ id: "shared@market-b", name: "shared", components: [] }],
          },
        ],
        errors: [],
      },
    });

    expect(status.catalog.map((entry) => [entry.id, entry.installed])).toEqual([
      ["shared@market-a", true],
      ["shared@market-b", false],
    ]);
    expect(status.plugins[0]?.id).toBe("shared@market-a");
  });

  it("prefers the canonical MCP enabled field", () => {
    const status = buildPluginStatus({
      mcp: {
        schemaVersion: 1,
        ok: true,
        result: {
          servers: [{
            name: "disabled-server",
            source: "user config",
            transport: "stdio",
            command: "node",
            args: [],
            env: [],
            envPassthrough: [],
            enabled: false,
            authenticated: false,
            needsAuthentication: false,
            editable: true,
            revision: "a".repeat(64),
          }],
        },
      },
    });

    expect(status.mcpServers[0]?.enabled).toBe(false);
  });

  it("reports version skew instead of throwing on malformed documents", () => {
    const status = buildPluginStatus({
      installed: "not-json-shape",
      catalog: 42,
      marketplaces: null,
      mcp: [],
      diagnostics: ["catalog command unavailable"],
    });

    expect(status.plugins).toEqual([]);
    expect(status.catalog).toEqual([]);
    expect(status.errors.join(" ")).toContain("catalog command unavailable");
    expect(status.capabilities.reason).toContain("invalid");
  });

  it("surfaces structured marketplace catalog errors", () => {
    const status = buildPluginStatus({
      catalog: {
        schemaVersion: 1,
        marketplaces: [],
        errors: [{
          marketplace: "broken-market",
          path: "/marketplace.json",
          message: "manifest is invalid",
        }],
      },
    });

    expect(status.errors).toContain(
      "broken-market · /marketplace.json: manifest is invalid",
    );
  });
});

describe("Core skill loader warnings", () => {
  // `agenc skills list --json` reports why a skill folder was skipped, why a
  // skill lost to another of the same name, or why it has no description,
  // in its `errors` array. The Skills tab used to drop that array.
  const inventory = {
    schemaVersion: 1,
    kind: "agenc.skills.inventory",
    skills: [],
    errors: [
      "/Users/u/.agents/skills/agent-security-audit: no SKILL.md in this directory or below it, so nothing here was loaded as a skill",
      "/Users/u/.agents/skills/techdebt/SKILL.MD: no description in frontmatter, so the listing shows its first line instead: \"Tech Debt Analysis\"",
      "/Users/u/.agents/skills/techdebt/SKILL.MD: no description in frontmatter, so the listing shows its first line instead: \"Tech Debt Analysis\"",
      "   ",
      42,
    ],
  };

  it("keeps each distinct warning Core reported, in order", () => {
    expect(skillProblemsFromInventory(inventory)).toEqual([
      inventory.errors[0],
      inventory.errors[1],
    ]);
    expect(skillProblemsFromInventory(undefined)).toEqual([]);
    expect(skillProblemsFromInventory({ skills: [] })).toEqual([]);
  });

  it("caps a runaway list and says how many were left out", () => {
    const many = Array.from({ length: 250 }, (_, i) => `/skills/s${i}: problem ${i}`);
    const problems = skillProblemsFromInventory({ errors: many });
    expect(problems).toHaveLength(101);
    expect(problems.at(-1)).toBe("150 more warnings not shown");
  });

  it("bounds each warning as well as the warning list", () => {
    const warning = `/skills/large: ${"x".repeat(4 * 1024 * 1024)}`;
    const [problem] = skillProblemsFromInventory({ errors: [warning] });
    expect(problem).toHaveLength(500);
    expect(problem).toBe(`${warning.slice(0, 497)}...`);
    const exactly500 = "x".repeat(500);
    expect(skillProblemsFromInventory({ errors: [exactly500] })).toEqual([exactly500]);
  });

  it("carries them in the plugin status, and only when there are some", () => {
    const status = buildPluginStatus({
      skillProblems: skillProblemsFromInventory(inventory),
    });
    expect(status.skillProblems).toEqual([inventory.errors[0], inventory.errors[1]]);
    // Skill warnings describe skill files, not a failure of the pane.
    expect(status.errors).toEqual([]);
    expect(buildPluginStatus({})).not.toHaveProperty("skillProblems");
  });
});

describe("names made of a slug", () => {
  it("writes AgenC and the usual abbreviations their own way", () => {
    expect(slugName("agenc-api")).toBe("AgenC API");
    expect(slugName("agenc-in-browser")).toBe("AgenC In Browser");
    expect(slugName("ledger-wallet-cli")).toBe("Ledger Wallet CLI");
    expect(slugName("agenc-plugins")).toBe("AgenC Plugins");
    expect(slugName("browser-automation")).toBe("Browser Automation");
    expect(slugName("update_config")).toBe("Update Config");
  });

  it("names a built-in skill without a display name from its slug", () => {
    const rows = skillsFromInventory({ skills: [
      { name: "agenc-marketplace-kit-installer", origin: "built-in", description: "Install the kit." },
      { name: "olympus", displayName: "Olympiad Practice", origin: "built-in" },
    ] }) as readonly { readonly name: string }[];
    expect(rows.map((row) => row.name)).toEqual(["AgenC Marketplace Kit Installer", "Olympiad Practice"]);
  });
});
