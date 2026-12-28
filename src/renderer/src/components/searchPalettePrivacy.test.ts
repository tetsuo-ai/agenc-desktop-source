import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../../../shared/types.js";
import type { SessionMetaMap } from "../sessionMeta.js";
import {
  filterSearchPaletteResults,
  formatSearchSessionRow,
  moveSearchHighlightKey,
  resolveSearchHighlightIndex,
  searchItemKey,
  SearchPaletteContent,
} from "./SearchPalette.js";

const sessions: SessionInfo[] = [
  { sessionId: "sess-alpha", cwd: "/workspace/alpha-payroll" } as SessionInfo,
  { sessionId: "sess-beta", cwd: "/workspace/beta-roadmap" } as SessionInfo,
  { sessionId: "sess-gamma", cwd: "/workspace/gamma-notes" } as SessionInfo,
];

const sessionMeta: SessionMetaMap = {
  "sess-alpha": { title: "Q4 Payroll Audit" },
  "sess-beta": { title: "Roadmap Planning" },
  "sess-gamma": { title: "Private HR Notes", archived: true },
};

const models = [
  { id: "grok-fast", label: "Grok Fast" },
  { id: "roadmap-model", label: "Roadmap Reasoner" },
];

describe("SearchPalette temporary Hide chat names privacy view", () => {
  it("replaces visible chat names and folder snippets with numbered neutral labels while keeping model results identifiable", () => {
    const html = renderToStaticMarkup(
      createElement(SearchPaletteContent, {
        sessions,
        sessionMeta,
        models,
        initialQuery: "roadmap",
        initialHideChatNames: true,
        onPick: () => {},
        onPickModel: () => {},
        onClose: () => {},
      }),
    );

    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Show chat names");
    expect(html).toContain(">Chat 1<");
    expect(html).toContain(">Hidden<");

    // Chat names and descriptive folder snippets are concealed
    expect(html).not.toContain("Roadmap Planning");
    expect(html).not.toContain("beta-roadmap");

    // Model results remain identifiable even while chat names are hidden
    expect(html).toContain(">Roadmap Reasoner<");
    expect(html).toContain(">model<");
  });

  it("reveals real chat names and snippets when the toggle is off", () => {
    const html = renderToStaticMarkup(
      createElement(SearchPaletteContent, {
        sessions,
        sessionMeta,
        models,
        initialQuery: "",
        initialHideChatNames: false,
        onPick: () => {},
        onClose: () => {},
      }),
    );

    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Hide chat names");
    expect(html).toContain("Q4 Payroll Audit");
    expect(html).toContain("alpha-payroll");
    expect(html).toContain("Roadmap Planning");
    expect(html).toContain("beta-roadmap");
    expect(html).toContain("Private HR Notes");
    expect(html).toContain("Archived");
  });

  it("preserves selection by session identity across arrow navigation, filtering, and hide/reveal", () => {
    const initial = filterSearchPaletteResults({ query: "", sessions, sessionMeta, models });
    expect(initial.results.map((s) => s.sessionId)).toEqual(["sess-alpha", "sess-beta", "sess-gamma"]);

    // Arrow down from first item selects sess-beta by identity
    let selectedKey = moveSearchHighlightKey(initial.items, null, "down");
    expect(selectedKey).toBe("session:sess-beta");
    expect(resolveSearchHighlightIndex(initial.items, selectedKey)).toBe(1);

    // Arrow up returns to sess-alpha
    const upKey = moveSearchHighlightKey(initial.items, selectedKey, "up");
    expect(upKey).toBe("session:sess-alpha");

    // Filtering to "roadmap" moves sess-beta to index 0, and identity lookup keeps it selected!
    const filtered = filterSearchPaletteResults({ query: "roadmap", sessions, sessionMeta, models });
    expect(filtered.items.map(searchItemKey)).toEqual(["session:sess-beta", "model:roadmap-model"]);
    expect(resolveSearchHighlightIndex(filtered.items, selectedKey)).toBe(0);

    // Arrow down from sess-beta moves to model:roadmap-model
    selectedKey = moveSearchHighlightKey(filtered.items, selectedKey, "down");
    expect(selectedKey).toBe("model:roadmap-model");
    expect(resolveSearchHighlightIndex(filtered.items, selectedKey)).toBe(1);

    // Neutral row formatting works identically for hidden vs revealed
    expect(formatSearchSessionRow(sessions[1]!, 0, sessionMeta, true)).toEqual({ title: "Chat 1", subtitle: "Hidden" });
    expect(formatSearchSessionRow(sessions[1]!, 0, sessionMeta, false)).toEqual({ title: "Roadmap Planning", subtitle: "beta-roadmap" });
  });

  it("supports close without persisting the search query or the Hide chat names toggle", () => {
    const onClose = vi.fn();
    // Reopening with default props starts with empty query and hideChatNames=false
    const reopenedHtml = renderToStaticMarkup(
      createElement(SearchPaletteContent, {
        sessions,
        sessionMeta,
        models,
        onPick: () => {},
        onClose,
      }),
    );
    expect(reopenedHtml).toContain('aria-pressed="false"');
    expect(reopenedHtml).toContain('value=""');

    const source = readFileSync("src/renderer/src/components/SearchPalette.tsx", "utf8");
    expect(source).not.toContain("localStorage");
    expect(source).not.toContain("sessionStorage");
    expect(source).toContain('if (event.key === "Escape") onClose();');
  });
});
