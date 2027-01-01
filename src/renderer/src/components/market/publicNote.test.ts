/** The note of a decision is published. On a job with private files the person says so before the decision can be sent. */
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { MarketJobs } from "./MarketJobs.js";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../market.js", async load => ({ ...await load<typeof import("../../market.js")>(), marketCall: call, resting: () => false,
  scheduleMarketRead: () => () => {}, whenMarketShown: (run: () => void) => { run(); return () => {}; } }));

afterEach(() => { vi.unstubAllGlobals(); });

const sol = (lamports: string) => ({ lamports, usdCents: 1 });
const later = Date.now() + 86_400_000;
/** A delivery nothing can be read for, so the person decides on it without its text. */
const job = { id: "job_1", role: "buying", kind: "request", status: "delivered", statusText: "Delivered.", title: "A report", request: "Prepare a report.", acceptance: [],
  agentId: "agent_1", listing: "", provider: null, task: "F1qYyDAYYS1sLxq5nDprfNknnwGPo7ssyKvhScv6f8Uc", price: sol("1000000"), createdAt: 1, updatedAt: 1, result: null,
  deliveryUnread: "unpublished", canApprove: false, canAskChanges: true, canRefund: true, reviewEndsAt: later, autoApproveAt: later, links: {} } as unknown as JobView;
const record = (more: Partial<ReviewRecord>): ReviewRecord => ({ entries: [], historyAvailable: true, termsAvailable: true, resubmitBy: null, draft: null,
  quote: { id: "quote_1", actions: ["change", "reject"], fee: sol("5000"), rejectionTotal: sol("5000"), disputeTotal: sol("0"), rejectionRent: sol("0"), disputeRent: sol("0"),
    bond: sol("0"), canPay: false, submissionCount: 1, deliveryHash: "ab".repeat(32), reviewEndsAt: later, reviewWindowSeconds: 86_400, estimatedResubmitBy: null }, notesPublic: true, ...more });

it.each([true, false])("asks for the agreement only on a job with private files (%s)", async privateFiles => {
  const dom = installMiniDom();
  vi.stubGlobal("Event", MiniEvent);
  call.mockImplementation(async (method: string) => method === "jobs.reviewRecord" ? record(privateFiles ? { notesNeedConsent: true } : {}) : { job });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const button = (name: string) => [...dom.document.querySelectorAll("button")].find(row => row.textContent === name)!;
  const press = (name: string) => act(async () => { button(name).dispatchEvent(new MiniEvent("click")); });
  await act(async () => root.render(createElement(MarketJobs, { role: "buying", focusJobId: "job_1", onRole: () => {}, onFocused: () => {}, onFindSomeone: () => {}, refresh: () => {},
    data: { overview: { network: "mainnet", main: { address: "fixture" }, agents: [], capabilities: [] }, buying: [job], working: [], approvals: [], offerAsks: [], workAsks: [] } } as never)));
  await press("Ask for changes");
  const note = dom.document.querySelector("textarea")! as unknown as { value: string; dispatchEvent(event: unknown): void };
  await act(async () => { note.value = "Row 4 is wrong."; note.dispatchEvent(new MiniEvent("input")); });
  const consent = dom.document.querySelector("[data-market-public-note]");
  expect(consent !== null).toBe(privateFiles);
  expect(dom.document.body.textContent).toContain("Anyone with the address can read these notes and files.");
  if (privateFiles) {
    expect(consent!.textContent).toContain("Anybody can read this note and the files with it, also when the job’s own files are private.");
    expect(button("Send").hasAttribute("disabled")).toBe(true);
    const tick = consent!.querySelector("input")! as unknown as { checked: boolean; dispatchEvent(event: unknown): void };
    await act(async () => { tick.checked = true; tick.dispatchEvent(new MiniEvent("click")); });
  }
  expect(button("Send").hasAttribute("disabled")).toBe(false);
  await press("Send");
  const sent = call.mock.calls.find(([method]) => method === "jobs.confirmReview")![1];
  expect(sent).toEqual({ jobId: "job_1", review: { action: "change", quoteId: "quote_1", note: "Row 4 is wrong.", attachments: [], files: [], ...(privateFiles && { publicNote: true }) } });
  await act(async () => root.unmount());
});

it("opens only the delivery the person chose and never hands its address to the browser", async () => {
  const dom = installMiniDom();
  vi.stubGlobal("Event", MiniEvent);
  const externalDelivery = "b".repeat(64);
  const pending = { ...job, deliveryUnread: "external", externalDelivery };
  const presses: unknown[] = [];
  call.mockImplementation(async (method: string, params: { openSource?: string }) => {
    if (params.openSource) presses.push([method, params]);
    return method === "jobs.reviewRecord" ? record({}) : { job: pending };
  });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  try {
    await act(async () => root.render(createElement(MarketJobs, { role: "buying", focusJobId: job.id, onRole: () => {}, onFocused: () => {}, onFindSomeone: () => {}, refresh: () => {},
      data: { overview: { network: "mainnet", main: { address: "fixture" }, agents: [], capabilities: [] }, buying: [pending], working: [], approvals: [], offerAsks: [], workAsks: [] } } as never)));
    expect(presses).toEqual([]);
    const buttons = [...dom.document.querySelectorAll("button")];
    expect(buttons.some(b => b.textContent === "Ask for changes")).toBe(true);
    expect(buttons.some(b => b.textContent === "Turn it down")).toBe(true);
    const open = buttons.filter(b => b.textContent === "Open from the worker’s server");
    expect(open).toHaveLength(1);
    expect(dom.document.body.textContent).toContain("The worker's server will see your internet address.");
    await act(async () => { open[0]!.dispatchEvent(new MiniEvent("click")); });
    expect(presses).toEqual([["jobs.get", { jobId: job.id, openSource: externalDelivery }]]);
  } finally { await act(async () => root.unmount()); }
});

it.each(["external", "gone"])("gives one reason and one next step for a file that is %s", async state => {
  const dom = installMiniDom();
  const external = state === "external";
  const reason = external ? "This file is on the worker's own server. The worker's server will see your internet address."
    : "The file at the provider's address changed or is gone. Nothing was paid.";
  const result = { text: null, uri: null, verified: true, hash: "ab".repeat(32), file: { kind: "zip", bytes: 42 }, files: [] };
  const row = { ...job, canApprove: true, deliveryUnread: undefined, result };
  const next = { ...row, result: null, deliveryUnread: external ? "external" : "mismatch",
    externalDelivery: external ? "b".repeat(64) : undefined, updatedAt: 2 };
  let blocked = external;
  call.mockImplementation(async (method: string) => {
    const data = record({});
    return method === "jobs.reviewRecord" ? { ...data, quote: { ...data.quote, canPay: !blocked,
      paymentBlockedReason: blocked ? reason : undefined } } : { job: next };
  });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const draw = () => act(async () => root.render(createElement(MarketJobs, { role: "buying", focusJobId: job.id, onRole() {}, onFocused() {}, onFindSomeone() {}, refresh() {},
    data: { overview: { agents: [], capabilities: ["private-job-inputs"] }, buying: [blocked ? next : row], working: [], approvals: [] } } as never)));
  try {
    await draw();
    if (!external) {
      blocked = true;
      await draw();
      const retry = dom.document.querySelectorAll("button").find(b => b.textContent === "Check the delivery again")!;
      await act(async () => { retry.dispatchEvent(new MiniEvent("click")); });
      expect.soft(dom.document.body.textContent).toContain("Checked again.");
    } else {
      expect(dom.document.body.textContent).toContain("Open from the worker’s server");
      expect.soft(dom.document.body.textContent).not.toContain("Check the delivery again");
    }
    const text = dom.document.body.textContent;
    expect.soft(text.split(reason)).toHaveLength(2);
    expect.soft(text).not.toContain("Delivery changed.");
    expect(text).not.toContain("Inspect verified delivery");
  } finally { await act(async () => root.unmount()); }
});

it("keeps the file refusal once when the payment and the next check give the same reason", async () => {
  const dom = installMiniDom();
  dom.window.agenc = { marketSaveFile: async () => ({ ok: true, path: "delivery.zip" }) };
  const { MarketError } = await import("../../market.js");
  const gone = "The file at the provider's address changed or is gone. Nothing was paid.";
  const result = { text: null, uri: null, verified: true, hash: "ab".repeat(32), file: { kind: "zip", bytes: 42 }, files: [] };
  const row = { ...job, canApprove: true, deliveryUnread: undefined, result };
  let refused = false;
  call.mockImplementation(async (method: string) => {
    if (method === "jobs.approve") {
      refused = true;
      throw new MarketError("NOT_ALLOWED", gone);
    }
    const data = record({});
    return method === "jobs.reviewRecord" ? { ...data, quote: { ...data.quote, canPay: !refused,
      paymentBlockedReason: refused ? gone : undefined } } : { job: row };
  });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const press = (name: string) => act(async () => {
    dom.document.querySelectorAll("button").find(b => b.textContent.startsWith(name))!.dispatchEvent(new MiniEvent("click"));
  });
  try {
    await act(async () => root.render(createElement(MarketJobs, { role: "buying", onRole() {}, onFocused() {}, refresh() {},
      data: { overview: { agents: [], capabilities: [] }, buying: [row], working: [], approvals: [] } } as never)));
    await press("Save");
    const box = dom.document.querySelector("input")! as unknown as { checked: boolean; dispatchEvent(event: MiniEvent): void };
    await act(async () => { box.checked = true; box.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 800)); });
    await press("Approve and pay");
    expect(refused).toBe(true);
    expect(dom.document.querySelector(".market-error")?.textContent).toContain(gone);
    expect(dom.document.body.textContent.split(gone)).toHaveLength(2);
  } finally { await act(async () => root.unmount()); }
});
