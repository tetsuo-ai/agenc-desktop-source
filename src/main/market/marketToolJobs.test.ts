/**
 * How a chat's market_status and market_review read jobs (agenc-protocol
 * #357): every page of a list, so an older job that is not finished is not
 * left out; a long delivery whole when it fits in a chat, and said to be the
 * start when it does not; the checks the delivery has to pass beside it; and
 * market_balance counting money held in jobs past the first page.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { JobResult, JobStatus, JobView } from "../../vendor/agenc-wallet/types.js";
import { JOBS_PAGE } from "../../shared/marketJobs.js";
import { CHAT_DELIVERY_MAX_CHARS, MOST_OLDER_OPEN_JOBS, PARTIAL_DELIVERY_NOTE, SHORTENED_IN_LIST_NOTE } from "./marketToolJobs.js";
import { MARKET_TOOLS } from "../../vendor/agenc-wallet/tools.js";
import { marketToolShapes, registerMarketTools, type MarketToolHost } from "./marketTools.js";

let closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });

function job(id: string, status: JobStatus, overrides: Partial<JobView> = {}): JobView {
  return {
    id, role: "buying", kind: "hire", agentId: "agent_1", title: `Job ${id}`, request: "A long report.", acceptance: [],
    price: usd(40), status, statusText: status, createdAt: 1, updatedAt: 1, task: null, listing: null, provider: null,
    result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false,
    canApprove: status === "delivered", canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null, ...overrides,
  };
}

const delivered = (text: string, extra: Partial<JobResult> = {}): JobResult => ({
  text, uri: null, hash: "ab12", verified: true, files: [], ...extra,
});

/** A wallet on the agent's connection that pages `jobs.list` as #357 does, and answers the rest from `answers`. */
function wallet(all: readonly JobView[], answers: Record<string, (params: Record<string, unknown>) => unknown> = {}) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push([method, params]);
    if (method === "jobs.list") {
      const from = params.before === undefined ? 0 : all.findIndex((entry) => entry.id === params.before) + 1;
      return { jobs: all.slice(from, from + Number(params.limit ?? 50)) };
    }
    const answer = answers[method];
    if (answer === undefined) throw new Error(`unexpected ${method}`);
    return answer(params);
  };
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = { agentConnection: async () => ({ client, agentId: "agent_1" }) };
  return { host, calls };
}

async function session(host: MarketToolHost) {
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null);
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(() => client.close(), () => server.close());
  return client;
}

const textOf = (result: unknown): Record<string, any> =>
  JSON.parse((result as { content: { text: string }[] }).content[0]!.text);

describe("the tools' own argument limits", () => {
  it("take every job and service id the wallet's tools take, and no longer one", () => {
    // A seller's job id (earn_<agent>_<task>) is longer than a buyer's: the
    // id a list hands out must fit when it is asked for again.
    const checked: string[] = [];
    for (const spec of MARKET_TOOLS) {
      const properties = spec.inputSchema.properties as Record<string, { minLength?: number; maxLength?: number }> | undefined;
      const shape = (marketToolShapes as Record<string, Record<string, { safeParse: (value: unknown) => { success: boolean } }>>)[spec.name];
      for (const field of ["job_id", "service"]) {
        const id = properties?.[field];
        if (id?.maxLength === undefined) continue;
        const what = `${spec.name} ${field}`;
        checked.push(what);
        expect(shape?.[field]?.safeParse("j".repeat(id.maxLength)).success, what).toBe(true);
        expect(shape?.[field]?.safeParse("j".repeat(id.maxLength + 1)).success, what).toBe(false);
        if ((id.minLength ?? 0) > 1) expect(shape?.[field]?.safeParse("j".repeat(id.minLength! - 1)).success, what).toBe(false);
      }
    }
    expect(checked.sort()).toEqual(["market_hire service", "market_review job_id", "market_status job_id"]);
  });
});

describe("market_status and market_review read jobs whole", () => {
  it("lists the most recent jobs, then older ones that are not finished, reading every page", async () => {
    // 12 newest jobs are paid; older ones: one waiting for a look, one turned down, the rest paid.
    const all = [
      ...Array.from({ length: 12 }, (_, index) => job(`new_${index}`, "paid")),
      ...Array.from({ length: 60 }, (_, index) => job(`old_${index}`, index === 7 ? "delivered" : index === 55 ? "in_review" : "paid")),
    ];
    const { host, calls } = wallet(all);
    const client = await session(host);
    const body = textOf(await client.callTool({ name: "market_status", arguments: {} }));
    expect(body.ok).toBe(true);
    expect(body.message).toBe("Your 10 most recent jobs, and 2 older ones that are not finished.");
    expect(body.jobs.map((entry: { job_id: string }) => entry.job_id)).toEqual([
      ...all.slice(0, 10).map((entry) => entry.id), "old_7", "old_55",
    ]);
    // Page after page on the agent's own connection, each after the last job of the one before.
    expect(calls).toEqual([
      ["jobs.list", { agentId: "agent_1", limit: JOBS_PAGE }],
      ["jobs.list", { agentId: "agent_1", limit: JOBS_PAGE, before: all[JOBS_PAGE - 1]!.id }],
      // The authenticated agent's own reminders, read once (track F).
      ["jobs.inbox", {}],
    ]);
  });

  it("keeps the tool's own words when nothing older waits, and lists at most so many older ones", async () => {
    const quiet = wallet([job("a", "delivered"), job("b", "paid")]);
    const quietBody = textOf(await (await session(quiet.host)).callTool({ name: "market_status", arguments: {} }));
    expect(quietBody.message).toBe("Your 2 most recent jobs.");
    const many = wallet(Array.from({ length: 80 }, (_, index) => job(`j_${index}`, "waiting")));
    const manyBody = textOf(await (await session(many.host)).callTool({ name: "market_status", arguments: {} }));
    expect(manyBody.jobs).toHaveLength(10 + MOST_OLDER_OPEN_JOBS);
  });

  it("hands on a long delivery whole when it fits a chat, with the checks it had to pass", async () => {
    const start = "x".repeat(2_000);
    const rest = `${start}${"y".repeat(8_000)}`;
    const long = job("long", "delivered", {
      acceptance: ["Under 3,000 words", "  ", "Cites every source"],
      result: delivered(start, { textTruncated: true, uri: "https://example.org/report.pdf" }),
    });
    const { host, calls } = wallet([long], {
      "jobs.get": () => ({ job: long }),
      "jobs.delivery": () => ({ result: delivered(rest, { textTruncated: false, uri: "https://example.org/report.pdf" }) }),
    });
    const client = await session(host);
    const body = textOf(await client.callTool({ name: "market_status", arguments: { job_id: "long" } }));
    expect(body.job.delivery.untrusted_content).toBe(rest);
    expect(body.job.delivery.untrusted_content_is_partial).toBeUndefined();
    // The link stays, beside the text.
    expect(body.job.delivery.link).toBe("https://example.org/report.pdf");
    // The buyer's own checks, as data, blank lines left out.
    expect(body.job.acceptance).toEqual(["Under 3,000 words", "Cites every source"]);
    expect(calls.map(([method]) => method)).toEqual(["jobs.get", "jobs.delivery"]);
  });

  it("says a delivery too long for a chat is only its start, and where the user reads all of it", async () => {
    const start = "z".repeat(2_000);
    const huge = job("huge", "delivered", { result: delivered(start, { textTruncated: true }) });
    const tooLong = wallet([huge], {
      "jobs.get": () => ({ job: huge }),
      "jobs.delivery": () => ({ result: delivered("z".repeat(CHAT_DELIVERY_MAX_CHARS + 1), { textTruncated: false }) }),
    });
    const body = textOf(await (await session(tooLong.host)).callTool({ name: "market_status", arguments: { job_id: "huge" } }));
    expect(body.job.delivery.untrusted_content).toBe(start);
    expect(body.job.delivery).toMatchObject({ untrusted_content_is_partial: true, note: PARTIAL_DELIVERY_NOTE });
    // The whole delivery could not be read right now: the same, never a failed tool call.
    const offline = wallet([huge], {
      "jobs.get": () => ({ job: huge }),
      "jobs.delivery": () => {
        throw new Error("The delivery could not be fetched right now. Try again in a moment.");
      },
    });
    const result = await (await session(offline.host)).callTool({ name: "market_status", arguments: { job_id: "huge" } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result).job.delivery).toMatchObject({ untrusted_content: start, untrusted_content_is_partial: true });
    // In a list nothing more is read: a preview there is said to be one.
    const listed = wallet([huge]);
    const list = textOf(await (await session(listed.host)).callTool({ name: "market_status", arguments: {} }));
    expect(list.jobs[0].delivery).toMatchObject({ untrusted_content_is_partial: true });
    expect(listed.calls.map(([method]) => method)).toEqual(["jobs.list", "jobs.inbox"]);
  });

  it("says which rows a list shortened, and that one job read by its id is whole", async () => {
    const shortened = { ...job("s1", "delivered", { request: "A long request…" }), previewTruncated: true };
    const listed = wallet([shortened, job("s2", "paid")]);
    const body = textOf(await (await session(listed.host)).callTool({ name: "market_status", arguments: {} }));
    expect(body.jobs[0]).toMatchObject({ job_id: "s1", shortened_in_list: true, list_note: SHORTENED_IN_LIST_NOTE });
    expect(body.jobs[1].shortened_in_list).toBeUndefined();
  });

  it("reads a long delivery whole for a review too, after the wallet answered it", async () => {
    const preview = job("r1", "paid", { result: delivered("start", { textTruncated: true }) });
    const { host, calls } = wallet([preview], {
      "jobs.approve": () => ({ job: preview }),
      "jobs.delivery": () => ({ result: delivered("start and the rest", { textTruncated: false }) }),
    });
    const body = textOf(await (await session(host)).callTool({ name: "market_review", arguments: { job_id: "r1", action: "approve", quote_id: "a".repeat(64) } }));
    expect(body.job.delivery.untrusted_content).toBe("start and the rest");
    expect(calls.map(([method]) => method)).toEqual(["jobs.approve", "jobs.delivery"]);
  });

  // 0.1.23: an outside worker recorded only its delivery's fingerprint and uploaded nothing. The chat says what the
  // person decides on in the job card's words, offers no approve, and says that its draft waits for the person's yes.
  it("says the card's words for a delivery nothing can be read for, and that the person says yes on its card", async () => {
    const quote = { id: "c".repeat(64), actions: ["change", "reject"], canPay: true, submissionCount: 1, deliveryHash: "40".repeat(32) };
    const unread = job("u1", "delivered", { task: "Task1111111111111111111111111111111", deliveryUnread: "unpublished", canAskChanges: true,
      approvalInMarket: true, autoApproveAt: Date.now() + 3_600_000 });
    const { host, calls } = wallet([unread], {
      "jobs.get": () => ({ job: unread }),
      "jobs.reviewRecord": () => ({ entries: [], historyAvailable: true, termsAvailable: true, resubmitBy: null, quote, draft: null }),
      "jobs.draftReview": (params) => ({ action: params.action, note: params.note, attachments: [], quoteId: quote.id }),
    });
    const client = await session(host);
    const answer = textOf(await client.callTool({ name: "market_status", arguments: { job_id: "u1" } }));
    expect(answer.job.can).toEqual(["ask_changes", "draft_rejection"]);
    expect(answer.job.unreadable_decision).toBe("Nothing can be read for this delivery: only its fingerprint was recorded. " +
      "You can turn it down or ask for changes without reading it. market_review with ask_changes or draft_rejection and a note " +
      "saves it for the person, who says yes on the job's card in Market.");
    expect(answer.job.delivery).toBeUndefined();
    // A turn-down drafted from the chat is only saved for the person's yes on the card.
    const drafted = textOf(await client.callTool({ name: "market_review", arguments: { job_id: "u1", action: "draft_rejection", note: "Nothing was uploaded." } }));
    expect(drafted).toMatchObject({ ok: true, message: "Draft saved. The owner can review it on this job in Market." });
    expect(calls.filter(([method]) => method === "jobs.draftReview")).toEqual([["jobs.draftReview", { jobId: "u1", note: "Nothing was uploaded.", action: "reject" }]]);
    // Only where the delivery could not be fetched just now, nothing is said about deciding without it.
    const later = job("u2", "delivered", { task: "Task1111111111111111111111111111111", deliveryUnread: "unreachable" });
    const reachable = wallet([later], { "jobs.get": () => ({ job: later }), "jobs.reviewRecord": () => ({ entries: [], quote }) });
    expect(textOf(await (await session(reachable.host)).callTool({ name: "market_status", arguments: { job_id: "u2" } })).job.unreadable_decision).toBeUndefined();
  });

  // 0.1.29: reject on a single-worker job had no entry_id to give, so the chat could not turn a delivery down.
  it("turns down a single-worker delivery without an entry_id, as a draft the owner confirms", async () => {
    const single = job("s1", "delivered", { task: "Task1111111111111111111111111111111" });
    const { host, calls } = wallet([single], {
      "jobs.get": () => ({ job: single }),
      "jobs.draftReview": (params) => ({ action: params.action, note: params.note }),
    });
    const client = await session(host);
    const answer = textOf(await client.callTool({ name: "market_review", arguments: { job_id: "s1", action: "reject", note: "Wrong language." } }));
    expect(answer).toMatchObject({ ok: true, message: "Draft saved. The owner can review it on this job in Market." });
    expect(calls.filter(([method]) => method === "jobs.draftReview")).toEqual([["jobs.draftReview", { jobId: "s1", note: "Wrong language.", action: "reject" }]]);
    expect(calls.some(([method]) => method === "jobs.confirmReview" || method === "jobs.quoteContest")).toBe(false);
    // A reason is still needed, and winner or release mean nothing without a contest.
    expect(textOf(await client.callTool({ name: "market_review", arguments: { job_id: "s1", action: "reject" } })).ok).toBe(false);
    expect(textOf(await client.callTool({ name: "market_review", arguments: { job_id: "s1", action: "winner" } }))).toMatchObject({ ok: false });
  });

  it("still needs an entry_id to turn down a contest entry", async () => {
    const contest = job("c1", "delivered", { task: "Task1111111111111111111111111111111", terms: { contest: { maxEntries: 2 } } as never });
    const { host, calls } = wallet([contest], {
      "jobs.get": () => ({ job: contest }),
      "jobs.quoteContest": () => ({ job: contest }),
    });
    const client = await session(host);
    const missing = textOf(await client.callTool({ name: "market_review", arguments: { job_id: "c1", action: "reject", note: "No." } }));
    expect(missing).toMatchObject({ ok: false, message: "entry_id is required." });
    expect(calls.some(([method]) => method === "jobs.draftReview")).toBe(false);
    const drafted = textOf(await client.callTool({ name: "market_review", arguments: { job_id: "c1", action: "reject", entry_id: "e1", note: "No." } }));
    expect(drafted.ok).toBe(true);
    expect(calls.filter(([method]) => method === "jobs.quoteContest")).toEqual([["jobs.quoteContest", { jobId: "c1", entryId: "e1", action: "reject", reason: "No." }]]);
  });

  // 0.1.29: the wallet looked at a delivery and it cannot be read (a 404 or 410, empty, or not its fingerprint). The chat
  // says the card's words with when it is paid by itself. A delivery only not reached just now says nothing of it.
  it("says the warning for a delivery the wallet found unreadable, and nothing for one it could not reach", async () => {
    const endsAt = Date.now() + 2 * 3_600_000;
    const unreadable = job("w1", "delivered", { task: "Task1111111111111111111111111111111", autoApproveAt: endsAt,
      deliveryRead: { state: "unreadable", checkedAt: 1, autoTurnDown: true } });
    const unknown = job("w2", "delivered", { task: "Task1111111111111111111111111111111", autoApproveAt: endsAt,
      deliveryRead: { state: "unknown", checkedAt: 1, autoTurnDown: true } });
    const record = () => ({ entries: [], historyAvailable: true, termsAvailable: true, resubmitBy: null, quote: null, draft: null });
    const said = wallet([unreadable], { "jobs.get": () => ({ job: unreadable }), "jobs.reviewRecord": record });
    const answer = textOf(await (await session(said.host)).callTool({ name: "market_status", arguments: { job_id: "w1" } }));
    expect(answer.job.delivery_warning).toMatch(/^This delivery can't be read\. Turn it down before .+ or it is paid automatically\.$/);
    expect(answer.job.turns_down_itself).toContain("turns this delivery down by itself");
    expect(answer.job.asks_changes_itself).toBeUndefined();
    const shortJob = job("w3", "delivered", { task: "Task1111111111111111111111111111111", autoApproveAt: endsAt,
      deliveryRead: { state: "unreadable", checkedAt: 1, autoTurnDown: false, asksChanges: true } });
    const shortSaid = wallet([shortJob], { "jobs.get": () => ({ job: shortJob }), "jobs.reviewRecord": record });
    const shortAnswer = textOf(await (await session(shortSaid.host)).callTool({ name: "market_status", arguments: { job_id: "w3" } }));
    expect(shortAnswer.job.asks_changes_itself).toBe("Desktop asks for changes before the time is up if this delivery still cannot be read.");
    expect(shortAnswer.job.turns_down_itself).toBeUndefined();
    const quiet = wallet([unknown], { "jobs.get": () => ({ job: unknown }), "jobs.reviewRecord": record });
    const none = textOf(await (await session(quiet.host)).callTool({ name: "market_status", arguments: { job_id: "w2" } }));
    expect(none.job.delivery_warning).toBeUndefined();
  });

  it("counts money held in jobs past the first page", async () => {
    const all = [
      ...Array.from({ length: 70 }, (_, index) => job(`paid_${index}`, "paid")),
      job("held_old", "working", { price: usd(125) }),
    ];
    const { host, calls } = wallet(all);
    const body = textOf(await (await session(host)).callTool({ name: "market_balance", arguments: {} }));
    expect(body).toMatchObject({ ok: true, held_in_jobs: "$1.25", jobs_holding_money: 1 });
    expect(calls).toEqual([
      ["jobs.list", { agentId: "agent_1", role: "buying", limit: JOBS_PAGE }],
      ["jobs.list", { agentId: "agent_1", role: "buying", limit: JOBS_PAGE, before: all[JOBS_PAGE - 1]!.id }],
    ]);
  });
});
