import { describe, expect, it } from "vitest";

import type {
  PluginCatalogEntry,
  PluginInfo,
  PluginStatusInfo,
} from "../../../../shared/types.js";
import {
  emptyPluginUiSnapshot,
  pluginOperationId,
  pluginUiSnapshotFrom,
} from "./pluginUiTypes.js";

function plugin(overrides: Partial<PluginInfo> = {}): PluginInfo {
  return {
    id: "local-tools@personal",
    name: "local-tools",
    displayName: "Local Tools",
    description: "Tools installed outside the active catalog.",
    detail: "Installed locally",
    source: "Local configuration",
    scope: "user",
    category: "personal",
    capabilities: ["skills"],
    components: { apps: 0, skills: 1, mcpServers: 0 },
    installed: true,
    enabled: true,
    updateAvailable: false,
    ...overrides,
  };
}

function catalogEntry(overrides: Partial<PluginCatalogEntry> = {}): PluginCatalogEntry {
  return {
    ...plugin({
      id: "public-tools@official",
      name: "public-tools",
      displayName: "Public Tools",
      source: "Official marketplace",
      scope: undefined,
      installed: false,
      enabled: false,
    }),
    installation: "available",
    authentication: "none",
    personal: false,
    ...overrides,
  };
}

function status(overrides: Partial<PluginStatusInfo> = {}): PluginStatusInfo {
  return {
    schemaVersion: 1,
    capabilities: {
      catalog: true,
      marketplaceInstall: true,
      structuredMcp: true,
      settings: true,
    },
    plugins: [],
    catalog: [],
    marketplaces: [],
    mcpServers: [],
    apps: [],
    skills: [],
    errors: [],
    ...overrides,
  };
}

describe("pluginUiSnapshotFrom", () => {
  it("carries the negotiated settings capability into the renderer snapshot", () => {
    expect(pluginUiSnapshotFrom(status()).settingsSupported).toBe(true);
    expect(pluginUiSnapshotFrom(status({ capabilities: { catalog: true, marketplaceInstall: true, structuredMcp: true, settings: false } })).settingsSupported).toBe(false);
  });
  it("keeps installation actions on Core's id while displaying the catalog id", () => {
    const installed = plugin({ id: "iot-builder@agenc-plugins", installedId: "iot-builder", name: "iot-builder", scope: undefined });
    const snapshot = pluginUiSnapshotFrom(status({
      plugins: [installed],
      catalog: [catalogEntry({ id: installed.id, name: installed.name, installedId: "iot-builder", installed: true })],
    }));

    expect(snapshot.plugins[0]).toMatchObject({ id: "iot-builder@agenc-plugins", installedId: "iot-builder", installed: true });
    expect(pluginOperationId(snapshot.plugins[0]!)).toBe("iot-builder");
    expect(snapshot.plugins[0]).not.toHaveProperty("installScope");
  });

  it.each(["user", "project", "local"] as const)("preserves exact installed identifiers and explicit %s scope", (scope) => {
    const installed = plugin({ id: "iot-builder@agenc-plugins", installedId: "iot-builder@agenc-plugins", name: "iot-builder", scope });
    const snapshot = pluginUiSnapshotFrom(status({ plugins: [installed], catalog: [catalogEntry({ id: installed.id })] }));

    expect(snapshot.plugins[0]).toMatchObject({ installedId: installed.id, installScope: scope });
    expect(pluginOperationId(snapshot.plugins[0]!)).toBe(installed.id);
  });

  it("uses installed inventory for every provenance field and command hint", () => {
    const installed = plugin({ id: "iot-builder@agenc-plugins", updateAvailable: undefined });
    const snapshot = pluginUiSnapshotFrom(status({
      plugins: [installed],
      catalog: [catalogEntry({ id: installed.id, installed: true,
        sourceKind: "git", sourceLocation: "catalog-location", sourcePath: "catalog-path",
        sourceCommit: "catalog-commit", lastRefreshTime: "catalog-refresh",
        verificationState: "verified", publisherKeyId: "catalog-publisher",
        payloadDigest: "sha256:catalog",
        updateVerificationState: "verified", updateAvailable: true,
        commands: [{ name: "iot:run", argumentHint: "<catalog hint>" }],
      })],
    }));
    for (const field of ["sourceKind", "sourceLocation", "sourcePath", "sourceCommit",
      "lastRefreshTime", "verificationState", "publisherKeyId", "payloadDigest",
      "updateVerificationState", "updateAvailable", "commands"]) {
      expect(snapshot.plugins[0]).not.toHaveProperty(field);
    }
  });

  it("shows catalog commands for a plugin that is not installed", () => {
    const snapshot = pluginUiSnapshotFrom(status({
      plugins: [],
      catalog: [catalogEntry({ id: "iot-builder@agenc-plugins", installed: false,
        commands: [{ name: "iot:run", argumentHint: "<board>" }] })],
    }));

    expect(snapshot.plugins[0]?.commands).toEqual([{ name: "iot:run", argumentHint: "<board>" }]);
  });

  it("prefers the installed record identity over catalog metadata", () => {
    const snapshot = pluginUiSnapshotFrom(status({
      plugins: [plugin({ id: "iot-builder@agenc-plugins", installedId: "iot-builder" })],
      catalog: [catalogEntry({ id: "iot-builder@agenc-plugins", installedId: "stale-identity" })],
    }));
    expect(pluginOperationId(snapshot.plugins[0]!)).toBe("iot-builder");
  });

  it("retains operation identity carried only by a typed catalog row", () => {
    const snapshot = pluginUiSnapshotFrom(status({ catalog: [catalogEntry({ id: "iot-builder@agenc-plugins", installedId: "iot-builder", installed: true })] }));
    expect(pluginOperationId(snapshot.plugins[0]!)).toBe("iot-builder");
  });

  it("uses exact fixture and legacy ids when no installed id is supplied", () => {
    expect(pluginOperationId({ id: "iot-builder@agenc-plugins" })).toBe("iot-builder@agenc-plugins");
    expect(pluginOperationId({ id: "iot-builder" })).toBe("iot-builder");
    const snapshot = pluginUiSnapshotFrom(status({ plugins: [plugin({ id: "iot-builder", scope: undefined })] }));
    expect(snapshot.plugins[0]).not.toHaveProperty("installedId");
    expect(snapshot.plugins[0]).not.toHaveProperty("installScope");
    expect(pluginOperationId(snapshot.plugins[0]!)).toBe("iot-builder");
  });

  it("shows only what a legacy Core reported, never an invented catalog", () => {
    const snapshot = pluginUiSnapshotFrom({
      plugins: [{ name: "Motor3D", detail: "Robot arm tooling" }, { name: "motor3d" }],
      mcpServers: ["playwright: npx -y @playwright/mcp (stdio)", "No MCP servers configured"],
    });

    expect(snapshot.plugins).toEqual([
      expect.objectContaining({
        id: "motor3d",
        name: "Motor3D",
        description: "Robot arm tooling",
        source: "Local configuration",
        installed: true,
        enabled: true,
      }),
    ]);
    expect(snapshot.mcps.map((entry) => entry.name)).toEqual(["playwright"]);
    expect(snapshot.marketplaces).toEqual([]);
    expect(snapshot.skills).toEqual([]);
  });

  it("yields an empty catalog for a payload it does not recognise", () => {
    for (const value of [null, undefined, "status", 42, {}, { ui: 1 }]) {
      expect(pluginUiSnapshotFrom(value)).toEqual(emptyPluginUiSnapshot());
    }
    expect(emptyPluginUiSnapshot().plugins).toEqual([]);
    expect(emptyPluginUiSnapshot().mcpCapabilities).toMatchObject({ inventory: false, upsert: false });
  });

  it("keeps installed local plugins that are absent from the catalog", () => {
    const snapshot = pluginUiSnapshotFrom(
      status({ plugins: [plugin({ scope: "project" })], catalog: [catalogEntry()] }),
    );

    expect(new Set(snapshot.plugins.map((entry) => entry.id))).toEqual(
      new Set(["public-tools@official", "local-tools@personal"]),
    );
    expect(
      snapshot.plugins.find((entry) => entry.id === "local-tools@personal"),
    ).toMatchObject({
      installed: true,
      scope: "personal",
      installScope: "project",
    });
  });

  it("preserves brand-specific icon mapping from typed Core catalog entries", () => {
    const brands = [
      { id: "github@official", name: "github", expected: "github" },
      { id: "figma@official", name: "figma", expected: "figma" },
      { id: "linear@official", name: "linear", expected: "linear" },
      { id: "notion@official", name: "notion", expected: "notion" },
      { id: "slack@official", name: "slack", expected: "slack" },
      { id: "openai@official", name: "openai", expected: "openai" },
    ] as const;
    const snapshot = pluginUiSnapshotFrom(
      status({
        catalog: brands.map(({ id, name }) =>
          catalogEntry({
            id,
            name,
            displayName: name[0]?.toUpperCase() + name.slice(1),
            category: "productivity",
          }),
        ),
      }),
    );

    for (const { id, expected } of brands) {
      expect(snapshot.plugins.find((entry) => entry.id === id)?.icon).toBe(
        expected,
      );
    }
  });

  it("maps an unknown catalog entry to the official AgenC mark", () => {
    const snapshot = pluginUiSnapshotFrom(
      status({
        catalog: [
          catalogEntry({
            id: "opaque-tool@official",
            name: "opaque-tool",
            displayName: "Opaque Tool",
            category: "other",
          }),
        ],
      }),
    );

    expect(
      snapshot.plugins.find((entry) => entry.id === "opaque-tool@official")
        ?.icon,
    ).toBe("agenc");
  });

  it("does not turn category-like plugin names into generic glyphs", () => {
    const snapshot = pluginUiSnapshotFrom(
      status({
        catalog: [
          catalogEntry({ id: "browser-tools", name: "browser-tools", displayName: "Browser tools" }),
          catalogEntry({ id: "image-studio", name: "image-studio", displayName: "Image studio" }),
          catalogEntry({ id: "pdf-tools", name: "pdf-tools", displayName: "PDF tools" }),
        ],
      }),
    );

    expect(snapshot.plugins.map((entry) => entry.icon)).toEqual([
      "agenc",
      "agenc",
      "agenc",
    ]);
  });

  it("uses a real source brand for skills and AgenC for unbranded skills", () => {
    const snapshot = pluginUiSnapshotFrom(
      status({
        skills: [
          {
            id: "frontend-app-builder",
            pluginId: "frontend-app-builder",
            name: "Frontend app builder",
            description: "Build polished interfaces.",
            source: "OpenAI curated",
            installed: true,
            enabled: true,
          },
          {
            id: "pdf",
            pluginId: "pdf",
            name: "PDF",
            description: "Work with PDF documents.",
            source: "System",
            installed: true,
            enabled: true,
          },
        ],
      }),
    );

    expect(snapshot.skills.find((entry) => entry.id === "frontend-app-builder")?.icon)
      .toBe("openai");
    expect(snapshot.skills.find((entry) => entry.id === "pdf")?.icon)
      .toBe("agenc");
  });

  it("only preserves Core-vetted local plugin artwork", () => {
    const snapshot = pluginUiSnapshotFrom(
      status({
        catalog: [
          catalogEntry({
            id: "trusted-logo@official",
            name: "trusted-logo",
            logo: "agenc-media://plugin-logo/trusted-logo",
          }),
          catalogEntry({
            id: "remote-logo@official",
            name: "remote-logo",
            logo: "https://example.test/plugin.svg",
          }),
          catalogEntry({
            id: "data-logo@official",
            name: "data-logo",
            logo: "data:image/svg+xml;base64,PHN2Zy8+",
          }),
        ],
      }),
    );

    expect(
      snapshot.plugins.find((entry) => entry.id === "trusted-logo@official"),
    ).toMatchObject({ logo: "agenc-media://plugin-logo/trusted-logo" });
    expect(
      snapshot.plugins.find((entry) => entry.id === "remote-logo@official"),
    ).not.toHaveProperty("logo");
    expect(
      snapshot.plugins.find((entry) => entry.id === "data-logo@official"),
    ).not.toHaveProperty("logo");
  });

  it("preserves structured MCP editability, revision, and secret metadata", () => {
    const snapshot = pluginUiSnapshotFrom(
      status({
        mcpServers: [
          {
            name: "oauth-server",
            source: "Managed by a plugin",
            pluginId: "managed@official",
            transport: "http",
            url: "https://example.test/mcp",
            args: [],
            env: [
              {
                name: "AUTH_TOKEN",
                configured: true,
                sensitive: true,
              },
            ],
            envPassthrough: [],
            enabled: true,
            authenticated: true,
            needsAuthentication: false,
            editable: false,
            revision: "rev-2",
          },
        ],
      }),
    );

    expect(snapshot.mcps[0]).toMatchObject({
      editable: false,
      revision: "rev-2",
      env: [{ name: "AUTH_TOKEN", configured: true, sensitive: true }],
    });
  });
});

describe("skill warnings from Core", () => {
  it("reach the Skills tab snapshot", () => {
    const problems = ["/skills/broken: no SKILL.md in this directory or below it"];
    expect(pluginUiSnapshotFrom(status({ skillProblems: problems })).skillProblems)
      .toEqual(problems);
    expect(pluginUiSnapshotFrom(status())).not.toHaveProperty("skillProblems");
  });
});

describe("AgenC's own marketplace", () => {
  it("cannot be removed, since it is the only catalog offered", () => {
    const marketplace = (name: string) => ({ name, displayName: name, source: `https://example.test/${name}`,
      sourceType: "url" as const, pluginCount: 0, updateAvailable: false });
    const snapshot = pluginUiSnapshotFrom(status({ marketplaces: [marketplace("agenc-plugins"), marketplace("added-before")] }));
    expect(snapshot.marketplaces.map(({ name, builtIn }) => ({ name, builtIn: builtIn === true }))).toEqual([
      { name: "agenc-plugins", builtIn: true },
      { name: "added-before", builtIn: false },
    ]);
  });
});
