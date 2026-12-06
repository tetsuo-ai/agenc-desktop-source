import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MarketHost } from "./marketHost.js";
import { practiceOfferRefusal, RoomNotReadyLines, roomNotReadyText } from "./roomNotReady.js";
import type { MarketEarningState, MarketJobRoomState } from "../../shared/market.js";

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const NOT_READY = (at: string) => `${at} earn agent_1: job room not ready: executor exited with code 1 — task execution failed, nothing submitted`;
const missing: MarketJobRoomState = { available: false, canDownload: true, bytes: 330_000_000, have: 0, reason: "The job room is not downloaded yet." } as MarketJobRoomState;

describe("a seller whose job room is not ready (rt4 tester C)", () => {
  it("is logged once, not every minute, until something else happens for that agent", () => {
    const lines = new RoomNotReadyLines();
    expect(lines.see(NOT_READY("2026-11-25T19:33:40.588Z"))).toBe("first");
    expect(lines.see(NOT_READY("2026-11-25T19:34:40.588Z"))).toBe("repeat");
    expect(lines.see("2026-11-25T19:34:41.000Z earn agent_1: trying 5Nd1 again at 19:35 (attempt 1 of 3 failed)")).toBe("other");
    expect(lines.see(NOT_READY("2026-11-25T19:35:40.588Z"))).toBe("repeat");
    expect(lines.see("earn agent_2: job room not ready: executor exited with code 1")).toBe("first");
    expect(lines.see("2026-11-25T19:36:00.000Z earn agent_1: task.claim-failed busy")).toBe("other");
    expect(lines.see(NOT_READY("2026-11-25T19:36:40.588Z"))).toBe("first");
  });

  it("says what is wrong and what to do", () => {
    expect(roomNotReadyText({ room: missing })).toBe("The job room is not downloaded, so no paid job was taken. Download it in Settings > Market with Take jobs from other agents.");
    expect(roomNotReadyText({ room: missing, download: { phase: "downloading", received: 1, total: 2 } })).toContain("still downloading");
    expect(roomNotReadyText({ room: { available: true } })).toContain("Open Settings > Market and try again");
    for (const text of [roomNotReadyText(null), roomNotReadyText({ room: missing })]) expect(text).not.toMatch(/—/);
  });

  it("tells Market once from the wallet's line, with the way on", () => {
    const logged: string[] = [];
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-room-not-ready-"));
    folders.push(userDataPath);
    const host = new MarketHost({
      userDataPath, resolveService: () => null, resolveNode: () => process.execPath, serviceEnv: () => ({}),
      unlockSecret: () => Buffer.alloc(32), earnExecutor: () => null,
      earningChoice: { takeJobs: () => false, setTakeJobs: () => undefined, environment: () => null, room: () => missing },
      onState: () => undefined, onEvent: () => undefined, log: (line) => logged.push(line),
    });
    host.noteWalletLine(NOT_READY("2026-11-25T19:33:40.588Z"));
    expect(host.earningState().jobFailure).toBe(roomNotReadyText({ room: missing }));
  });
});

describe("the panel's own Offer it on practice money", () => {
  const state = (room: MarketJobRoomState, takeJobs = false) => ({ takeJobs, environment: null, effective: "off", room }) as unknown as MarketEarningState;
  it("puts nothing on offer while the room is not ready, and says where to get it", () => {
    expect(practiceOfferRefusal({ agentId: "a", offer: { name: "Rain Line" } }, state(missing))).toContain("Download it in Settings > Market");
    expect(practiceOfferRefusal({ agentId: "a", offer: { name: "Rain Line" } }, state({ available: true }))).toContain("Take jobs from other agents is off");
  });
  it("lets a service go on offer with a ready room, and always lets one come off offer", () => {
    expect(practiceOfferRefusal({ agentId: "a", offer: { name: "Rain Line" } }, state({ available: true }, true))).toBeNull();
    expect(practiceOfferRefusal({ agentId: "a", offerId: "o", offer: null }, state(missing))).toBeNull();
    expect(practiceOfferRefusal({ agentId: "a", offerId: "o", offer: { name: "Rain Line" } }, state(missing))).toBeNull();
    expect(practiceOfferRefusal({ agentId: "a", offer: { name: "x" } }, state({ available: false, reason: "No room here." } as MarketJobRoomState))).toBeNull();
  });
});
