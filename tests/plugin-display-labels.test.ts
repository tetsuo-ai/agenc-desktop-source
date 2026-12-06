import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildPluginStatus, skillsFromInventory } from "../src/main/pluginInventory.js";
import { PluginDetailView } from "../src/renderer/src/components/plugins/PluginDetailView.js";
import { PluginsPane } from "../src/renderer/src/components/plugins/PluginsPane.js";
import { pluginUiSnapshotFrom } from "../src/renderer/src/components/plugins/pluginUiTypes.js";

const examples = [
  { plugin: "forja", brand: "Forge", name: "calidad", displayName: "Code Quality" },
  { plugin: "pluma", brand: "Quill", name: "escritura", displayName: "Writing" },
  { plugin: "olimpo", brand: "Olympus", name: "olimpiada", displayName: "Olympiad Practice" },
];

function statusFor(name: string, displayName?: unknown) {
  return buildPluginStatus({
    installed: { plugins: [{
      id: "forja@agenc-plugins", name: "forja", enabled: true,
      interface: { displayName: "Forge" },
      skills: [{ name, displayName, description: "Check code quality." }],
    }] },
  });
}

function detailMarkup(status: ReturnType<typeof buildPluginStatus>): string {
  const plugin = pluginUiSnapshotFrom(status).plugins[0]!;
  return renderToStaticMarkup(createElement(PluginDetailView, {
    plugin, busy: false, onBack() {}, onInstall() {}, onTry() {}, onUninstall() {},
  }));
}

describe("plugin component display labels", () => {
  it("calls a successful checked result up to date without guessing for an older Core", () => {
    const checked = detailMarkup(buildPluginStatus({ installed: { plugins: [{
      id: "forja", name: "forja", enabled: true,
      updateVerificationState: "verified", updateAvailable: false,
    }] } }));
    const older = detailMarkup(buildPluginStatus({ installed: { plugins: [{
      id: "forja", name: "forja", enabled: true, updateAvailable: false,
    }] } }));
    expect(checked).toContain("Up to date");
    expect(older).not.toContain("Up to date");
  });

  it("does not render an update result when Core verifies the check but omits its boolean", () => {
    const status = buildPluginStatus({ installed: { plugins: [{
      id: "forja", name: "forja", enabled: true, updateVerificationState: "verified",
    }] } });
    expect(status.plugins[0]).not.toHaveProperty("updateAvailable");
    const markup = detailMarkup(status);
    expect(markup).not.toContain("Up to date");
    expect(markup).not.toContain("Update available");
  });

  it("requires a real boolean update result", () => {
    const status = buildPluginStatus({ installed: { plugins: [{
      id: "forja", name: "forja", enabled: true,
      updateVerificationState: "verified", updateAvailable: "false",
    }] } });
    expect(status.plugins[0]).not.toHaveProperty("updateAvailable");
    const markup = detailMarkup(status);
    expect(markup).not.toContain("Up to date");
    expect(markup).not.toContain("Update available");
  });

  it("renders no catalog provenance as installed detail", () => {
    const parsed = buildPluginStatus({
      installed: { plugins: [{ id: "forja", name: "forja", enabled: true }] },
      catalog: { plugins: [{ id: "forja@team", name: "forja", marketplace: "team",
        sourceCommit: "catalog-commit", lastRefreshTime: "catalog-refresh",
        payloadDigest: "sha256:catalog" }] },
    });
    const status = { ...parsed, catalog: parsed.catalog.map((entry) => ({
      ...entry, sourceKind: "git" as const, sourceLocation: "catalog-location",
      sourcePath: "catalog-path", sourceCommit: "catalog-commit",
      lastRefreshTime: "catalog-refresh", verificationState: "verified" as const,
      publisherKeyId: "catalog-publisher", payloadDigest: "sha256:catalog",
      commands: [{ name: "catalog:run", argumentHint: "catalog-hint" }],
    })) };
    const markup = detailMarkup(status);
    for (const contaminant of ["catalog-location", "catalog-path", "catalog-commit",
      "catalog-refresh", "catalog-publisher", "catalog:run", "catalog-hint",
      "Copy full payload digest", "Verified signature"]) {
      expect(markup).not.toContain(contaminant);
    }
  });

  it("renders plugin command hints as a bounded line", () => {
    const markup = detailMarkup(buildPluginStatus({ installed: { plugins: [{
      id: "forja", name: "forja", enabled: true,
      commands: [{ name: "forja:check", argumentHint: `file\n${"x".repeat(200)}\u0007` }],
    }] } }));
    const renderedHint = /class="plugin-detail-component-hint">([^<]*)<\/div>/u.exec(markup)?.[1];
    expect(renderedHint).toBeDefined();
    expect(renderedHint).toHaveLength(120);
    expect(renderedHint).not.toMatch(/[\r\n\u0000-\u001f\u007f]/u);
  });

  it("does not call a failed verification payload signed", () => {
    const markup = detailMarkup(buildPluginStatus({ installed: { plugins: [{
      id: "forja", name: "forja", enabled: true, verificationState: "failed",
      payloadDigest: "sha256:abcdef0123456789",
    }] } }));
    expect(markup).toContain("Payload digest");
    expect(markup).not.toContain("Signed payload");
  });

  it("does not show a verified update when Core could not check it", () => {
    const status = buildPluginStatus({ installed: { plugins: [{
      id: "forja", name: "forja", enabled: true, verificationState: "failed",
      updateVerificationState: "unavailable", updateAvailable: true,
    }] } });
    const markup = detailMarkup(status);
    expect(markup).toContain("Verification failed");
    expect(markup).toContain("Update check unavailable");
    expect(markup).not.toContain("Update available");
  });

  it("shows trust and Core's verified update on the card at version 0.2.5", () => {
    const status = buildPluginStatus({
      installed: { plugins: [{ id: "forja", name: "forja", version: "0.2.5", enabled: true,
        verificationState: "verified", publisherKeyId: "tetsuo-ai", payloadDigest: "sha256:old",
        updateVerificationState: "verified", updateAvailable: true }] },
      catalog: { plugins: [{ id: "forja@team", name: "forja", marketplace: "team",
        version: "0.2.5", payloadDigest: "sha256:new" }] },
    });
    const snapshot = pluginUiSnapshotFrom(status);
    const markup = renderToStaticMarkup(createElement(PluginsPane, {
      initialSnapshot: snapshot, actions: {} as never,
    }));
    expect(markup).toContain("Verified, signed by tetsuo-ai");
    expect(markup).toContain("Update available");
  });
  it.each([
    ["verified", "tetsuo-ai", "Verified, signed by tetsuo-ai"],
    ["unsigned-local", undefined, "Unsigned local plugin"],
    ["failed", undefined, "Verification failed"],
  ] as const)("shows %s trust in plain words", (verificationState, publisherKeyId, expected) => {
    const status = buildPluginStatus({ installed: { plugins: [{ id: "forja", name: "forja",
      enabled: true, verificationState, publisherKeyId, sourceLocation: "/plugins/forja",
      payloadDigest: "sha256:abcdef0123456789", sourceCommit: "abc123",
      commands: [{ name: "forja:check", argumentHint: "<file>" }],
    }] } });
    const markup = detailMarkup(status);
    expect(markup).toContain(expected);
    expect(markup).toContain("/forja:check");
    expect(markup).toContain("&lt;file&gt;");
    expect(markup).toContain("/plugins/forja");
    expect(markup).toContain("Copy full payload digest");
    expect(markup).toContain("abc123");
  });
  it.each(examples)("uses $displayName without changing $name identity", (example) => {
    const id = `${example.plugin}@agenc-plugins`;
    const status = buildPluginStatus({
      installed: { plugins: [{
        id, name: example.plugin, enabled: true,
        interface: { displayName: example.brand },
        skills: [{ name: example.name, displayName: example.displayName, description: "Skill documentation." }],
      }] },
    });
    expect(status.plugins[0]?.skills?.[0]).toEqual({
      name: example.name, displayName: example.displayName, description: "Skill documentation.",
    });
    expect(status.skills[0]).toMatchObject({
      id: `${id}:skill:${example.name}`, name: example.displayName,
      pluginId: id, installed: true, enabled: true,
    });
    const ui = pluginUiSnapshotFrom(status);
    expect(ui.plugins[0]?.skills?.[0]).toMatchObject({ name: example.name, displayName: example.displayName });
    expect(ui.skills[0]).toMatchObject({ id: `${id}:skill:${example.name}`, name: example.displayName });
    expect(detailMarkup(status)).toContain(`>${example.displayName}</div>`);
  });

  it("preserves explicit skill IDs and paths when choosing a display label", () => {
    const id = "forja@agenc-plugins:skill:calidad";
    const path = "/plugins/forja/skills/calidad";
    const status = buildPluginStatus({ catalog: { skills: [{
      id, name: "calidad", displayName: "Code Quality", path,
      pluginId: "forja@agenc-plugins", installed: true, enabled: true,
    }] } });
    expect(status.skills[0]).toMatchObject({ id, name: "Code Quality", path });
    expect(pluginUiSnapshotFrom(status).skills[0]).toMatchObject({ id, name: "Code Quality", path });
  });

  it("retains display labels from catalog component metadata", () => {
    const status = buildPluginStatus({ catalog: { plugins: [{
      id: "forja@agenc-plugins", name: "forja",
      skills: [{ name: "calidad", displayName: "Code Quality" }],
    }] } });
    expect(status.catalog[0]?.skills).toEqual([{ name: "calidad", displayName: "Code Quality" }]);
  });

  it.each([undefined, "", "   ", null, 12])("keeps old component labels when displayName is %s", (displayName) => {
    const status = statusFor("code-review", displayName);
    expect(status.plugins[0]?.skills?.[0]).not.toHaveProperty("displayName");
    expect(status.skills[0]).toMatchObject({ id: "forja@agenc-plugins:skill:code-review", name: "Code Review" });
    expect(detailMarkup(status)).toContain(">Code Review</div>");
  });

  it("treats the display label as escaped text, never as markup or an identifier", () => {
    const label = '<img src=x onerror="alert(1)">';
    const status = statusFor("calidad", label);
    expect(status.skills[0]?.id).toBe("forja@agenc-plugins:skill:calidad");
    const markup = detailMarkup(status);
    expect(markup).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(markup).not.toContain(label);
  });
});

describe("standalone inventory display labels", () => {
  it.each(examples)("keeps the $name directory when showing $displayName", ({ name, displayName }) => {
    const root = "/project/skills";
    const rows = skillsFromInventory({ skills: [{ name, displayName, root, origin: "personal" }] });
    expect(rows).toEqual([expect.objectContaining({
      id: `personal:skill:${name}`, name: displayName, path: join(root, name),
    })]);
  });

  it("does not derive a path from a display label that resembles a path", () => {
    const rows = skillsFromInventory({ skills: [{
      name: "calidad", displayName: "../Code Quality", root: "/project/skills", origin: "project",
    }] });
    expect(rows[0]).toMatchObject({ id: "project:skill:calidad", path: "/project/skills/calidad", name: "../Code Quality" });
  });

  it("preserves title-case fallback for older Core inventory", () => {
    expect(skillsFromInventory({ skills: [{ name: "code-review", root: "/skills", origin: "personal" }] })[0])
      .toMatchObject({ id: "personal:skill:code-review", name: "Code Review", path: "/skills/code-review" });
  });
});
