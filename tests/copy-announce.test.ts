/**
 * The app's one live region for short messages (announce.tsx): "Copied" or
 * "Copy failed" after a copy button. Screen readers read a live region when
 * its text changes, so each message goes in after a short empty gap, and a
 * second "Copied" is read again. The real copy buttons are pressed in
 * copy-announce-behavior.test.ts.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCE_CLEAR_MS,
  ANNOUNCE_GAP_MS,
  Announcer,
  announce,
  announceCopy,
  announcement,
  subscribeAnnouncements,
} from "../src/renderer/src/announce.js";

const repo = resolve(import.meta.dirname, "..");

/** Every text the region shows, in order, empty ones included. */
function listen(): { shown: string[]; stop: () => void } {
  const shown: string[] = [];
  const stop = subscribeAnnouncements(() => shown.push(announcement()));
  return { shown, stop };
}

describe("announce", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

  it("empties the region, then shows the message after the gap, then takes it away", () => {
    const { shown, stop } = listen();
    announce("Copied");
    expect(announcement()).toBe("");
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS - 1);
    expect(announcement()).toBe("");
    vi.advanceTimersByTime(1);
    expect(announcement()).toBe("Copied");
    vi.advanceTimersByTime(ANNOUNCE_CLEAR_MS);
    expect(announcement()).toBe("");
    expect(shown).toEqual(["Copied", ""]);
    stop();
  });

  it("says the same message again: the region empties between two copies", () => {
    const { shown, stop } = listen();
    announce("Copied");
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS);
    announce("Copied");
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS);
    expect(shown).toEqual(["Copied", "", "Copied"]);
    stop();
  });

  it("a newer message replaces one not yet shown, so only the last is read", () => {
    const { shown, stop } = listen();
    announce("Copied");
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS / 2);
    announce("Copy failed");
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS);
    expect(shown).toEqual(["Copy failed"]);
    stop();
  });

  it("a message keeps its full time when an older one was about to be cleared", () => {
    announce("Copied");
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS + ANNOUNCE_CLEAR_MS - 1);
    announce("Copied");
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS + ANNOUNCE_CLEAR_MS - 1);
    expect(announcement()).toBe("Copied");
  });
});

describe("announceCopy", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

  async function said(write: () => Promise<unknown>): Promise<{ ok: boolean; shown: string[] }> {
    const { shown, stop } = listen();
    const ok = await announceCopy(write);
    vi.advanceTimersByTime(ANNOUNCE_GAP_MS);
    stop();
    return { ok, shown: shown.filter(Boolean) };
  }

  it("says Copied once when the write works", async () => {
    const write = vi.fn(async () => {});
    expect(await said(write)).toEqual({ ok: true, shown: ["Copied"] });
    expect(write).toHaveBeenCalledOnce();
  });

  it("says Copy failed once when the write is refused, and does not reject", async () => {
    expect(await said(() => Promise.reject(new Error("Write permission denied")))).toEqual({ ok: false, shown: ["Copy failed"] });
  });

  it("says Copy failed when the write throws before it starts", async () => {
    expect(await said(() => { throw new Error("no clipboard"); })).toEqual({ ok: false, shown: ["Copy failed"] });
  });
});

describe("the region", () => {
  it("is one visually hidden polite status that reads whole messages", () => {
    expect(renderToStaticMarkup(createElement(Announcer)))
      .toBe('<div class="visually-hidden" role="status" aria-live="polite" aria-atomic="true"></div>');
  });

  it("sits once at the App root, beside every view and outside the chat", () => {
    const source = (path: string) => readFileSync(resolve(repo, path), "utf8");
    const app = source("src/renderer/src/App.tsx");
    expect(app.match(/<Announcer \/>/g)).toHaveLength(1);
    expect(app).toContain("return <><AppView {...props} /><Announcer /></>;");
    for (const chat of ["Transcript.tsx", "Markdown.tsx", "timeline/TurnActions.tsx"])
      expect(source(`src/renderer/src/components/${chat}`)).not.toContain("Announcer");
  });
});
