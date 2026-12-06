import { expect, it, vi } from "vitest";
import { scopedChildCall } from "./childRoomHost.js";

const grant = { parentTask: "P".repeat(32), sellerAgentId: "seller_1", claimedAt: "5", roomId: "r".repeat(64) };
const request = { listing: "L".repeat(32), brief: "Summarise the file.", outputs: ["text"] };

it("sends a room's supplier request with the live room's grant only", async () => {
  const owner = vi.fn(async () => ({ ok: true }) as never);
  const call = scopedChildCall(owner, async () => grant);
  await call("child.request", { grant: { ...grant }, request });
  expect(owner).toHaveBeenCalledWith("child.request", { grant, request });
  await expect(call("child.request", { grant: { ...grant, roomId: "x".repeat(64) }, request })).rejects.toThrow(/another room/);
  await expect(call("child.delivery", { grant: { ...grant, sellerAgentId: "seller_2" } })).rejects.toThrow(/another room/);
  await expect(call("child.timeline", { parentTask: "Q".repeat(32) })).rejects.toThrow(/another room/);
  await call("child.timeline", { parentTask: grant.parentTask });
  expect(owner).toHaveBeenCalledTimes(2);
});

it("never lets a room change policy, refresh, consent or decide", async () => {
  const owner = vi.fn(async () => ({}) as never);
  const call = scopedChildCall(owner, async () => grant) as unknown as (method: string, params: unknown) => Promise<unknown>;
  for (const method of ["child.policy", "child.refresh", "child.authorizeShare", "child.decide"]) {
    await expect(call(method, { grant }), method).rejects.toThrow(/owner/);
  }
  expect(owner).not.toHaveBeenCalled();
});

it("reads the grant afresh on every call, as after a reconnect", async () => {
  let live = grant;
  const owner = vi.fn(async () => ({}) as never);
  const call = scopedChildCall(owner, async () => live);
  live = { ...grant, roomId: "n".repeat(64) };
  await expect(call("child.imported", { grant, receipt: "rc" })).rejects.toThrow(/another room/);
  await call("child.imported", { grant: live, receipt: "rc" });
  expect(owner).toHaveBeenCalledWith("child.imported", { grant: live, receipt: "rc" });
});
