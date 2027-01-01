import { afterEach, expect, it, vi } from "vitest";

const lock = vi.fn();
const check = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});

it("starts verification at the packaged Mac lock, before importing the window and Core services", async () => {
  vi.stubGlobal("process", Object.create(process, {
    platform: { value: "darwin" }, resourcesPath: { value: "/test/AgenC.app/Contents/Resources" },
    env: { value: {} },
  }));
  const on = vi.fn();
  vi.doMock("electron", () => ({ app: { on,
    isPackaged: true, getAppPath: () => "/test", getPath: () => "/profile",
    commandLine: { hasSwitch: () => false }, getVersion: () => "test",
  } }));
  vi.doMock("../src/main/earlierStarts.js", () => ({ earlierStart: () => null }));
  vi.doMock("../src/main/macUpdateStartup.js", () => ({ startMacInstance: lock }));
  vi.doMock("../src/main/macAppSignature.js", () => ({ startAppSignatureCheck: check }));
  lock.mockReturnValueOnce(false).mockReturnValueOnce(true);
  await import("../src/main/macEarlyLock.js");
  expect(check).not.toHaveBeenCalled();
  vi.resetModules();
  await import("../src/main/macEarlyLock.js");
  expect(lock).toHaveBeenCalledTimes(2);
  expect(on).toHaveBeenCalledWith("open-url",expect.any(Function));
  expect(on.mock.invocationCallOrder[0]).toBeLessThan(lock.mock.invocationCallOrder[0]);
  expect(check).toHaveBeenCalledOnce();
  expect(check.mock.invocationCallOrder[0]).toBeGreaterThan(lock.mock.invocationCallOrder[1]);
});
