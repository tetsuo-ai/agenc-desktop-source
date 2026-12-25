import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DeliveryManifest,
  checksumCopyButtonLabel,
  checksumCopyStatusText,
  copyChecksum,
  type DeliveryManifestProps,
} from "./DeliveryManifest.js";

const FILE_A = { name: "report.txt", type: "text/plain", bytes: 120, sha256: "a".repeat(64) };
const FILE_B = { name: "data.csv", type: "text/csv", bytes: 2048, sha256: "b3".repeat(32) };

function makeProps(overrides: Partial<DeliveryManifestProps> = {}): DeliveryManifestProps {
  return {
    text: "Delivery summary",
    files: [FILE_A, FILE_B],
    previews: new Map([[FILE_A.name, "Preview of report"]]),
    repairs: [],
    verified: true,
    reviewEndsAt: null,
    onRetry: vi.fn(),
    onRead: vi.fn(async () => {}),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("copy checksum of a verified delivery file", () => {
  it("shows a separate button per file with the file name in its accessible label, and copies nothing on render", () => {
    const clipboardWrite = vi.fn(async () => {});
    vi.stubGlobal("window", { agenc: { clipboardWrite } });
    const html = renderToStaticMarkup(createElement(DeliveryManifest, makeProps()));
    expect(html).toContain('aria-label="Copy checksum of report.txt"');
    expect(html).toContain('aria-label="Copy checksum of data.csv"');
    expect((html.match(/class="market-link market-copy-checksum"/g) ?? []).length).toBe(2);
    expect(html).toMatch(/<button type="button"[^>]*market-copy-checksum/);
    expect(clipboardWrite).not.toHaveBeenCalled();
    // Existing file details and previews stay.
    expect(html).toContain(FILE_A.sha256);
    expect(html).toContain(FILE_B.sha256);
    expect(html).toContain("Preview of report");
  });

  it("copies only the exact displayed checksum of the chosen file through the app clipboard bridge", async () => {
    const clipboardWrite = vi.fn(async (_value: string) => {});
    vi.stubGlobal("window", { agenc: { clipboardWrite } });
    expect(await copyChecksum(FILE_B.sha256)).toBe(true);
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    expect(clipboardWrite).toHaveBeenCalledWith(FILE_B.sha256);
    expect(await copyChecksum(FILE_A.sha256)).toBe(true);
    expect(clipboardWrite).toHaveBeenNthCalledWith(2, FILE_A.sha256);
  });

  it("reports clipboard failure, a missing bridge and a throwing bridge accurately", async () => {
    const failing = vi.fn(async () => { throw new Error("denied"); });
    vi.stubGlobal("window", { agenc: { clipboardWrite: failing } });
    expect(await copyChecksum(FILE_A.sha256)).toBe(false);
    vi.stubGlobal("window", { agenc: {} });
    expect(await copyChecksum(FILE_A.sha256)).toBe(false);
    expect(await copyChecksum(FILE_A.sha256, null)).toBe(false);
    expect(checksumCopyStatusText("copied")).toBe("Checksum copied.");
    expect(checksumCopyStatusText("failed")).toBe("Could not copy checksum.");
    expect(checksumCopyStatusText("idle")).toBe("");
    expect(checksumCopyButtonLabel("data.csv")).toBe("Copy checksum of data.csv");
  });

  it("shows no checksum copy button for an unverified manifest", () => {
    const html = renderToStaticMarkup(createElement(DeliveryManifest, makeProps({ verified: false })));
    expect(html).not.toContain("Copy checksum");
    expect(html).toContain("could not be verified");
  });

  it("never reads a file, retries or opens anything when copying a checksum", async () => {
    const onRead = vi.fn(async () => {});
    const onRetry = vi.fn();
    const open = vi.fn();
    const clipboardWrite = vi.fn(async () => {});
    vi.stubGlobal("window", { agenc: { clipboardWrite }, open });
    const props = makeProps({ onRead, onRetry, repairs: ["missing.txt"] });
    const html = renderToStaticMarkup(createElement(DeliveryManifest, props));
    expect(html).toContain("Files to repair");
    await copyChecksum(FILE_A.sha256);
    expect(onRead).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(props.onRead).toBe(onRead);
  });
});
