import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The sheet portals into document.body; render it in place for markup checks.
vi.mock("react-dom", async (original) => ({
  ...await original<typeof import("react-dom")>(),
  createPortal: (node: ReactNode) => node,
}));

import type { IpcEvent, PendingPermission } from "../src/shared/types.js";
import { subAgentLabel, subAgentRequestTitle } from "../src/shared/subAgentApproval.js";
import { createRendererState, rendererReducer, transcriptForSession } from "../src/renderer/src/store.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/index.js";
import { PermissionDialog } from "../src/renderer/src/components/PermissionDialog.js";
import { AgentsPane } from "../src/renderer/src/components/AgentsPane.js";

const NOW = 1_790_103_698_000;
const child = "f70d6b20-2d7e-4375-bd3a-ae98bf566b09";
const childCard: PendingPermission = {
  pendingId: "pending-child", sessionId: "conv-parent", requestId: "child-approval:ns:event:14",
  toolName: "exec_command", permissions: ["tool.use"], input: { cmd: "echo SUBAGENT_OK" },
  reason: "Permission required to use exec_command",
  subAgent: { sessionId: child, nickname: "Braindance", agentPath: "/root/echo_probe" },
};

function ipc(state: ReturnType<typeof createRendererState>, event: IpcEvent, at = NOW) {
  return rendererReducer(state, { type: "ipc", event, receivedAt: at });
}

describe("sub-agent attribution", () => {
  it("names the sub-agent by nickname, then path, then a short id", () => {
    expect(subAgentLabel({ sessionId: child, nickname: "Braindance", agentPath: "/root/echo_probe" })).toBe("Braindance");
    expect(subAgentLabel({ sessionId: child, agentPath: "/root/echo_probe" })).toBe("echo probe");
    expect(subAgentLabel({ sessionId: child })).toBe("f70d6b20");
    expect(subAgentRequestTitle(childCard)).toBe("Sub-agent Braindance wants to run a command");
    expect(subAgentRequestTitle({ ...childCard, toolName: "Write" })).toBe("Sub-agent Braindance wants to change a file");
    expect(subAgentRequestTitle({ ...childCard, toolName: "web_fetch" })).toBe("Sub-agent Braindance wants to fetch a web page");
    expect(subAgentRequestTitle({ ...childCard, subAgent: undefined })).toBeNull();
  });

  it("titles the permission sheet with the sub-agent and keeps the command visible", () => {
    vi.stubGlobal("document", { body: {} });
    const markup = renderToStaticMarkup(createElement(PermissionDialog, { permission: childCard, onRespond: () => {} }));
    expect(markup).toContain("Sub-agent Braindance wants to run a command");
    expect(markup).toContain("echo SUBAGENT_OK");
    const own = renderToStaticMarkup(createElement(PermissionDialog, {
      permission: { ...childCard, subAgent: undefined }, onRespond: () => {},
    }));
    expect(own).toContain("Permission required");
    expect(own).not.toContain("Sub-agent");
    vi.unstubAllGlobals();
  });
});

describe("renderer store", () => {
  it("keeps a sub-agent card even when no local turn of the parent is running", () => {
    const state = ipc(createRendererState(), { kind: "permission-request", permission: childCard });
    expect(state.permissions.map((permission) => permission.pendingId)).toEqual(["pending-child"]);
    const resolved = ipc(state, { kind: "permission-resolved", pendingId: "pending-child", decision: { behavior: "deny" } });
    expect(resolved.permissions).toEqual([]);
  });

  it("control: an unbound request of the session itself is still ignored while the session is idle", () => {
    const state = ipc(createRendererState(), {
      kind: "permission-request", permission: { ...childCard, pendingId: "own", subAgent: undefined },
    });
    expect(state.permissions).toEqual([]);
  });

  it("keeps a card restored from Core's pending listing after a reconnect, even while idle", () => {
    const state = ipc(createRendererState(), {
      kind: "permission-request", permission: { ...childCard, pendingId: "restored-own", subAgent: undefined, restored: true },
    });
    expect(state.permissions.map((permission) => permission.pendingId)).toEqual(["restored-own"]);
  });

  it("records the spawned agent's own session on its lane", () => {
    const status = { method: "event.session_event", params: { sessionId: "conv-parent", event: {
      type: "collab_agent_status", payload: {
        callId: "call_spawn", senderThreadId: "conv-parent", threadId: child,
        agentPath: "/root/echo_probe", agentNickname: "Braindance", status: "running",
      },
    } } };
    const uiEvent = toUiTurnEventFromNotification(inspectTurnNotification(status), promptEventFromNotification(status));
    expect(uiEvent).toMatchObject({ type: "agent_status", requestId: "call_spawn", threadId: child, nickname: "Braindance" });

    let state = rendererReducer(createRendererState(), {
      type: "promptSubmitted", sessionId: "conv-parent", operationId: "op-1", clientMessageId: "cm-1",
      itemId: "user-1", content: "spawn", submittedAt: NOW,
    });
    state = ipc(state, { kind: "turn-event", sessionId: "conv-parent", operationId: "op-1", event: {
      type: "tool_call", requestId: "call_spawn", toolName: "spawn_agent", input: { message: "echo", task_name: "echo_probe" },
    } });
    state = ipc(state, { kind: "turn-event", sessionId: "conv-parent", operationId: "op-1", event: uiEvent! }, NOW + 1);
    const spawn = transcriptForSession(state, "conv-parent").find((item) => item.kind === "tool" && item.requestId === "call_spawn");
    expect(spawn).toMatchObject({ agent: { threadId: child, nickname: "Braindance" } });
  });
});

describe("agents panel", () => {
  const items = [{
    kind: "tool", id: "call_spawn", requestId: "call_spawn", toolName: "spawn_agent", state: "running",
    input: { message: "Run echo SUBAGENT_OK", task_name: "echo_probe" },
    agent: { threadId: child, nickname: "Braindance", status: "running" },
  }] as unknown as Parameters<typeof AgentsPane>[0]["items"];
  const render = (permissions: readonly PendingPermission[]) => renderToStaticMarkup(createElement(AgentsPane, {
    items, turnActive: true, wide: false, onToggleWide: () => {}, onClose: () => {},
    permissions, onRespondPermission: () => {},
  }));

  it("shows a waiting sub-agent's request, and a nested one with no lane, with answer buttons", () => {
    const nested: PendingPermission = {
      ...childCard, pendingId: "pending-nested", requestId: "child-approval:nested:event:3",
      input: { cmd: "echo NESTED_OK" },
      subAgent: { sessionId: "0a1b2c3d-grandchild", nickname: "Ghost", agentPath: "/root/echo_probe/inner" },
    };
    const markup = render([childCard, nested]);
    expect(markup).toContain("Sub-agent Braindance wants to run a command");
    expect(markup).toContain("echo SUBAGENT_OK");
    expect(markup).toContain("Sub-agent Ghost wants to run a command");
    expect(markup).toContain("echo NESTED_OK");
    expect(markup).toContain("Waiting for your approval");
    expect(markup).toContain("needs approval");
    expect(markup.match(/data-agents-approval="pending-child"/g)?.length).toBe(1);
    expect(markup).toMatch(/Allow once/);
    expect(markup).toMatch(/Deny/);
  });

  it("shows no approval section when no sub-agent is asking", () => {
    expect(render([])).not.toContain("data-agents-approval");
  });
});
