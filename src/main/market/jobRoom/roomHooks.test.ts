import { expect, it, vi } from "vitest";
import { askRoomBuyer } from "./roomHooks.js";

it("sends a blocking question only through a live job conversation", async () => {
  const send = vi.fn(async () => {});
  const session = { send, roomTurnState: async () => "ready" as const };
  await askRoomBuyer(session, "Which date should appear in the report?");
  expect(send).toHaveBeenCalledWith({ id: expect.stringMatching(/^[a-f0-9]{32}$/), kind: "question", parent: null,
    body: "Which date should appear in the report?" });
  for (const state of ["parked", "expired"] as const)
    await expect(askRoomBuyer({ send, roomTurnState: async () => state }, "Duplicate?")).rejects.toThrow();
  await expect(askRoomBuyer(session, " ")).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
