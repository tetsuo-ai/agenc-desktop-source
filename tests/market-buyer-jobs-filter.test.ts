import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { buyerJobMatches, buyerJobStatusOptions, MarketJobs } from "../src/renderer/src/components/market/MarketJobs.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

/**
 * The buyer job list's local search and status filter: title or task address,
 * case-insensitively, combined with status, over the jobs already loaded.
 * Rows are hidden rather than unmounted, so an open delivery and its review
 * state survive filtering, and Clear restores the original order.
 */

const job = (over: Partial<JobView>): JobView => ({
  ...deliveredJob(),
  status: "working",
  statusText: "Working.",
  result: null,
  canApprove: false,
  canRefund: false,
  autoApproveAt: null,
  ...over,
});

describe("buyerJobMatches", () => {
  const repeated = [
    job({ id: "a", title: "Sea Haiku", task: "AlphaTask111", status: "paid" }),
    job({ id: "b", title: "sea haiku", task: "BetaTask222", status: "delivered" }),
    job({ id: "c", title: "Garden notes", task: null, status: "working" }),
  ];

  it("matches repeated titles case-insensitively, and status narrows them", () => {
    expect(repeated.filter((row) => buyerJobMatches(row, "SEA HAIKU", "all")).map((row) => row.id)).toEqual(["a", "b"]);
    expect(repeated.filter((row) => buyerJobMatches(row, "sea haiku", "paid")).map((row) => row.id)).toEqual(["a"]);
    expect(repeated.filter((row) => buyerJobMatches(row, "sea haiku", "delivered")).map((row) => row.id)).toEqual(["b"]);
  });

  it("matches a task address case-insensitively, in part", () => {
    expect(repeated.filter((row) => buyerJobMatches(row, "betatask", "all")).map((row) => row.id)).toEqual(["b"]);
    expect(repeated.filter((row) => buyerJobMatches(row, "ALPHATASK111", "delivered"))).toEqual([]);
  });

  it("a missing task address still matches by title and never by address", () => {
    expect(buyerJobMatches(repeated[2]!, "garden", "all")).toBe(true);
    expect(buyerJobMatches(repeated[2]!, "task", "all")).toBe(false);
    expect(buyerJobMatches(repeated[2]!, "", "working")).toBe(true);
    expect(buyerJobMatches(repeated[2]!, "  ", "paid")).toBe(false);
  });

  it("an empty search with all statuses matches everything, in order", () => {
    expect(repeated.filter((row) => buyerJobMatches(row, "", "all"))).toEqual(repeated);
  });

  it("the status filter speaks the word on the job's line, not a group", () => {
    const now = Date.now();
    const turnDown = { disputable: true, disputeEndsAt: now + 3_600_000, disputed: false, bond: null, ifNobodyActs: "buyer_refunded" as const, providerSuspended: false };
    const refunded = job({ id: "r", status: "refunded", result: { text: "Done.", uri: null, hash: "958ae81c", verified: true, files: [] } });
    const cancelled = job({ id: "x", status: "refunded", result: null });
    const turnedDown = job({ id: "t", status: "in_review", turnDown });
    const disputed = job({ id: "s", status: "in_review", turnDown: { ...turnDown, disputed: true } });
    const legacy = job({ id: "l", status: "in_review", turnDown: null });
    const all = [refunded, cancelled, turnedDown, disputed, legacy];
    const ids = (status: string) => all.filter((row) => buyerJobMatches(row, "", status, now)).map((row) => row.id);
    expect(ids("refunded")).toEqual(["r"]);
    expect(ids("cancelled")).toEqual(["x"]);
    expect(ids("turned down")).toEqual(["t"]);
    expect(ids("disputed")).toEqual(["s"]);
    expect(ids("in review")).toEqual(["l"]);
    // Choices are the words present, in lifecycle order, plus a chosen word at zero.
    expect(buyerJobStatusOptions(all, "all", now)).toEqual(["turned down", "disputed", "in review", "refunded", "cancelled"]);
    expect(buyerJobStatusOptions(all, "paid", now)).toEqual(["turned down", "disputed", "in review", "paid", "refunded", "cancelled"]);
    expect(buyerJobStatusOptions([], "paid", now)).toEqual(["paid"]);
  });
});

let dom: MiniDom;
const roots: (() => void)[] = [];

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  dom.window.agenc = {
    windowVisible: () => true,
    marketCall: async (method: string) => method === "jobs.reviewRecord"
      ? { ok: true, result: { quote: null, termsAvailable: false, entries: [], historyAvailable: true } }
      : { ok: true, result: {} },
  };
});

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((stop) => stop()));
  vi.unstubAllGlobals();
});

async function mount(buying: JobView[]) {
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  roots.push(() => root.unmount());
  let current = buying;
  dom.window.agenc.marketCall = async (method: string, params: { jobId?: string }) => method === "jobs.reviewRecord"
    ? { ok: true, result: { quote: null, termsAvailable: false, entries: [], historyAvailable: true } }
    : method === "jobs.get"
      ? { ok: true, result: { job: current.find((row) => row.id === params.jobId) } }
      : { ok: true, result: {} };
  const onFocused = vi.fn();
  const draw = (jobs: JobView[], focusJobId: string | null = null) => { current = jobs; return act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: jobs, working: [] } as never,
    role: "buying", onRole() {}, focusJobId, onFocused, onFindSomeone() {}, refresh() {},
  }))); };
  await draw(buying);
  const rows = () => box.querySelectorAll(".market-job");
  const visibleTitles = () => rows().filter((row) => !row.hasAttribute("hidden"))
    .map((row) => row.querySelector("strong")?.textContent);
  const search = () => box.querySelectorAll("input").find((node) => node.getAttribute("aria-label") === "Search jobs you paid for")!;
  const type = (text: string) => act(async () => {
    search().value = text;
    search().dispatchEvent(new MiniEvent("input"));
  });
  const pickStatus = (status: string) => act(async () => {
    const select = box.querySelector("select")!;
    select.value = status;
    select.dispatchEvent(new MiniEvent("change"));
  });
  const button = (label: string) => box.querySelectorAll("button").find((node) => node.textContent.trim() === label)!;
  const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  const statusOptions = () => box.querySelector("select")!.querySelectorAll("option").map((node) => node.textContent.trim());
  return { box, draw, rows, visibleTitles, search, type, pickStatus, button, click, onFocused, statusOptions };
}

const threeJobs = (): JobView[] => [
  job({ id: "a", title: "Sea haiku", task: "AlphaTask111", status: "paid", price: { lamports: "5000000", usdCents: 50 } }),
  job({ id: "b", title: "Sea haiku", task: "BetaTask222", status: "working", price: { lamports: "7000000", usdCents: 70 } }),
  job({ id: "c", title: "Garden notes", task: null, status: "working", price: { lamports: "9000000", usdCents: 90 } }),
];

describe("the buyer list filter", () => {
  it("states its loaded-jobs scope and combines search with status", async () => {
    const f = await mount(threeJobs());
    expect(f.box.textContent).toContain("Searches only the 3 jobs already loaded here, by title or task address.");
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku", "Garden notes"]);

    await f.type("SEA HAIKU");
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku"]);
    expect(f.box.textContent).toContain("Showing 2 of 3 loaded jobs.");

    await f.pickStatus("paid");
    expect(f.visibleTitles()).toEqual(["Sea haiku"]);
    expect(f.rows()[0]!.textContent).toContain("$0.50");
    expect(f.rows()[1]!.hasAttribute("hidden")).toBe(true);

    await f.type("betatask");
    expect(f.visibleTitles()).toEqual([]);
    expect(f.box.textContent).toContain("No loaded job matches that search and status.");

    await f.click(f.button("Clear the search and status"));
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku", "Garden notes"]);
    expect(f.search().value).toBe("");
    expect(f.box.textContent).toContain("Searches only the 3 jobs already loaded here");
  });

  it("Clear restores the original order, prices and actions", async () => {
    const f = await mount(threeJobs());
    const before = f.rows().map((row) => row.textContent);
    await f.type("garden");
    expect(f.visibleTitles()).toEqual(["Garden notes"]);
    await f.click(f.button("Clear"));
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku", "Garden notes"]);
    expect(f.rows().map((row) => row.textContent)).toEqual(before);
    expect(f.button("Clear").hasAttribute("disabled")).toBe(true);
  });

  it("filtering does not close an open delivery or reset its review state", async () => {
    const delivered = job({
      id: "d", title: "Delivered haiku", task: "DeltaTask444", status: "delivered",
      result: { text: "Three short points.", uri: null, hash: "958ae81c", verified: true, files: [] },
      canApprove: true, canAskChanges: true, canRefund: true,
    });
    const f = await mount([delivered, ...threeJobs()]);
    // A delivery opens by itself; open a second row by hand too.
    const rowButton = (index: number) => f.rows()[index]!.querySelector(".market-job-row")!;
    expect(rowButton(0).getAttribute("aria-expanded")).toBe("true");
    await f.click(rowButton(2));
    expect(rowButton(2).getAttribute("aria-expanded")).toBe("true");
    // Type an unsent review note on the open delivery.
    const askChanges = f.rows()[0]!.querySelectorAll("button").find((node) => node.textContent.trim() === "Ask for changes")!;
    await f.click(askChanges);
    const note = f.rows()[0]!.querySelector("textarea")!;
    await act(async () => {
      note.value = "Please tighten the second line.";
      note.dispatchEvent(new MiniEvent("input"));
    });
    expect(f.rows()[0]!.querySelector("textarea")!.value).toBe("Please tighten the second line.");
    const actionsBefore = f.rows()[0]!.querySelectorAll("button").map((node) => node.textContent.trim());
    expect(actionsBefore).toContain("Send");

    await f.type("garden");
    expect(f.visibleTitles()).toEqual(["Garden notes"]);
    // Hidden, not unmounted: the delivery is still open, its unsent note and
    // its actions intact on the same delivery.
    expect(f.rows()[0]!.hasAttribute("hidden")).toBe(true);
    expect(rowButton(0).getAttribute("aria-expanded")).toBe("true");
    expect(f.rows()[0]!.textContent).toContain("Three short points.");
    expect(f.rows()[0]!.querySelector("textarea")).toBe(note);
    expect(note.value).toBe("Please tighten the second line.");
    expect(f.rows()[0]!.querySelectorAll("button").map((node) => node.textContent.trim())).toEqual(actionsBefore);

    await f.click(f.button("Clear"));
    expect(f.visibleTitles()).toEqual(["Delivered haiku", "Sea haiku", "Sea haiku", "Garden notes"]);
    expect(rowButton(0).getAttribute("aria-expanded")).toBe("true");
    expect(rowButton(2).getAttribute("aria-expanded")).toBe("true");
    expect(f.rows()[0]!.querySelector("textarea")).toBe(note);
    expect(note.value).toBe("Please tighten the second line.");
    expect(f.rows()[0]!.querySelectorAll("button").map((node) => node.textContent.trim())).toEqual(actionsBefore);
  });

  it("a job moving from delivered to paid while filtered follows the status, still open", async () => {
    const delivered = job({
      id: "d", title: "Delivered haiku", task: "DeltaTask444", status: "delivered",
      result: { text: "Three short points.", uri: null, hash: "958ae81c", verified: true, files: [] },
      canApprove: true, canRefund: true,
    });
    const f = await mount([delivered, ...threeJobs()]);
    await f.pickStatus("delivered");
    expect(f.visibleTitles()).toEqual(["Delivered haiku"]);

    // Submitted, then paid, while the delivered filter is on.
    await f.draw([{ ...delivered, status: "paid", canApprove: false, canRefund: false }, ...threeJobs()]);
    expect(f.visibleTitles()).toEqual([]);
    expect(f.rows()[0]!.querySelector(".market-job-row")!.getAttribute("aria-expanded")).toBe("true");

    await f.pickStatus("paid");
    expect(f.visibleTitles()).toEqual(["Delivered haiku", "Sea haiku"]);
    expect(f.rows()[0]!.querySelector(".market-job-row")!.getAttribute("aria-expanded")).toBe("true");
    expect(f.rows()[0]!.textContent).toContain("Three short points.");
  });

  it("a reminder focusing a filter-hidden job scrolls to it shown, then clears the filter", async () => {
    const jobs = threeJobs();
    const f = await mount(jobs);
    // A no-match search hides every row and the list itself.
    await f.type("no such job");
    expect(f.visibleTitles()).toEqual([]);
    const list = f.box.querySelector(".market-jobs")!;
    expect(list.hasAttribute("hidden")).toBe(true);
    const target = f.rows()[1]!;
    expect(target.hasAttribute("hidden")).toBe(true);
    // Record what was hidden at the moment the row scrolls into view.
    const scrolled: { rowHidden: boolean; listHidden: boolean }[] = [];
    target.scrollIntoView = () => {
      scrolled.push({ rowHidden: target.hasAttribute("hidden"), listHidden: list.hasAttribute("hidden") });
    };
    expect(f.onFocused).not.toHaveBeenCalled();

    // Another screen (a reminder, Waiting for you) asks for the hidden job.
    await f.draw(jobs, "b");
    expect(scrolled).toEqual([{ rowHidden: false, listHidden: false }]);
    expect(f.onFocused).toHaveBeenCalledTimes(1);
    expect(target.querySelector(".market-job-row")!.getAttribute("aria-expanded")).toBe("true");
    // The filter is cleared, so the buyer lands on the full list at that job.
    expect(f.search().value).toBe("");
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku", "Garden notes"]);
    expect(list.hasAttribute("hidden")).toBe(false);
  });

  it("status choices match the words on the rows, and a chosen word stays at zero", async () => {
    const now = Date.now();
    const turnDown = { disputable: true, disputeEndsAt: now + 3_600_000, disputed: false, bond: null, ifNobodyActs: "buyer_refunded" as const, providerSuspended: false };
    const result = { text: "Done.", uri: null, hash: "958ae81c", verified: true, files: [] };
    const jobs = [
      job({ id: "r", title: "Refunded job", status: "refunded", result }),
      job({ id: "x", title: "Cancelled job", status: "refunded", result: null }),
      job({ id: "t", title: "Turned down job", status: "in_review", turnDown, result }),
      job({ id: "s", title: "Disputed job", status: "in_review", turnDown: { ...turnDown, disputed: true }, result }),
      job({ id: "l", title: "In review job", status: "in_review", turnDown: null, result }),
      job({ id: "p", title: "Paid job", status: "paid", result }),
    ];
    const f = await mount(jobs);
    // Every word a row carries is a choice; no group word stands in for one,
    // and words no loaded job carries are not offered.
    expect(f.statusOptions()).toEqual(
      ["All statuses", "turned down", "disputed", "in review", "paid", "refunded", "cancelled"]);
    for (const [status, title] of [
      ["refunded", "Refunded job"], ["cancelled", "Cancelled job"], ["turned down", "Turned down job"],
      ["disputed", "Disputed job"], ["in review", "In review job"], ["paid", "Paid job"],
    ] as const) {
      await f.pickStatus(status);
      expect(f.visibleTitles()).toEqual([title]);
    }
    // The paid job moves on while "paid" is chosen: the choice stays, at zero.
    await f.draw(jobs.map((row) => row.id === "p" ? { ...row, status: "working" as const } : row));
    expect(f.visibleTitles()).toEqual([]);
    expect(f.statusOptions()).toContain("paid");
    expect(f.box.querySelector("select")!.value).toBe("paid");
    expect(f.box.textContent).toContain("No loaded job matches that search and status.");
    await f.click(f.button("Clear the search and status"));
    expect(f.visibleTitles()).toHaveLength(6);
  });
});
