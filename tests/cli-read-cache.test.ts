import { describe, expect, it } from "vitest";
import { CliReadCache } from "../src/main/daemon/cliReadCache.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("shared read-only Core CLI answers", () => {
  it("shares a read that is still running", async () => {
    const cache = new CliReadCache({ ttlMs: 5_000 });
    const pending = deferred<string>();
    let loads = 0;
    const load = () => { loads += 1; return pending.promise; };
    const first = cache.read("providers", load);
    const second = cache.read("providers", load);
    pending.resolve("table");
    expect(await first).toBe("table");
    expect(await second).toBe("table");
    expect(loads).toBe(1);
  });

  it("reuses a finished answer until it is older than the window", async () => {
    let now = 1_000;
    const cache = new CliReadCache({ ttlMs: 5_000, now: () => now });
    let loads = 0;
    const load = async () => { loads += 1; return `answer ${loads}`; };
    expect(await cache.read("plugins", load)).toBe("answer 1");
    now += 4_999;
    expect(await cache.read("plugins", load)).toBe("answer 1");
    now += 1;
    expect(await cache.read("plugins", load)).toBe("answer 2");
    expect(loads).toBe(2);
  });

  it("keeps answers apart by key", async () => {
    const cache = new CliReadCache({ ttlMs: 5_000 });
    const a = await cache.read("config get service_tier", async () => "priority");
    const b = await cache.read("config get reasoning_effort", async () => "high");
    expect([a, b]).toEqual(["priority", "high"]);
  });

  it("never keeps a failed read", async () => {
    const cache = new CliReadCache({ ttlMs: 5_000 });
    let loads = 0;
    await expect(cache.read("providers", async () => { loads += 1; throw new Error("Core is starting"); })).rejects.toThrow("Core is starting");
    expect(await cache.read("providers", async () => { loads += 1; return "table"; })).toBe("table");
    expect(loads).toBe(2);
  });

  it("turns a loader that throws at once into a rejected read", async () => {
    const cache = new CliReadCache({ ttlMs: 5_000 });
    await expect(cache.read("providers", () => { throw new Error("no Core"); })).rejects.toThrow("no Core");
    expect(await cache.read("providers", async () => "table")).toBe("table");
  });

  it("asks Core again after a change, also while an older read is running", async () => {
    const cache = new CliReadCache({ ttlMs: 5_000 });
    const older = deferred<string>();
    const before = cache.read("providers", () => older.promise);
    cache.invalidate();
    const after = cache.read("providers", async () => "with the new key");
    older.resolve("without the key");
    expect(await before).toBe("without the key");
    expect(await after).toBe("with the new key");
    // The older read finishing late must not bring its answer back.
    expect(await cache.read("providers", async () => "third")).toBe("with the new key");
  });
});

describe("scoped invalidation", () => {
  it("drops only the answers a change can move", async () => {
    const cache = new CliReadCache({ ttlMs: 5_000 });
    let loads = 0;
    const load = async () => { loads += 1; return loads; };
    await cache.read("config get model", load);
    await cache.read("providers", load);
    await cache.read("plugins", load);
    cache.invalidate(["config get ", "providers"]);
    expect(await cache.read("plugins", load)).toBe(3);
    expect(await cache.read("providers", load)).toBe(4);
    expect(await cache.read("config get model", load)).toBe(5);
  });
});
