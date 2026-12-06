import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type InstallPreparation, AppUpdateController, type UpdateDriver } from "../src/main/appUpdateController.js";
import { UpdateInstallError } from "../src/main/updateInstallError.js";
import type { AppUpdateState } from "../src/shared/appUpdates.js";

class FakeUpdateDriver extends EventEmitter implements UpdateDriver {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  allowPrerelease = true;
  allowDowngrade = true;
  checkForUpdates = vi.fn<() => Promise<unknown>>(async () => null);
  downloadUpdate = vi.fn<() => Promise<unknown>>(async () => null);
  quitAndInstall = vi.fn<() => void | Promise<void>>();
}

function deferred() {
  let resolve!: (value?: unknown) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<unknown>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

const controllers: AppUpdateController[] = [];

function fixture(driver: FakeUpdateDriver | null = new FakeUpdateDriver()) {
  const states: AppUpdateState[] = [];
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const installationBlocked = vi.fn<() => string | null>(() => null);
  const prepareInstall = vi.fn<(context: InstallPreparation) => Promise<void>>(async () => undefined);
  const recoverInstall = vi.fn<() => Promise<void>>(async () => undefined);
  const controller = new AppUpdateController({
    currentVersion: "0.1.0", driver,
    ...(driver === null ? { unavailableReason: "No Desktop release feed is configured." } : {}),
    emit: (state) => states.push(state),
    installationBlocked, prepareInstall, recoverInstall, log,
  });
  controllers.push(controller);
  return { controller, driver, states, installationBlocked, prepareInstall, recoverInstall, log };
}

type Fixture = ReturnType<typeof fixture>;

function automaticFixture(automaticChecks: boolean, save?: (enabled: boolean) => Promise<void>) {
  const driver = new FakeUpdateDriver();
  const states: AppUpdateState[] = [];
  const saved: boolean[] = [];
  const controller = new AppUpdateController({
    currentVersion: "0.1.0", driver, automaticChecks,
    saveAutomaticChecks: save ?? (async (enabled) => { saved.push(enabled); }),
    emit: (state) => states.push(state),
    installationBlocked: () => null, prepareInstall: async () => undefined, recoverInstall: async () => undefined,
  });
  controllers.push(controller);
  return { controller, driver, states, saved };
}

async function offerUpdate(f: Fixture, version = "0.2.0") {
  f.driver!.checkForUpdates.mockImplementation(async () => {
    f.driver!.emit("update-available", { version, releaseDate: "2026-09-05T12:00:00.000Z" });
  });
  return f.controller.check();
}

async function downloadVerifiedUpdate(f: Fixture) {
  f.driver!.downloadUpdate.mockImplementation(async () => {
    f.driver!.emit("update-downloaded", { version: f.controller.state.availableVersion });
  });
  return f.controller.download();
}

async function downloadedFixture() {
  const f = fixture();
  await offerUpdate(f);
  await downloadVerifiedUpdate(f);
  return f;
}

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  vi.useRealTimers();
});

describe("Desktop update controller", () => {
  it("disables automatic download, quit installation, prereleases and downgrades", () => {
    const f = fixture();
    expect(f.driver).toMatchObject({
      autoDownload: false, autoInstallOnAppQuit: false,
      allowPrerelease: false, allowDowngrade: false,
    });
    expect(f.controller.state).toMatchObject({
      status: "idle", currentVersion: "0.1.0", availableVersion: null,
      canCheck: true, canDownload: false, canInstall: false,
    });
    expect(f.driver!.checkForUpdates).not.toHaveBeenCalled();
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
  });

  it("reports an unconfigured feed honestly and never schedules work", async () => {
    vi.useFakeTimers();
    const f = fixture(null);
    f.controller.start();
    expect(await f.controller.check()).toMatchObject({ status: "unavailable", canCheck: false });
    expect(await f.controller.download()).toMatchObject({ canDownload: false });
    expect(await f.controller.install()).toMatchObject({ canInstall: false });
    expect(f.controller.state.message).toContain("No Desktop release feed");
    expect(vi.getTimerCount()).toBe(0);
    expect(f.states).toEqual([]);
    expect(f.prepareInstall).not.toHaveBeenCalled();
  });

  it("checks available and current versions without implicitly downloading", async () => {
    const f = fixture();
    await offerUpdate(f);
    expect(f.controller.state).toMatchObject({
      status: "available", currentVersion: "0.1.0", availableVersion: "0.2.0",
      releaseDate: "2026-09-05T12:00:00.000Z", canCheck: true, canDownload: true, canInstall: false,
    });
    expect(f.controller.state.checkedAt).not.toBeNull();
    expect(f.states.map((state) => state.status)).toEqual(["checking", "available"]);
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    f.driver!.checkForUpdates.mockImplementation(async () => { f.driver!.emit("update-not-available"); });
    await f.controller.check();
    expect(f.controller.state).toMatchObject({
      status: "current", availableVersion: null, releaseNotes: null,
      releaseDate: null, canDownload: false, canInstall: false,
    });
    expect(f.states.map((state) => state.revision)).toEqual([1, 2, 3, 4]);
  });

  it("never downloads or installs before a release is offered", async () => {
    const f = fixture();
    await f.controller.download();
    await f.controller.install();
    f.driver!.emit("update-downloaded", { version: "0.2.0" });
    expect(f.controller.state.status).toBe("idle");
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    expect(f.prepareInstall).not.toHaveBeenCalled();
  });

  it("only a matching verified download event enables install after explicit download", async () => {
    const f = fixture();
    await offerUpdate(f);
    f.driver!.emit("update-downloaded", { version: "0.2.0" });
    expect(f.controller.state.status).toBe("available");
    const pending = deferred();
    f.driver!.downloadUpdate.mockReturnValue(pending.promise);
    const operation = f.controller.download();
    await Promise.resolve();
    expect(f.controller.state).toMatchObject({ status: "downloading", canInstall: false, canCheck: false });
    f.driver!.emit("update-downloaded", { version: "0.3.0" });
    expect(f.controller.state).toMatchObject({ status: "downloading", canInstall: false });
    f.driver!.emit("update-downloaded", { version: "0.2.0" });
    expect(f.controller.state).toMatchObject({ status: "downloaded", canInstall: true, canDownload: false });
    expect(f.controller.install()).toBe(operation);
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    pending.resolve();
    await operation;
    expect(f.driver!.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
  });

  it("refuses installation when download resolves without verified completion", async () => {
    const f = fixture();
    await offerUpdate(f);
    await f.controller.download();
    expect(f.controller.state).toMatchObject({ status: "error", canInstall: false, canDownload: true });
    expect(f.controller.state.message).toContain("could not be verified");
    await f.controller.install();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    f.driver!.emit("update-downloaded", { version: "0.2.0" });
    expect(f.controller.state.status).toBe("error");
  });

  it("contains non-finite progress and clamps percentage to 0 through 100", async () => {
    const f = fixture();
    await offerUpdate(f);
    f.driver!.emit("download-progress", { percent: 50, transferred: 50, total: 100, bytesPerSecond: 10 });
    expect(f.controller.state.progress).toBeNull();
    const pending = deferred();
    f.driver!.downloadUpdate.mockReturnValue(pending.promise);
    const operation = f.controller.download();
    await Promise.resolve();
    f.driver!.emit("download-progress", { percent: 150, transferred: -20, total: Infinity, bytesPerSecond: NaN });
    expect(f.controller.state.progress).toEqual({ percent: 100, transferred: 0, total: 0, bytesPerSecond: 0 });
    f.driver!.emit("download-progress", { percent: -4, transferred: 20, total: 100, bytesPerSecond: 10 });
    expect(f.controller.state.progress).toEqual({ percent: 0, transferred: 20, total: 100, bytesPerSecond: 10 });
    f.driver!.emit("update-downloaded", { version: "0.2.0" });
    expect(f.controller.state.progress?.percent).toBe(100);
    pending.resolve();
    await operation;
  });

  it("serializes repeated and competing clicks into one in-flight operation", async () => {
    const f = fixture();
    const pending = deferred();
    f.driver!.checkForUpdates.mockReturnValue(pending.promise);
    const first = f.controller.check();
    expect(f.controller.check()).toBe(first);
    expect(f.controller.download()).toBe(first);
    expect(f.controller.install()).toBe(first);
    await Promise.resolve();
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    f.driver!.emit("update-available", { version: "0.2.0" });
    pending.resolve();
    await first;
    const download = deferred();
    f.driver!.downloadUpdate.mockReturnValue(download.promise);
    const second = f.controller.download();
    expect(f.controller.download()).toBe(second);
    expect(f.controller.check()).toBe(second);
    await Promise.resolve();
    f.driver!.emit("update-downloaded", { version: "0.2.0" });
    download.resolve();
    await second;
    expect(f.driver!.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
  });

  it("handles synchronous driver events after reserving the current operation", async () => {
    const f = fixture();
    let nested: Promise<AppUpdateState> | undefined;
    f.driver!.checkForUpdates.mockImplementation(async () => {
      f.driver!.emit("update-available", { version: "0.2.0" });
      nested = f.controller.download();
    });
    const operation = f.controller.check();
    await operation;
    expect(nested).toBe(operation);
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.controller.state.status).toBe("available");
  });

  it("preserves the ready update while installation is blocked by active work", async () => {
    const f = await downloadedFixture();
    f.installationBlocked.mockReturnValue("Finish the running session before installing.");
    await f.controller.install();
    expect(f.controller.state).toMatchObject({ status: "downloaded", canInstall: true });
    expect(f.controller.state.message).toContain("running session");
    expect(f.prepareInstall).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    f.installationBlocked.mockReturnValue(null);
    await f.controller.install();
    expect(f.driver!.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(f.driver!.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it("waits for safe teardown before installing and deduplicates restart clicks", async () => {
    const f = await downloadedFixture();
    const prepared = deferred();
    f.prepareInstall.mockImplementation(async () => { await prepared.promise; });
    const operation = f.controller.install();
    expect(f.prepareInstall).toHaveBeenCalledTimes(1);
    expect(f.controller.install()).toBe(operation);
    await Promise.resolve();
    expect(f.controller.state).toMatchObject({ status: "installing", canInstall: false, canDownload: false, canCheck: false });
    expect(f.prepareInstall).toHaveBeenCalledTimes(1);
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    prepared.resolve();
    await operation;
    expect(f.driver!.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(f.recoverInstall).not.toHaveBeenCalled();
  });

  it.each(["prepare", "install"] as const)("recovers from %s failure and permits a safe install retry", async (phase) => {
    const f = await downloadedFixture();
    if (phase === "prepare") f.prepareInstall.mockRejectedValueOnce(new Error("busy"));
    else f.driver!.quitAndInstall.mockImplementationOnce(() => { throw new Error("installer refused"); });
    await f.controller.install();
    expect(f.recoverInstall).toHaveBeenCalledTimes(1);
    expect(f.controller.state).toMatchObject({ status: "downloaded", canInstall: true });
    expect(f.controller.state.message).toContain("safely restart");
    await f.controller.install();
    expect(f.controller.state.status).toBe("installing");
    expect(f.driver!.quitAndInstall).toHaveBeenCalledTimes(phase === "prepare" ? 1 : 2);
  });

  it("says while the preparation waits, and calls a waiting preparation off when it recovers (review 30, MAJOR 3)", async () => {
    const f = await downloadedFixture();
    let context: InstallPreparation | null = null;
    const released = deferred();
    f.prepareInstall.mockImplementation(async (given) => {
      context = given;
      given.say("Waiting for an agent's paid job to finish before installing.");
      await released.promise;
      throw new Error("The install was called off");
    });
    const operation = f.controller.install();
    await vi.waitFor(() => expect(context).not.toBeNull());
    expect(f.controller.state).toMatchObject({ status: "installing", message: "Waiting for an agent's paid job to finish before installing." });
    expect(context!.signal.aborted).toBe(false);
    // A driver error while installing: the recovery calls the waiting preparation off.
    f.driver!.emit("error", new Error("native failure"));
    expect(context!.signal.aborted).toBe(true);
    await vi.waitFor(() => expect(f.controller.state.status).toBe("downloaded"));
    // Words after the call-off change nothing; the preparation's end starts no second recovery.
    context!.say("Waiting again.");
    released.resolve();
    await operation;
    expect(f.recoverInstall).toHaveBeenCalledTimes(1);
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    expect(f.controller.state.message).not.toBe("Waiting again.");
  });

  it("says the preparation's own sentence when it has one (0.1.20 D5: Market waits for a paid job)", async () => {
    const f = await downloadedFixture();
    const words = "An agent may be doing a paid job, so the update did not install. Try again once it is done.";
    f.prepareInstall.mockRejectedValueOnce(Object.assign(new Error("private job title and identifier"), { userMessage: words }));
    await f.controller.install();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    expect(f.recoverInstall).toHaveBeenCalledTimes(1);
    expect(f.controller.state).toMatchObject({ status: "downloaded", canInstall: true, message: words });
    expect(f.log.error.mock.calls).toEqual([["install preparation did not finish"]]);
  });

  it("an emitted install error recovers without letting pending preparation install anyway", async () => {
    const f = await downloadedFixture();
    f.driver!.checkForUpdates.mockClear();
    f.driver!.downloadUpdate.mockClear();
    const prepared = deferred();
    const restored = deferred();
    f.prepareInstall.mockImplementation(async () => { await prepared.promise; });
    f.recoverInstall.mockImplementation(async () => { await restored.promise; });
    const operation = f.controller.install();
    await Promise.resolve();
    f.driver!.emit("error", new Error("internal installer details"));
    expect(f.controller.state).toMatchObject({ status: "installing", canInstall: false, canCheck: false });
    expect(f.controller.state.message).toContain("Restoring the app connection");
    const recovery = f.controller.check();
    expect(f.controller.download()).toBe(recovery);
    expect(f.controller.install()).toBe(recovery);
    f.driver!.emit("error", new Error("duplicate native failure"));
    await Promise.resolve();
    expect(f.recoverInstall).toHaveBeenCalledTimes(1);
    prepared.resolve();
    await operation;
    expect(f.driver!.checkForUpdates).not.toHaveBeenCalled();
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    restored.resolve();
    await recovery;
    expect(f.controller.state).toMatchObject({ status: "downloaded", canInstall: true });
    expect(f.controller.state.message).toContain("safely restart");
  });

  it.each(["queued", "running"] as const)("does not start new work after disposal with %s install recovery", async (phase) => {
    const f = await downloadedFixture();
    f.driver!.checkForUpdates.mockClear();
    f.driver!.downloadUpdate.mockClear();
    const prepared = deferred();
    const restored = deferred();
    f.prepareInstall.mockImplementation(async () => { await prepared.promise; });
    f.recoverInstall.mockImplementation(async () => { await restored.promise; });
    const operation = f.controller.install();
    await Promise.resolve();
    f.driver!.emit("error", new Error("native install error"));
    if (phase === "running") await Promise.resolve();
    f.controller.dispose();
    const stateAtDisposal = f.controller.state;
    const emissionsAtDisposal = f.states.length;
    const actions = [f.controller.check(), f.controller.download(), f.controller.install()];
    prepared.resolve();
    restored.resolve();
    await Promise.all([operation, ...actions]);
    expect(f.recoverInstall).toHaveBeenCalledTimes(phase === "running" ? 1 : 0);
    expect(f.prepareInstall).toHaveBeenCalledTimes(1);
    expect(f.driver!.checkForUpdates).not.toHaveBeenCalled();
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
    expect(f.controller.state).toBe(stateAtDisposal);
    expect(f.states).toHaveLength(emissionsAtDisposal);
  });

  it("failed checks and downloads remain retryable without exposing upstream errors", async () => {
    const f = fixture();
    f.driver!.checkForUpdates.mockRejectedValueOnce(new Error("https://host/?token=secret"));
    await f.controller.check();
    expect(f.controller.state).toMatchObject({ status: "error", canCheck: true, canDownload: false });
    expect(f.controller.state.message).not.toContain("secret");
    await offerUpdate(f);
    f.driver!.downloadUpdate.mockRejectedValueOnce(new Error("secret response"));
    await f.controller.download();
    expect(f.controller.state).toMatchObject({ status: "error", availableVersion: "0.2.0", canDownload: true, canInstall: false });
    expect(f.controller.state.message).not.toContain("secret");
    await downloadVerifiedUpdate(f);
    expect(f.controller.state.status).toBe("downloaded");
  });

  it.each(["check", "download"] as const)("contains a native error event during %s and permits retry", async (action) => {
    const f = fixture();
    if (action === "download") await offerUpdate(f);
    const method = action === "check" ? f.driver!.checkForUpdates : f.driver!.downloadUpdate;
    method.mockImplementationOnce(async () => { f.driver!.emit("error", new Error("token=secret")); });
    await f.controller[action]();
    expect(f.controller.state).toMatchObject({ status: "error", canCheck: true, canInstall: false });
    expect(f.controller.state.message).not.toContain("secret");
    expect(f.recoverInstall).not.toHaveBeenCalled();
    if (action === "check") await offerUpdate(f);
    else await downloadVerifiedUpdate(f);
    expect(f.controller.state.status).toBe(action === "check" ? "available" : "downloaded");
  });

  it("ignores discovery events while a known release is downloading", async () => {
    const f = fixture();
    await offerUpdate(f);
    const pending = deferred();
    f.driver!.downloadUpdate.mockReturnValue(pending.promise);
    const operation = f.controller.download();
    await Promise.resolve();
    f.driver!.emit("update-available", { version: "9.0.0" });
    f.driver!.emit("update-not-available");
    expect(f.controller.state).toMatchObject({ status: "downloading", availableVersion: "0.2.0" });
    f.driver!.emit("update-downloaded", { version: "0.2.0" });
    pending.resolve();
    await operation;
    expect(f.controller.state).toMatchObject({ status: "downloaded", availableVersion: "0.2.0" });
  });

  it("a check with no release event never claims to be up to date", async () => {
    const f = fixture();
    await f.controller.check();
    expect(f.controller.state).toMatchObject({ status: "error", canCheck: true });
    expect(f.controller.state.message).toContain("No update information");
    expect(f.controller.state.checkedAt).toBeNull();
  });

  it("checks after startup then every six hours without downloading or restarting", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.driver!.checkForUpdates.mockImplementation(async () => { f.driver!.emit("update-not-available"); });
    f.controller.start();
    f.controller.start();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(f.driver!.checkForUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 - 1);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
  });

  it("carries the automatic check preference, on by default", () => {
    expect(fixture().controller.state.automaticChecks).toBe(true);
    const f = automaticFixture(false);
    expect(f.controller.state.automaticChecks).toBe(false);
    expect(fixture(null).controller.state.automaticChecks).toBe(false);
  });

  it("never checks on its own while automatic checks are off, but a click still checks", async () => {
    vi.useFakeTimers();
    const f = automaticFixture(false);
    f.driver!.checkForUpdates.mockImplementation(async () => { f.driver!.emit("update-not-available"); });
    f.controller.start();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(f.driver!.checkForUpdates).not.toHaveBeenCalled();
    await f.controller.check();
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("turning automatic checks on schedules the first check soon and saves the choice", async () => {
    vi.useFakeTimers();
    const f = automaticFixture(false);
    f.driver!.checkForUpdates.mockImplementation(async () => { f.driver!.emit("update-not-available"); });
    f.controller.start();
    const state = await f.controller.setAutomaticChecks(true);
    expect(state.automaticChecks).toBe(true);
    expect(f.saved).toEqual([true]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("turning automatic checks off cancels the pending check", async () => {
    vi.useFakeTimers();
    const f = automaticFixture(true);
    f.driver!.checkForUpdates.mockImplementation(async () => { f.driver!.emit("update-not-available"); });
    f.controller.start();
    expect(vi.getTimerCount()).toBe(1);
    expect((await f.controller.setAutomaticChecks(false)).automaticChecks).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(f.driver!.checkForUpdates).not.toHaveBeenCalled();
    expect(f.saved).toEqual([false]);
  });

  it("stops rescheduling when automatic checks are turned off during a check", async () => {
    vi.useFakeTimers();
    const f = automaticFixture(true);
    const pending = deferred();
    f.driver!.checkForUpdates.mockReturnValue(pending.promise);
    f.controller.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    await f.controller.setAutomaticChecks(false);
    f.driver!.emit("update-not-available");
    pending.resolve();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the previous choice when it cannot be saved, and ignores the switch without an updater", async () => {
    const f = automaticFixture(true, async () => { throw new Error("disk full"); });
    await expect(f.controller.setAutomaticChecks(false)).rejects.toThrow("could not be saved");
    expect(f.controller.state.automaticChecks).toBe(true);
    const none = fixture(null);
    expect((await none.controller.setAutomaticChecks(true)).automaticChecks).toBe(false);
    expect(none.states).toEqual([]);
  });

  it("does not overlap periodic checks and schedules the next only after completion", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const pending = deferred();
    f.driver!.checkForUpdates.mockReturnValue(pending.promise);
    f.controller.start();
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    f.driver!.emit("update-not-available");
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 - 1);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("stops scheduling and ignores late native events after disposal", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const pending = deferred();
    f.driver!.checkForUpdates.mockReturnValue(pending.promise);
    f.controller.start();
    const operation = f.controller.check();
    await Promise.resolve();
    f.controller.dispose();
    const state = f.controller.state;
    const emissions = f.states.length;
    f.driver!.emit("update-available", { version: "9.0.0" });
    f.driver!.emit("update-downloaded", { version: "9.0.0" });
    expect(() => f.driver!.emit("error", new Error("late native error"))).not.toThrow();
    pending.resolve();
    await operation;
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(f.controller.state).toBe(state);
    expect(f.states).toHaveLength(emissions);
    expect(f.driver!.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(f.driver!.listenerCount("update-available")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["check", "download"] as const)("does not begin a queued %s operation after disposal", async (action) => {
    const f = fixture();
    if (action === "download") await offerUpdate(f);
    f.driver!.checkForUpdates.mockClear();
    f.driver!.downloadUpdate.mockClear();
    const operation = f.controller[action]();
    f.controller.dispose();
    await operation;
    expect(f.driver!.checkForUpdates).not.toHaveBeenCalled();
    expect(f.driver!.downloadUpdate).not.toHaveBeenCalled();
    expect(f.prepareInstall).not.toHaveBeenCalled();
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
  });

  it("does not install if disposed while safe preparation is pending", async () => {
    const f = await downloadedFixture();
    const prepared = deferred();
    f.prepareInstall.mockImplementation(async () => { await prepared.promise; });
    const operation = f.controller.install();
    const preparation = f.prepareInstall.mock.calls[0]![0];
    f.controller.dispose();
    expect(preparation.signal.aborted).toBe(true);
    prepared.resolve();
    await operation;
    expect(f.driver!.quitAndInstall).not.toHaveBeenCalled();
  });

  it("normalizes array release notes and caps both string and array payloads", async () => {
    const f = fixture();
    f.driver!.checkForUpdates.mockImplementation(async () => {
      f.driver!.emit("update-available", {
        version: "0.3.0",
        releaseNotes: [{ version: "0.3.0", note: "New improvements" }, { version: "0.2.0", note: "Prior improvements" }],
      });
    });
    await f.controller.check();
    expect(f.controller.state.releaseNotes).toBe("0.3.0\nNew improvements\n\n0.2.0\nPrior improvements");
    for (const releaseNotes of ["x".repeat(15_000), [{ version: "0.4.0", note: "x".repeat(15_000) }]]) {
      f.driver!.checkForUpdates.mockImplementation(async () => { f.driver!.emit("update-available", { version: "0.4.0", releaseNotes }); });
      await f.controller.check();
      expect(f.controller.state.releaseNotes).toHaveLength(12_000);
    }
  });
});

describe("signed release channels", () => {
  it("names the release key when an offered update fails verification", async () => {
    const f = fixture();
    f.driver!.checkForUpdates.mockImplementation(async () => {
      throw Object.assign(new Error("manifest signature does not match"), { code: "AGENC_UPDATE_UNVERIFIED" });
    });
    await f.controller.check();
    expect(f.controller.state).toMatchObject({ status: "error", availableVersion: null, canDownload: false });
    expect(f.controller.state.message).toContain("Could not check for updates");
    expect(f.controller.state.message).toContain("release key");
    f.driver!.checkForUpdates.mockImplementation(async () => { throw new Error("ECONNRESET"); });
    await f.controller.check();
    expect(f.controller.state.message).toContain("connection");
  });

  it("says plainly when the feed has no release for this computer instead of blaming the connection", async () => {
    const f = fixture();
    f.driver!.checkForUpdates.mockImplementation(async () => {
      throw Object.assign(new Error("Cannot find channel \"latest-arm64-mac.yml\" update info: HttpError: 404"), { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
    });
    await f.controller.check();
    expect(f.controller.state).toMatchObject({ status: "error", canCheck: true, canDownload: false, availableVersion: null });
    expect(f.controller.state.message).toBe("No update has been published for this computer yet. Try again later.");
  });

  it("discards a download that did not match the signed manifest", async () => {
    const f = fixture();
    await offerUpdate(f);
    f.driver!.downloadUpdate.mockImplementation(async () => {
      throw Object.assign(new Error("sha512 mismatch"), { code: "AGENC_UPDATE_UNVERIFIED" });
    });
    await f.controller.download();
    expect(f.controller.state).toMatchObject({ status: "error", canInstall: false, canDownload: true });
    expect(f.controller.state.message).toContain("signed release manifest");
  });

  it("carries the channel kind of the build into every state", async () => {
    const states: AppUpdateState[] = [];
    const controller = new AppUpdateController({
      currentVersion: "0.1.0", driver: new FakeUpdateDriver(), channelKind: "test",
      emit: state => states.push(state), installationBlocked: () => null,
      prepareInstall: async () => undefined, recoverInstall: async () => undefined,
    });
    controllers.push(controller);
    expect(controller.state.channelKind).toBe("test");
    await controller.check();
    expect(states.every(state => state.channelKind === "test")).toBe(true);
    expect(fixture(null).controller.state.channelKind).toBeNull();
  });
});

describe("background downloads", () => {
  function backgroundFixture(options: { automaticChecks?: boolean; backgroundDownloads?: boolean; installMode?: "in-app" | "download-page" } = {}) {
    const driver = new FakeUpdateDriver();
    const states: AppUpdateState[] = [];
    const logged: string[] = [];
    const openDownloadPage = vi.fn(async () => undefined);
    const controller = new AppUpdateController({
      currentVersion: "0.1.0", driver, automaticChecks: options.automaticChecks ?? true,
      backgroundDownloads: options.backgroundDownloads ?? true, installMode: options.installMode ?? "in-app", openDownloadPage,
      saveAutomaticChecks: async () => undefined,
      log: { info: m => logged.push(m), warn: m => logged.push(m), error: m => logged.push(m) },
      emit: state => states.push(state),
      installationBlocked: () => null, prepareInstall: async () => undefined, recoverInstall: async () => undefined,
    });
    controllers.push(controller);
    driver.checkForUpdates.mockImplementation(async () => { driver.emit("update-available", { version: "0.2.0" }); });
    return { controller, driver, states, logged, openDownloadPage };
  }
  const settle = async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); };

  it("downloads a verified offer right after the check, without a click", async () => {
    const f = backgroundFixture();
    expect(f.controller.state.downloadsAutomatically).toBe(true);
    const download = deferred();
    f.driver.downloadUpdate.mockImplementation(async () => { await download.promise; f.driver.emit("update-downloaded", { version: "0.2.0" }); });
    // The check's caller gets the offer back; it does not wait for the download.
    await expect(f.controller.check()).resolves.toMatchObject({ status: "available", availableVersion: "0.2.0" });
    await settle();
    expect(f.driver.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(f.controller.state.status).toBe("downloading");
    expect(f.logged).toContain("downloading 0.2.0 in the background");
    download.resolve();
    await vi.waitFor(() => expect(f.controller.state.status).toBe("downloaded"));
    expect(f.controller.state).toMatchObject({ canInstall: true, downloadsAutomatically: true });
    // Relaunching still takes a click.
    expect(f.driver.quitAndInstall).not.toHaveBeenCalled();
    expect(f.states.map(state => state.status)).toEqual(["checking", "available", "downloading", "downloaded"]);
  });

  it("starts from the schedule too, and a failed background download is retried by the next check", async () => {
    vi.useFakeTimers();
    const f = backgroundFixture();
    f.driver.downloadUpdate.mockRejectedValueOnce(new Error("socket hang up"));
    f.controller.start();
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.waitFor(() => expect(f.controller.state.status).toBe("error"));
    expect(f.controller.state).toMatchObject({ availableVersion: "0.2.0", canDownload: true, canCheck: true });
    expect(f.controller.state.message).toContain("Download the update again");
    f.driver.downloadUpdate.mockImplementation(async () => { f.driver.emit("update-downloaded", { version: "0.2.0" }); });
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    await vi.waitFor(() => expect(f.controller.state.status).toBe("downloaded"));
    expect(f.driver.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(f.driver.downloadUpdate).toHaveBeenCalledTimes(2);
  });

  it("waits for a click when automatic checks are off, and follows the switch", async () => {
    const f = backgroundFixture({ automaticChecks: false });
    expect(f.controller.state.downloadsAutomatically).toBe(false);
    await f.controller.check();
    await settle();
    expect(f.controller.state.status).toBe("available");
    expect(f.driver.downloadUpdate).not.toHaveBeenCalled();
    await f.controller.setAutomaticChecks(true);
    expect(f.controller.state.downloadsAutomatically).toBe(true);
    await f.controller.setAutomaticChecks(false);
    expect(f.controller.state.downloadsAutomatically).toBe(false);
  });

  it("never downloads for a download-page install or a controller without the option", async () => {
    const page = backgroundFixture({ installMode: "download-page" });
    expect(page.controller.state.downloadsAutomatically).toBe(false);
    await page.controller.check();
    await settle();
    expect(page.controller.state.status).toBe("available");
    expect(page.driver.downloadUpdate).not.toHaveBeenCalled();
    expect(page.openDownloadPage).not.toHaveBeenCalled();
    const plain = backgroundFixture({ backgroundDownloads: false });
    expect(plain.controller.state.downloadsAutomatically).toBe(false);
    await plain.controller.check();
    await settle();
    expect(plain.driver.downloadUpdate).not.toHaveBeenCalled();
    expect(fixture(null).controller.state.downloadsAutomatically).toBe(false);
  });

  it("does not download when the check finds nothing, fails, or the app is closing", async () => {
    const f = backgroundFixture();
    f.driver.checkForUpdates.mockImplementationOnce(async () => { f.driver.emit("update-not-available"); });
    await f.controller.check();
    f.driver.checkForUpdates.mockImplementationOnce(async () => { throw new Error("offline"); });
    await f.controller.check();
    await settle();
    expect(f.driver.downloadUpdate).not.toHaveBeenCalled();
    const pending = deferred();
    f.driver.checkForUpdates.mockImplementationOnce(async () => { await pending.promise; f.driver.emit("update-available", { version: "0.2.0" }); });
    const check = f.controller.check();
    f.controller.dispose();
    pending.resolve();
    await check;
    await settle();
    expect(f.driver.downloadUpdate).not.toHaveBeenCalled();
  });
});

describe("background downloads and the download page", () => {
  it("never download while the update continues from the download page", async () => {
    // downloadsAutomatically is worked out from the state on every change, so
    // an installer that moves the state to the download page (the .deb on a
    // desktop without an administrator prompt) turns background downloads off.
    const driver = new FakeUpdateDriver();
    const states: AppUpdateState[] = [];
    const controller = new AppUpdateController({
      currentVersion: "0.1.0", driver, automaticChecks: true, backgroundDownloads: true, installMode: "download-page",
      openDownloadPage: async () => undefined,
      emit: state => states.push(state), installationBlocked: () => null,
      prepareInstall: async () => undefined, recoverInstall: async () => undefined,
    });
    controllers.push(controller);
    driver.checkForUpdates.mockImplementation(async () => { driver.emit("update-available", { version: "0.2.0" }); });
    await controller.check();
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(states.every(state => state.downloadsAutomatically === false)).toBe(true);
    expect(driver.downloadUpdate).not.toHaveBeenCalled();
  });
});

describe("download page fallback", () => {
  function fallbackFixture(options: { fallback?: boolean } = {}) {
    const driver = new FakeUpdateDriver();
    const states: AppUpdateState[] = [];
    const openDownloadPage = vi.fn(async () => undefined);
    const recoverInstall = vi.fn(async () => undefined);
    const prepareInstall = vi.fn(async () => undefined);
    const controller = new AppUpdateController({
      currentVersion: "0.1.0", driver, automaticChecks: true, backgroundDownloads: true, openDownloadPage,
      downloadPageFallback: options.fallback ?? true,
      emit: state => states.push(state), installationBlocked: () => null, prepareInstall, recoverInstall,
    });
    controllers.push(controller);
    driver.checkForUpdates.mockImplementation(async () => { driver.emit("update-available", { version: "0.2.0" }); });
    return { controller, driver, states, openDownloadPage, recoverInstall, prepareInstall };
  }
  const settle = async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); };

  it("offers the download page when the in-app download fails, then opens it on the next click", async () => {
    const f = fallbackFixture();
    f.driver.downloadUpdate.mockRejectedValueOnce(new Error("hdiutil attach failed (1)"));
    await f.controller.check();
    await vi.waitFor(() => expect(f.controller.state.installMode).toBe("download-page"));
    expect(f.controller.state).toMatchObject({ status: "available", availableVersion: "0.2.0", canDownload: true, downloadsAutomatically: false });
    expect(f.controller.state.message).toBe("AgenC could not download and install this update by itself. Download AgenC 0.2.0 from agenc.ag instead.");
    await f.controller.download();
    expect(f.openDownloadPage).toHaveBeenCalledTimes(1);
    expect(f.driver.downloadUpdate).toHaveBeenCalledTimes(1);
    // The rest of the session stays on the download page: a later check does not download again.
    await f.controller.check();
    await settle();
    expect(f.driver.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it("says a tampered download was discarded, and uses the driver's own words when it has them", async () => {
    const tampered = fallbackFixture();
    tampered.driver.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error("sha512 mismatch"), { code: "AGENC_UPDATE_UNVERIFIED" }));
    await tampered.controller.check();
    await vi.waitFor(() => expect(tampered.controller.state.installMode).toBe("download-page"));
    expect(tampered.controller.state.message).toBe(
      "The downloaded update did not match the signed release and was discarded. Download AgenC 0.2.0 from agenc.ag instead.");
    const rolledBack = fallbackFixture();
    rolledBack.driver.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error("rolled back"),
      { userMessage: "AgenC 0.2.0 did not start after the last update, so AgenC 0.1.0 was put back." }));
    await rolledBack.controller.check();
    await vi.waitFor(() => expect(rolledBack.controller.state.installMode).toBe("download-page"));
    expect(rolledBack.controller.state.message).toBe(
      "AgenC 0.2.0 did not start after the last update, so AgenC 0.1.0 was put back. Download AgenC 0.2.0 from agenc.ag instead.");
    const emDash = String.fromCodePoint(0x2014);
    expect(tampered.controller.state.message).not.toContain(emDash);
  });

  it("restores the runtime and offers the download page when the relaunch cannot start", async () => {
    const f = fallbackFixture();
    f.driver.downloadUpdate.mockImplementation(async () => { f.driver.emit("update-downloaded", { version: "0.2.0" }); });
    await f.controller.check();
    await vi.waitFor(() => expect(f.controller.state.status).toBe("downloaded"));
    f.driver.quitAndInstall.mockImplementationOnce(() => Promise.reject(new Error("The relaunch helper did not start")) as never);
    await f.controller.install();
    expect(f.prepareInstall).toHaveBeenCalledTimes(1);
    expect(f.recoverInstall).toHaveBeenCalledTimes(1);
    expect(f.controller.state).toMatchObject({ status: "available", installMode: "download-page", canDownload: true });
    expect(f.controller.state.message).toBe("AgenC could not relaunch into this update. Download AgenC 0.2.0 from agenc.ag instead.");
  });

  it("keeps a runtime shutdown failure a retry, not a fallback", async () => {
    const f = fallbackFixture();
    f.driver.downloadUpdate.mockImplementation(async () => { f.driver.emit("update-downloaded", { version: "0.2.0" }); });
    await f.controller.check();
    await vi.waitFor(() => expect(f.controller.state.status).toBe("downloaded"));
    f.prepareInstall.mockRejectedValueOnce(new Error("Runtime shutdown timed out"));
    await f.controller.install();
    expect(f.driver.quitAndInstall).not.toHaveBeenCalled();
    expect(f.controller.state).toMatchObject({ status: "downloaded", installMode: "in-app", canInstall: true });
    expect(f.controller.state.message).toContain("safely restart");
  });

  it("without the fallback, failures stay errors as before", async () => {
    const f = fallbackFixture({ fallback: false });
    f.driver.downloadUpdate.mockRejectedValueOnce(new Error("socket hang up"));
    await f.controller.check();
    await vi.waitFor(() => expect(f.controller.state.status).toBe("error"));
    expect(f.controller.state.installMode).toBe("in-app");
  });
});

describe("installers that say why they stopped", () => {
  // The .deb installs behind the system's administrator prompt: it reports what
  // it waits for, and a failure carries its own words and the next step.
  async function readyWith(options: { openDownloadPage?: () => Promise<void>; installNote?: string | null; downloadPageFallback?: boolean } = {}) {
    const driver = new FakeUpdateDriver();
    const states: AppUpdateState[] = [];
    const recoverInstall = vi.fn<() => Promise<void>>(async () => undefined);
    const controller = new AppUpdateController({
      currentVersion: "0.1.0", driver, ...options,
      emit: state => states.push(state), installationBlocked: () => null,
      prepareInstall: async () => undefined, recoverInstall,
    });
    controllers.push(controller);
    driver.checkForUpdates.mockImplementation(async () => { driver.emit("update-available", { version: "0.2.0" }); });
    await controller.check();
    driver.downloadUpdate.mockImplementation(async () => { driver.emit("update-downloaded", { version: "0.2.0" }); });
    await controller.download();
    return { controller, driver, states, recoverInstall };
  }
  const failing = (error: unknown) => async () => { throw error; };

  it("shows what the installer waits for, only while installing", async () => {
    const f = await readyWith();
    f.driver.emit("install-status", "Waiting for the administrator password.");
    expect(f.controller.state.message).toBeNull();
    const authorized = deferred();
    f.driver.quitAndInstall.mockImplementation(async () => {
      f.driver.emit("install-status", "Waiting for the administrator password.");
      await authorized.promise;
    });
    const installing = f.controller.install();
    await vi.waitFor(() => expect(f.controller.state).toMatchObject({ status: "installing", message: "Waiting for the administrator password." }));
    f.driver.emit("install-status", "Installing AgenC 0.2.0.");
    expect(f.controller.state.message).toBe("Installing AgenC 0.2.0.");
    f.driver.emit("install-status", 42);
    f.driver.emit("install-status", "  ");
    expect(f.controller.state.message).toBe("Installing AgenC 0.2.0.");
    authorized.resolve();
    await installing;
  });

  it("keeps the download ready, in the installer's words, when the prompt was closed", async () => {
    const f = await readyWith({ openDownloadPage: async () => undefined });
    f.driver.quitAndInstall.mockImplementation(failing(new UpdateInstallError("pkexec exited 126",
      "The update was not installed because the password prompt was closed.", "retry")));
    await f.controller.install();
    expect(f.recoverInstall).toHaveBeenCalledTimes(1);
    expect(f.states.map(state => state.message)).toContain("The update was not installed. Restoring the app connection…");
    expect(f.controller.state).toMatchObject({ status: "downloaded", canInstall: true, installMode: "in-app",
      message: "The update was not installed because the password prompt was closed." });
    f.driver.quitAndInstall.mockImplementation(() => undefined);
    await f.controller.install();
    expect(f.driver.quitAndInstall).toHaveBeenCalledTimes(2);
  });

  it("continues from the download page when the installer asks, even without the macOS fallback", async () => {
    const openDownloadPage = vi.fn(async () => undefined);
    const f = await readyWith({ openDownloadPage, installNote: "This computer cannot show the administrator password prompt." });
    f.driver.quitAndInstall.mockImplementation(failing(new UpdateInstallError("No authentication agent found",
      "This desktop cannot show the prompt.", "download-page")));
    await f.controller.install();
    expect(f.controller.state).toMatchObject({ status: "available", installMode: "download-page", canDownload: true, canInstall: false,
      message: "This desktop cannot show the prompt. Download AgenC 0.2.0 from agenc.ag instead.",
      installNote: "This computer cannot show the administrator password prompt." });
    f.driver.downloadUpdate.mockClear();
    await f.controller.download();
    expect(openDownloadPage).toHaveBeenCalledTimes(1);
    expect(f.driver.downloadUpdate).not.toHaveBeenCalled();
    expect(f.controller.state.message).toBe("The download page for AgenC 0.2.0 is open in your browser.");
  });

  it("stays ready with the installer's words when no download page is configured", async () => {
    const f = await readyWith();
    f.driver.quitAndInstall.mockImplementation(failing(new UpdateInstallError("No authentication agent found",
      "This desktop cannot show the prompt.", "download-page")));
    await f.controller.install();
    expect(f.controller.state).toMatchObject({ status: "downloaded", installMode: "in-app", message: "This desktop cannot show the prompt." });
  });

  it("asks for a new download when the downloaded package no longer matched", async () => {
    const f = await readyWith({ openDownloadPage: async () => undefined });
    f.driver.quitAndInstall.mockImplementation(failing(new UpdateInstallError("helper exited 11", "Download the update again.", "download-again")));
    await f.controller.install();
    expect(f.controller.state).toMatchObject({ status: "available", installMode: "in-app", canDownload: true, canInstall: false,
      message: "Download the update again." });
    await f.controller.download();
    expect(f.driver.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(f.controller.state).toMatchObject({ status: "downloaded", canInstall: true, message: null });
  });

  it("an installer that throws synchronously is handled the same way", async () => {
    const f = await readyWith();
    f.driver.quitAndInstall.mockImplementationOnce(() => {
      throw new UpdateInstallError("no downloaded package", "AgenC 0.2.0 could not be installed.", "retry");
    });
    await f.controller.install();
    expect(f.controller.state).toMatchObject({ status: "downloaded", message: "AgenC 0.2.0 could not be installed." });
  });

  it("a failure that names no next step keeps the macOS behavior", async () => {
    const withFallback = await readyWith({ openDownloadPage: async () => undefined, downloadPageFallback: true });
    withFallback.driver.quitAndInstall.mockImplementation(failing(Object.assign(new Error("staged copy changed"),
      { userMessage: "The staged update changed." })));
    await withFallback.controller.install();
    expect(withFallback.states.map(state => state.message)).toContain("Restart could not complete. Restoring the app connection…");
    expect(withFallback.controller.state).toMatchObject({ status: "available", installMode: "download-page",
      message: "The staged update changed. Download AgenC 0.2.0 from agenc.ag instead." });
    const withoutFallback = await readyWith({ openDownloadPage: async () => undefined });
    withoutFallback.driver.quitAndInstall.mockImplementation(failing(new Error("installer refused")));
    await withoutFallback.controller.install();
    expect(withoutFallback.controller.state).toMatchObject({ status: "downloaded", installMode: "in-app",
      message: "Could not safely restart AgenC. Check active work and try again." });
  });
});


it("prevents closing the last window until the paid job and the package installer are both done", async () => {
  const f = await downloadedFixture();
  const ready = deferred();
  const helper = deferred();
  const driver = Object.assign(f.driver!, { waitingToQuit: true });
  f.prepareInstall.mockImplementationOnce(async ({ say }) => {
    say("A paid job needs your decision.");
    await ready.promise;
  });
  driver.quitAndInstall.mockImplementationOnce(async () => { await helper.promise; });
  const result = f.controller.install();
  await vi.waitFor(() => expect(f.controller.state.message).toBe("A paid job needs your decision."));
  expect(f.controller.keepInstallWindow(false)).toBe(true);
  ready.resolve();
  await vi.waitFor(() => expect(driver.quitAndInstall).toHaveBeenCalledOnce());
  expect(f.controller.keepInstallWindow(true)).toBe(true);
  driver.waitingToQuit = false;
  expect(f.controller.keepInstallWindow(true)).toBe(false);
  helper.resolve();
  await result;
});
