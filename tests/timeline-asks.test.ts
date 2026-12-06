import { disclosure } from "./fixtures/cross-provider-disclosure.js";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PendingElicitation, PendingPermission, IpcEvent } from "../src/shared/types.js";
import { AskCard, approvalDiff, permissionKind } from "../src/renderer/src/components/timeline/AskCard.js";
import { reduceAskHistory, questionAnswer, observeAskEvent, beginAskAnswer, failAskAnswer, type TimelineAsk, type AskHistory } from "../src/renderer/src/components/timeline/askHistory.js";
import { timelinePlan } from "../src/renderer/src/timeline.js";
import { DiffView } from "../src/renderer/src/components/DiffView.js";
import { DiffReviewProvider } from "../src/renderer/src/components/DiffReview.js";
import { coreSessionGrant } from "../src/renderer/src/coreSessionGrant.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { FINISHED_TURN } from "./timelineFixtures.js";

const permission: PendingPermission = { pendingId: "p1", requestId: "r1", sessionId: "s1", turnId: "turn-1", toolName: "exec_command", permissions: ["shell"], input: { command: "printf '<script>bad</script>' && pwd" }, reason: "Check the project folder." };
const ask: TimelineAsk = { id: "p1", type: "permission", request: permission, state: "pending", anchor: "u1" };
const question: PendingElicitation = { pendingId: "q1", sessionId: "s1", turnId: "turn-1", kind: "request_user_input", questions: [{ id: "one", question: "Which color?", options: [{ label: "Blue" }, { label: "Green" }] }, { id: "secret", question: "Access value?", isSecret: true }] };
const actions = { permission: () => {}, question: () => {} };
const options = { keep: () => false, absorbed: new Set<string>() };
const render = (value: TimelineAsk, panel = false, cwd = "/projects/cart") => renderToStaticMarkup(createElement(AskCard, { ask: value, actions, panel, cwd }));

describe("timeline ask history", () => {
  it("keeps a resolved ask with its answer and ignores duplicate requests", () => {
    const request: IpcEvent = { kind: "permission-request", permission };
    const pending = reduceAskHistory([], request, "u1");
    expect(reduceAskHistory(pending, request)).toBe(pending);
    const done = reduceAskHistory(pending, { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "allow", scope: "once" } });
    expect(done[0]).toMatchObject({ state: "answered", answer: "Allowed once", anchor: "u1" });
    expect(reduceAskHistory(done, request)).toBe(done);
  });
  it.each([
    { kind: "daemon-status", status: "disconnected", detail: null, uptimeMs: null },
    { kind: "session-observer-invalidated", sessionId: "s1" },
    { kind: "turn-error", sessionId: "s1", turnId: "turn-1", message: "process exited" },
    { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "deny", reason: "settled by the daemon" } },
    { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "deny", reason: "turn ended" } },
  ] as IpcEvent[])("expires pending asks on $kind", event => {
    const expired = reduceAskHistory([ask], event);
    expect(expired[0]?.state).toBe("expired");
    expect(expired[0]?.reason).toBeTruthy();
    expect(reduceAskHistory(expired, { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "allow" } })).toBe(expired);
  });
  it("never expires another session or another turn", () => {
    const state = [ask];
    expect(reduceAskHistory(state, { kind: "turn-error", sessionId: "s2", message: "ended" })).toBe(state);
    expect(reduceAskHistory(state, { kind: "turn-error", sessionId: "s1", turnId: "turn-2", message: "ended" })).toBe(state);
  });
  it("says the turn ended once a turn stopped while the ask waited has ended", () => {
    // Desktop review 2026-11-18: Stop pressed on a pending edit. The card kept "This turn is stopping." after the end.
    const stopping = reduceAskHistory([ask], { kind: "turn-state", turn: { sessionId: "s1", operationId: "op", turnId: "turn-1", phase: "stopping", startedAt: "2026-11-18T20:15:07.217Z", permissionRequestIds: ["p1"], elicitationRequestIds: [] } });
    expect(stopping[0]).toMatchObject({ state: "expired", reason: "This turn is stopping." });
    const settled = reduceAskHistory(stopping, { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "deny", reason: "settled by the daemon" } });
    expect(settled).toBe(stopping);
    const ended = reduceAskHistory(settled, { kind: "turn-result", sessionId: "s1", turnId: "turn-1", result: { stopReason: "stopped", exitCode: 130, finalMessage: "interrupted" } } as IpcEvent);
    expect(ended[0]).toMatchObject({ state: "expired", reason: "This turn ended before you answered." });
    // Another turn's end leaves it alone.
    expect(reduceAskHistory(stopping, { kind: "turn-error", sessionId: "s1", turnId: "turn-2", message: "ended" })).toBe(stopping);
  });
  it("keeps answered cards answered after disconnect and makes errors retryable", () => {
    expect(reduceAskHistory([{ ...ask, sending: true }], { kind: "permission-response-error", pendingId: "p1", message: "Try again" })[0]).toMatchObject({ state: "pending", sending: false, error: "Try again" });
    const state: AskHistory = [{ ...ask, state: "answered", answer: "Denied" }];
    expect(reduceAskHistory(state, { kind: "daemon-status", status: "disconnected", detail: null, uptimeMs: null })).toBe(state);
  });
  it("redacts secret answers and never stores MCP form values in the summary", () => {
    const result = questionAnswer(question, { kind: "request_user_input", answers: { one: "Green", secret: "private-value" } });
    expect(result).toContain("Which color? Green");
    expect(result).toContain("Hidden answer");
    expect(result).not.toContain("private-value");
    expect(questionAnswer({ ...question, kind: "mcp" }, { kind: "mcp", action: "accept", content: { password: "private-value" } })).toBe("Answered");
  });
  it("does not invent an answer when Core settles a question elsewhere", () => {
    const state = reduceAskHistory([], { kind: "elicitation-request", elicitation: question });
    expect(reduceAskHistory(state, { kind: "elicitation-resolved", pendingId: "q1" })[0]?.state).toBe("expired");
  });
  it("blocks duplicate and expired responses but permits an explicit retry", () => {
    const request = { ...permission, pendingId: "reply-race" };
    observeAskEvent({ kind: "permission-request", permission: request });
    expect(beginAskAnswer(request.pendingId)).toBe(true);
    expect(beginAskAnswer(request.pendingId)).toBe(false);
    failAskAnswer(request.pendingId, "Transport failed");
    expect(beginAskAnswer(request.pendingId)).toBe(true);
    observeAskEvent({ kind: "turn-error", sessionId: "s1", turnId: "turn-1", message: "Ended" });
    expect(beginAskAnswer(request.pendingId)).toBe(false);
  });
  it("does not revive a turn when a new request arrives after its end", () => {
    const request = { ...permission, pendingId: "late-request", sessionId: "late-session", turnId: "late-turn" };
    observeAskEvent({ kind: "turn-error", sessionId: "late-session", turnId: "late-turn", message: "Ended" });
    observeAskEvent({ kind: "permission-request", permission: request });
    expect(beginAskAnswer(request.pendingId)).toBe(false);
  });
  it("keeps open a request Core holds for the turn it continued after a restart under the same turn id", () => {
    const sessionId = "continued-session", turnId = "sub-continued-14";
    // The daemon stopped: Desktop ended its own turn. Core then continued that turn by itself.
    observeAskEvent({ kind: "turn-error", sessionId, operationId: "op-2", turnId, code: "DAEMON_DISCONNECTED",
      retryable: true, message: "The daemon stopped during this turn." });
    observeAskEvent({ kind: "turn-state", turn: { sessionId, operationId: `daemon-turn:${turnId}`, clientMessageId: `daemon-turn:${turnId}`,
      turnId, phase: "streaming", startedAt: "2026-11-20T14:02:42.000Z", permissionRequestIds: [], elicitationRequestIds: [] } });
    const request = { ...permission, pendingId: "continued-request", sessionId, turnId, restored: true };
    observeAskEvent({ kind: "permission-request", permission: request });
    expect(beginAskAnswer(request.pendingId)).toBe(true);
  });
  it("keeps cross-provider disclosure on the request", () => {
    const state: AskHistory = [];
    expect(reduceAskHistory(state, { kind: "permission-request", permission: { ...permission, kind: "cross_provider_spawn" } })[0]?.request).toMatchObject({ kind: "cross_provider_spawn" });
  });
});

describe("ask placement", () => {
  it("adds answered asks to the same work fold, keeps pending and expired cards visible", () => {
    const answered: TimelineAsk = { ...ask, state: "answered", answer: "Allowed once" };
    const expired: TimelineAsk = { ...ask, id: "expired", state: "expired", reason: "This turn ended." };
    const plan = timelinePlan(FINISHED_TURN, false, { ...options, asks: [answered, expired] });
    expect(plan.blockAt.get("a1")?.steps.at(-1)).toMatchObject({ kind: "ask", ask: answered });
    expect([...plan.asksAfter.values()].flat()).toEqual([expired]);
    expect(plan.unplacedAsks).toEqual([]);
  });
  it("folds an answered permission into a running turn's work, not under it", () => {
    const answered: TimelineAsk = { ...ask, state: "answered", answer: "Allowed once" };
    const running = FINISHED_TURN.filter(item => item.kind !== "turn-result");
    const plan = timelinePlan(running, true, { ...options, asks: [answered] });
    const inBlocks = [...plan.blockAt.values()].flatMap(block => block.steps).filter(step => step.kind === "ask");
    expect(inBlocks).toEqual([{ kind: "ask", id: answered.id, ask: answered }]);
    expect([...plan.asksAfter.values()].flat()).toEqual([]);
    expect([...plan.askFoldsBefore.values()]).toEqual([]);
  });
  it("folds an answered question into a running turn's work too", () => {
    const answered: TimelineAsk = { id: "q1", type: "question", request: question, state: "answered", answer: "Which color? Blue" };
    const running = FINISHED_TURN.filter(item => item.kind !== "turn-result");
    const plan = timelinePlan(running, true, { ...options, asks: [answered] });
    const inBlocks = [...plan.blockAt.values()].flatMap(block => block.steps).filter(step => step.kind === "ask");
    expect(inBlocks).toEqual([{ kind: "ask", id: "q1", ask: answered }]);
    expect([...plan.asksAfter.values()].flat()).toEqual([]);
  });
  it("keeps a pending permission open under a running turn", () => {
    const running = FINISHED_TURN.filter(item => item.kind !== "turn-result");
    const plan = timelinePlan(running, true, { ...options, asks: [ask] });
    expect([...plan.asksAfter.values()].flat()).toEqual([ask]);
  });
  it("keeps an ask in its turn when another turn follows", () => {
    const items = [...FINISHED_TURN, { kind: "user" as const, id: "u2", text: "Next", turnId: "turn-2" }];
    const plan = timelinePlan(items, true, { ...options, asks: [ask] });
    expect(plan.asksAfter.get("r1")).toEqual([ask]);
    expect(plan.asksAfter.has("u2")).toBe(false);
  });
  it("makes a fold for an answered question with no tools without hiding the answer", () => {
    const items = FINISHED_TURN.filter(item => ["user", "turn-result"].includes(item.kind) || item.id === "a3");
    const plan = timelinePlan(items, false, { ...options, asks: [{ ...ask, state: "answered", answer: "Blue" }] });
    expect(plan.askFoldsBefore.get("a3")?.steps[0]?.kind).toBe("ask");
    expect(plan.hidden.has("a3")).toBe(false);
  });
  it("shows restored unanchored requests even in an empty chat", () => {
    const restored = { ...ask, anchor: undefined, request: { ...permission, turnId: undefined, restored: true } } as unknown as TimelineAsk;
    expect(timelinePlan([], false, { ...options, asks: [restored] }).unplacedAsks).toEqual([restored]);
  });
  it("renders no asks at all when the switch is off", () => {
    const base = { items: FINISHED_TURN, streaming: false, sessionKey: "s1" };
    const baseline = renderToStaticMarkup(createElement(Transcript, base));
    expect(renderToStaticMarkup(createElement(Transcript, { ...base, asks: [ask], askActions: actions }))).toBe(baseline);
  });
});

describe("inline ask components", () => {
  it("shows the full command and offers Core chat scope", () => {
    const html = render(ask);
    expect(html).toContain("Check the project folder.");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("Allow once");
    expect(html).toContain("Allow this command for this chat");
    expect(html).toContain('data-permission-choice="2"');
    expect(html).not.toContain("position:fixed");
  });
  it("names what Core's session grant covers instead of promising the whole chat", () => {
    // Desktop review 2026-11-18, Core 0.19.37: after "Allow for this chat" on an apply_patch edit and a
    // spawn_agent call, the next edit and the next spawn asked again. Core keys those grants on the exact request.
    const patch = { ...permission, toolName: "apply_patch", permissions: ["tool.use"], input: { input: "*** Begin Patch\n*** Update File: src/math.js\n@@\n-a\n+b\n*** End Patch\n" } };
    const spawn = { ...permission, toolName: "spawn_agent", permissions: ["tool.use"], input: { task_name: "readme_first_line", message: "Read README.md" } };
    const write = { ...permission, toolName: "Write", permissions: ["tool.use"], input: { file_path: "README.md", content: "# math lib\n" } };
    const batchEdit = { ...permission, toolName: "Edit", permissions: ["tool.use"], input: { path: "README.md", edits: [{ oldText: "a", newText: "b" }] } };
    const mcp = { ...permission, toolName: "mcp.docs.search", permissions: ["tool.use", "mcp_no_fs_writes"], input: { query: "x" } };
    const safety = { ...permission, toolName: "Write", permissions: ["tool.use", "single_call"], input: { file_path: ".git/config", content: "" } };
    expect(coreSessionGrant(patch)).toBe("request");
    expect(coreSessionGrant(spawn)).toBe("request");
    expect(coreSessionGrant(permission)).toBe("command");
    expect(coreSessionGrant(write)).toBe("file");
    expect(coreSessionGrant(batchEdit)).toBe("file");
    expect(coreSessionGrant(mcp)).toBe("tool");
    expect(coreSessionGrant(safety)).toBe("call");
    const label = (request: PendingPermission) => render({ ...ask, request });
    expect(label(patch)).toContain(">Allow this request for this chat<");
    expect(label(patch)).toContain('title="This same request again in this chat"');
    expect(label(spawn)).toContain(">Allow this request for this chat<");
    expect(label(write)).toContain(">Allow this file for this chat<");
    expect(label(mcp)).toContain(">Allow for this chat<");
    // A safety check is answered call by call: a session button would only repeat Allow once.
    const single = label(safety);
    expect(single).toContain(">Allow once<");
    expect(single).not.toContain("for this chat");
    expect(single).not.toContain('data-permission-choice="2"');
    // A Goal run keeps its own wording.
    expect(label({ ...patch, goalRun: { runId: "wf-1", childSessionId: "c1" } } as PendingPermission)).toContain(">Allow for this run<");
  });
  it("records the session answer in the words its button used", () => {
    const patch = { ...permission, toolName: "apply_patch", permissions: ["tool.use"], input: { input: "*** Begin Patch\n*** End Patch\n" } };
    const asked = reduceAskHistory([], { kind: "permission-request", permission: patch });
    const answered = reduceAskHistory(asked, { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "allow", scope: "session" } });
    expect(answered[0]).toMatchObject({ state: "answered", answer: "Allowed this request for this chat" });
    const once = reduceAskHistory(asked, { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "allow", scope: "once" } });
    expect(once[0]?.answer).toBe("Allowed once");
    const outside = reduceAskHistory([], { kind: "permission-request", permission: { ...patch, sessionId: "oa-codex", allowsChatScope: true } });
    expect(reduceAskHistory(outside, { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "allow", scope: "session" } })[0]?.answer)
      .toBe("Allowed for this session");
  });
  it("describes the edit once, using the project path only for display", () => {
    const input = { file_path: "/projects/cart/src/cart.js", old_string: "a", new_string: "b" };
    const edit = { ...permission, toolName: "Edit", input, reason: "AgenC requested permissions to write src/cart.js with Edit, but you haven't granted it yet." };
    const html = render({ ...ask, request: edit });
    expect(html).not.toContain("requested permissions");
    expect(html).toContain('<span class="diff-path">src/cart.js</span>');
    expect(html).not.toContain('class="permission-request-summary"');
    expect(input.file_path).toBe("/projects/cart/src/cart.js");
    const answered = render({ ...ask, request: edit, state: "answered", answer: "Allowed once" });
    expect(answered).toContain("src/cart.js");
    expect(answered).not.toContain("/projects/cart/");
    const other = render({ ...ask, request: { ...edit, input: { ...input, file_path: "/projects/cart-copy/src/cart.js" } } });
    expect(other).toContain('<span class="diff-path">/projects/cart-copy/src/cart.js</span>');
  });
  it("distinguishes a confirmed new Write from an overwrite or an unchecked target", () => {
    const write = { ...permission, toolName: "Write", input: { file_path: "new.js", content: "hello" } };
    expect(render({ ...ask, request: { ...write, fileWritePreview: { kind: "missing" } } })).toContain("Create a file");
    expect(render({ ...ask, request: { ...write, fileWritePreview: { kind: "existing", content: "old" } } })).toContain("Replace file contents");
    expect(render({ ...ask, request: write })).toContain("May overwrite");
    expect(approvalDiff(write)).toBeNull();
  });
  it("offers chat scope for a supported outside request, including in its parent's chat", () => {
    const outside = { ...permission, sessionId: "oa-codex", toolName: "apply_patch", input: { paths: ["/projects/cart/src/cart.js"] } };
    const forwarded = { ...outside, sessionId: "parent", subAgent: { sessionId: "oa-codex" } };
    for (const request of [outside, forwarded]) {
      expect(render({ ...ask, request })).not.toContain("Allow for this chat");
      expect(render({ ...ask, request: { ...request, allowsChatScope: true } })).toContain("Allow for this chat");
    }
  });
  it("omits Core transport proofs from the inline detail without changing input", () => {
    const input = { command: "pwd", __agencSessionAllowedRoots: ["/private"], __agencSessionAllowedRootsSig: "transport-proof" };
    const html = render({ ...ask, request: { ...permission, input } });
    expect(html).not.toContain("transport-proof");
    expect(html).toContain("pwd");
    expect(input.__agencSessionAllowedRootsSig).toBe("transport-proof");
  });
  it("draws an ask whose turn ended as an inert record with no choices", () => {
    // A tester's Mac test, 2026-11-25: a Claude Code card from a stopped turn kept its Allow and Deny buttons above the
    // next turn's live card. A card from an ended turn says so and offers nothing to press.
    const html = render({ ...ask, state: "expired", reason: "This turn ended before you answered." });
    expect(html).toContain('data-ask-state="expired"');
    expect(html).toContain("This turn ended before you answered.");
    expect(html).toContain("pwd");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<fieldset");
    expect(html).not.toContain("Allow once");
  });
  it("leaves no control on any retired card, in a chat or in the panel", () => {
    // Lead's live check, 2026-11-20: after a daemon crash the card read "This request is no longer active", and its
    // dimmed buttons still lit up under the pointer. Now a retired card has no buttons at all.
    const controls = (html: string) => html.match(/<(?:button|textarea|input|select)\b[^>]*>/g) ?? [];
    const inChat = (value: TimelineAsk) => renderToStaticMarkup(createElement(DiffReviewProvider, { sessionId: "s1", onSend: () => true, onReview: () => {},
      children: createElement(AskCard, { ask: value, actions, cwd: "/projects/cart" }) }));
    const retired = (request: PendingPermission) => ({ ...ask, request, state: "expired" as const, reason: "This request is no longer active." });
    const write = { ...permission, toolName: "Write", input: { file_path: "retire-check.txt", content: "hello\n" }, fileWritePreview: { kind: "missing" as const } };
    expect(inChat({ ...ask, request: write })).toContain("review-line");
    const cards = [
      permission,
      write,
      { ...permission, toolName: "ExitPlanMode", input: { plan: "1. Read the file.\n2. Fix the bug." } },
      { ...permission, toolName: "AskUserQuestion", input: { questions: [{ question: "Which color?", options: [{ label: "Blue" }] }] } },
      { ...permission, kind: "cross_provider_spawn" as const, crossProvider: disclosure },
      { ...permission, toolName: "market_delegate", kind: "market_delegate" as const,
        delegation: { jobId: "job_a", payerName: "Agent 1", agent: "claude-code", text: "Add a test", capCents: 50, reason: "Agent 1 asks you every time." } },
    ];
    for (const request of cards) {
      for (const html of [inChat(retired(request)), render(retired(request), true)]) {
        expect(controls(html), request.toolName).toEqual([]);
        expect(html, request.toolName).toContain("This request is no longer active.");
      }
    }
    expect(controls(render({ id: "q1", type: "question", request: question, state: "expired", reason: "This turn ended before you answered." }))).toEqual([]);
    // A pending card's choices stay live.
    const live = controls(inChat(ask)).filter(control => control.includes("permission-decision"));
    expect(live.length).toBeGreaterThan(1);
    for (const control of live) expect(control).not.toContain("disabled");
  });
  it("closes an ask the host ended with its turn, in plain words, and sends nothing for it", () => {
    // The outside chat host closes a stopped turn's asks with this decision (chatHost.ts ENDED_UNANSWERED).
    const request = { ...permission, pendingId: "host-ended", sessionId: "oa-claude-ended", turnId: "oa-turn-1" };
    const asked = reduceAskHistory([], { kind: "permission-request", permission: request });
    const ended = reduceAskHistory(asked, { kind: "permission-resolved", pendingId: "host-ended", decision: { behavior: "deny", reason: "This turn ended before you answered." } });
    expect(ended[0]).toMatchObject({ state: "expired", reason: "This turn ended before you answered." });
    expect(ended[0]?.answer).toBeUndefined();
    observeAskEvent({ kind: "permission-request", permission: request });
    observeAskEvent({ kind: "permission-resolved", pendingId: "host-ended", decision: { behavior: "deny", reason: "This turn ended before you answered." } });
    expect(beginAskAnswer("host-ended")).toBe(false);
    // The next turn's ask in the same chat stays live.
    const next = { ...request, pendingId: "host-next", turnId: "oa-turn-2" };
    observeAskEvent({ kind: "permission-request", permission: next });
    expect(beginAskAnswer("host-next")).toBe(true);
  });
  it("keeps a disabled card button from lighting up under the pointer", () => {
    const css = readFileSync(new URL("../src/renderer/src/components/timeline/asks.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.tl-ask button:disabled \{[^}]*pointer-events: none;/);
  });
  it("answered asks are a quiet line without controls", () => {
    const html = render({ ...ask, state: "answered", answer: "Denied" });
    expect(html).toContain("Denied");
    expect(html).not.toContain("<button");
  });
  it("shows a plan and retains the conflicting-plan guard", () => {
    const plan = { ...ask, request: { ...permission, toolName: "ExitPlanMode", input: { plan: "1. Read the file.\n2. Fix the bug." } } };
    expect(render(plan)).toContain("Fix the bug.");
    expect(render(plan)).toContain("Keep planning");
    expect(render({ ...plan, request: { ...plan.request, planContent: "Something else" } })).toContain("Conflicting plans");
  });
  it("shows a file diff preview and labels commands, network and Market", () => {
    const edit = { ...permission, toolName: "FileEdit", input: { file_path: "math.js", old_string: "return a-b;", new_string: "return a+b;" } };
    expect(approvalDiff(edit)).toBe("*** Begin Patch\n*** Update File: math.js\n-return a-b;\n+return a+b;\n*** End Patch");
    const editHtml = render({ ...ask, request: edit });
    expect(editHtml).toContain("Change preview");
    // Drawn with the changes card's DiffView, red and green rows, not raw patch text.
    expect(editHtml).toContain('class="tl-diff tl-ask-diff"');
    expect(editHtml).toMatch(/class="diff-line diff-del"><span class="diff-gutter">−<\/span><span class="diff-text">return a-b;<\/span>/);
    expect(editHtml).toMatch(/class="diff-line diff-add"><span class="diff-gutter">\+<\/span><span class="diff-text">return a\+b;<\/span>/);
    expect(editHtml).not.toContain("*** Begin Patch");
    expect(editHtml).not.toContain("<pre class=\"tl-ask-diff\"");
    const write = { ...permission, toolName: "FileWrite", input: { file_path: "new.txt", content: "one\ntwo\n" } };
    expect(approvalDiff({ ...write, fileWritePreview: { kind: "missing" } })).toBe("*** Begin Patch\n*** Add File: new.txt\n+one\n+two\n*** End Patch");
    const rewrite = { ...write, fileWritePreview: { kind: "existing", content: "one\n" } } as typeof write;
    // A write over a file Core read covers the whole file, so its rows carry real line numbers.
    expect(approvalDiff(rewrite)).toBe("*** Begin Patch\n*** Update File: new.txt\n@@ -1,1 +1,2 @@\n one\n+two\n*** End Patch");
    const patch = { ...permission, toolName: "apply_patch", input: { input: "*** Begin Patch\n*** Update File: a.js\n@@\n-x\n+y\n*** End Patch" } };
    const patchHtml = render({ ...ask, request: patch });
    expect(patchHtml).toContain("diff-line diff-add");
    expect(patchHtml).toContain('<span class="diff-path">a.js</span>');
    const long = { ...permission, toolName: "apply_patch", input: { input: ["*** Begin Patch", "*** Add File: big.txt", ...Array.from({ length: 300 }, (_, i) => `+line ${i}`), "*** End Patch"].join("\n") } };
    const longHtml = render({ ...ask, request: long });
    expect(longHtml).toContain("First 200 lines.");
    expect(longHtml).not.toContain('<span class="diff-text">line 250</span>');
    expect(permissionKind({ ...permission, toolName: "web_fetch" })).toBe("Network");
    expect(permissionKind({ ...permission, toolName: "market_hire" })).toBe("Market hire");
  });
  it("never numbers an approval's rows with anything but file lines", () => {
    // Desktop review 2026-11-18: the edit of line 2 of math.js was drawn as rows 3 and 4 (the patch's own rows).
    const inReview = (patch: string) => renderToStaticMarkup(createElement(DiffReviewProvider, {
      sessionId: "s1", onSend: () => true, onReview: () => {}, children: createElement(DiffView, { patch }),
    }));
    const numbers = (html: string) => [...html.matchAll(/<span class="review-number">([^<]*)<\/span>/g)].map(match => match[1]);
    const patch = approvalDiff({ ...permission, toolName: "apply_patch", input: { input: "*** Begin Patch\n*** Update File: src/math.js\n@@\n export function add(a, b) {\n-  return a - b;\n+  return a + b;\n }\n*** End Patch" } })!;
    expect(numbers(inReview(patch))).toEqual(["", "", "", ""]);
    const write = { ...permission, toolName: "Write", input: { file_path: "README.md", content: "# math lib\n\nA tiny library.\n" },
      fileWritePreview: { kind: "existing" as const, content: "# math\n\nA tiny library.\n" } };
    // Old line 1 out, new line 1 in, then lines 2 and 3 as they were.
    expect(numbers(inReview(approvalDiff(write)!))).toEqual(["1", "1", "2", "3"]);
  });
  it("shows only one question at a time, with choices and free text", () => {
    const html = render({ ...ask, type: "question", request: question }, true);
    expect(html).toContain("Which color?");
    expect(html).not.toContain("Access value?");
    expect(html).toContain("Blue");
    expect(html).toContain("or type your own answer");
    expect(html).not.toContain("position:fixed");
  });
  it("keeps cross-provider disclosure and limits inline consent to this request", () => {
    const html = render({ ...ask, request: { ...permission, kind: "cross_provider_spawn", crossProvider: disclosure } });
    expect(html).toContain("api.deepseek.com");
    expect(html).toContain("Who pays");
    expect(html).toContain("Allow once");
    expect(html).not.toContain("Allow for this session");
    expect(html).not.toContain("cross-provider-backdrop");
  });
  it("uses custom choices for an inline MCP form", () => {
    const html = render({ ...ask, type: "question", request: { ...question, kind: "mcp", mcpMode: "form", mcpFields: [{ name: "color", type: "string", required: true, choices: [{ value: "blue", label: "Blue" }] }] } }, true);
    expect(html).not.toContain("<select");
    expect(html).toContain('aria-haspopup="listbox"');
  });
});
