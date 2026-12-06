/** Test bridge installed before the built renderer loads. The app receives ordinary session events. */
import { installDevMock } from "../../src/renderer/src/devMock.js";
import { createMockMarket } from "../../src/renderer/src/devMockMarket.js";
import type { PendingPermission, UiTurnEvent } from "../../src/shared/types.js";

installDevMock();
const kind = new URLSearchParams(location.search).get("scene")!;
const api = window.agenc;
if (kind === "claude-question") Object.assign(api, createMockMarket());
const cwd = "/home/demo/projects/shop-cart";
const outsideAgent = ["claude", "claude-question"].includes(kind) ? "claude-code" : kind === "codex" ? "codex" : undefined;
const sessionId = outsideAgent ? "oa-fixture" : "mock-session-1";
const turnId = "cart-turn";
const ids = { sessionId, turnId, operationId: "cart-edit", clientMessageId: "cart-prompt" };
const emit = (window as unknown as { __mockEmit: (event: unknown) => void }).__mockEmit;
const turn = (event: UiTurnEvent) => emit({ kind: "turn-event", ...ids, event: { ...event, turnId } });
const responses: unknown[] = [];
api.workspaceTrusted = async () => true;
api.permissionRespond = async (pendingId, decision) => {
  responses.push(decision);
  emit({ kind: "permission-resolved", pendingId, decision });
  return true;
};
api.elicitationRespond = async (pendingId, response) => {
  responses.push(response);
  emit({ kind: "elicitation-resolved", pendingId });
  return true;
};
const snapshot = api.getState;
api.getState = async () => {
  const state = await snapshot();
  return { ...state, sessions: [{ ...state.sessions[0]!, cwd, sessionId, ...(outsideAgent ? { outsideAgent } : {}) }] };
};
api.transcript = async () => ({ schemaVersion: 2, sessionId, entries: [] });
localStorage.setItem("agenc-desktop:session-meta", JSON.stringify({ [sessionId]: { title: "Update the shopping cart", pinned: true } }));
localStorage.setItem("agenc-desktop:last-cwd", cwd);
const theme = new URLSearchParams(location.search).get("theme");
localStorage.setItem("agenc-desktop:app-theme", theme === "light" ? "light" : "dark");
localStorage.setItem("agenc-desktop:theme-glass", theme === "glass" ? "1" : "0");
const questions = [{ id: "color", header: "Color theme", question: "Which color theme should the cart use?", options: [{ label: "Light" }, { label: "Dark" }, { label: "Glass" }] }];
const plan = "## Cart totals\n\n1. Read the cart calculation.\n2. Sum the line items.\n3. Test an empty cart and a cart with two items.\n\n## Verification\n\nRun the cart tests and compare the totals.";
function open(pendingId = "cart-ask") {
  if (pendingId === "cart-ask") {
    emit({ kind: "turn-state", turn: { ...ids, phase: "streaming", startedAt: new Date().toISOString(), permissionRequestIds: [], elicitationRequestIds: [] } });
    if (outsideAgent) {
      const parts = [
        { id: "cart-user", type: "message", role: "user", text: "Update the shopping cart and check the totals." },
        { id: "cart-answer", type: "message", role: "assistant", text: "I found the cart calculation in src/cart.js." },
      ];
      emit({ kind: "outside-turn", sessionId, turn: { id: turnId, source: "outside", agent: { kind: outsideAgent },
        startedAt: Date.now(), usage: { mark: "not-reported" } }, order: parts.map(part => part.id), parts });
    }
    turn({ type: "user_message_committed", messageId: ids.clientMessageId, clientMessageId: ids.clientMessageId, text: "Update the shopping cart and check the totals." });
    turn({ type: "message_committed", messageId: "cart-note", text: "I found the cart calculation in src/cart.js." });
    turn({ type: "tool_call", toolName: "TodoWrite", requestId: "cart-todos", input: { todos: [
      { content: "Read the cart", status: "completed" }, { content: "Update totals", status: "in_progress" }, { content: "Check the empty cart", status: "pending" },
    ] } });
    turn({ type: "tool_result", toolName: "TodoWrite", requestId: "cart-todos", output: "Updated", isError: false });
  }
  if (kind === "elicitation") {
    emit({ kind: "elicitation-request", elicitation: { ...ids, pendingId, kind: "request_user_input", questions } });
    return;
  }
  const requests: Record<string, Partial<PendingPermission>> = {
    core: { toolName: "Edit", input: { file_path: "src/cart.js", old_string: "return 0;", new_string: "return sum(items);" },
      reason: "AgenC requested permissions to write src/cart.js with Edit, but you haven't granted it yet." },
    delegate: { toolName: "mcp.agenc-desktop-control.market_delegate", permissions: ["tool.use", "mcp_no_fs_writes"], input: { agent: "claude-code", task: "Create THEME.md", budgetUsd: 0.10 },
      reason: 'Approve only if you trust this tool to perform no filesystem writes. AgenC cannot determine write targets for MCP tool "market_delegate" on server "agenc-desktop-control". Allow once approves this call; allow for session approves this tool\'s calls for this session. The current filesystem and network sandbox stays enabled.' },
    claude: { toolName: "Write", allowsChatScope: true, input: { file_path: cwd + "/src/cart.test.js", content: "assert.equal(total([]), 0);\n" }, fileWritePreview: { kind: "missing" } },
    codex: { toolName: "apply_patch", allowsChatScope: true, input: { paths: [cwd + "/src/cart.js"] } },
    question: { toolName: "AskUserQuestion", input: { questions } },
    "claude-question": { toolName: "AskUserQuestion", input: { questions } },
    "two-questions": { toolName: "AskUserQuestion", input: { questions: [...questions,
      { id: "size", header: "Size", question: "Which size should the cart use?", options: [{ label: "Small" }, { label: "Large" }] }] } },
    plan: { toolName: "ExitPlanMode", input: { plan, planFilePath: "/plans/frost-grove-1c55e7fe.md" } },
  };
  emit({ kind: "permission-request", permission: { ...ids, pendingId, requestId: pendingId, permissions: [], ...requests[kind] } });
}
Object.assign(window, { b4: { open, responses, sessionId } });
