import { expect, it, vi } from "vitest";
import { purchaseJournal } from "../src/renderer/src/components/market/purchaseJournal.js";
import { marketCall } from "../src/renderer/src/market.js";

vi.mock("../src/renderer/src/market.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/renderer/src/market.js")>(), marketCall: vi.fn() }));

it("reopens a funded approval whose reply was lost and reads its outcome before another purchase", async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } as Storage;
  const form = () => purchaseJournal("sandbox:buyer", storage);
  const id = "approved-id";
  vi.mocked(marketCall).mockImplementationOnce(async (method, params) => {
    expect(form().pending()).toBe(id);
    expect([method, params]).toEqual(["approvals.decide", { approvalId: id, approve: true }]);
    throw new Error("Reply lost after funding");
  });
  await expect(form().confirm(id)).rejects.toThrow("Reply lost");
  const reopened = form();
  await expect(reopened.confirm("new-quote")).rejects.toThrow("previous purchase");
  vi.mocked(marketCall).mockResolvedValueOnce({ status: "approved", job: { id: "original-job" } } as never);
  expect(await reopened.outcome(id)).toMatchObject({ status: "approved", job: { id: "original-job" } });
  expect(vi.mocked(marketCall).mock.calls.map(([name]) => name)).toEqual(["approvals.decide", "approvals.outcome"]);
  reopened.clear(id);
  expect(form().pending()).toBeNull();
});
