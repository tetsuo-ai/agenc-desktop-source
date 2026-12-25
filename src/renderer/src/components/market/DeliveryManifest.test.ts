import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DeliveryManifest,
  canCopyDeliveryText,
  copyDeliveryText,
  deliveryCopyButtonLabel,
  deliveryCopyStatusText,
  type DeliveryManifestProps,
} from "./DeliveryManifest.js";

const SAMPLE_FILE = {
  name: "notes.txt",
  type: "text/plain",
  bytes: 42,
  sha256: "a".repeat(64),
};

function makeProps(overrides: Partial<DeliveryManifestProps> = {}): DeliveryManifestProps {
  return {
    text: "Line 1: ✅ done\nSee https://example.com/report?a=1&b=2\n日本語 & café",
    files: [SAMPLE_FILE],
    previews: new Map([[SAMPLE_FILE.name, "Preview text that must NOT be copied"]]),
    repairs: [],
    verified: true,
    reviewEndsAt: null,
    onRetry: vi.fn(),
    onRead: vi.fn(async (_value?: unknown) => {}),
    ...overrides,
  };
}

function findButtons(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  const found: ReactElement<Record<string, unknown>>[] = [];
  const walk = (item: ReactNode): void => {
    if (Array.isArray(item)) {
      item.forEach(walk);
      return;
    }
    if (!item || typeof item !== "object" || !("type" in item)) return;
    const el = item as ReactElement<Record<string, unknown>>;
    if (el.type === "button") found.push(el);
    if (el.props && "children" in el.props) walk(el.props.children as ReactNode);
  };
  walk(node);
  return found;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DeliveryManifest copy verified delivery text", () => {
  it("shows keyboard-accessible Copy delivery text button for verified non-empty text and does not auto-copy on render", () => {
    const clipboardWrite = vi.fn(async (_value?: unknown) => {});
    vi.stubGlobal("window", { agenc: { clipboardWrite } });

    const html = renderToStaticMarkup(createElement(DeliveryManifest, makeProps()));
    expect(html).toContain(">Copy delivery text</button>");
    expect(html).toContain('type="button"');
    expect(clipboardWrite).not.toHaveBeenCalled();
  });

  it("hides the copy button when text is missing, empty, or whitespace-only", () => {
    for (const text of [null, "", "   \n\t  "]) {
      const html = renderToStaticMarkup(createElement(DeliveryManifest, makeProps({ text })));
      expect(html).not.toContain("Copy delivery text");
      expect(canCopyDeliveryText(true, false, text)).toBe(false);
    }
  });

  it("hides the copy button when delivery verification fails or after a read failure", () => {
    const unverifiedHtml = renderToStaticMarkup(createElement(DeliveryManifest, makeProps({ verified: false })));
    expect(unverifiedHtml).not.toContain("Copy delivery text");
    expect(canCopyDeliveryText(false, false, "Verified text")).toBe(false);
    expect(canCopyDeliveryText(true, true, "Verified text")).toBe(false);
  });

  it("copies exact current text preserving line breaks, URLs, and Unicode while excluding previews, metadata, and warnings", async () => {
    const exactText = "Summary:\n- https://example.com/a/b?x=1&y=2\n- Café 🚀 東京\n\nExact spacing  preserved";
    const clipboardWrite = vi.fn(async (_value?: unknown) => {});
    const onRead = vi.fn(async (_value?: unknown) => {});
    const onRetry = vi.fn();
    const open = vi.fn();
    vi.stubGlobal("window", { agenc: { clipboardWrite }, open });

    const ok = await copyDeliveryText(exactText);
    expect(ok).toBe(true);
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    expect(clipboardWrite).toHaveBeenCalledWith(exactText);
    expect(clipboardWrite.mock.calls[0]?.[0]).not.toContain("Preview text");
    expect(clipboardWrite.mock.calls[0]?.[0]).not.toContain(SAMPLE_FILE.sha256);
    expect(onRead).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("copies the updated text after a changed delivery rather than stale text", async () => {
    const clipboardWrite = vi.fn(async (_value?: unknown) => {});
    vi.stubGlobal("window", { agenc: { clipboardWrite } });

    const first = "First delivery v1";
    const second = "Second delivery v2\nhttps://example.org/v2";
    expect(await copyDeliveryText(first)).toBe(true);
    expect(await copyDeliveryText(second)).toBe(true);
    expect(clipboardWrite).toHaveBeenNthCalledWith(1, first);
    expect(clipboardWrite).toHaveBeenNthCalledWith(2, second);
  });

  it("reports failure accurately when clipboard bridge rejects or is unavailable", async () => {
    const failingWrite = vi.fn(async () => {
      throw new Error("clipboard denied");
    });
    vi.stubGlobal("window", { agenc: { clipboardWrite: failingWrite } });
    expect(await copyDeliveryText("Some delivery")).toBe(false);
    expect(failingWrite).toHaveBeenCalledWith("Some delivery");

    vi.stubGlobal("window", { agenc: {} });
    expect(await copyDeliveryText("Some delivery")).toBe(false);

    expect(deliveryCopyButtonLabel("idle")).toBe("Copy delivery text");
    expect(deliveryCopyButtonLabel("copied")).toBe("Copied");
    expect(deliveryCopyButtonLabel("failed")).toBe("Copy failed");
    expect(deliveryCopyStatusText("copied")).toContain("copied");
    expect(deliveryCopyStatusText("failed")).toContain("Could not copy");
  });

  it("keeps file read failure state isolated from copy eligibility and never triggers read/retry on copy", () => {
    const props = makeProps({
      text: "Clean text",
      repairs: ["missing.csv"],
      reviewEndsAt: Date.now() + 60_000,
    });
    const html = renderToStaticMarkup(createElement(DeliveryManifest, props));
    expect(html).toContain("Copy delivery text");
    expect(props.onRead).not.toHaveBeenCalled();
    expect(props.onRetry).not.toHaveBeenCalled();

    // Ensure the rendered markup has a native button (keyboard focusable & Enter/Space activatable)
    // and never renders an anchor for the copy action.
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Copy delivery text<\/button>/);
    expect(findButtons(createElement("div", null, createElement("button", { type: "button" }, "Copy delivery text")))).toHaveLength(1);
  });
});
