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
