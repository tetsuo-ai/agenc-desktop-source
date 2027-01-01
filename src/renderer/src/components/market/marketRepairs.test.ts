import { act, createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { SingleFile, useFileReview } from "./SingleFile.js";
import { Report } from "./parts.js";
import { waitingRows } from "./WaitingForYou.js";
import { OfferRenewal } from "./OfferRenewal.js";
import { SellerReviewCard } from "./SellerQuote.js";
import * as posts from "./postList.js";
import { usePostList, type PostList } from "./ReadyToPost.js";

afterEach(() => vi.unstubAllGlobals());

it("explains Save by the check, including after a cancelled save", async () => {
  const dom = installMiniDom();
  dom.window.agenc = { marketSaveFile: vi.fn().mockResolvedValueOnce({ ok: false, cancelled: true })
    .mockResolvedValue({ ok: true, path: "delivery.zip" }) };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  function Review() {
    return h(SingleFile, { jobId: "job", hash: "a".repeat(64), file: { kind: "zip", bytes: 42 }, review: useFileReview("file") });
  }
  const save = () => act(async () => { buttonNamed(dom, "Save")!.dispatchEvent(new MiniEvent("click")); });
  try {
    await act(async () => root.render(h(Review)));
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(dom.document.body.textContent).toContain("Choose Save first");
      expect(dom.document.querySelector("input")!.hasAttribute("disabled")).toBe(true);
      await save();
    }
    expect(dom.document.body.textContent).not.toContain("Choose Save first");
    expect(dom.document.querySelector("input")!.hasAttribute("disabled")).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

it.each(["job", "service"] as const)("shows the email at Report even if opening mail appears to succeed for a %s", async kind => {
  const dom = installMiniDom();
  const report = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("No mail app"));
  dom.window.agenc = { marketReport: report };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  try {
    await act(async () => root.render(h(Report, { kind, address: "example" })));
    expect(dom.document.body.textContent).not.toContain("legal@");
    for (let press = 1; press <= 2; press++) {
      await act(async () => { buttonNamed(dom, "Report")!.dispatchEvent(new MiniEvent("click")); });
      expect(report).toHaveBeenNthCalledWith(press, kind, "example");
      expect(dom.document.body.textContent.match(/Or write to legal@agenc\.ag\./g)).toHaveLength(1);
    }
  } finally { await act(async () => root.unmount()); }
});

it("takes a refused renewal to that agent's service and offers no retry on Home", () => {
  const now = Date.now();
  const offer = { id: "copy", name: "Writer", wanted: true, listed: true, status: "live", approvalEndsAt: now / 1000 + 300, renewal: "refused" };
  const agent = { id: "seller", name: "Alice", earn: { enabled: true, offers: [offer] } };
  const onHome = vi.fn();
  const [row] = waitingRows({ now, names: new Map(), data: { overview: { agents: [agent] }, working: [], buying: [], approvals: [] }, onHome } as never);
  expect(row!.action.label).toBe("Edit on Home");
  if ("run" in row!.action) row!.action.run();
  expect(onHome).toHaveBeenCalledWith({ agentId: "seller", offerId: "copy" });
  expect(renderToStaticMarkup(h(OfferRenewal, { now, agentId: "seller", agentName: "Alice", offer, refresh() {} } as never))).not.toContain("Renew approval");
});

it("names the remaining limit and a one-time choice in the funding question", () => {
  const money = { lamports: "100000", usdCents: 21 };
  const quote = { registration: money, listings: money, checks: money, workingReserve: money, agentBalance: money,
    networkReserve: money, fromMain: money, transferFee: money, totalFromMain: money, dailyRemaining: { ...money, usdCents: 13 },
    requiresApproval: true, expiresAt: Date.now() + 3000 };
  const text = renderToStaticMarkup(h(SellerReviewCard, { agentName: "Ada", disabled: false,
    flow: { review: { action: { minPayCents: 1 }, quote } } as never })).replace(/<[^>]+>/g, "");
  expect(text).toContain("Ada can spend $0.13 more");
  expect(text).toContain("Approve this transfer once or cancel");
});

it("retires the Check later explanation when the remaining list disappears on a fresh read", async () => {
  const dom = installMiniDom();
  const next = { rows: [{ revision: "other" }] } as posts.SavedPosts;
  const read = vi.spyOn(posts, "readPosts").mockResolvedValue(next);
  vi.spyOn(posts, "keepPost").mockResolvedValue({ list: next, checks: [] } as never);
  vi.spyOn(posts, "takePosted").mockResolvedValue({ list: next, posted: 0, sent: false });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  let list!: PostList;
  function Hire({ epoch }: { epoch: number }) {
    list = usePostList("hire", true, { epoch, beforePurchase: async () => {}, checksChanged() {} }, () => {}, () => {}, true)!;
    return h("p", null, list.message);
  }
  try {
    await act(async () => root.render(h(Hire, { epoch: 1 })));
    await act(async () => list.keep());
    expect(dom.document.body.textContent).toContain("Kept for checking.");
    read.mockResolvedValue({ rows: [] });
    await act(async () => root.render(h(Hire, { epoch: 2 })));
    expect(list.rows).toHaveLength(0);
    expect(dom.document.body.textContent).toBe("");
  } finally { await act(async () => root.unmount()); vi.restoreAllMocks(); }
});
