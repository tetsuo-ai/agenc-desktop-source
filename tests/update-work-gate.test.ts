import { describe, expect, it, vi } from "vitest";
import { UpdateWorkGate } from "../src/main/updateWorkGate.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

describe("UpdateWorkGate", () => {
  it("starts open with no pending work", () => {
    const gate = new UpdateWorkGate();
    expect(gate.reserved).toBe(false);
    expect(gate.pending).toBe(0);
  });

  it("counts admission synchronously before invoking work or yielding", async () => {
    const gate = new UpdateWorkGate();
    const preparation = deferred<string>();
    const operation = gate.run(() => {
      expect(gate.pending).toBe(1);
      expect(() => gate.reserve()).toThrow("pending work");
      return preparation.promise;
    });
    expect(gate.pending).toBe(1);
    expect(() => gate.reserve()).toThrow("Wait for it to finish");
    expect(gate.reserved).toBe(false);
    preparation.resolve("prepared");
    await expect(operation).resolves.toBe("prepared");
    expect(gate.pending).toBe(0);
    gate.reserve();
    expect(gate.reserved).toBe(true);
  });

  it("rejects new work while reserved without invoking or counting it", async () => {
    const gate = new UpdateWorkGate();
    gate.reserve();
    const work = vi.fn(async () => "never");
    await expect(gate.run(work)).rejects.toThrow("AgenC is preparing an update. Try again after restart.");
    expect(work).not.toHaveBeenCalled();
    expect(gate.pending).toBe(0);
    expect(gate.reserved).toBe(true);
  });

  it("does not allow a second installer reservation", () => {
    const gate = new UpdateWorkGate();
    gate.reserve();
    expect(() => gate.reserve()).toThrow("AgenC is preparing an update");
    expect(gate.reserved).toBe(true);
    expect(gate.pending).toBe(0);
  });

  it("tracks independent work until every preparation completes", async () => {
    const gate = new UpdateWorkGate();
    const first = deferred<string>();
    const second = deferred<number>();
    const firstWork = gate.run(() => first.promise);
    const secondWork = gate.run(() => second.promise);
    expect(gate.pending).toBe(2);
    second.resolve(2);
    await expect(secondWork).resolves.toBe(2);
    expect(gate.pending).toBe(1);
    expect(() => gate.reserve()).toThrow("pending work");
    first.resolve("one");
    await expect(firstWork).resolves.toBe("one");
    expect(gate.pending).toBe(0);
    gate.reserve();
    expect(gate.reserved).toBe(true);
  });

  it("decrements pending work on synchronous throws", async () => {
    const gate = new UpdateWorkGate();
    const error = new Error("attachment preparation failed");
    const operation = gate.run<string>(() => { throw error; });
    await expect(operation).rejects.toBe(error);
    expect(gate.pending).toBe(0);
    gate.reserve();
    expect(gate.reserved).toBe(true);
  });

  it("decrements pending work on asynchronous rejection", async () => {
    const gate = new UpdateWorkGate();
    const preparation = deferred<string>();
    const error = new Error("session creation failed");
    const operation = gate.run(() => preparation.promise);
    expect(gate.pending).toBe(1);
    const rejected = expect(operation).rejects.toBe(error);
    preparation.reject(error);
    await rejected;
    expect(gate.pending).toBe(0);
    gate.reserve();
    expect(gate.reserved).toBe(true);
  });

  it("one failed operation cannot clear another pending operation", async () => {
    const gate = new UpdateWorkGate();
    const remaining = deferred<void>();
    const failed = gate.run(async () => { throw new Error("failed work"); });
    const running = gate.run(() => remaining.promise);
    await expect(failed).rejects.toThrow("failed work");
    expect(gate.pending).toBe(1);
    expect(() => gate.reserve()).toThrow("pending work");
    remaining.resolve();
    await running;
    expect(gate.pending).toBe(0);
  });

  it("release after recovery reopens admission and supports a later update", async () => {
    const gate = new UpdateWorkGate();
    gate.reserve();
    gate.release();
    expect(gate.reserved).toBe(false);
    await expect(gate.run(async () => "resumed")).resolves.toBe("resumed");
    expect(gate.pending).toBe(0);
    gate.reserve();
    expect(gate.reserved).toBe(true);
  });

  it("release is idempotent and cannot erase pending admission", async () => {
    const gate = new UpdateWorkGate();
    const preparation = deferred<void>();
    const operation = gate.run(() => preparation.promise);
    gate.release();
    gate.release();
    expect(gate.pending).toBe(1);
    expect(gate.reserved).toBe(false);
    expect(() => gate.reserve()).toThrow("pending work");
    preparation.resolve();
    await operation;
    gate.reserve();
    gate.release();
    gate.release();
    expect(gate.pending).toBe(0);
    expect(gate.reserved).toBe(false);
  });

  it("a nested async preparation keeps reservation closed until the outer work settles", async () => {
    const gate = new UpdateWorkGate();
    const attachment = deferred<void>();
    const outer = gate.run(async () => {
      const inner = gate.run(() => attachment.promise);
      expect(gate.pending).toBe(2);
      await inner;
      expect(gate.pending).toBe(1);
      expect(() => gate.reserve()).toThrow("pending work");
      return "admitted";
    });
    attachment.resolve();
    await expect(outer).resolves.toBe("admitted");
    expect(gate.pending).toBe(0);
    gate.reserve();
    expect(gate.reserved).toBe(true);
  });
});
