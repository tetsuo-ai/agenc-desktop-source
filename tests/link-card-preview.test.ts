import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LinkCard,
  linkCardClass,
  linkLabel,
  shouldFetchPreview,
  requestCardPreview,
} from "../src/renderer/src/components/LinkCard.js";
import type { LinkPreview } from "../src/shared/linkPreview.js";
import { installMiniDom, MiniEvent, MiniNode } from "./helpers/mini-dom.js";

const render = (preview: LinkPreview | null, linkPreviews = true): string =>
  renderToStaticMarkup(createElement(LinkCard, {
    target: "https://www.example.com/a/b?q=1",
    onOpenInPane: () => {},
    linkPreviews,
    initialPreview: preview,
  }));

describe("link cards", () => {
  it("uses a readable host and path fallback", () => {
    expect(linkLabel("https://www.example.com/a/b?q=1")).toBe("example.com");
    const html = render(null, false);
    expect(html).toContain("example.com");
    expect(html).toContain("a/b?q=1");
    expect(html).not.toContain(">Open<");
  });
  it("does not request metadata when the setting is off", async () => {
    expect(shouldFetchPreview("https://example.com/page", false)).toBe(false);
    expect(shouldFetchPreview("/local/page.html", true)).toBe(false);
    expect(shouldFetchPreview("https://example.com/page", true)).toBe(true);
    const fetcher = vi.fn(async () => null);
    await requestCardPreview("https://example.com/page", false, fetcher);
    await requestCardPreview("/local/page.html", true, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    await requestCardPreview("https://example.com/page", true, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("renders page, post and video fields", () => {
    const page = render({ kind: "page", url: "https://example.com", siteName: "Example", title: "A story", description: "A summary", image: "data:image/jpeg;base64,AA==", favicon: "data:image/png;base64,AA==" });
    expect(page).toContain("Example");
    expect(page).toContain("A story");
    expect(page).toContain("A summary");
    expect(page).toContain('src="data:image/jpeg;base64,AA==" alt=""');
    expect(page).toContain('src="data:image/png;base64,AA==" alt=""');
    const post = render({ kind: "post", url: "https://x.com/u/status/1", author: "Writer", handle: "writer", date: "Sep 23", description: "First line\nSecond line" });
    expect(post).toContain("Writer");
    expect(post).toContain("@writer");
    expect(post).toContain("Sep 23");
    expect(post).toMatch(/<strong>Writer<\/strong><span>@writer<\/span><span aria-hidden="true">·<\/span><span>Sep 23<\/span>/);
    expect(post).toContain("First line\nSecond line");
    const video = render({ kind: "video", url: "https://youtu.be/abc", title: "A video", siteName: "Channel", image: "data:image/jpeg;base64,AA==" });
    expect(video).toContain("A video");
    expect(video).toContain("Channel");
    expect(video).toContain("▶");
  });

  it("keeps Open in visible while its menu is open", () => {
    const preview: LinkPreview = { kind: "page", url: "https://example.com", title: "A story" };
    expect(linkCardClass(preview, true)).toContain("link-card-menu-open");
    expect(linkCardClass(preview, false)).not.toContain("link-card-menu-open");

    const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    const visibleRule = styles.match(/\.link-card:hover \.link-card-open-btn,[\s\S]*?\{([^}]*)\}/);
    expect(visibleRule?.[0]).toContain(".link-card-menu-open .link-card-open-btn");
    expect(visibleRule?.[1]).toMatch(/opacity:\s*1/);
    const hiddenRule = styles.match(/\.link-card-open-btn\s*\{([^}]*opacity:\s*0[^}]*)\}/);
    expect(hiddenRule?.[1]).toMatch(/position:\s*absolute/);
    expect(hiddenRule?.[1]).toMatch(/background:\s*var\(--link-card-surface\)/);
    expect(hiddenRule?.[1]).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });
});

describe("a local page's or file's card in the chat look", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("closes the Open in menu with the button that opened it", async () => {
    const dom = installMiniDom();
    vi.stubGlobal("Node", MiniNode);
    vi.stubGlobal("getComputedStyle", () => ({ zoom: "1" }));
    dom.window.agenc = { timeline: true, linkTitle: async () => null };
    const { createRoot } = await import("react-dom/client");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    // As a mouse does it: the window hears the press before the button hears its click.
    const press = async (node: MiniNode) => {
      await act(async () => { node.dispatchEvent(new MiniEvent("mousedown")); });
      await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
    };
    const menus = () => dom.document.querySelectorAll(".link-card-menu").length;
    try {
      await act(async () => root.render(createElement(LinkCard, { target: "/w/dist/report.html", onOpenInPane: () => {}, linkPreviews: false })));
      const button = container.querySelector(".link-card-open-btn")!;
      await press(button);
      expect(menus()).toBe(1);
      await press(button);
      expect(menus()).toBe(0);
      await press(button);
      await press(dom.document.body);
      expect(menus()).toBe(0);
    } finally {
      await act(async () => root.unmount());
    }
  });

  const card = (target: string) => renderToStaticMarkup(createElement(LinkCard, { target, onOpenInPane: () => {}, linkPreviews: false }));
  const icon = (html: string) => html.match(/<span class="link-card-icon">(<svg[^>]*>)/)?.[1] ?? "";

  it("draws the look's file icon, the one its answers' file links carry, and keeps the globe for a web page", () => {
    vi.stubGlobal("window", { agenc: { timeline: true } });
    for (const target of ["/w/dist/report.html", "/w/notes/spec.md"]) {
      expect(icon(card(target)), target).toContain('class="md-file-icon"');
      expect(card(target), target).not.toContain("<circle");
    }
    expect(icon(card("https://agenc.ag/bench"))).toBe('<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">');
    expect(card("https://agenc.ag/bench")).toContain("<circle");
  });

  it("keeps the globe and the file drawing without the switch", () => {
    expect(card("/w/dist/report.html")).toContain("<circle");
    expect(card("/w/dist/report.html")).not.toContain("md-file-icon");
    expect(card("/w/notes/spec.md")).not.toContain("md-file-icon");
  });
});
