import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PluginIcon } from "./PluginIcon.js";
import type { PluginIconKind } from "./pluginUiTypes.js";

const iconKinds = [
  "zeroday",
  "iot",
  "ledger",
  "github",
  "figma",
  "linear",
  "notion",
  "slack",
  "openai",
  "browser",
  "code",
  "docs",
  "image",
  "agenc",
] as const satisfies readonly PluginIconKind[];

const brandedKinds = [
  "github",
  "figma",
  "linear",
  "notion",
  "slack",
  "openai",
] as const satisfies readonly PluginIconKind[];

function renderIcon(kind: PluginIconKind): string {
  return renderToStaticMarkup(
    createElement(PluginIcon, {
      kind,
      name: "Example " + kind,
      size: "medium",
    }),
  );
}

function mediaSignature(markup: string): string | null {
  const imageSource = markup.match(/<img\b[^>]*\bsrc="([^"]+)"/)?.[1];
  if (imageSource !== undefined && imageSource.length > 0) {
    return "img:" + imageSource;
  }
  const inlineSvg = markup.match(/<svg\b[\s\S]*?<\/svg>/)?.[0];
  return inlineSvg?.replace(/\s+/g, " ") ?? null;
}

describe("PluginIcon", () => {
  it("renders a real image or vector asset for every icon kind", () => {
    for (const kind of iconKinds) {
      const markup = renderIcon(kind);

      expect(markup, kind).toContain("plugin-icon-" + kind);
      expect(mediaSignature(markup), kind).not.toBeNull();
      expect(markup, kind).not.toContain("plugin-icon-letter");
      expect(markup.replace(/<[^>]+>/g, "").trim(), kind).toBe("");
    }
  });

  it("uses distinct artwork for the known product brands", () => {
    const signatures = brandedKinds.map((kind) => {
      const signature = mediaSignature(renderIcon(kind));
      expect(signature, kind).not.toBeNull();
      return signature;
    });

    expect(new Set(signatures).size).toBe(brandedKinds.length);
  });

  it("keeps decorative icon semantics while exposing the plugin name elsewhere", () => {
    const markup = renderIcon("github");

    expect(markup).toContain('title="Example github"');
    expect(markup).toContain('aria-hidden="true"');
  });

  it("uses the official AgenC mark for the neutral fallback", () => {
    const markup = renderIcon("agenc");

    expect(markup).toContain("plugin-icon-agenc-mark");
    expect(markup).toContain("<svg");
    expect(markup).not.toContain("plugin-icon-letter");
  });
});
