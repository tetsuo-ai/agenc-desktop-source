import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

// The real GitSettings, mounted in a minimal DOM so its effects run. The
// Settings view mounts it on every visit to the Git section.

interface Identity { readonly name: string; readonly email: string }
interface GitHub { readonly installed: boolean; readonly account?: string }

const deferred = <T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: Error): void } => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

let dom: MiniDom;
let actual: Identity;
let githubStatus: ReturnType<typeof vi.fn<() => Promise<GitHub>>>;
let gitConfig: ReturnType<typeof vi.fn<() => Promise<Identity>>>;
let gitConfigSet: ReturnType<typeof vi.fn<(name: string, email: string) => Promise<void>>>;

beforeEach(() => {
  vi.resetModules();
  // Only the clock is fake; React and the fixtures keep real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-24T12:00:00Z"));
  dom = installMiniDom();
  actual = { name: "Fixture", email: "fixture@example.test" };
  githubStatus = vi.fn(async () => ({ installed: true, account: "fixture-account" }));
  gitConfig = vi.fn(async () => ({ ...actual }));
  gitConfigSet = vi.fn(async (name: string, email: string) => { actual = { name, email }; });
  // "browser" keeps the per-project editor out of this view.
  dom.window.agenc = { platform: "browser", githubStatus, gitConfig, gitConfigSet };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** One visit to Settings > Git; `leave` unmounts it as switching sections does. */
async function visit(): Promise<{ readonly leave: () => Promise<void> }> {
  const { createRoot } = await import("react-dom/client");
  const { GitSettings } = await import("../src/renderer/src/components/GitSettings.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(GitSettings, { onSignIn: () => {} })); });
  return { leave: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

/** What the app prefetches at start: the GitHub status and the identity. */
async function prefetch(): Promise<void> {
  const data = await import("../src/renderer/src/settingsData.js");
  await data.refreshGitHubData();
  await data.refreshGitIdentityData();
}

const later = (ms: number): void => { vi.setSystemTime(Date.now() + ms); };
const text = (): string => dom.document.querySelector(".git-settings")?.textContent ?? "";
const nameInput = (): MiniElement & { value?: string } => dom.document.querySelector('input[aria-label="Git name"]')!;
const enabled = (label: string): boolean => {
  const button = buttonNamed(dom, label);
  if (button === undefined) throw new Error(`No ${label} button`);
  return !button.hasAttribute("disabled");
};
const busy = /Refreshing…|Checking GitHub…|Loading…|Saving…/u;
const placeholders = (): string[] =>
  dom.document.querySelectorAll("input").map(node => node.getAttribute("placeholder") ?? "");

describe("Settings > Git revisits", () => {
  it("loads with a busy state only when nothing is cached, and reads nothing on a visit within 60 seconds", async () => {
    const status = deferred<GitHub>(), identity = deferred<Identity>();
    githubStatus.mockImplementationOnce(() => status.promise);
    gitConfig.mockImplementationOnce(() => identity.promise);
    const first = await visit();
    expect(text()).toContain("Checking GitHub…");
    expect(buttonNamed(dom, "Refreshing…")).toBeDefined();
    expect(placeholders()).toEqual(["Loading…", "Loading…"]);
    await act(async () => {
      status.resolve({ installed: true, account: "fixture-account" });
      identity.resolve({ name: "Fixture", email: "fixture@example.test" });
    });
    expect(text()).toContain("Signed in as fixture-account");
    expect(nameInput().value).toBe("Fixture");
    await first.leave();

    later(30_000);
    // Any read on this visit would hang and keep a busy state on screen.
    githubStatus.mockImplementation(() => new Promise(() => {}));
    gitConfig.mockImplementation(() => new Promise(() => {}));
    const second = await visit();
    expect(text()).toContain("Signed in as fixture-account");
    expect(nameInput().value).toBe("Fixture");
    expect(text()).not.toMatch(busy);
    expect(enabled("Refresh")).toBe(true);
    expect(githubStatus).toHaveBeenCalledTimes(1);
    expect(gitConfig).toHaveBeenCalledTimes(1);
    await second.leave();
  });

  it("reads again quietly on a visit after 60 seconds and shows a changed result in place", async () => {
    await prefetch();
    later(61_000);
    const status = deferred<GitHub>(), identity = deferred<Identity>();
    githubStatus.mockImplementationOnce(() => status.promise);
    gitConfig.mockImplementationOnce(() => identity.promise);
    const again = await visit();
    expect(githubStatus).toHaveBeenCalledTimes(2);
    expect(gitConfig).toHaveBeenCalledTimes(2);
    // The cached result shows while the read runs, with nothing busy.
    expect(text()).toContain("Signed in as fixture-account");
    expect(nameInput().value).toBe("Fixture");
    expect(text()).not.toMatch(busy);
    expect(enabled("Refresh")).toBe(true);

    await act(async () => {
      status.resolve({ installed: true, account: "second-account" });
      identity.resolve({ name: "Second", email: "second@example.test" });
    });
    expect(text()).toContain("Signed in as second-account");
    expect(nameInput().value).toBe("Second");
    expect(text()).not.toMatch(busy);
    await again.leave();
  });

  it("keeps the busy state for Refresh, on a fresh visit and while a quiet read runs", async () => {
    await prefetch();
    later(5_000);
    const fresh = await visit();
    expect(githubStatus).toHaveBeenCalledTimes(1);
    const status = deferred<GitHub>();
    githubStatus.mockImplementationOnce(() => status.promise);
    await act(async () => { buttonNamed(dom, "Refresh")!.dispatchEvent(new MiniEvent("click")); });
    expect(enabled("Refreshing…")).toBe(false);
    expect(githubStatus).toHaveBeenCalledTimes(2);
    await act(async () => { status.resolve({ installed: true, account: "fixture-account" }); });
    expect(enabled("Refresh")).toBe(true);
    await fresh.leave();

    later(61_000);
    const quiet = deferred<GitHub>();
    githubStatus.mockImplementationOnce(() => quiet.promise);
    const stale = await visit();
    expect(text()).not.toMatch(busy);
    // Refresh joins the read already under way instead of starting another.
    await act(async () => { buttonNamed(dom, "Refresh")!.dispatchEvent(new MiniEvent("click")); });
    expect(enabled("Refreshing…")).toBe(false);
    expect(githubStatus).toHaveBeenCalledTimes(3);
    await act(async () => { quiet.resolve({ installed: true, account: "fixture-account" }); });
    expect(enabled("Refresh")).toBe(true);
    await stale.leave();
  });

  it("retries a failed GitHub check quietly on the next visit, even within 60 seconds", async () => {
    githubStatus.mockRejectedValueOnce(new Error("gh could not reach GitHub"));
    await prefetch();
    later(10_000);
    const retry = deferred<GitHub>();
    githubStatus.mockImplementationOnce(() => retry.promise);
    const again = await visit();
    expect(githubStatus).toHaveBeenCalledTimes(2);
    expect(text()).toContain("GitHub status unavailable");
    expect(text()).not.toMatch(busy);
    await act(async () => { retry.resolve({ installed: true, account: "fixture-account" }); });
    expect(text()).toContain("Signed in as fixture-account");
    expect(text()).not.toContain("GitHub status unavailable");
    await again.leave();
  });

  it("saves during the quiet read after it lands, so the saved values stay", async () => {
    await prefetch();
    later(61_000);
    const identity = deferred<Identity>();
    gitConfig.mockImplementationOnce(() => identity.promise);
    const again = await visit();
    await act(async () => {
      const input = nameInput();
      input.value = "Saved name";
      input.dispatchEvent(new MiniEvent("input"));
    });
    await act(async () => { dom.document.querySelector("form")!.dispatchEvent(new MiniEvent("submit")); });
    expect(buttonNamed(dom, "Saving…")).toBeDefined();
    expect(gitConfigSet).not.toHaveBeenCalled();
    // The quiet read answers with the values from before the save.
    await act(async () => { identity.resolve({ name: "Fixture", email: "fixture@example.test" }); });
    expect(gitConfigSet).toHaveBeenCalledWith("Saved name", "fixture@example.test");
    expect(text()).toContain("Identity saved and verified.");
    expect(nameInput().value).toBe("Saved name");
    await again.leave();
  });
});
