/**
 * Hire's first page is kept on this computer between starts of the app (`keptServices.ts`), so Hire opens at once on
 * a slow line and keeps a list while the marketplace is away. It says how old that list is once the new one is late,
 * and a list of an app whose services looked different, a very old one or practice money's is never shown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { mountCountedMarket, NETWORK, type CountedMarketOptions } from "./helpers/market-read-counter.js";
import type { DiscoveryPage } from "../src/vendor/agenc-wallet/discovery.js";

const HIRE = "#market-place-hire";
const LIST = `${HIRE} .market-services`;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

type Row = { form: string; page: DiscoveryPage; at: number };
/** What is on the disk: it stays when the app's modules are loaded anew, as at a new start. */
let disk: Map<string, Row>;
let away = false;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.resetModules();
  disk = new Map();
  away = false;
  const db = {
    createObjectStore() {}, close() {},
    transaction() {
      const tx = {
        oncomplete() {},
        objectStore: () => ({
          get: (key: string) => { queueMicrotask(() => tx.oncomplete()); return { result: structuredClone(disk.get(key)) }; },
          put: (row: Row, key: string) => { disk.set(key, structuredClone(row)); queueMicrotask(() => tx.oncomplete()); return { result: key }; },
        }),
      };
      return tx;
    },
  };
  // The saved forms have their own database.
  installDraftDB();
  const forms = indexedDB;
  vi.stubGlobal("indexedDB", {
    open(name: string) {
      if (name !== "agenc.market.lists") return forms.open(name);
      const request = { result: db, onupgradeneeded() {}, onsuccess() {} };
      queueMicrotask(() => { request.onupgradeneeded(); request.onsuccess(); });
      return request;
    },
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A start of the app: its modules are loaded anew, it recalls the list, and the person opens Hire. */
async function start(find?: CountedMarketOptions["find"]) {
  vi.resetModules();
  const { recallServices } = await import("../src/renderer/src/components/market/useServices.js");
  await recallServices("mainnet");
  const market = await mountCountedMarket("answers", { mainnet: true, find: (params, answer) =>
    away ? Promise.resolve(NETWORK) : find ? find(params, answer) : answer() });
  await market.go("hire");
  return market;
}
const after = <T>(ms: number, value: () => Promise<T>) => new Promise((resolve) => setTimeout(resolve, ms)).then(value);

describe("Hire keeps its list between starts", () => {
  it("opens on the list of the last start while the new one is being read, and says how old it is only when that takes long", async () => {
    const first = await start();
    await first.advance(2_000);
    expect(first.textOf(LIST)).toContain("Haiku Writer");
    await first.unmount();
    vi.setSystemTime(Date.now() + 3 * 60 * MINUTE);

    const second = await start((_params, answer) => after(6_000, answer));
    // Mounting took a second of the fake clock already.
    expect(second.textOf(LIST)).toContain("Haiku Writer");
    expect(second.textOf(HIRE)).not.toContain("Updated");
    await second.advance(3_000);
    expect(second.textOf(HIRE)).toMatch(/Updated 3 hours ago\. Refresh/u);
    expect(second.textOf(LIST)).toContain("Haiku Writer");
    await second.advance(4_000);
    expect(second.textOf(HIRE)).not.toContain("Updated");
    expect(second.textOf(LIST)).toContain("Haiku Writer");
  }, 60_000);

  it("shows no age when the new list comes in time", async () => {
    const first = await start();
    await first.advance(2_000);
    await first.unmount();
    vi.setSystemTime(Date.now() + DAY);
    const second = await start((_params, answer) => after(1_000, answer));
    for (let spent = 0; spent < 5_000; spent += 250) {
      expect(second.textOf(HIRE)).not.toContain("Updated");
      await second.advance(250);
    }
  }, 60_000);

  it("keeps the list, its age and Try again while the marketplace is away", async () => {
    const first = await start();
    await first.advance(2_000);
    await first.unmount();
    vi.setSystemTime(Date.now() + 2 * DAY);
    away = true;
    const second = await start();
    await second.advance(4_000);
    expect(second.textOf(LIST)).toContain("Haiku Writer");
    expect(second.textOf(HIRE)).toMatch(/Updated 2 days ago/u);
    expect(second.textOf(HIRE)).toContain("Try again");
    away = false;
    await second.press("Try again", HIRE);
    await second.advance(1_000);
    expect(second.textOf(HIRE)).not.toMatch(/Updated|Try again/u);
    expect(second.textOf(LIST)).toContain("Haiku Writer");
  }, 60_000);

  it("offers nothing more below a kept list, whose search the wallet no longer knows", async () => {
    const first = await start(async (_params, answer) => {
      const found = await answer() as { ok: true; result: DiscoveryPage };
      return { ...found, result: { ...found.result, total: 640, cursor: "c1" } };
    });
    await first.advance(2_000);
    const kept = disk.get("mainnet")!;
    expect(kept.page.cursor).toBeUndefined();
    expect(kept.page.total).toBe(kept.page.services.length);
    expect(kept.page.services.length).toBeGreaterThan(0);
  }, 60_000);

  it("writes at most once a minute, though an open list is read every 20 s", async () => {
    const market = await start();
    await market.advance(1_000);
    const at = disk.get("mainnet")!.at;
    await market.advance(40_000);
    expect(disk.get("mainnet")!.at).toBe(at);
    await market.advance(40_000);
    expect(disk.get("mainnet")!.at).toBeGreaterThan(at);
  }, 60_000);
});

describe("a kept list that is not shown", () => {
  const page = { services: [{ listing: "Haiku", name: "Haiku Writer" }], total: 1 } as unknown as DiscoveryPage;
  const kept = async () => import("../src/renderer/src/components/market/keptServices.js");

  it("one of an app whose services looked different", async () => {
    const { keepServices, readKeptServices } = await kept();
    await keepServices("mainnet", { page, at: Date.now() });
    expect((await readKeptServices("mainnet"))?.page.services).toHaveLength(1);
    disk.get("mainnet")!.form = "another app";
    expect(await readKeptServices("mainnet")).toBeUndefined();
  });

  it("one older than two weeks, or from a clock that ran ahead", async () => {
    const { keepServices, readKeptServices } = await kept();
    const now = Date.now();
    await keepServices("mainnet", { page, at: now });
    expect(await readKeptServices("mainnet", now + 14 * DAY)).toBeDefined();
    expect(await readKeptServices("mainnet", now + 14 * DAY + 1)).toBeUndefined();
    expect(await readKeptServices("mainnet", now - 1)).toBeUndefined();
  });

  it("practice money's, or an empty one", async () => {
    const { keepServices } = await kept();
    await keepServices("sandbox", { page, at: Date.now() });
    await keepServices("mainnet", { page: { ...page, services: [], total: 0 }, at: Date.now() });
    expect(disk.size).toBe(0);
  });

  it("one that cannot be read or written, which stops nothing", async () => {
    const { keepServices, readKeptServices } = await kept();
    vi.stubGlobal("indexedDB", { open() { throw new Error("no storage here"); } });
    await keepServices("mainnet", { page, at: Date.now() });
    expect(await readKeptServices("mainnet")).toBeUndefined();
  });
});
