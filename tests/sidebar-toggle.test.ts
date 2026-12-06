import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SidebarReveal, SidebarToggleIcon } from "../src/renderer/src/components/SidebarToggle.js";

const sidebarSource = readFileSync(
  new URL("../src/renderer/src/components/Sidebar.tsx", import.meta.url),
  "utf8",
);
const toggleSource = readFileSync(
  new URL(
    "../src/renderer/src/components/SidebarToggle.tsx",
    import.meta.url,
  ),
  "utf8",
);

function geometrySignature(markup: string): string {
  return [
    ...markup.matchAll(
      /\b(?:x|y|width|height|rx|x1|x2|y1|y2|viewBox)="[^"]+"/g,
    ),
  ]
    .map(([value]) => value)
    .join("|");
}

describe("sidebar toggle icon", () => {
  it("uses one arrow-free shape and fills the rail only while open", () => {
    const collapse = renderToStaticMarkup(
      createElement(SidebarToggleIcon, { action: "collapse" }),
    );
    const expand = renderToStaticMarkup(
      createElement(SidebarToggleIcon, { action: "expand" }),
    );

    expect(geometrySignature(collapse)).toBe(geometrySignature(expand));
    expect(collapse).not.toContain("<path");
    expect(expand).not.toContain("<path");
    expect(collapse).toContain('data-sidebar-state="open"');
    expect(expand).toContain('data-sidebar-state="closed"');
    expect(collapse).toMatch(
      /data-part="sidebar-panel"[^>]*fill="var\(--text\)"/,
    );
    expect(expand).toMatch(
      /data-part="sidebar-panel"[^>]*fill="none"/,
    );
    expect(collapse).toContain('viewBox="0 0 16 16"');
    expect(expand).toContain('viewBox="0 0 16 16"');
    expect(collapse).toContain('aria-hidden="true"');
    expect(expand).toContain('aria-hidden="true"');
  });

  it("wires each action to the matching accessible button", () => {
    expect(sidebarSource).toContain(
      '<SidebarToggleIcon action="collapse" />',
    );
    expect(sidebarSource).toContain('aria-label="Hide the sidebar"');
    expect(toggleSource).toContain(
      '<SidebarToggleIcon action="expand" />',
    );
    expect(toggleSource).toContain('type="button"');
    const reveal = renderToStaticMarkup(createElement(SidebarReveal, { onClick: () => {} }));
    expect(reveal).toContain('type="button"');
    expect(reveal).toContain('aria-label="Show the sidebar"');
    expect(reveal).toContain('data-sidebar-state="closed"');
    expect(reveal).not.toContain("sidebar-reveal-badge");
  });

  it("carries what waits in the hidden sidebar, such as an app update", () => {
    const reveal = renderToStaticMarkup(createElement(SidebarReveal, {
      onClick: () => {}, attention: { label: "Update available", tone: "accent" },
    }));
    expect(reveal).toContain('aria-label="Show the sidebar. Update available"');
    expect(reveal).toContain('title="Show the sidebar. Update available"');
    expect(reveal).toMatch(/<span class="sidebar-reveal-badge is-accent" aria-hidden="true">/);
    const failed = renderToStaticMarkup(createElement(SidebarReveal, {
      onClick: () => {}, attention: { label: "Update needs attention", tone: "error" },
    }));
    expect(failed).toContain("sidebar-reveal-badge is-error");
  });
});
