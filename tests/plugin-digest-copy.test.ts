import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

const digest = "sha256:" + "a".repeat(64);
const settings = {
  pluginId: "example", schema: { label: { type: "string" as const, title: "Label" } },
  values: {}, sensitiveSet: {}, needsSetup: [],
};
const getSettings = vi.fn(async () => settings);
const unexpected = vi.fn(async () => settings);
const writeText = vi.fn(async (_text: string) => {});
let dom: MiniDom;
let root: Root;
let render: (payloadDigest: string) => Promise<void>;
const button = () => dom.document.querySelector('button[aria-label="Copy full payload digest"]')!;
const status = () => button().parentElement!.querySelector('[role="status"][aria-label="Payload digest"]')?.textContent;
const click = () => { button().dispatchEvent(new MiniEvent("click")); };

beforeEach(async () => {
  dom = installMiniDom();
  vi.stubGlobal("navigator", { userAgent: "test", clipboard: { writeText } });
  vi.stubGlobal("fetch", unexpected);
  dom.document.addEventListener("submit", unexpected);
  const { createRoot } = await import("react-dom/client");
  const { PluginDetailView } = await import("../src/renderer/src/components/plugins/PluginDetailView.js");
  root = createRoot(dom.document.body as unknown as Element);
  render = async payloadDigest => {
    await act(async () => root.render(createElement(PluginDetailView, {
      plugin: { id: "example", name: "Example", description: "Test plugin", source: "Local",
        scope: "public", category: "Featured", icon: "agenc", installed: true, enabled: true, payloadDigest },
      busy: false, onBack: unexpected, onInstall: unexpected, onTry: unexpected, onUninstall: unexpected,
      settingsSupported: true, onSettingsGet: getSettings, onSettingsSet: unexpected, onSettingsReset: unexpected,
    })));
  };
  await render(digest);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(getSettings).toHaveBeenCalledOnce();
  expect(unexpected).not.toHaveBeenCalled();
});

it("confirms one full digest write only after it succeeds", async () => {
  vi.useFakeTimers();
  const write = Promise.withResolvers<void>();
  writeText.mockReturnValueOnce(write.promise);
  const copy = button();
  expect(copy.getAttribute("type")).toBe("button");
  expect(copy.getAttribute("title")).toBe(digest);
  expect(copy.textContent).toBe("sha256:aaaaaaaaaaaa… Copy");
  copy.focus();
  await act(async () => { click(); click(); });
  expect(writeText).toHaveBeenCalledExactlyOnceWith(digest);
  expect(copy.getAttribute("aria-disabled")).toBe("true");
  expect(copy.textContent).toContain("Copying…");
  expect(status()).toBe("Copying…");
  await act(async () => write.resolve());
  expect(copy.getAttribute("aria-disabled")).toBe("false");
  expect(copy.textContent).toContain("Copied");
  expect(status()).toBe("Copied");
  expect(dom.document.activeElement).toBe(copy);
  expect(buttonNamed(dom, "Copy link")).toBeDefined();
  await act(async () => { vi.advanceTimersByTime(1600); });
  expect(copy.textContent).toBe("sha256:aaaaaaaaaaaa… Copy");
  expect(status()).toBe("");
});

it("reports a rejected write and lets the user retry", async () => {
  writeText.mockRejectedValueOnce(new Error("Denied"));
  await act(async () => click());
  expect(status()).toBe("Copy failed");
  expect(button().textContent).toContain("Copy failed");
  await act(async () => click());
  expect(writeText.mock.calls).toEqual([[digest], [digest]]);
  expect(status()).toBe("Copied");
});

it("replaces a previous success with failure when the clipboard is unavailable", async () => {
  await act(async () => click());
  expect(status()).toBe("Copied");
  vi.stubGlobal("navigator", {});
  await act(async () => click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(digest);
  expect(status()).toBe("Copy failed");
  expect(button().textContent).not.toContain("Copied");
});

it("ignores a late desktop write when the full digest changes behind the same label", async () => {
  const previous = Promise.withResolvers<void>();
  const clipboardWrite = vi.fn().mockReturnValueOnce(previous.promise).mockRejectedValueOnce(new Error("Denied"));
  dom.window.agenc = { clipboardWrite };
  await act(async () => click());
  const next = digest.slice(0, -1) + "b";
  await render(next);
  expect(status()).toBe("");
  await act(async () => click());
  await act(async () => previous.resolve());
  expect(clipboardWrite.mock.calls).toEqual([[digest], [next]]);
  expect(writeText).not.toHaveBeenCalled();
  expect(status()).toBe("Copy failed");
});
