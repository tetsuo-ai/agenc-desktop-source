import { expect, it, vi } from "vitest";
import type { ChildHireView, ChildResult } from "../../../vendor/agenc-wallet/child-hire.js";
import { createChildRoomHooks } from "./childHire.js";

const grant = { parentTask: "parent", sellerAgentId: "seller", claimedAt: "123", roomId: "live-room" };
const request = { listing: "listing", brief: "Public instructions", outputs: ["text"] };
function host() {
  const view = {
    parent: { task: grant.parentTask, status: "working" },
    child: { task: "child", status: "delivered" },
    phase: "funded",
    sellerAgentId: grant.sellerAgentId,
    purchaseKey: "key",
    cutoff: 999,
  } as ChildHireView;
  const result: ChildResult = {
    ...grant,
    childTask: "child",
    purchaseKey: "key",
    receipt: "receipt",
    round: 1,
    deliveryHash: "a".repeat(64),
    text: "ok",
    files: [],
  };
  return {
    grant: vi.fn(async () => grant),
    request: vi.fn(async () => view),
    timeline: vi.fn(async () => view),
    delivery: vi.fn(async () => result),
    acknowledgeImport: vi.fn(async () => {}),
    park: vi.fn(async () => {}),
    importForRoom: vi.fn(async () => {}),
    resumeOnce: vi.fn(async () => {}),
  };
}
it("builds authority from the host grant and parks the model after requesting", async () => {
  const h = host(),
    hooks = createChildRoomHooks(h);
  await expect(hooks.request({ ...request, sellerAgentId: "main" })).rejects.toThrow();
  expect(h.request).not.toHaveBeenCalled();
  await hooks.request(request);
  expect(h.request).toHaveBeenCalledWith(grant, request);
  expect(h.park).toHaveBeenCalledWith(grant, "key");
});
it("rejects a seventh supplier output before asking for the room grant", async () => {
  const h = host();
  await expect(createChildRoomHooks(h).request({ ...request, outputs: Array(7).fill("text") })).rejects.toThrow();
  expect(h.grant).not.toHaveBeenCalled();
  expect(h.request).not.toHaveBeenCalled();
});

it("rechecks the room and stops before resume on a different child or failed import", async () => {
  const h = host(),
    hooks = createChildRoomHooks(h);
  const result = await h.delivery();
  h.delivery.mockResolvedValueOnce({ ...result, childTask: "unrelated" });
  await expect(hooks.resume()).rejects.toThrow();
  h.importForRoom.mockRejectedValueOnce(new Error("verification failed"));
  await expect(hooks.resume()).rejects.toThrow();
  expect(h.resumeOnce).not.toHaveBeenCalled();
  await hooks.resume();
  expect(h.acknowledgeImport).toHaveBeenCalledWith(grant, "receipt");
  expect(h.resumeOnce).toHaveBeenCalledWith(grant, "receipt");
});

it("permits the first turn, keeps pending work parked and admits the one queued continuation", async () => {
  const h = host();
  const delivered = await h.timeline();
  const hooks = createChildRoomHooks({ ...h, currentRunReceipt: () => "receipt" });
  h.timeline.mockRejectedValueOnce(Object.assign(new Error("Absent"), { code: "NOT_FOUND" }));
  expect(await hooks.resume()).toBe(false);
  h.timeline.mockResolvedValueOnce({ ...delivered, phase: "approval" });
  expect(await hooks.resume()).toBe(true);
  h.timeline.mockResolvedValueOnce({ ...delivered, child: { ...delivered.child, status: "waiting" } });
  expect(await hooks.resume()).toBe(true);
  expect(h.delivery).not.toHaveBeenCalled();
  h.timeline.mockResolvedValueOnce({ ...delivered, phase: "imported", importReceipt: "receipt" });
  expect(await hooks.resume()).toBe(false);
  expect(h.acknowledgeImport).toHaveBeenCalledWith(grant, "receipt");
  expect(h.resumeOnce).not.toHaveBeenCalled();
});

it("resumes a parent once on return timeout without reading or cancelling the funded child", async () => {
  const h = host();
  const view = await h.timeline();
  h.timeline.mockResolvedValue({ ...view, returnTimedOut: true });
  const timeout = "timeout:" + view.purchaseKey;
  expect(await createChildRoomHooks(h).resume()).toBe(true);
  expect(h.resumeOnce).toHaveBeenCalledWith(grant, timeout);
  expect(await createChildRoomHooks({ ...h, currentRunReceipt: () => timeout }).resume()).toBe(false);
  expect(h.delivery).not.toHaveBeenCalled();
});
