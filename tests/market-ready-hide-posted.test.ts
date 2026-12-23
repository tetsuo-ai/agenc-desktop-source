/**
 * Ready to post's "Hide posted" toggle. It hides only rows that were posted
 * without a problem, while waiting, failed, held and active rows stay. The
 * filter changes what is drawn, never numbering, the index Edit and Remove
 * send, the list total or the order the list posts in.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];

beforeEach(() => { vi.resetModules(); });
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.unstubAllGlobals();
});

const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });

function cost(usdCents: number) {
  return { sol: String(usdCents * 100_000), usdCents, usdc: "0", reward: String(usdCents * 100_000), back: String(8_000_000) };
}

function row(revision: string, request: string, extra: { posted?: boolean; problem?: string } = {}) {
  return {
    revision, at: 1_700_000_000_000, cost: cost(100),
    last: { id: "purchase-" + revision, jobId: "job-" + revision },
    fields: {
      request, criteria: "Checked", date: "", reviewText: "1", reviewUnit: "86400", agentId: "agent_1",
      reward: "1.00", usdc: false, days: "3", slots: "1", reputation: "0", mask: "0", fileNames: "",
    },
    ...extra,
  };
}

async function renderList(initial: Record<string, unknown>) {
  const dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  (dom.window as unknown as Record<string, unknown>).agenc = { timeline: false };
  const { ReadyToPost } = await import("../src/renderer/src/components/market/ReadyToPost.js");
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  stop.push(() => root.unmount());
  const full = {
    ready: true, busy: false, formVersion: 0, message: "", posting: undefined as string | undefined,
    edit: vi.fn(), remove: vi.fn(), add: vi.fn(), keep: vi.fn(), check: vi.fn(), post: vi.fn(), ...initial,
  };
  const render = async () => act(async () => root.render(createElement(ReadyToPost, { list: full as never, disabled: false, canEdit: true })));
  await render();
  const toggle = () => box.querySelector(".market-post-hide")!;
  const rows = () => box.querySelectorAll("li");
  const update = async (next: Record<string, unknown>) => { Object.assign(full, next); await render(); };
  return { box, full, toggle, rows, update };
}

const titles = (items: MiniElement[]) => items.map(item => item.querySelector("strong")!.textContent);
const control = (item: MiniElement | undefined, verb: string) =>
  item!.querySelectorAll("button").find(b => (b.getAttribute("aria-label") ?? "").startsWith(verb + " "))!;
const rowTitled = (list: MiniElement[], title: string) => list.find(li => li.querySelector("strong")!.textContent === title);

it("hides only cleanly posted rows from a mixed list, keeping numbering, targeting, totals and posting order", async () => {
  const rows = [
    row("a", "Posted first", { posted: true }),
    row("b", "Waiting second"),
    row("c", "Failed third", { problem: "The price changed." }),
    row("d", "Posted with a problem", { posted: true, problem: "Posted on a new quote." }),
    row("e", "Held fifth"),
    row("f", "Active sixth", { posted: true }),
    row("g", "Posted seventh", { posted: true }),
  ];
  const list = await renderList({ rows, pending: { id: "purchase-e", jobId: "job-e", revision: "e" }, posting: "f" });
  const toggle = list.toggle();
  expect(toggle.localName).toBe("button");
  expect(toggle.getAttribute("type")).toBe("button");
  expect(toggle.textContent).toBe("Hide posted");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(toggle.hasAttribute("disabled")).toBe(false);
  toggle.focus();
  expect(list.box.ownerDocument!.activeElement).toBe(toggle);
  expect(titles(list.rows())).toEqual(rows.map(r => r.fields.request));
  expect(list.box.textContent).toContain("2 requests, $2.00 in total.");

  await click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  // Waiting, failed, posted with a problem, held and active rows stay in order.
  expect(titles(list.rows())).toEqual(["Waiting second", "Failed third", "Posted with a problem", "Held fifth", "Active sixth"]);
  // Numbering and every control's name keep the row's place in the full list.
  const waiting = rowTitled(list.rows(), "Waiting second");
  const failed = rowTitled(list.rows(), "Failed third");
  const problem = rowTitled(list.rows(), "Posted with a problem");
  const held = rowTitled(list.rows(), "Held fifth");
  const active = rowTitled(list.rows(), "Active sixth");
  expect(control(waiting, "Remove").getAttribute("aria-label")).toBe("Remove Waiting second, request 2");
  expect(control(failed, "Remove").getAttribute("aria-label")).toBe("Remove Failed third, request 3");
  expect(control(problem, "Remove").getAttribute("aria-label")).toBe("Remove Posted with a problem, request 4");
  expect(control(held, "Remove").getAttribute("aria-label")).toBe("Remove Held fifth, request 5");
  expect(control(active, "Remove").getAttribute("aria-label")).toBe("Remove Active sixth, request 6");
  expect(control(waiting, "Edit").getAttribute("aria-label")).toBe("Edit Waiting second, request 2");
  expect(control(waiting, "Edit").hasAttribute("disabled")).toBe(false);
  expect(control(failed, "Edit").hasAttribute("disabled")).toBe(false);
  expect(control(problem, "Edit").hasAttribute("disabled")).toBe(true);
  expect(control(held, "Edit").hasAttribute("disabled")).toBe(true);
  expect(control(active, "Edit").hasAttribute("disabled")).toBe(true);
  expect(control(held, "Remove").hasAttribute("disabled")).toBe(true);
  // Edit and Remove send the row's original index, not its place among the visible ones.
  await click(control(waiting, "Edit"));
  await click(control(waiting, "Remove"));
  await click(control(failed, "Remove"));
  await click(control(problem, "Remove"));
  expect(list.full.edit.mock.calls).toEqual([[1]]);
  expect(list.full.remove.mock.calls).toEqual([[1], [2], [3]]);
  // Totals are unchanged while rows are hidden; a held purchase keeps the posting action off as before.
  expect(list.box.textContent).toContain("2 requests, $2.00 in total.");
  expect(list.box.querySelector(".market-purchase-decision")).toBeNull();
  await click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(titles(list.rows())).toEqual(rows.map(r => r.fields.request));
  expect(list.box.textContent).toContain("2 requests, $2.00 in total.");
}, 20_000);

it("keeps the total and the one posting action unchanged while posted rows are hidden, then the filter restores", async () => {
  const rows = [row("a", "Posted one", { posted: true }), row("b", "Waiting two"), row("c", "Posted three", { posted: true }), row("d", "Waiting four")];
  const list = await renderList({ rows });
  const before = list.box.querySelector(".market-purchase-decision")!.textContent;
  expect(before).toBe("Post all 2 for $2.00 from your main balance");
  expect(list.box.textContent).toContain("2 requests, $2.00 in total.");
  await click(list.toggle());
  expect(titles(list.rows())).toEqual(["Waiting two", "Waiting four"]);
  expect(list.box.querySelector(".market-purchase-decision")!.textContent).toBe(before);
  expect(list.box.textContent).toContain("2 requests, $2.00 in total.");
  await click(list.box.querySelector(".market-purchase-decision")!);
  expect(list.full.post).toHaveBeenCalledTimes(1);
  await click(list.toggle());
  expect(titles(list.rows())).toEqual(["Posted one", "Waiting two", "Posted three", "Waiting four"]);
});

it("hides every cleanly posted row when all are posted and restores them with the same toggle", async () => {
  const rows = [row("a", "First posted", { posted: true }), row("b", "Second posted", { posted: true }), row("c", "Third posted", { posted: true })];
  const list = await renderList({ rows });
  expect(list.rows()).toHaveLength(3);
  expect(list.box.querySelector(".market-purchase-decision")).toBeNull();
  await click(list.toggle());
  expect(list.toggle().getAttribute("aria-pressed")).toBe("true");
  expect(list.rows()).toHaveLength(0);
  expect(list.box.textContent).toContain("3 posted requests are hidden.");
  // The toggle stays enabled with nothing else to click, so the rows can come back.
  expect(list.toggle().hasAttribute("disabled")).toBe(false);
  expect(list.box.textContent).not.toContain("Post all");
  await click(list.toggle());
  expect(list.toggle().getAttribute("aria-pressed")).toBe("false");
  expect(titles(list.rows())).toEqual(["First posted", "Second posted", "Third posted"]);
  expect(list.box.textContent).not.toContain("posted requests are hidden");

  const one = await renderList({ rows: [row("a", "Only posted", { posted: true })] });
  await click(one.toggle());
  expect(one.box.textContent).toContain("1 posted request is hidden.");
  await click(one.toggle());
  expect(titles(one.rows())).toEqual(["Only posted"]);
});

it("keeps failed or problem rows visible and offers the toggle disabled until something is cleanly posted", async () => {
  const failedOnly = await renderList({ rows: [row("a", "Failed only", { problem: "Market could not get a quote. Try again." })] });
  expect(failedOnly.toggle().getAttribute("aria-pressed")).toBe("false");
  expect(failedOnly.toggle().hasAttribute("disabled")).toBe(true);
  await click(failedOnly.toggle());
  expect(titles(failedOnly.rows())).toEqual(["Failed only"]);

  const problemOnly = await renderList({ rows: [row("a", "Posted with a problem", { posted: true, problem: "Posted on a new quote." })] });
  expect(problemOnly.toggle().hasAttribute("disabled")).toBe(true);
  await click(problemOnly.toggle());
  expect(titles(problemOnly.rows())).toEqual(["Posted with a problem"]);
});

it("keeps a posted row in view when it becomes held or active, and stays off when a new list has nothing posted", async () => {
  const rows = [row("a", "Clean posted", { posted: true }), row("b", "Still clean", { posted: true }), row("c", "Now held", { posted: true })];
  const list = await renderList({ rows });
  await click(list.toggle());
  expect(list.rows()).toHaveLength(0);
  // Held and active rows stay visible while the cleanly posted ones stay hidden.
  await list.update({ pending: { id: "purchase-c", jobId: "job-c", revision: "c" }, posting: "d", rows: [...rows, row("d", "Active now", { posted: true })] });
  expect(titles(list.rows())).toEqual(["Now held", "Active now"]);
  expect(list.toggle().getAttribute("aria-pressed")).toBe("true");
  // With no cleanly posted rows left, the next press starts over with everything visible.
  await list.update({ rows: [row("a", "New waiting row")], pending: undefined, posting: undefined });
  expect(list.toggle().hasAttribute("disabled")).toBe(true);
  expect(list.toggle().getAttribute("aria-pressed")).toBe("false");
  await click(list.toggle());
  expect(list.toggle().getAttribute("aria-pressed")).toBe("false");
  expect(titles(list.rows())).toEqual(["New waiting row"]);
});
