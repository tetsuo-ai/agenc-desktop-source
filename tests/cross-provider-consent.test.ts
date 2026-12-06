import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PendingPermission } from "../src/shared/types.js";
import type { CrossProviderSpawnDisclosure } from "../src/vendor/agenc-sdk/protocol.js";
import { crossProviderConsentQueue, CrossProviderConsentDialog, sandboxLabel, toolSummary } from "../src/renderer/src/components/CrossProviderConsentDialog.js";
import { AgentsPane } from "../src/renderer/src/components/AgentsPane.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { crossProviderSpawnOutcome } from "../src/renderer/src/components/SwarmCard.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";
import { disclosure } from "./fixtures/cross-provider-disclosure.js";
import { crossProviderDisclosureFromValue, promptEventFromNotification } from "../src/vendor/agenc-sdk/index.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { createSessionProjection, materializeTranscript, reduceSessionProjection } from "../src/renderer/src/sessionProjection.js";

vi.mock("react-dom", async original => ({
  ...await original<typeof import("react-dom")>(),
  createPortal: (node: ReactNode) => node,
}));

const card: PendingPermission = { pendingId: "p1", sessionId: "parent", requestId: "r1",
  kind: "cross_provider_spawn", crossProvider: disclosure, toolName: "spawn_agent", permissions: [],
  subAgent: { sessionId: "nested", nickname: "Researcher", agentPath: "/root/researcher" },
};

function markup(permission = card, total = 1): string {
  vi.stubGlobal("document", { body: {} });
  try { return renderToStaticMarkup(createElement(CrossProviderConsentDialog, { permission, position: 1, total, onRespond: () => {} })); }
  finally { vi.unstubAllGlobals(); }
}

describe("cross-provider consent presentation", () => {
  it("decodes the Core disclosure and drops malformed fields", () => {
    expect(crossProviderDisclosureFromValue(disclosure)).toEqual(disclosure);
    expect(crossProviderDisclosureFromValue({ ...disclosure, attachments: "not a list" })).toBeUndefined();
    const notification = { method: "event.permission_request", params: { sessionId: "parent", requestId: "r1",
      kind: "cross_provider_spawn", crossProvider: disclosure, permissions: [] } };
    expect(promptEventFromNotification(notification)).toMatchObject({ type: "permission_request", kind: "cross_provider_spawn", crossProvider: disclosure });
  });

  it("shows the key facts first, then the remaining disclosure and future results", () => {
    const html = markup();
    for (const value of [
      "DeepSeek (deepseek-v4)", "api.deepseek.com", "Your API key", "Price unknown",
      "At most 8 model calls", "Network", "Web search", "2 tools: files and shell (2)", "Full tool list", "web_search", "exec_command",
      "/workspace/secret", "workspace-write", "Task only", "/workspace/src", "/workspace/.env",
      "Research private details", "diagram.png", "notes.txt", "Later tool results from this sub-agent also go to DeepSeek",
      "Researcher", "task-1", "scope-1", "payload-1", "denial-1", "Allow once", "Allow for this session", "Deny",
    ]) expect(html).toContain(value);
    expect(html.indexOf("Who pays")).toBeLessThan(html.indexOf("Endpoint"));
    expect(html.indexOf("Price")).toBeLessThan(html.indexOf("Endpoint"));
    expect(html.indexOf("Limit")).toBeLessThan(html.indexOf("Endpoint"));
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('role="dialog"');
  });

  it("groups tool ids and keeps the full list in a closed disclosure", () => {
    const tools = ["exec_command", "read_file", "mcp.agenc-desktop-control.browser_press_key",
      "mcp.agenc-desktop-control.browser_scroll", "mcp.agenc-desktop-control.terminal_run",
      "mcp.agenc-desktop-control.terminal_read", "mcp.plugin:stonks-copilot:stonks-data.ohlcv",
      "mcp.plugin:stonks-copilot:stonks-data.indicators", "mcp.data-service.query",
      "mcp.agenc-desktop-control.window_list"];
    expect(toolSummary(tools)).toBe("10 tools: files and shell (2), browser control (2), terminal (2), other desktop control (1), Stonks Copilot plugin (2), Data Service server (1)");
    expect(toolSummary([])).toBe("0 tools");
    expect(toolSummary(["read_file"])).toBe("1 tool: files and shell (1)");
    const html = markup({ ...card, crossProvider: { ...disclosure, tools } });
    expect(html).toContain(toolSummary(tools));
    expect(html).toMatch(/<details class="cross-provider-tools"><summary>Full tool list<\/summary><ul>/);
    for (const tool of tools) expect(html).toContain(`<li>${tool}</li>`);
    expect(markup({ ...card, crossProvider: { ...disclosure, tools: "parent_filtered" } })).toContain("Parent-filtered tools");
  });

  it("uses plain sandbox labels and preserves unknown values", () => {
    for (const [mode, label] of [
      ["danger_full_access", "Full access (no sandbox)"],
      ["workspace_write", "Can write in the workspace"],
      ["read_only", "Read only"],
      ["future_mode", "future_mode"],
    ]) {
      expect(sandboxLabel(mode)).toBe(label);
      expect(markup({ ...card, crossProvider: { ...disclosure, sandboxMode: mode } })).toContain(`<dd>${label}</dd>`);
    }
  });

  it("uses catalog provider names in the title and future-results line", () => {
    for (const [provider, name] of [["openai", "OpenAI"], ["grok", "xAI Grok"], ["openrouter", "OpenRouter"],
      ["deepseek", "DeepSeek"], ["unknown-provider", "unknown-provider"]]) {
      const html = markup({ ...card, crossProvider: { ...disclosure, provider } });
      expect(html).toContain(`Send this sub-task to ${name} (deepseek-v4)?`);
      expect(html).toContain(`Later tool results from this sub-agent also go to ${name}.`);
    }
  });

  it("names each billing source and known price", () => {
    for (const [billingSource, label] of Object.entries({ sign_in: "Your sign-in or subscription", managed: "AgenC credits", local: "Local" })) {
      expect(markup({ ...card, crossProvider: { ...disclosure, billingSource: billingSource as CrossProviderSpawnDisclosure["billingSource"], price: { inputUsdPer1K: 0.1, outputUsdPer1K: 0.2 } } })).toContain(label);
    }
    expect(markup({ ...card, crossProvider: { ...disclosure, price: { inputUsdPer1K: 0.1, outputUsdPer1K: 0.2 } } })).toContain("$0.1/1K input, $0.2/1K output tokens");
  });

  it("queues parallel requests for the active session and removes only the resolved one", () => {
    const second = { ...card, pendingId: "p2", requestId: "r2" };
    let state = createRendererState();
    for (const permission of [card, second]) state = rendererReducer(state, { type: "ipc", event: { kind: "permission-request", permission }, receivedAt: 1 });
    let queue = crossProviderConsentQueue(state.permissions, "parent");
    expect(queue.map(item => item.pendingId)).toEqual(["p1", "p2"]);
    expect(markup(queue[0], queue.length)).toContain("1 of 2");
    state = rendererReducer(state, { type: "ipc", event: { kind: "permission-resolved", pendingId: "p1", decision: { behavior: "deny" } }, receivedAt: 2 });
    queue = crossProviderConsentQueue(state.permissions, "parent");
    expect(queue.map(item => item.pendingId)).toEqual(["p2"]);
    expect(markup(queue[0], queue.length)).toContain("1 of 1");
  });

  it("restores a pending consent from the bridge snapshot after renderer reload", () => {
    const base = createRendererState();
    const snapshot = {
      homeDir: "/home/test", socketPath: "/tmp/daemon.sock", appVersion: "test", sessions: [], agents: [], providers: [],
      uptimeMs: null, defaultProvider: null, defaultModel: null, activeTurns: [],
      pendingPermissions: [{ ...card, restored: true }], pendingElicitations: [],
    } as const;
    const state = rendererReducer(base, { type: "state", snapshot });
    expect(crossProviderConsentQueue(state.permissions, "parent")).toMatchObject([{ pendingId: "p1", crossProvider: disclosure }]);
  });

  it("keeps a failed answer in the consent dialog with an explicit error", () => {
    let state = createRendererState();
    state = rendererReducer(state, { type: "ipc", event: { kind: "permission-request", permission: { ...card, subAgent: undefined } }, receivedAt: 1 });
    state = rendererReducer(state, { type: "ipc", event: { kind: "permission-response-error", pendingId: "p1", message: "transport closed" }, receivedAt: 2 });
    const queue = crossProviderConsentQueue(state.permissions, "parent");
    expect(queue).toMatchObject([{ pendingId: "p1", responseError: "transport closed" }]);
    expect(markup(queue[0])).toContain('role="alert">Could not send your answer: transport closed. Please try again.');
  });

  it("shows the worker provider and model as secondary row text", () => {
    const html = renderToStaticMarkup(createElement(AgentsPane, {
      items: [{ kind: "tool", id: "s1", requestId: "s1", toolName: "spawn_agent", state: "running",
        input: { task_name: "research", message: "Research", provider: "deepseek", model: "deepseek-v4" },
        agent: { status: "running", provider: "deepseek", model: "deepseek-v4" } }],
      turnActive: true, wide: false, onToggleWide: () => {}, onClose: () => {},
    }));
    expect(html).toContain("deepseek · deepseek v4");
    const qualified = renderToStaticMarkup(createElement(AgentsPane, {
      items: [{ kind: "tool", id: "s2", requestId: "s2", toolName: "spawn_agent", state: "done", isError: true,
        input: { task_name: "research", message: "Research", model: "deepseek/deepseek-v4" } }],
      turnActive: false, wide: false, onToggleWide: () => {}, onClose: () => {},
    }));
    expect(qualified).toContain("deepseek · deepseek v4");
    const recovered = renderToStaticMarkup(createElement(AgentsPane, {
      items: [{ kind: "tool", id: "s3", requestId: "s3", toolName: "spawn_agent", state: "done",
        input: { task_name: "research", message: "Research", provider: "agenc", model: "managed-choice" } },
      { kind: "tool", id: "w3", requestId: "w3", toolName: "wait_agent", state: "done",
        output: JSON.stringify({ updates: [{ content: `<subagent_notification>${JSON.stringify({
          agent_path: "/root/research", status: { completed: "Recovered result" },
          receipt: { outcome: "completed", terminal: { provider: "deepseek", model: "deepseek-v4-pro",
            reason: "completed", completedWork: "Recovered result" } },
        })}</subagent_notification>` }] }) }],
      turnActive: false, wide: false, onToggleWide: () => {}, onClose: () => {},
    }));
    expect(recovered).toContain("deepseek · deepseek v4 pro");
    expect(recovered).not.toContain("agenc · managed choice");
    const status = { method: "event.session_event", params: { sessionId: "parent", event: { type: "collab_agent_status", payload: {
      callId: "s1", threadId: "child", status: "running", provider: "deepseek", model: "deepseek-v4",
    } } } };
    expect(toUiTurnEventFromNotification(inspectTurnNotification(status), promptEventFromNotification(status))).toMatchObject({
      type: "agent_status", provider: "deepseek", model: "deepseek-v4",
    });
    const begin = { method: "event.session_event", params: { sessionId: "parent", event: { type: "collab_agent_spawn_begin", payload: {
      callId: "s1", provider: "deepseek", model: "deepseek-v4",
    } } } };
    expect(toUiTurnEventFromNotification(inspectTurnNotification(begin), promptEventFromNotification(begin))).toMatchObject({
      type: "agent_status", status: "running", provider: "deepseek", model: "deepseek-v4",
    });
    const deniedEnd = { method: "event.session_event", params: { sessionId: "parent", event: { type: "collab_agent_spawn_end", payload: {
      callId: "s1", provider: "deepseek", model: "deepseek-v4",
      status: { status: "errored", error: "The user denied this cross-provider child. Continue the subtask yourself." },
    } } } };
    expect(toUiTurnEventFromNotification(inspectTurnNotification(deniedEnd), promptEventFromNotification(deniedEnd))).toMatchObject({
      type: "agent_status", status: "errored", consentOutcome: "consent_denied",
    });
    const unavailableEnd = { ...deniedEnd, params: { ...deniedEnd.params, event: { ...deniedEnd.params.event,
      payload: { ...deniedEnd.params.event.payload, status: { status: "errored", error: "No attached consent-capable client can answer now." } },
    } } };
    expect(toUiTurnEventFromNotification(inspectTurnNotification(unavailableEnd), promptEventFromNotification(unavailableEnd))).toMatchObject({
      type: "agent_status", consentOutcome: "consent_unavailable",
    });
  });

  it("carries a partial child result from Core telemetry to the agent pane", () => {
    const raw = { method: "event.session_event", params: { sessionId: "parent", event: { type: "collab_agent_status", payload: {
      callId: "s1", threadId: "child", status: "completed", provider: "deepseek", model: "deepseek-v4",
      terminal: { reason: "step_limit", completedWork: "Reviewed the API. Tests remain.", unfinishedWork: "Run tests" },
    } } } };
    const event = toUiTurnEventFromNotification(inspectTurnNotification(raw), promptEventFromNotification(raw));
    expect(event).toMatchObject({ type: "agent_status", terminalReason: "step_limit", result: "Reviewed the API. Tests remain." });
    let state = reduceSessionProjection(createSessionProjection(), { type: "live_event", receivedAt: 1,
      envelope: { event: { type: "tool_call", requestId: "s1", toolName: "spawn_agent", input: { task_name: "review", message: "Review the API" } } } });
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 2, envelope: { event: event! } });
    const items = materializeTranscript(state);
    expect(items.find(item => item.kind === "tool")).toMatchObject({ agent: {
      terminalReason: "step_limit", result: "Reviewed the API. Tests remain.",
    } });
    const html = renderToStaticMarkup(createElement(AgentsPane, {
      items, turnActive: true, wide: false, onToggleWide: () => {}, onClose: () => {},
    }));
    expect(html).toContain("partial: step limit");
    expect(html).toContain("deepseek · deepseek v4");
  });

  it("keeps provider error text and bounds terminal work text", () => {
    const notification = (payload: Record<string, unknown>) => ({ method: "event.session_event", params: { sessionId: "parent",
      event: { type: "collab_agent_status", payload: { callId: "s1", status: "failed", ...payload } } } });
    const failed = notification({ error: "Provider timed out", terminal: { reason: "timeout", completedWork: "" } });
    expect(toUiTurnEventFromNotification(inspectTurnNotification(failed), promptEventFromNotification(failed)))
      .toMatchObject({ result: "Provider timed out", terminalReason: "timeout" });
    const long = notification({ terminal: { reason: "step_limit", completedWork: "x".repeat(9000) } });
    expect(toUiTurnEventFromNotification(inspectTurnNotification(long), promptEventFromNotification(long)))
      .toMatchObject({ result: "x".repeat(6000) });
  });

  it("presents denied and unavailable spawns as normal outcomes", () => {
    expect(crossProviderSpawnOutcome({ toolName: "spawn_agent", output: JSON.stringify({ code: "consent_denied" }) })).toBe("Sub-agent declined by the user.");
    expect(crossProviderSpawnOutcome({ toolName: "spawn_agent", output: JSON.stringify({ code: "consent_unavailable" }) })).toBe("Sub-agent could not be asked for consent.");
    expect(crossProviderSpawnOutcome({ toolName: "exec_command", output: JSON.stringify({ code: "consent_denied" }) })).toBeNull();
    expect(crossProviderSpawnOutcome({ toolName: "spawn_agent", agent: { consentOutcome: "consent_unavailable" } })).toBe("Sub-agent could not be asked for consent.");
    for (const code of ["consent_denied", "consent_unavailable"]) {
      const html = renderToStaticMarkup(createElement(Transcript, { items: [{ kind: "tool", id: code, requestId: code,
        toolName: "spawn_agent", state: "done", isError: true, agent: { consentOutcome: code as "consent_denied" | "consent_unavailable" } }], streaming: false }));
      expect(html).toContain(code === "consent_denied" ? "Sub-agent declined by the user." : "Sub-agent could not be asked for consent.");
      expect(html).not.toContain("turn-error");
    }
  });
});
