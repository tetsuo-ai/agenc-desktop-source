/**
 * Quitting while an agent may be doing a paid job (paidJobQuit.ts): the
 * windows go at once, the teardown (which shuts down Core's daemon) waits for
 * the job, one notification says so, and opening the app again keeps it open.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";

import { createPaidJobQuit, endWithSystem } from "./paidJobQuit.js";

/** A quit whose wait for paid jobs ends when the test says, recording what happens. */
function quitter() {
  const seen: string[] = [];
  let finish: () => void = () => undefined;
  let waitingCalls = 0;
  let cancelledWith: AbortSignal | null = null;
  let click: () => void = () => undefined;
  const quit = createPaidJobQuit({
    hideWindows: () => seen.push("windows hidden"),
    finishPaidJobs: (waiting, cancelled) => {
      waitingCalls += 1;
      cancelledWith = cancelled;
      return new Promise<void>((resolve) => {
        finish = resolve;
        cancelled.addEventListener("abort", () => resolve(), { once: true });
        waiting();
      });
    },
    notify: (onClick) => {
      seen.push("notified");
      click = onClick;
    },
    tearDown: () => seen.push("daemon stopped, app exits"),
    show: () => seen.push("shown"),
  });
  return {
    quit,
    seen,
    jobDone: () => finish(),
    click: () => click(),
    calls: () => waitingCalls,
    cancelled: () => cancelledWith?.aborted === true,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("quitting while an agent may be doing a paid job", () => {
  it("closes the windows at once and stops Core's daemon only once the job is done, saying so once", async () => {
    const q = quitter();
    q.quit.quit();
    await settle();
    expect(q.seen).toEqual(["windows hidden", "notified"]);
    expect(q.quit.waiting()).toBe(true);
    // A second quit while it waits starts nothing more and cuts nothing short.
    q.quit.quit();
    await settle();
    expect(q.calls()).toBe(1);
    expect(q.seen).toEqual(["windows hidden", "notified"]);
    q.jobDone();
    await settle();
    expect(q.seen).toEqual(["windows hidden", "notified", "daemon stopped, app exits"]);
    expect(q.quit.waiting()).toBe(false);
    expect(q.quit.tearingDown()).toBe(true);
    // Quitting again while it tears down does nothing more.
    q.quit.quit();
    await settle();
    expect(q.calls()).toBe(1);
  });

  it("keeps the app open, nothing stopped, when the person opens it again while it waits", async () => {
    const q = quitter();
    q.quit.quit();
    await settle();
    expect(q.quit.stayOpen()).toBe(true);
    await settle();
    expect(q.cancelled()).toBe(true);
    expect(q.seen).toEqual(["windows hidden", "notified"]);
    expect(q.quit.waiting()).toBe(false);
    expect(q.quit.tearingDown()).toBe(false);
    // Nothing to keep open when no quit waits.
    expect(q.quit.stayOpen()).toBe(false);
    // A later quit waits again.
    q.quit.quit();
    await settle();
    expect(q.calls()).toBe(2);
  });

  it("opens the app again from its notification", async () => {
    const q = quitter();
    q.quit.quit();
    await settle();
    q.click();
    await settle();
    expect(q.seen).toEqual(["windows hidden", "notified", "shown"]);
    expect(q.seen).not.toContain("daemon stopped, app exits");
    // A click once the quit went on does nothing.
    q.quit.quit();
    await settle();
    q.jobDone();
    await settle();
    q.click();
    expect(q.seen.filter((entry) => entry === "shown")).toHaveLength(1);
  });

  it("goes straight on to the teardown when no paid job holds it", async () => {
    const seen: string[] = [];
    const quit = createPaidJobQuit({
      hideWindows: () => seen.push("windows hidden"),
      finishPaidJobs: async () => undefined,
      notify: () => seen.push("notified"),
      tearDown: () => seen.push("daemon stopped, app exits"),
      show: () => seen.push("shown"),
    });
    quit.quit();
    await settle();
    expect(seen).toEqual(["windows hidden", "daemon stopped, app exits"]);
  });

  it("goes straight to the teardown when the system ends, a wait under way included, without giving Earns back", async () => {
    const seen: string[] = [];
    let cancelled: AbortSignal | null = null;
    const quit = createPaidJobQuit({
      hideWindows: () => seen.push("windows hidden"),
      finishPaidJobs: (_waiting, signal) => {
        cancelled = signal;
        return new Promise<void>(() => undefined);
      },
      notify: () => seen.push("notified"),
      tearDown: () => seen.push("daemon stopped, app exits"),
      show: () => seen.push("shown"),
      resume: () => seen.push("earns back"),
    });
    quit.quit();
    await settle();
    quit.endNow();
    await settle();
    expect(seen).toEqual(["windows hidden", "windows hidden", "daemon stopped, app exits"]);
    expect((cancelled as AbortSignal | null)?.aborted).toBe(true);
    expect(quit.tearingDown()).toBe(true);
    // Nothing more once it is going.
    quit.endNow();
    quit.quit();
    expect(quit.stayOpen()).toBe(false);
    expect(seen.filter((entry) => entry === "daemon stopped, app exits")).toHaveLength(1);
  });

  it("ends with the system from a shutdown or a SIGTERM, once the app is ready", async () => {
    let ready: () => void = () => undefined;
    const listeners: Array<() => void> = [];
    let ended = 0;
    endWithSystem({ endNow: () => { ended += 1; } }, {
      whenReady: () => new Promise<void>((resolve) => { ready = resolve; }),
      onShutdown: (listener) => listeners.push(listener),
      onSigterm: (listener) => listeners.push(listener),
    });
    await settle();
    expect(listeners).toHaveLength(0);
    ready();
    await settle();
    expect(listeners).toHaveLength(2);
    for (const listener of listeners) listener();
    expect(ended).toBe(2);
  });

  it("gives Earns back when the person opens the app again, and shows no notice asked for after that", async () => {
    const seen: string[] = [];
    let late: () => void = () => undefined;
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      finishPaidJobs: (waiting, signal) => new Promise<void>((resolve) => {
        late = waiting;
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
      notify: () => seen.push("notified"),
      tearDown: () => seen.push("daemon stopped, app exits"),
      show: () => seen.push("shown"),
      resume: () => seen.push("earns back"),
    });
    quit.quit();
    await settle();
    expect(quit.stayOpen()).toBe(true);
    // A look that was under way answers only now: it says nothing.
    late();
    await settle();
    expect(seen).toEqual(["earns back"]);
  });

  it("goes on waiting when the notification cannot be shown", async () => {
    const seen: string[] = [];
    let finish: () => void = () => undefined;
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      finishPaidJobs: (waiting) => new Promise<void>((resolve) => {
        finish = resolve;
        waiting();
      }),
      notify: () => {
        throw new Error("notification backend unavailable");
      },
      tearDown: () => seen.push("daemon stopped, app exits"),
      show: () => undefined,
    });
    quit.quit();
    await settle();
    expect(quit.waiting()).toBe(true);
    expect(seen).toEqual([]);
    finish();
    await settle();
    expect(seen).toEqual(["daemon stopped, app exits"]);
  });

  it("still quits when looking for paid jobs fails", async () => {
    const seen: string[] = [];
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      finishPaidJobs: () => Promise.reject(new Error("no")),
      notify: () => undefined,
      tearDown: () => seen.push("daemon stopped, app exits"),
      show: () => undefined,
    });
    quit.quit();
    await settle();
    await settle();
    expect(seen).toEqual(["daemon stopped, app exits"]);
  });
});

it("rests Messages from the quit until the app opens again, by its notice or in any other way", async () => {
  const index = readFileSync(join(import.meta.dirname, "index.ts"), "utf8");
  const part = (start: string, end: string): string => {
    const at = index.indexOf(start);
    expect(at, start).toBeGreaterThan(-1);
    return index.slice(at, index.indexOf(end, at) + end.length);
  };
  // The app's own lines, run with parts that only write down what they are told.
  const { code } = transformSync(
    `(createPaidJobQuit, BrowserWindow, mainWindow, marketHost, messagesQuit, electronMarketNoticePort, tearDown) => {
      const EARNING_WORDS = {}, createWindow = () => { throw Error("a second window"); };
      let desktopQuitting = false, paidJobQuit = null;
      ${part("function stayOpenAfterAll()", "\n}\n")}
      ${part("const quitting = createPaidJobQuit({", "\n  });\n")}
      paidJobQuit = quitting;
      return { quit: quitting.quit, stayOpenAfterAll };
    }`,
    { loader: "ts" },
  );
  const seen: string[] = [];
  let click = (): void => undefined;
  let jobDone = (): void => undefined;
  const window = {
    hide: () => seen.push("hidden"),
    show: () => seen.push("shown"),
    focus: () => undefined,
    isDestroyed: () => false,
  };
  const app = (0, eval)(code)(
    createPaidJobQuit,
    { getAllWindows: () => [window] },
    window,
    {
      finishPaidJobs: (waiting: () => void) => {
        waiting();
        return new Promise<void>((resolve) => {
          jobDone = resolve;
        });
      },
      resumeAfterQuit: () => undefined,
    },
    (on: boolean) => seen.push(on ? "Messages rests" : "Messages wakes"),
    () => ({
      show: (_title: string, _body: string, onClick: () => void) => {
        click = onClick;
      },
    }),
    () => seen.push("app exits"),
  ) as { quit: () => void; stayOpenAfterAll: () => boolean };
  // The app is opened while no quit waits.
  expect(app.stayOpenAfterAll()).toBe(false);
  expect(seen).toEqual([]);
  app.quit();
  await settle();
  expect(seen.splice(0)).toEqual(["hidden", "Messages rests"]);
  click();
  expect(seen.splice(0)).toEqual(["Messages wakes", "shown"]);
  app.quit();
  await settle();
  expect(seen.splice(0)).toEqual(["hidden", "Messages rests"]);
  expect(app.stayOpenAfterAll()).toBe(true);
  expect(seen.splice(0)).toEqual(["Messages wakes"]);
  // Nobody comes back: it rests until the app goes.
  app.quit();
  await settle();
  jobDone();
  await settle();
  expect(seen).toEqual(["hidden", "Messages rests", "app exits"]);
});
