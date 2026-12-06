import { disclosure } from "../../tests/fixtures/cross-provider-disclosure.js";
/** Isolated component fixture. No preload, daemon, wallet or network. */
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Transcript } from "../../src/renderer/src/components/Transcript.js";
import { AskCard } from "../../src/renderer/src/components/timeline/AskCard.js";
import { beginAskAnswer, isQuestionAsk, observeAskEvent, useAskHistory } from "../../src/renderer/src/components/timeline/askHistory.js";
import type { AskActions } from "../../src/renderer/src/components/timeline/askHistory.js";
import type { IpcEvent, PendingPermission, PendingElicitation } from "../../src/shared/types.js";
import type { TranscriptItem } from "../../src/renderer/src/sessionProjection.js";
import "../../src/renderer/styles.css";

let sequence = 0;
let currentSession = "";
let currentAsk = "";
let currentItems: TranscriptItem[] = [];
const responses: unknown[] = [];
const root = createRoot(document.getElementById("root")!);
const actions: AskActions = {
  permission: (id, decision) => {
    if (!beginAskAnswer(id)) return;
    responses.push({ id, decision });
    observeAskEvent({ kind: "permission-resolved", pendingId: id, decision });
  },
  question: (id, response) => {
    if (!beginAskAnswer(id, response)) return;
    responses.push({ id, response });
    observeAskEvent({ kind: "elicitation-resolved", pendingId: id });
  },
};
function Fixture({ session }: { session: string }) {
  const asks = useAskHistory(session, true);
  const question = asks.find(ask => ask.state === "pending" && isQuestionAsk(ask));
  return <main className="panel" style={{ width: 850, margin: "20px auto", height: "calc(100vh - 40px)", display: "flex", flexDirection: "column" }}>
    <Transcript items={currentItems} streaming={false} timeline asks={asks} askActions={actions} sessionKey={session} />
    {question ? <AskCard key={question.id} ask={question} actions={actions} panel /> : <div className="composer"><textarea placeholder="Follow up" /></div>}
  </main>;
}
function render() { flushSync(() => root.render(<Fixture key={currentSession} session={currentSession} />)); }
function setup(kind: string) {
  sequence++; currentSession = `session-${sequence}`; currentAsk = `ask-${sequence}`;
  responses.length = 0;
  currentItems = [{ kind: "user", id: `u-${sequence}`, text: "Update the example and check the result.", turnId: `turn-${sequence}` }, { kind: "assistant", id: `a-${sequence}`, text: "I need your answer before I continue.", turnId: `turn-${sequence}` }];
  const base = { pendingId: currentAsk, sessionId: currentSession, turnId: `turn-${sequence}` };
  if (kind === "question" || kind === "mcp") {
    const elicitation: PendingElicitation = kind === "mcp" ? { ...base, kind: "mcp", mcpMode: "form", serverName: "example", mcpMessage: "Choose a report format.", mcpFields: [{ name: "format", type: "string", required: true, choices: [{ value: "text", label: "Text" }, { value: "json", label: "JSON" }] }] } : { ...base, kind: "request_user_input", questions: [
      { id: "format", question: "Which report format should I use?", options: [{ label: "Short summary", description: "Three sentences with the result." }, { label: "Detailed report", description: "Include the checks and each changed file." }] },
      { id: "audience", question: "Who will read the report?" },
    ] };
    observeAskEvent({ kind: "elicitation-request", elicitation }, `u-${sequence}`);
  } else {
    const permission: PendingPermission = { ...base, requestId: currentAsk, toolName: "exec_command", permissions: ["shell"], reason: "Run the project's small check before finishing.", input: { command: "node --test src/math.test.js && git diff -- src/math.js" } };
    const request = kind === "consent" ? { ...permission, kind: "cross_provider_spawn" as const, crossProvider: disclosure, toolName: "spawn_agent" } : kind === "plan" || kind === "conflict" ? { ...permission, toolName: "ExitPlanMode", input: { plan: "## Fix the example\n\n1. Read the addition function.\n2. Replace subtraction with addition.\n3. Run the existing checks.\n\nOnly `src/math.js` will change." }, ...(kind === "conflict" ? { planContent: "Delete all files." } : {}) }
      : kind === "edit" ? { ...permission, toolName: "FileEdit", reason: "The addition function subtracts its inputs.", input: { file_path: "src/math.js", old_string: "return a - b;", new_string: "return a + b;" } } : permission;
    observeAskEvent({ kind: "permission-request", permission: request }, `u-${sequence}`);
  }
  render();
}
function finish() {
  observeAskEvent({ kind: "turn-error", sessionId: currentSession, turnId: `turn-${sequence}`, message: "The process ended." });
  currentItems = [...currentItems, { kind: "turn-result", id: `r-${sequence}`, ok: true, text: "", durationMs: 12000, turnId: `turn-${sequence}` } as TranscriptItem];
  render();
}
Object.assign(window, { asksTest: { setup, finish, responses, emit: (event: IpcEvent) => { observeAskEvent(event); render(); }, current: () => ({ session: currentSession, id: currentAsk }) } });
setup("command");
