import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliveryManifest, deliveryTotalsWords, exactBytesWords, fileCountWords, readableBytesWords } from "../src/renderer/src/components/market/DeliveryManifest.js";
import { installMiniDom, type MiniDom } from "./helpers/mini-dom.js";
import type { DeliveryFile } from "../src/vendor/agenc-wallet/delivery-files.js";

const file = (name: string, bytes: number, extra: Partial<DeliveryFile> = {}): DeliveryFile => ({
  name, bytes, type: "text/plain", sha256: "1".repeat(64), ...extra,
});

type Props = Parameters<typeof DeliveryManifest>[0];
const props = (files: readonly DeliveryFile[], extra: Partial<Props> = {}): Props => ({
  text: null, files, repairs: [], verified: true, reviewEndsAt: null, onRetry: () => {}, onRead: async () => {}, ...extra,
});
const html = (files: readonly DeliveryFile[], extra: Partial<Props> = {}) => renderToStaticMarkup(createElement(DeliveryManifest, props(files, extra)));
const summaryOf = (markup: string) => /<p class="market-files-summary">([^<]*)<\/p>/u.exec(markup)?.[1] ?? null;

let dom: MiniDom;
const roots: Array<{ unmount: () => void }> = [];

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
});
afterEach(async () => {
  const mounted = roots.splice(0);
  await act(async () => { for (const root of mounted) root.unmount(); });
  vi.unstubAllGlobals();
});

describe("delivery file totals above the verified file list", () => {
  it("shows zero bytes with a correct plural and no readable unit", () => {
    expect(fileCountWords(0)).toBe("0 files");
    expect(fileCountWords(1)).toBe("1 file");
    expect(exactBytesWords(0)).toBe("0 bytes");
    expect(exactBytesWords(1)).toBe("1 byte");
    expect(readableBytesWords(0)).toBeNull();
    expect(readableBytesWords(1)).toBeNull();
    expect(deliveryTotalsWords([file("empty.txt", 0)])).toBe("1 file · 0 bytes");
    expect(summaryOf(html([file("empty.txt", 0)]))).toBe("1 file · 0 bytes");
  });

  it("uses singular file and byte labels for one file of one byte", () => {
    expect(summaryOf(html([file("tiny.txt", 1)]))).toBe("1 file · 1 byte");
    expect(summaryOf(html([file("small.txt", 512)]))).toBe("1 file · 512 bytes");
  });

  it("shows the count and exact sum for several files, with a readable unit", () => {
    const files = [file("a.txt", 1024), file("b.txt", 512), file("c.txt", 1536)];
    expect(deliveryTotalsWords(files)).toBe("3 files · 3,072 bytes (3 KB)");
    const markup = html(files);
    expect(summaryOf(markup)).toBe("3 files · 3,072 bytes (3 KB)");
    // Above the list, never inside it.
    expect(markup.indexOf("market-files-summary")).toBeLessThan(markup.indexOf("<ul class=\"market-files\""));
    expect(readableBytesWords(1536)).toBe("1.5 KB");
    expect(readableBytesWords(1024 * 1024)).toBe("1 MB");
    expect(readableBytesWords(1024 * 1024 * 1024 + 512 * 1024 * 1024)).toBe("1.5 GB");
    expect(summaryOf(html([file("big.txt", 1_048_576), file("more.txt", 2_097_152)]))).toBe("2 files · 3,145,728 bytes (3 MB)");
  });

  it("does not count preview text toward the bytes", () => {
    const files = [file("notes.txt", 42)];
    const previews = new Map([[files[0]!.name, "x".repeat(100_000)]]);
    expect(summaryOf(html(files, { previews }))).toBe("1 file · 42 bytes");
  });

  it("updates the totals when the file list changes", async () => {
    const { createRoot } = await import("react-dom/client");
    const { DeliveryManifest: Manifest } = await import("../src/renderer/src/components/market/DeliveryManifest.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    roots.push(root);
    const show = (files: readonly DeliveryFile[]) => act(async () => { root.render(createElement(Manifest, props(files))); });
    await show([file("one.txt", 10)]);
    expect(container.querySelector(".market-files-summary")?.textContent).toBe("1 file · 10 bytes");
    await show([file("one.txt", 10), file("two.txt", 1024), file("three.txt", 1024)]);
    expect(container.querySelector(".market-files-summary")?.textContent).toBe("3 files · 2,058 bytes (2 KB)");
    await show([]);
    expect(container.querySelector(".market-files-summary")).toBeNull();
  });

  it("hides the summary for empty and unverified lists", () => {
    expect(html([])).not.toContain("market-files-summary");
    expect(summaryOf(html([]))).toBeNull();
    const unverified = html([file("a.txt", 1024), file("b.txt", 1024)], { verified: false });
    expect(unverified).not.toContain("market-files-summary");
    expect(unverified).not.toContain("market-files");
    expect(unverified).toContain("The current delivery could not be verified.");
    expect(unverified).toContain("Retry");
  });

  it("leaves the repair list and verified file rows unchanged", () => {
    const markup = html([file("a.txt", 1024)], { repairs: ["a.txt"] });
    expect(markup).toContain("<h4>Files to repair</h4><ul><li>a.txt</li></ul>");
    expect(markup).toContain("<button type=\"button\" class=\"market-link market-file-name\">a.txt</button>");
    expect(markup).toContain("1,024 bytes · text/plain");
    expect(markup).not.toContain("Retry");
  });
});
