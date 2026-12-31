// 0.1.37: Open jobs shows every open job to everybody, also before an agent is set up to take work.
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";

vi.mock("../../market.js", async (load) => ({ ...(await load<typeof import("../../market.js")>()), marketCall: vi.fn(async () => { throw new Error("no wallet"); }) }));

const { OpenJobRows, openJobNote, openJobsCount } = await import("./PublicOpenJobs.js");
const { MarketWorkerJobs } = await import("./MarketWorkerJobs.js");
const { marketCall } = await import("../../market.js");
const { keepOpenJobs, resetOpenJobsMemoryForTest } = await import("./openJobsMemory.js");
const { whenWords } = await import("./plainWords.js");

const usdc = { pda: "Task1", title: "Copy and sort tables in chat answers", reward_usdc: "5.00 USDC", reward_usd: null, reward_sol: null,
  deadline_utc: "2027-01-19T13:23:00.000Z", min_reputation: 3000 };
const sol = { pda: "Task2", title: "Name my bakery", reward_usd: "$1.40", reward_sol: "0.0139", deadline_utc: null, min_reputation: 3100 };
const ends = `Ends ${whenWords(Date.parse(usdc.deadline_utc))}`;
const money = (lamports: string, usdCents: number | null) => ({ lamports, usdCents });
const agent = (enabled: boolean) => ({ id: "a1", name: "Claude Code", address: "Addr1", earn: { enabled, chooseOpenJobs: true },
  balance: money("900000", 9), balanceKnown: true }) as unknown as AgentView;
const screen = (agents: AgentView[]) => renderToStaticMarkup(createElement(MarketWorkerJobs, { agents, supported: true, refresh: () => {} }));
const rows = (props: Partial<Parameters<typeof OpenJobRows>[0]> = {}) =>
  renderToStaticMarkup(createElement(OpenJobRows, { jobs: [usdc, sol], posted: new Set<string>(), ...props }));

beforeEach(() => { resetOpenJobsMemoryForTest(); });
afterEach(() => { vi.unstubAllGlobals(); });

async function openJobs(read: () => Promise<unknown>) {
  const dom = installMiniDom();
  dom.window.agenc = { marketPublicTasks: read };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  await act(async () => root.render(createElement(MarketWorkerJobs, {
    agents: [agent(true)], supported: true, ownDelivery: true, refresh() {},
  })));
  return {
    text: () => dom.document.body.textContent,
    click: async (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); }),
    close: async () => act(async () => root.unmount()),
  };
}

describe("the open jobs everybody sees", () => {
  it("shows each job's name, pay and end, USDC jobs included", () => {
    const html = rows();
    expect(html).toContain("Copy and sort tables in chat answers");
    expect(html).toContain("5.00 USDC");
    expect(html).toContain(ends);
    expect(html).toContain("Name my bakery");
    expect(html).toContain("$1.40");
    expect(html).toContain("https://agenc.ag/tasks/Task1");
  });
  it("says what a job asks for only when a new agent does not have it", () => {
    expect(openJobNote(usdc, false)).toBe(ends);
    expect(openJobNote(sol, false)).toBe("only for agents with a reputation of 3100 or more (a new one has 3000)");
    expect(openJobNote(usdc, true)).toBe(`You posted this one · ${ends}`);
  });
  it("counts what it shows", () => {
    expect(openJobsCount(1, false)).toBe("1 job is open now.");
    expect(openJobsCount(7, false)).toBe("7 jobs are open now.");
    expect(openJobsCount(100, true)).toBe("100 or more jobs are open now.");
  });
  it("offers a closer look only to an agent that takes work, and never for the person's own job", () => {
    expect(rows()).not.toContain("Look at it");
    expect(rows({ onLook: () => {} }).match(/Look at it/gu)).toHaveLength(2);
    const own = rows({ onLook: () => {}, posted: new Set(["Task1"]) });
    expect(own.match(/Look at it/gu)).toHaveLength(1);
    expect(own).toContain("You posted this one");
  });
});

describe("where Open jobs shows them", () => {
  it("shows the requested job and refuses it before offering a separate look at the job already held", async () => {
    const held = { task: "HeldTask", title: usdc.title, criteria: [], reward: money("100000", 1), payout: money("90000", 0.9),
      deposit: money("500000", 5), expiresAt: null, releaseBy: null, canSubmit: true, canRelease: true, reviewSeconds: 3600 };
    const message = "Finish or release the worker's current job before choosing another.";
    vi.mocked(marketCall).mockResolvedValueOnce({ jobs: [], held, next: null,
      eligibility: { task: usdc.pda, code: "held", message, retryable: true } } as never)
      .mockResolvedValueOnce({ jobs: [], held, next: null } as never)
      .mockResolvedValueOnce({ jobs: [], held: { ...held, task: "AnotherTask" }, next: null } as never);
    const view = await openJobs(async () => ({ ok: true, tasks: [usdc] }));
    try {
      await view.click("Look at it");
      expect(view.text()).toContain(usdc.pda);
      expect(view.text()).toContain(usdc.reward_usdc);
      expect(view.text()).toContain(message);
      expect(view.text()).not.toMatch(/Write the delivery|Review submission|Review release|Review claim/);
      await view.click(`Open held job ${held.title} ${held.task}`);
      expect(marketCall).toHaveBeenLastCalledWith("work.list", expect.objectContaining({ task: held.task }));
      expect(view.text()).toContain("Write the delivery myself");
      expect(view.text()).toContain("Review submission");
      expect(view.text()).toContain("Review release");
      await view.click("Refresh jobs");
      expect(marketCall).toHaveBeenLastCalledWith("work.list", expect.objectContaining({ task: held.task }));
      expect(view.text()).toContain("AnotherTask");
      expect(view.text()).not.toMatch(/Write the delivery|Review submission|Review release/);
      await view.click("Back to open jobs");
      expect(view.text()).toContain("Look at it");
    } finally { await view.close(); }
  });

  it("keeps all pages through a failed continuation and restarts with a fresh cursor", async () => {
    const read = vi.fn().mockResolvedValueOnce({ ok: true, tasks: [usdc], next_cursor: "one" })
      .mockResolvedValueOnce({ ok: true, tasks: [sol], next_cursor: "two" })
      .mockResolvedValueOnce({ ok: false, message: "That task cursor has expired." })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, tasks: [sol], next_cursor: "new" })
      .mockResolvedValueOnce({ ok: true, tasks: [usdc] });
    const view = await openJobs(read);
    try {
      await view.click("Show more jobs");
      await view.click("Show more jobs");
      expect(view.text()).toContain("expired");
      expect(view.text()).not.toContain("Show more jobs");
      await view.click("Start again from page 1");
      expect(view.text()).toContain("could not be read");
      expect(view.text()).toContain(usdc.title);
      expect(view.text()).toContain(sol.title);
      await view.click("Start again from page 1");
      expect(read).toHaveBeenLastCalledWith({ page_size: 100 });
      expect(view.text()).not.toContain(usdc.title);
      await view.click("Show more jobs");
      expect(read).toHaveBeenLastCalledWith({ cursor: "new" });
      expect(view.text()).toContain(usdc.title);
    } finally { await view.close(); }
  });

  it("offers a restart if the remaining jobs expired before the next page", async () => {
    const read = vi.fn().mockResolvedValueOnce({ ok: true, tasks: [usdc], next_cursor: "one" })
      .mockResolvedValueOnce({ ok: true, tasks: [], next_cursor: null })
      .mockResolvedValueOnce({ ok: true, tasks: [sol] });
    const view = await openJobs(read);
    try {
      await view.click("Show more jobs");
      expect(view.text()).toContain(usdc.title);
      expect(view.text()).toContain("No more jobs");
      await view.click("Start again from page 1");
      expect(view.text()).toContain(sol.title);
    } finally { await view.close(); }
  });

  it("never suggests releasing another contest entry early", async () => {
    vi.mocked(marketCall).mockResolvedValueOnce({ jobs: [], held: { task: "HeldTask", title: sol.title, contest: true }, next: null,
      eligibility: { task: usdc.pda, code: "held", message: "Finish or release the worker's current job before choosing another." } } as never);
    const view = await openJobs(async () => ({ ok: true, tasks: [usdc] }));
    try {
      await view.click("Look at it");
      expect(view.text()).toContain("cannot be released early");
      expect(view.text()).not.toContain("Finish or release");
    } finally { await view.close(); }
  });

  it("counts unreadable rows even when none could be shown, and retries in place", async () => {
    const read = vi.fn().mockResolvedValueOnce({ ok: true, tasks: [], skipped_rows: 1 })
      .mockResolvedValueOnce({ ok: true, tasks: [usdc], skipped_rows: 2 })
      .mockResolvedValueOnce({ ok: true, tasks: [] });
    const view = await openJobs(read);
    try {
      expect(view.text()).not.toContain("No jobs are open");
      expect(view.text()).toContain("1 row could not be read");
      await view.click("Retry");
      expect(view.text()).toContain("2 rows could not be read");
      expect(view.text()).toContain(usdc.title);
      await view.click("Retry");
      expect(view.text()).toContain("No jobs are open right now.");
    } finally { await view.close(); }
  });

  it("reads the list for an agent that is not set up, for one that is, and without any agent", () => {
    const before = screen([agent(false)]);
    expect(before).toContain("Set up to take work");
    expect(before).toContain("Reading the open jobs.");
    expect(screen([agent(true)])).toContain("Reading the open jobs.");
    const nobody = screen([]);
    expect(nobody).toContain("Choosing an open job needs a job room");
    expect(nobody).toContain("Reading the open jobs.");
  });
  it("gives way to the wallet's own list once it was read", () => {
    keepOpenJobs(agent(true), { page: { jobs: [], next: null, held: null }, eligibility: "", short: undefined, address: "", balanceRead: "900000" });
    const html = screen([agent(true)]);
    expect(html).toContain("Refresh jobs");
    expect(html).not.toContain("Reading the open jobs.");
  });
});

it("reads page one again a minute after the last page and dates the count", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValueOnce({ ok: true, tasks: [usdc], next_cursor: "last" })
    .mockResolvedValueOnce({ ok: true, tasks: [sol], next_cursor: null })
    .mockResolvedValue({ ok: true, tasks: [sol], next_cursor: null });
  const view = await openJobs(read);
  try {
    await view.click("Show more jobs");
    expect(view.text()).toContain(usdc.title);
    expect(view.text()).toContain(sol.title);
    await act(async () => vi.advanceTimersByTimeAsync(61000).then(() => {}));
    expect(read).toHaveBeenLastCalledWith({ page_size: 100 });
    expect(view.text()).not.toContain(usdc.title);
    expect(view.text()).toContain("Checked at");
  } finally { await view.close(); vi.useRealTimers(); }
});

it("keeps typed words through a failed release check and clears them for another claim", async () => {
  vi.useFakeTimers();
  const held = { task: "HeldTask", claimId: "first", title: usdc.title, criteria: [], reward: money("100000", 1), payout: money("90000", 1),
    deposit: money("500000", 5), expiresAt: null, releaseBy: null, canSubmit: true, canRelease: true, reviewSeconds: 3600,
    releaseWindow: { phase: "early", pauseAt: Math.floor(Date.now() / 1000) + 2 } };
  const page = { jobs: [], held, next: null };
  vi.mocked(marketCall).mockResolvedValueOnce(page as never).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...page, held: { ...held, releaseWindow: null } } as never)
    .mockResolvedValueOnce({ ...page, held: { ...held, claimId: "next", releaseWindow: null } } as never);
  const view = await openJobs(async () => ({ ok: true, tasks: [usdc] }));
  try {
    await view.click("Browse open jobs");
    await view.click("Write the delivery myself");
    const field = () => document.querySelector("textarea");
    await act(async () => {
      field()!.value = "My draft";
      field()!.dispatchEvent(new MiniEvent("input") as unknown as Event);
    });
    await act(async () => vi.advanceTimersByTimeAsync(3000).then(() => {}));
    expect(field()?.value).toBe("My draft");
    expect(view.text()).toContain("Try again");
    for (const label of ["Review submission", "Review release"])
      expect(Array.from(document.body.querySelectorAll("button")).find(b => b.textContent === label)?.hasAttribute("disabled")).toBe(true);
    await view.click("Try again");
    expect(field()?.value).toBe("My draft");
    await view.click("Refresh jobs");
    expect(field()?.value).not.toBe("My draft");
  } finally { await view.close(); vi.useRealTimers(); }
});

it("shows why Market cannot open a buyer-hosted job beside the jobs it can take", () => {
  const unavailable_reason = "The buyer keeps this job outside the marketplace. Market cannot open or take it.";
  const outside = { ...usdc, unavailable_reason };
  const html = rows({ jobs: [outside, sol], onLook: () => {} });
  expect(html).toContain(unavailable_reason);
  expect(html.match(/Look at it/g)).toHaveLength(1);
  expect(html).not.toContain("tasks/" + outside.pda);
});

it("offers Report only for another person's open job", () => {
  const html = rows({ posted:new Set([usdc.pda]) });
  const jobs = html.split("</li>");
  expect(jobs[0]).not.toContain("Report");
  expect(jobs[1]).toContain(">Report</button>");
});

it("reports the open task by address from the list and the closer look, never from a held job", async () => {
  const job = { task: usdc.pda, title: usdc.title, criteria: [], reward: money("100000", 1), payout: money("90000", 1),
    deposit: money("500000", 5), expiresAt: null, releaseBy: null, canSubmit: false, canRelease: false, reviewSeconds: 3600 };
  vi.mocked(marketCall).mockResolvedValueOnce({ jobs: [job], held: null, next: null } as never)
    .mockResolvedValueOnce({ jobs: [], held: job, next: null } as never);
  const view = await openJobs(async () => ({ ok: true, tasks: [usdc] }));
  const report = vi.fn(async () => {});
  Object.assign(window.agenc, { marketReport: report });
  try {
    await view.click("Report");
    await view.click("Look at it");
    await view.click("Report");
    expect(report.mock.calls).toEqual([["job", usdc.pda], ["job", usdc.pda]]);
    await view.click("Refresh jobs");
    expect(view.text()).not.toContain("Report");
  } finally { await view.close(); }
});
