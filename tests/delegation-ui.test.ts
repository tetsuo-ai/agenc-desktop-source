import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { DelegationJobView } from "../src/shared/delegation.js";
import type { PendingPermission } from "../src/shared/types.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";
import { timelinePlan } from "../src/renderer/src/timeline.js";
import { jobsForTurns, observeDelegationEvent, setDelegationJobs } from "../src/renderer/src/delegationJobs.js";
import { JobCard } from "../src/renderer/src/components/timeline/JobCard.js";
import { AskCard, askTitle } from "../src/renderer/src/components/timeline/AskCard.js";
import { TurnCards } from "../src/renderer/src/components/TimelineWork.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { FINISHED_TURN, RUNNING_TURN } from "./timelineFixtures.js";

const NO_KEEP = { keep: () => false, absorbed: new Set<string>() };

const job = (id: string, patch: Partial<DelegationJobView> = {}): DelegationJobView => ({
  id, parentJobId: null, parentSessionId: "s1", parentTurnId: null, parentCallId: "call-t3", childSessionId: `oa-${id}`,
  agent: "claude-code", text: "Add a test for add()", capCents: 50, payerAgentId: "a1", payerName: "Agent 1",
  state: "working", stateText: "Claude Code is working on it.", spend: { usd: 0, mark: "missing" },
  worktree: "/wt/job", branch: "agenc/job-abc", result: null, changes: "none", createdAt: 0, updatedAt: 0, endedAt: null,
  ...patch,
});

const delivered = job("job_b", {
  state: "delivered", stateText: "Claude Code delivered.", spend: { usd: 0.0123, mark: "estimated" }, changes: "waiting",
  result: { text: "Added **tests/add.test.js**.", files: [{ path: "tests/add.test.js", added: 5, removed: 0, op: "add" }],
    diff: "diff --git a/tests/add.test.js b/tests/add.test.js\nnew file mode 100644\n--- /dev/null\n+++ b/tests/add.test.js\n@@ -0,0 +1 @@\n+test\n" },
});

afterEach(() => setDelegationJobs([]));

describe("jobs in the turn model", () => {
  it("puts a job on the turn whose tool call started it, else by turn id, and only for its own chat", () => {
    const turns = [{ key: "r1", ids: ["turn-1"], callIds: ["call-t3"] }, { key: "r2", ids: ["turn-2"], callIds: [] }];
    const placed = jobsForTurns([job("a"), job("b", { parentCallId: null, parentTurnId: "turn-2" }), job("c", { parentSessionId: "other" }),
      job("d", { parentCallId: "gone", parentTurnId: null })], "s1", turns);
    expect([...placed.entries()].map(([key, list]) => [key, list.map(item => item.id)])).toEqual([["r1", ["a"]], ["r2", ["b"]]]);
  });

  it("the plan gives the finished turn its job (cards before the end row) and a running turn its job after its last item", () => {
    const finished = timelinePlan(FINISHED_TURN, false, { ...NO_KEEP, jobs: { sessionId: "s1", list: [delivered] } });
    expect(finished.cardsBefore.get("r1")?.jobs?.map(item => item.id)).toEqual(["job_b"]);
    const running = timelinePlan(RUNNING_TURN, true, { ...NO_KEEP, jobs: { sessionId: "s1", list: [job("job_a")] } });
    expect(running.cardsAfter.get("t4")?.jobs?.map(item => item.id)).toEqual(["job_a"]);
    // Without jobs the plan is the same objects as before.
    const plain = timelinePlan(FINISHED_TURN, false, NO_KEEP);
    expect(plain.turns[0]!.jobs).toBeUndefined();
  });
});

describe("job card", () => {
  it("a running job: agent, state, cap, Open and Cancel", () => {
    const html = renderToStaticMarkup(createElement(JobCard, { job: job("job_a"), all: [job("job_a")] }));
    for (const text of ["Claude Code", ">working<", "$0.50 cap", "Add a test for add()", ">Open<", ">Cancel<"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Bring in");
    expect(html).not.toContain("is working on it.");
  });

  it("a delivered job: what came back, its changes waiting in the worktree, Bring in and Discard", () => {
    const html = renderToStaticMarkup(createElement(JobCard, { job: delivered, all: [delivered] }));
    for (const text of [">delivered<", "$0.01 estimated of $0.50", "<strong>tests/add.test.js</strong>", "tests/add.test.js", "+5",
      ">Bring in<", ">Discard<"]) expect(html).toContain(text);
    expect(html).not.toContain(">Cancel<");
    expect(html).not.toMatch(/agenc\/job-abc|tl-part tl-changes/);
    const kept = renderToStaticMarkup(createElement(JobCard, { job: { ...delivered, changes: "brought_in" }, all: [delivered] }));
    expect(kept).toContain("brought in");
    expect(kept).not.toContain(">Bring in<");
  });

  it("jobs it handed on are drawn inside it with the tree's spend", () => {
    const parent = job("job_p", { agent: "agenc", spend: { usd: 0.02, mark: "reported" } });
    const child = job("job_c", { parentJobId: "job_p", agent: "codex", spend: { usd: 0.01, mark: "reported" } });
    const html = renderToStaticMarkup(createElement(JobCard, { job: parent, all: [parent, child] }));
    expect(html).toContain('data-job-id="job_c"');
    expect(html).toContain("$0.03 with the jobs it handed on");
    expect(html).not.toContain("With these");
    expect(html).toContain("Codex");
  });

  it("TurnCards draws only the top of each tree", () => {
    setDelegationJobs([]);
    const parent = job("job_p");
    const child = job("job_c", { parentJobId: "job_p" });
    observeDelegationEvent({ kind: "delegation-jobs", jobs: [parent, child] });
    const plan = timelinePlan(RUNNING_TURN, true, { ...NO_KEEP, jobs: { sessionId: "s1", list: [parent, { ...child, parentCallId: "call-t3" }] } });
    const turn = plan.cardsAfter.get("t4")!;
    const html = renderToStaticMarkup(createElement(TurnCards, { turn }));
    expect(html.match(/data-job-id="job_p"/g)).toHaveLength(1);
  });
});

describe("delegation ask", () => {
  const permission: PendingPermission = {
    pendingId: "dlg-ask-1", sessionId: "s1", requestId: "call-t3", callId: "call-t3", turnId: "turn-1", toolName: "market_delegate",
    permissions: [], kind: "market_delegate", reason: "Agent 1 wants to hand a job to Claude Code for up to $0.50. Agent 1 asks you every time.",
    delegation: { jobId: "job_a", payerName: "Agent 1", agent: "claude-code", text: "Add a test for add()", capCents: 50, reason: "Agent 1 asks you every time." },
  };
  it("is a Market card inside the turn, in Market's words", () => {
    const html = renderToStaticMarkup(createElement(AskCard, { ask: { id: "dlg-ask-1", request: permission, type: "permission", state: "pending" },
      actions: { permission: () => {}, question: () => {} } }));
    for (const text of [">market job<", "<strong>Agent 1</strong> wants to hand a job to <strong>Claude Code</strong>", "Add a test for add()",
      "Price cap", "$0.50", "Agent 1 asks you every time.", ">Approve<", ">No thanks<"]) expect(html).toContain(text);
    expect(html).not.toMatch(/escrow|lamport|transaction|signature|—/i);
    expect(askTitle({ id: "x", request: permission, type: "permission", state: "answered" })).toBe("Market job for Claude Code");
  });
});

describe("switch off", () => {
  it("the transcript renders the same with jobs in the store when the timeline is off", () => {
    const render = () => renderToStaticMarkup(createElement(Transcript, { items: FINISHED_TURN, streaming: false, sessionKey: "s1", cwd: "/w", turnStartedAt: 0 }));
    const before = render();
    setDelegationJobs([delivered]);
    expect(render()).toBe(before);
    expect(before).not.toContain("tl-job");
  });
});

it("shows the job-relative edit once while keeping the full tool input in Details", () => {
  const request: PendingPermission = { pendingId: "job-edit", requestId:"edit", sessionId:"parent", permissions:[],
    subAgent:{ sessionId:"child", nickname:"Claude Code job" }, jobWorktree:"/private/job",
    toolName:"Edit", input:{ file_path:"/private/job/src/math.js", old_string:"a-b", new_string:"a+b" } };
  const html = renderToStaticMarkup(createElement(AskCard, {ask:{id:"edit",state:"pending",type:"permission",request}}));
  expect(html).toContain("src/math.js");
  expect(html).not.toContain('class="permission-request-summary"');
  // The full input sits behind the closed Details button (fx4), so the absolute path is not on screen.
  expect(html.match(/\/private\/job\/src\/math.js/g)).toBeNull();
  const relative = renderToStaticMarkup(createElement(AskCard, {ask:{id:"edit",state:"pending",type:"permission",
    request:{ ...request, input:{file_path:"src/math.js",old_string:"a-b",new_string:"a+b"},
      reason:"AgenC requested permissions to write src/math.js with Edit, but you haven't granted it yet." }}}));
  expect(relative).not.toContain("permission-request-summary");
  expect(relative).not.toContain("permission-request-reason");
  const delegate = { ...request, toolName: "mcp.agenc-desktop-control.market_delegate" };
  const answered = (answer: string) => renderToStaticMarkup(createElement(AskCard, {
    ask:{id:"delegate",state:"answered",type:"permission",request:delegate,answer}
  }));
  expect(answered("Allowed once")).toBe("");
  expect(answered("Denied")).toContain("Denied");
});
