import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { JobHandoff } from "../../../../vendor/agenc-wallet/connections.js";
import {
  pairedClientAccessLines,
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
      "This client is read only: it cannot buy services or settle deliveries.",
    );
    expect(lines).toContain("Alpha job: can read job status.");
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
      "Beta job: can read job status; can read the delivery and files; can propose a review decision.",
    );
    expect(lines.join(" ")).toContain(
      "A review proposal does not decide the review or move payment",
    );
  });

  it("distinguishes unavailable saved permissions from no access", () => {
    const unavailable = pairedClientAccessLines({
      connection: reader,
      grants: undefined,
      jobs,
    });
    expect(unavailable.join(" ")).toContain("unavailable right now");
    expect(unavailable.join(" ")).toContain(
      "Unavailable does not mean this client has no access.",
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
    expect(lines).toContain("Alpha job: can read job status.");
    expect(lines.join(" ")).toContain("does not recognise");
    expect(lines.join(" ")).toContain("not the same as no access");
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
    expect(first).toContain("Alpha job: can read job status.");
    expect(first).not.toContain("Beta job");
    expect(second).toContain("Effective access for Trader");
    expect(second).toContain(
      "Beta job: can read the delivery and files; can propose a review decision.",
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
      "Read-only summary of saved permissions. Ticking boxes below changes nothing until you save job access.",
    );
  });
});
