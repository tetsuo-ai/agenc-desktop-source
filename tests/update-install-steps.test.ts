/**
 * Review 30, MAJOR 3: Market's hand-over before an install can wait up to 30 minutes for a paid job. An install
 * called off in that window (a recovery after a driver error, the app going) used to let the hand-over finish
 * anyway: the wallet stopped, Earns off, Core stopped and the next ordinary quit taken for the updater's.
 * Now the hand-over is told to stop, and whatever finishes after the call-off is put back.
 */
import { describe, expect, it, vi } from "vitest";
import { createUpdateInstallSteps, type UpdateInstallDeps } from "../src/main/updateInstallSteps.js";

const LINE = "Waiting for an agent's paid job to finish before installing.";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function steps(handOver: UpdateInstallDeps["market"]["handOverForUpdate"], stopRuntime: () => Promise<void> = async () => {}) {
  const resume = vi.fn(async () => {});
  const startRuntime = vi.fn(async () => {});
  const stop = vi.fn(stopRuntime);
  const gate = { reserve: vi.fn(), release: vi.fn() };
  const made = createUpdateInstallSteps({
    market: { handOverForUpdate: handOver, resumeAfterUpdate: resume },
    gate, blocked: () => null, stopRuntime: stop, startRuntime,
    quitting: () => false, shutdownDeadlineMs: 5_000,
  });
  return { ...made, resume, startRuntime, stop, gate };
}

describe("the steps before an install (review 30, MAJOR 3)", () => {
  it("says it waits for a paid job, then gets ready to quit once the hand-over is done", async () => {
    const said: string[] = [];
    const install = steps(async (_signal, waiting) => { waiting(LINE); return { ok: true }; });
    await install.prepare({ signal: new AbortController().signal, say: (line) => said.push(line) });
    expect(said).toEqual([LINE, "Stopping the app before installation."]);
    expect(install.stop).toHaveBeenCalledTimes(1);
    expect(install.quitReady()).toBe(true);
  });

  it("stops the hand-over's wait when the install is called off, and stops nothing", async () => {
    let seen: AbortSignal | null = null;
    const install = steps((signal) => {
      seen = signal;
      return new Promise((done) => signal.addEventListener("abort", () => done({ ok: false, message: "Not now." })));
    });
    const abort = new AbortController();
    const preparing = install.prepare({ signal: abort.signal, say: () => {} });
    await install.recover();
    abort.abort();
    await expect(preparing).rejects.toMatchObject({ userMessage: "Not now." });
    expect(seen!.aborted).toBe(true);
    expect(install.stop).not.toHaveBeenCalled();
    expect(install.gate.reserve).not.toHaveBeenCalled();
    expect(install.quitReady()).toBe(false);
  });

  it("puts Market back when the hand-over finishes just after the call-off", async () => {
    const handed = deferred<{ ok: true }>();
    const install = steps(() => handed.promise);
    const abort = new AbortController();
    const preparing = install.prepare({ signal: abort.signal, say: () => {} });
    // The recovery runs while Market waits: nothing was handed over yet.
    await install.recover();
    expect(install.resume).not.toHaveBeenCalled();
    abort.abort();
    handed.resolve({ ok: true });
    await expect(preparing).rejects.toThrow("called off");
    expect(install.resume).toHaveBeenCalledTimes(1);
    expect(install.stop).not.toHaveBeenCalled();
    expect(install.quitReady()).toBe(false);
  });

  it("is no update quit when called off while Core stops, and the recovery starts Core and Market again", async () => {
    const stopped = deferred();
    const install = steps(async () => ({ ok: true }), () => stopped.promise);
    const abort = new AbortController();
    const preparing = install.prepare({ signal: abort.signal, say: () => {} });
    await vi.waitFor(() => expect(install.stop).toHaveBeenCalled());
    abort.abort();
    const recovering = install.recover();
    stopped.resolve();
    await expect(preparing).rejects.toThrow("called off");
    await recovering;
    expect(install.quitReady()).toBe(false);
    expect(install.resume).toHaveBeenCalledTimes(1);
    expect(install.startRuntime).toHaveBeenCalledTimes(1);
  });
});
