import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ListingView } from "../src/shared/messageListing.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

vi.stubGlobal("window", { agenc: { platform: "linux" }, location: { search: "" } });
const { ListingRow, SETTINGS_SEARCH_ROWS } = await import("../src/renderer/src/components/SettingsView.js");
const draw = (view: ListingView) => renderToStaticMarkup(createElement(ListingRow, { view }));
const page = { id: "agent1", label: "Pine", state: "off", publish: "first" } as const;

it("explains the usual connection without an extra Market check", () => {
  expect(SETTINGS_SEARCH_ROWS.messages).toContainEqual(expect.objectContaining({
    name: "Account and privacy", desc: expect.stringContaining("Market and your public name use the app's usual connection."),
  }));
  expect(draw({ pages: [], notice: "Try again." })).not.toContain("Check Market");
});

it("draws the searchable switch off and disabled when there is no registration", () => {
  expect(SETTINGS_SEARCH_ROWS.messages).toContainEqual(expect.objectContaining({
    name: "Let others find me", desc: expect.stringContaining("contact code"),
  }));
  const row = draw({ pages: [] });
  expect(row).toContain('data-setting="messages.listing"');
  expect(row).toContain("Offer a service or take a job first.");
  expect(row).toMatch(/<button[^>]*disabled[^>]*role="switch"[^>]*aria-checked="false"/);
});

it("requires a choice for multiple agents, shows pending changes unchecked and counts down", () => {
  const multiple = draw({ pages: [page, { ...page, id: "agent2", label: "Ash" }] });
  expect(multiple).toContain("Choose an agent");
  expect(multiple).not.toContain('data-listing="first"');
  const saving = draw({ pages: [page], busy: true });
  expect(saving).toContain("Saving");
  expect(saving).toContain('aria-checked="false"');
  expect(draw({ pages: [page], busy: true, retryAt: Date.now() + 4200 })).toContain("You can change this again in 5 seconds");
  expect(draw({ pages: [{ ...page, state: "inUse", publish: undefined }] })).toMatch(/another text|in use/i);
});

it("shows confirmed public names, and separate Replace and Remove buttons for a different account", () => {
  const live = draw({ pages: [{ ...page, state: "public", name: "rivers", remove: "second" }] });
  expect(live).toContain("Public as @rivers on Pine");
  expect(live).toContain('aria-checked="true"');
  expect(live).toContain('data-listing="second"');
  const stale = draw({ pages: [{ ...page, state: "other", name: "rivers", remove: "second" }] });
  expect(stale).toMatch(/different|another|does not match/i);
  expect(stale).toContain(">Replace<");
  expect(stale).toContain(">Remove<");
  expect(stale).not.toContain('aria-checked="true"');
});

it("only relays a trusted press on the designated controls while Settings is listening", async () => {
  const { watchMessagesListing } = await import("../src/preload/messageListing.js");
  const invoke = vi.fn(async () => ({ pages: [] }));
  const document = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal("document", document);
  const close = watchMessagesListing({ invoke, on: vi.fn(), removeListener: vi.fn() } as never, vi.fn());
  const press = document.addEventListener.mock.calls.find(([name]) => name === "click")![1];
  const button = { dataset: { listing: "from-main" }, disabled: false };
  const target = { closest: (selector: string) => selector.includes("messages.listing") ? button : null };
  press({ isTrusted: false, target });
  press({ isTrusted: true, target: { closest: () => null } });
  button.disabled = true;
  press({ isTrusted: true, target });
  expect(invoke.mock.calls).toEqual([["agenc:messagesListing"]]);
  button.disabled = false;
  press({ isTrusted: true, target });
  expect(invoke.mock.calls[1]).toEqual(["agenc:messagesListing", "from-main"]);
  close();
  expect(document.removeEventListener).toHaveBeenCalledWith("click", press, true);
});

it("rechecks a stopped Market only with the row visible and stops when Settings closes", async () => {
  const { watchMessagesListing } = await import("../src/preload/messageListing.js");
  vi.useFakeTimers();
  const invoke = vi.fn(async () => ({ pages: [], waitingForMarket: true }));
  const rect = { top: 0, bottom: 80 };
  const document = { hidden: false, documentElement: { clientHeight: 600 }, addEventListener: vi.fn(),
    removeEventListener: vi.fn(), querySelector: () => ({ getBoundingClientRect: () => rect }) };
  vi.stubGlobal("document", document);
  const close = watchMessagesListing({ invoke, on: vi.fn(), removeListener: vi.fn() } as never, vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(10_000);
    expect(invoke).toHaveBeenCalledTimes(2);
    document.hidden = true;
    await vi.advanceTimersByTimeAsync(30_000);
    document.hidden = false;
    rect.top = 800;
    rect.bottom = 880;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(invoke).toHaveBeenCalledTimes(2);
    rect.top = 500;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(invoke).toHaveBeenCalledTimes(3);
    close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(invoke).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

it("makes the contact copy button searchable, copies only on a press and explains an outdated code", async () => {
  expect(SETTINGS_SEARCH_ROWS.messages).toContainEqual(expect.objectContaining({ name: "Copy my contact" }));
  expect(draw({ pages: [{ ...page, state: "other", name: "river" }] })).toContain("contact code");
  const dom = installMiniDom();
  const copy = vi.fn(async () => "Contact copied.");
  dom.window.agenc = { messagesCopyContact: copy };
  const { createRoot } = await import("react-dom/client");
  const { CopyContactRow } = await import("../src/renderer/src/components/SettingsView.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  try {
    await act(async () => root.render(createElement(CopyContactRow)));
    expect(copy).not.toHaveBeenCalled();
    const press = () => buttonNamed(dom, "Copy my contact")!.dispatchEvent(new MiniEvent("click"));
    await act(async () => { press(); });
    expect(copy.mock.calls).toEqual([[]]);
    expect(dom.document.body.textContent).toContain("Contact copied.");
    copy.mockRejectedValueOnce(Error("private diagnostic"));
    await act(async () => { press(); });
    expect(dom.document.body.textContent).toContain("Could not copy your contact.");
    expect(dom.document.body.textContent).not.toMatch(/private diagnostic|Contact copied\./);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("makes the default-off agent switch and new name check searchable in Messages settings", () => {
  expect(SETTINGS_SEARCH_ROWS.messages).toContainEqual(expect.objectContaining({
    name: "Let agents use Messages", desc: expect.stringMatching(/off by default/i),
  }));
  expect(SETTINGS_SEARCH_ROWS.messages).toContainEqual(expect.objectContaining({
    name: "Copy my contact", desc: expect.stringMatching(/name alone/i),
  }));
});

it("shows the native decision and checks again before reporting that agent access is off", async () => {
  const dom = installMiniDom();
  let allowed = false;
  const access = vi.fn(async (value?: boolean): Promise<boolean | null> => {
    if (value !== undefined) allowed = value;
    return allowed;
  });
  dom.window.agenc = { messagesAgents: access };
  const { createRoot } = await import("react-dom/client");
  const { MessagesAgentsRow } = await import("../src/renderer/src/components/SettingsView.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  try {
    await act(async () => root.render(createElement(MessagesAgentsRow)));
    const toggle = dom.document.querySelectorAll("button").find(b => b.getAttribute("role") === "switch")!;
    const press = () => act(async () => { toggle.dispatchEvent(new MiniEvent("click")); });
    expect(toggle.getAttribute("aria-label")).toBe("Let agents use Messages");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    access.mockResolvedValueOnce(false); // Cancel
    await press();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await press();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    access.mockResolvedValueOnce(null); // The window lost focus before the change.
    await press();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(dom.document.body.textContent).toContain("Could not save your choice");
    await press();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(access.mock.calls).toEqual([[], [true], [true], [false], [], [false]]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("points to Replace for an old code even before choosing a marketplace agent", () => {
  const old = { ...page, state: "other", name: "rivers", oldCode: true } as const;
  for (const pages of [[old], [old, { ...page, id:"agent2", label:"Ash" }]]) {
    const row = draw({ pages });
    expect(row).toMatch(/Pine[^<]*old contact code[^<]*Replace/);
  }
  expect(draw({ pages: [old] })).toContain(">Replace<");
});
