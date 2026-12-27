import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniElement } from "../../../../../tests/helpers/mini-dom.js";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { DeliveryManifest, type DeliveryManifestProps } from "./DeliveryManifest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const fileA: DeliveryFile = {
  name: "report.csv",
  type: "text/csv",
  bytes: 128,
  sha256: "a".repeat(64),
};

const fileB: DeliveryFile = {
  name: "summary.txt",
  type: "text/plain",
  bytes: 64,
  sha256: "b".repeat(64),
};

const fileC: DeliveryFile = {
  name: "revised.txt",
  type: "text/plain",
  bytes: 96,
  sha256: "c".repeat(64),
};

function fileRows(dom: ReturnType<typeof installMiniDom>): MiniElement[] {
  return dom.document.querySelectorAll("li");
}

function buttonIn(el: MiniElement, label: string): MiniElement | undefined {
  return el.querySelectorAll("button").find(b => b.textContent.trim() === label);
}

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function baseProps(overrides: Partial<DeliveryManifestProps> = {}): DeliveryManifestProps {
  return {
    text: "Delivery summary",
    files: [fileA, fileB],
    repairs: [],
    verified: true,
    reviewEndsAt: null,
    onRetry: vi.fn(),
    onRead: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("DeliveryManifest Copy SHA-256", () => {
  it("copies only each verified file's full digest, shows feedback beside that file, keeps file opening intact, and resets when delivery changes", async () => {
    const dom = installMiniDom();
    const clipboardWrite = vi.fn(async (_value: string) => {});
    dom.window.agenc = { clipboardWrite };
    const onRead = vi.fn(async () => {});
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);

    try {
      await act(async () => {
        root.render(createElement(DeliveryManifest, baseProps({ onRead })));
      });

      const [rowA, rowB] = fileRows(dom);
      expect(rowA).toBeDefined();
      expect(rowB).toBeDefined();

      // Copy first file's digest.
      await act(async () => {
        buttonIn(rowA!, "Copy SHA-256")!.dispatchEvent(new MiniEvent("click"));
      });
      await flush();

      expect(clipboardWrite).toHaveBeenCalledTimes(1);
      expect(clipboardWrite).toHaveBeenNthCalledWith(1, fileA.sha256);
      expect(rowA!.textContent).toContain("SHA-256 copied.");
      expect(rowB!.textContent).not.toContain("SHA-256 copied.");
      expect(onRead).not.toHaveBeenCalled();

      // Copy second file's digest.
      await act(async () => {
        buttonIn(rowB!, "Copy SHA-256")!.dispatchEvent(new MiniEvent("click"));
      });
      await flush();

      expect(clipboardWrite).toHaveBeenCalledTimes(2);
      expect(clipboardWrite).toHaveBeenNthCalledWith(2, fileB.sha256);
      expect(rowB!.textContent).toContain("SHA-256 copied.");
      expect(onRead).not.toHaveBeenCalled();

      // File opening remains intact.
      await act(async () => {
        buttonIn(rowA!, fileA.name)!.dispatchEvent(new MiniEvent("click"));
      });
      await flush();
      expect(onRead).toHaveBeenCalledTimes(1);
      expect(onRead).toHaveBeenCalledWith(fileA);
      expect(clipboardWrite).toHaveBeenCalledTimes(2);

      // Changing the delivery resets copy feedback.
      await act(async () => {
        root.render(createElement(DeliveryManifest, baseProps({
          text: "Revised delivery",
          files: [fileC],
          onRead,
        })));
      });
      await flush();

      const [rowC] = fileRows(dom);
      expect(rowC).toBeDefined();
      expect(rowC!.textContent).not.toContain("SHA-256 copied.");
      expect(rowC!.textContent).not.toContain("Could not copy SHA-256.");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("shows failure feedback beside the file when clipboard write rejects and resets on delivery change", async () => {
    const dom = installMiniDom();
    const writeText = vi.fn(async (value: string) => {
      if (value === fileB.sha256) throw new Error("Write permission denied");
    });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);

    try {
      await act(async () => {
        root.render(createElement(DeliveryManifest, baseProps()));
      });

      const [rowA, rowB] = fileRows(dom);

      // First file succeeds via navigator.clipboard.writeText fallback.
      await act(async () => {
        buttonIn(rowA!, "Copy SHA-256")!.dispatchEvent(new MiniEvent("click"));
      });
      await flush();
      expect(writeText).toHaveBeenNthCalledWith(1, fileA.sha256);
      expect(rowA!.textContent).toContain("SHA-256 copied.");
      expect(rowB!.textContent).not.toContain("Could not copy SHA-256.");

      // Second file rejects and shows failure beside only that file.
      await act(async () => {
        buttonIn(rowB!, "Copy SHA-256")!.dispatchEvent(new MiniEvent("click"));
      });
      await flush();
      expect(writeText).toHaveBeenNthCalledWith(2, fileB.sha256);
      expect(rowB!.textContent).toContain("Could not copy SHA-256.");
      expect(rowB!.textContent).not.toContain("SHA-256 copied.");
      expect(rowA!.textContent).toContain("SHA-256 copied.");

      // Changing delivery clears the failure feedback.
      await act(async () => {
        root.render(createElement(DeliveryManifest, baseProps({
          text: "Next delivery",
          files: [fileA, fileB],
        })));
      });
      await flush();
      const [nextA, nextB] = fileRows(dom);
      expect(nextA!.textContent).not.toContain("SHA-256 copied.");
      expect(nextB!.textContent).not.toContain("Could not copy SHA-256.");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("does not render Copy SHA-256 buttons when delivery is unverified", async () => {
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);

    try {
      await act(async () => {
        root.render(createElement(DeliveryManifest, baseProps({ verified: false })));
      });
      expect(dom.document.querySelectorAll("button").some(b => b.textContent.includes("Copy SHA-256"))).toBe(false);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
