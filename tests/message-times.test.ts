// Show message times (Settings > Appearance): off, the chat look dates the
// first message and any after a 30 minute pause, as before; on, every sent
// message gets the same time line, from its own turn's time.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WireChatTurn } from "../src/shared/chatTurn.js";
import type { ChatTurn } from "../src/renderer/src/turnModel.js";

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
};
// Any bridge method a component asks for during a render answers nothing.
const agenc = new Proxy({ platform: "darwin", timeline: true, whisper: {}, gitWorkflowGet: async () => null } as Record<string, unknown>, {
  get: (target, name: string) => (name in target ? target[name] : async () => undefined),
});
vi.stubGlobal("window", {
  agenc,
  location: { search: "" },
  localStorage: storage,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
vi.stubGlobal("localStorage", storage);

const { Transcript } = await import("../src/renderer/src/components/Transcript.js");
const { TURN_TIME_PAUSE, turnTimes } = await import("../src/renderer/src/components/timeline/TurnTime.js");
const { timelineStepTitle } = await import("../src/renderer/src/components/TimelineWork.js");
const { outsideTurnView } = await import("../src/renderer/src/outsideTurns.js");
const { loadSettings, saveSettings } = await import("../src/renderer/src/settings.js");
const { SECTIONS, SettingsView, settingsSearchEntries } = await import("../src/renderer/src/components/SettingsView.js");
const { searchSettings } = await import("../src/renderer/src/settingsSearch.js");

const at = (day: number, hour: number, minute: number): number => new Date(2026, 10, day, hour, minute).getTime();

const turn = (id: string, startedAt: number | undefined, endedAt: number | undefined, extra: Partial<ChatTurn> = {}): ChatTurn => ({
  id, source: "core", usage: { mark: "missing" }, parts: [], span: [], running: false, lastItemId: id,
  user: { kind: "user", id: `user-${id}`, text: id },
  ...(startedAt !== undefined ? { startedAt } : {}), ...(endedAt !== undefined ? { endedAt } : {}), ...extra,
});

// Four messages a few minutes apart, then one the next day.
const chat = [
  turn("a", at(17, 9, 5), at(17, 9, 6)),
  turn("b", at(17, 9, 8), at(17, 9, 9)),
  turn("c", at(17, 9, 20), at(17, 9, 21)),
  turn("d", at(17, 9, 40), at(17, 9, 41)),
  turn("e", at(18, 12, 17), at(18, 12, 18)),
];

describe("turnTimes with Show message times", () => {
  it("off: the first message and the one after a pause, as before", () => {
    expect([...turnTimes(chat)]).toEqual([["user-a", at(17, 9, 5)], ["user-e", at(18, 12, 17)]]);
    expect([...turnTimes(chat, { every: false })]).toEqual([...turnTimes(chat)]);
  });

  it("on: every sent message, each with its own turn's time", () => {
    expect([...turnTimes(chat, { every: true })]).toEqual(chat.map(entry => [entry.user!.id, entry.startedAt]));
  });

  it("on: a chat loaded in parts dates each part by its messages, not by where they sit", () => {
    const whole = turnTimes(chat, { every: true });
    const earlier = turnTimes(chat.slice(0, 2), { every: true });
    const later = turnTimes(chat.slice(2), { every: true, continued: true });
    expect(new Map([...earlier, ...later])).toEqual(whole);
    // Off, the later part's first message is not the chat's first, and came 11 minutes after the turn before it.
    expect([...turnTimes(chat.slice(2), { continued: true })]).toEqual([["user-e", at(18, 12, 17)]]);
  });

  it("on: the message being sent keeps its time while its turn runs, and the earlier ones keep theirs", () => {
    const sending = turn("f", undefined, undefined, { running: true });
    const live = at(18, 12, 20);
    const running = turnTimes([...chat, sending], { every: true, live });
    expect(running.get("user-f")).toBe(live);
    for (const entry of chat) expect(running.get(entry.user!.id)).toBe(entry.startedAt);
    // Once the turn reports its start, that is its time.
    const started = turnTimes([...chat, { ...sending, startedAt: at(18, 12, 21) }], { every: true, live });
    expect(started.get("user-f")).toBe(at(18, 12, 21));
    // Right after the previous turn: on still gives it a line; off does not.
    const soon = turn("g", at(18, 12, 18) + 60_000, undefined, { running: true });
    expect(turnTimes([...chat, soon], { every: true }).has("user-g")).toBe(true);
    expect(turnTimes([...chat, soon]).has("user-g")).toBe(false);
    expect(turnTimes([...chat, turn("h", at(18, 12, 18) + TURN_TIME_PAUSE, undefined)]).has("user-h")).toBe(true);
  });

  it("on: still never guesses a time the app was not told", () => {
    const times = turnTimes([turn("a", undefined, undefined), turn("b", at(17, 9, 8), undefined)], { every: true });
    expect([...times]).toEqual([["user-b", at(17, 9, 8)]]);
    // Not running: the live time is not this turn's.
    expect(turnTimes([turn("a", undefined, undefined)], { every: true, live: at(17, 9, 9) }).size).toBe(0);
  });
});

describe("the transcript with Show message times", () => {
  const wire: WireChatTurn[] = ["c1", "c2", "c3"].map((id, index) => ({
    id: `t-${id}`, source: "outside", agent: { kind: "claude-code" }, startedAt: at(17, 9, 5 + index * 4), endedAt: at(17, 9, 6 + index * 4),
    end: { state: "done" }, usage: { mark: "missing" }, parts: [
      { id: `user-${id}`, type: "message", role: "user", text: `Message ${id}`, final: true },
      { id: `a-${id}`, type: "message", role: "agent", text: "Done.", final: true }],
  }));
  const view = outsideTurnView(wire, false, timelineStepTitle);
  const props = { items: view.items, streaming: false, sessionKey: "s1", cwd: "/w", turnStartedAt: 0, timeline: true, timelineTurns: view.turns };

  it("off draws exactly what it drew before", () => {
    const before = renderToStaticMarkup(createElement(Transcript, props));
    expect(renderToStaticMarkup(createElement(Transcript, { ...props, showMessageTimes: false }))).toBe(before);
    expect(before.match(/class="tl-turn-time"/g)).toHaveLength(1);
  });

  it("on draws one time line right above each sent message, in the same format", () => {
    const on = renderToStaticMarkup(createElement(Transcript, { ...props, showMessageTimes: true }));
    expect(on.match(/class="tl-turn-time"/g)).toHaveLength(3);
    wire.forEach((entry, index) => {
      const message = on.indexOf(`<div class="msg-user-wrap" data-item-id="user-c${index + 1}"`);
      const line = on.lastIndexOf('<time class="tl-turn-time"', message);
      expect(on.slice(line, message)).toMatch(new RegExp(`^<time class="tl-turn-time" dateTime="${new Date(entry.startedAt!).toISOString()}">[^<]+</time>$`));
    });
  });

  it("on, below earlier parts of the chat, still dates every message", () => {
    const history = createElement("div", { key: "earlier", className: "previous-chat-segment" });
    const off = renderToStaticMarkup(createElement(Transcript, { ...props, history: [history] }));
    expect(off).not.toContain("tl-turn-time");
    const on = renderToStaticMarkup(createElement(Transcript, { ...props, history: [history], showMessageTimes: true }));
    expect(on.match(/class="tl-turn-time"/g)).toHaveLength(3);
  });
});

describe("the Show message times setting", () => {
  beforeEach(() => { stored.clear(); });

  it("is off by default and saved under its own key", () => {
    expect(loadSettings().showMessageTimes).toBe(false);
    expect(saveSettings({ ...loadSettings(), showMessageTimes: true })).toBe(true);
    expect(stored.get("agenc-desktop:show-message-times")).toBe("1");
    expect(loadSettings().showMessageTimes).toBe(true);
    expect(saveSettings({ ...loadSettings(), showMessageTimes: false })).toBe(true);
    expect(stored.get("agenc-desktop:show-message-times")).toBe("0");
    expect(loadSettings().showMessageTimes).toBe(false);
  });

  it("is found by Settings search", () => {
    const index = settingsSearchEntries(SECTIONS);
    for (const query of ["message times", "show message times", "timestamps"]) {
      expect(searchSettings(index, query).map(entry => entry.key)[0], query).toBe("appearance.messageTimes");
    }
  });

  it("is a switch in Appearance that shows the saved choice", () => {
    const draw = (showMessageTimes: boolean): string => renderToStaticMarkup(createElement(SettingsView, {
      initialSection: "appearance",
      snapshot: { status: "connected", sessions: [], agents: [], providers: [], activeTurns: [], pendingPermissions: [], pendingElicitations: [] },
      settings: { ...loadSettings(), showMessageTimes },
      avatarChoice: { kind: "default", index: 0 },
      onChangeSettings: () => {}, onChangeAvatar: () => {},
      onReconnect: async () => {}, onReloadDaemon: async () => {}, projectCwd: "/fixture/project",
      onOpenPlugins: () => {}, onBack: () => {},
      openaiAuthMode: null, openaiAuthModeKnown: true, credentialGeneration: 0, openaiCredentialGeneration: 0,
      onProviderCredentialChanged: () => {}, onOpenAiAuthRefresh: async () => {},
    } as never));
    const switchOf = (markup: string): string | undefined => markup.match(/<button[^>]*aria-label="Show message times"[^>]*>/)?.[0];
    expect(switchOf(draw(false))).toContain('aria-checked="false"');
    expect(switchOf(draw(true))).toContain('aria-checked="true"');
    expect(draw(false)).toContain('data-setting="appearance.messageTimes"');
  });
});
