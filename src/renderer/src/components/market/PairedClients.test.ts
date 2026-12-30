import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "../../../../../tests/helpers/mini-dom.js";
import type { JobHandoff } from "../../../../vendor/agenc-wallet/connections.js";
import {
  PairedClients, pairedClientAccessLines,
  PairedClientAccessSummary,
} from "./PairedClients.js";

// Fictional clients, jobs and mocked saved permissions only.
const jobs = [
  { id: "job-alpha", title: "Alpha job" },
  { id: "job-beta", title: "Beta job" },
];
const grant = (
  connectionId: string,
  jobId: string,
  permissions: JobHandoff["permissions"],
): JobHandoff => ({
  connectionId,
  jobId,
  payer: "fictional-payer",
  permissions,
  grantedAt: 0,
});
const reader = { id: "client-reader", label: "Reader", access: "read" as const };
const trader = { id: "client-trader", label: "Trader", access: "trade" as const };

describe("paired client effective access summary", () => {
  it("summarises a read-only client with status access only", () => {
    const lines = pairedClientAccessLines({
      connection: reader,
      grants: [grant(reader.id, "job-alpha", ["status"])],
      jobs,
    });
    expect(lines).toContain(
      "This client is read only. It cannot buy services or settle deliveries.",
    );
    expect(lines).toContain("For Alpha job, this client can read job status.");
    expect(lines.join(" ")).not.toContain("delivery and files");
    expect(lines.join(" ")).not.toContain("propose a review");
  });

  it("combines status, files and review proposals when all are saved", () => {
    const lines = pairedClientAccessLines({
      connection: trader,
      // Saved out of display order on purpose: the summary stays plain.
      grants: [grant(trader.id, "job-beta", ["propose", "status", "artifacts"])],
      jobs,
    });
    expect(lines).toContain(
      "For Beta job, this client can read job status, read the delivery and files, and propose a review decision.",
    );
    expect(lines.join(" ")).toContain(
      "A proposal leaves the review and payment to the original payer.",
    );
  });

  it("distinguishes unavailable saved permissions from no access", () => {
    const unavailable = pairedClientAccessLines({
      connection: reader,
      grants: undefined,
      jobs,
    });
    expect(unavailable.join(" ")).toContain("Saved job permissions are unavailable");
    expect(unavailable.join(" ")).toContain(
      "This client may still have access.",
    );
    expect(unavailable.join(" ")).not.toContain("No saved job access");

    const none = pairedClientAccessLines({
      connection: reader,
      grants: [],
      jobs,
    });
    expect(none).toContain("No saved job access for this client.");
    expect(none.join(" ")).not.toContain("unavailable");
  });

  it("flags an unrecognised saved permission as unknown, not as no access", () => {
    const lines = pairedClientAccessLines({
      connection: reader,
      grants: [
        grant(reader.id, "job-alpha", [
          "status",
          "future-permission" as JobHandoff["permissions"][number],
        ]),
      ],
      jobs,
    });
    expect(lines).toContain("For Alpha job, this client can read job status.");
    expect(lines.join(" ")).toContain("does not recognize");
    expect(lines.join(" ")).toContain("Some access details are unavailable");
  });

  it("follows the selected client when switching clients", () => {
    const grants = [
      grant(reader.id, "job-alpha", ["status"]),
      grant(trader.id, "job-beta", ["artifacts", "propose"]),
    ];
    const first = renderToStaticMarkup(
      createElement(PairedClientAccessSummary, {
        connection: reader,
        grants,
        jobs,
      }),
    );
    const second = renderToStaticMarkup(
      createElement(PairedClientAccessSummary, {
        connection: trader,
        grants,
        jobs,
      }),
    );
    expect(first).toContain("Effective access for Reader");
    expect(first).toContain("For Alpha job, this client can read job status.");
    expect(first).not.toContain("Beta job");
    expect(second).toContain("Effective access for Trader");
    expect(second).toContain(
      "For Beta job, this client can read the delivery and files and propose a review decision.",
    );
    expect(second).not.toContain("Alpha job");
  });

  it("is read-only: it renders no controls that could change access", () => {
    const html = renderToStaticMarkup(
      createElement(PairedClientAccessSummary, {
        connection: reader,
        grants: [grant(reader.id, "job-alpha", ["status", "artifacts", "propose"])],
        jobs,
      }),
    );
    expect(html).not.toMatch(/<button|<input|<select|<textarea/);
    expect(html).toContain(
      "Changes apply when you save job access.",
    );
  });
});

afterEach(() => { vi.unstubAllGlobals(); });

async function openClients(handoffs: JobHandoff[] | undefined, failed = false) {
  const dom = installMiniDom();
  const call = vi.fn(async (method: string) => {
    if (method === "connections.list" && failed) throw new Error("Offline.");
    return { ok: true, result: { connections: [reader, trader], handoffs, agents: [], jobs } };
  });
  dom.window.agenc = { marketCall: call, marketPair: vi.fn(), marketContinuity: async () => ({}) };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  await act(async () => root.render(createElement(PairedClients)));
  const press = (label: string) => click(buttonNamed(dom, label)!);
  await press("Pair a project or another MCP client");
  const select = (i: number) => click(dom.document.querySelectorAll("button").filter(b => b.textContent === "Job access")[i]!);
  return { select, press, call, fail: () => { failed = true; }, text: () => dom.document.body.textContent,
    close: () => act(async () => root.unmount()) };
}

it("switches saved access without reading again, then marks it unavailable if the refresh after Save fails", async () => {
  const f = await openClients([grant(reader.id, "job-alpha", ["status"])]);
  try {
    await f.select(0);
    expect(f.text()).toContain("can read job status");
    await f.select(1);
    expect(f.text()).not.toContain("can read job status");
    expect(f.text()).toContain("No saved job access for this client.");
    await f.select(0);
    await f.press("Alpha job");
    expect(f.call).toHaveBeenCalledTimes(3);
    f.fail();
    await f.press("Save job access");
    expect(f.call).toHaveBeenCalledWith("connections.handoff", { id: reader.id, jobId: "job-alpha", permissions: ["status"] });
    expect(f.text()).toContain("Saved job permissions are unavailable");
    expect(f.text()).not.toContain("can read job status");
    expect(f.text()).not.toContain("No saved job access");
    expect(f.call).toHaveBeenCalledTimes(7);
  } finally { await f.close(); }
});

it("shows unavailable for missing handoffs even when a client and its jobs are listed", async () => {
  const f = await openClients(undefined);
  try {
    await f.select(0);
    expect(f.text()).toContain("Saved job permissions are unavailable");
    expect(f.text()).toContain("This client may still have access.");
    await f.press("Alpha job");
    expect(f.text()).toContain("Saved job permissions are unavailable");
    expect(f.text()).not.toContain("No saved job access");
  } finally { await f.close(); }
});

it("reports an unavailable first read even before a client can be selected", async () => {
  const f = await openClients([], true);
  try {
    expect(f.text()).toContain("Saved job permissions are unavailable.");
    expect(f.text()).not.toContain("No saved job access");
    expect(f.call).toHaveBeenCalledTimes(3);
  } finally { await f.close(); }
});
