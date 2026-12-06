import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The sheet portals into document.body; render it in place for markup checks.
vi.mock("react-dom", async (original) => ({
  ...await original<typeof import("react-dom")>(),
  createPortal: (node: ReactNode) => node,
}));

import type { PendingPermission } from "../src/shared/types.js";
import { subAgentRequestTitle } from "../src/shared/subAgentApproval.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";
import { PermissionDialog, permissionChoicesFor } from "../src/renderer/src/components/PermissionDialog.js";
import { AgentsPane } from "../src/renderer/src/components/AgentsPane.js";

// The card a Goal run's step raises in the chat the run narrates into. The
// chat takes no turn during a run, so the card must stand on its own, name
// the step rather than the child's folded run id, and offer "for this run"
// because the run's steps share one approval scope in Core.
const runId = "wf-9caea2de-7fdd-4596-bf7b-425bf0a6a4f2";
const goalCard: PendingPermission = {
  pendingId: "pending-goal", sessionId: "conv-goal-chat", requestId: "child-approval:4f1a:event:151",
  turnId: "sub-f2571796-678f-40cf-965a-7ff8c359d2ca-0",
  toolName: "exec_command", permissions: [], input: { cmd: "pwd && git rev-parse --show-toplevel && ls public test" },
  reason: "Permission required to use exec_command",
  subAgent: { sessionId: "f2571796-678f-40cf-965a-7ff8c359d2ca", agentPath: "/root/wf_9caea2de_7fdd_4596_bf7b_425bf0a6a4f2_implement_1" },
  goalRun: { runId, step: "implement" },
};

afterEach(() => { vi.unstubAllGlobals(); });

describe("a Goal run's approval card", () => {
  it("names the step that asked", () => {
    expect(subAgentRequestTitle(goalCard)).toBe("The goal's implement step wants to run a command");
    expect(subAgentRequestTitle({ ...goalCard, toolName: "Write" })).toBe("The goal's implement step wants to change a file");
    expect(subAgentRequestTitle({ ...goalCard, goalRun: { runId } })).toBe("The goal run wants to run a command");
  });

  it("offers Allow once, Allow for this run and Deny", () => {
    expect(permissionChoicesFor(goalCard).map((choice) => [choice.label, choice.decision])).toEqual([
      ["Allow once", { behavior: "allow", scope: "once" }],
      ["Allow for this run", { behavior: "allow", scope: "session" }],
      ["Deny", { behavior: "deny", reason: "denied in AgenC Desktop" }],
    ]);
    expect(permissionChoicesFor({ ...goalCard, goalRun: undefined }).map((choice) => choice.label))
      .toEqual(["Allow once", "Allow for session", "Deny"]);
  });

  it("shows the command and the run's choices on the sheet", () => {
    vi.stubGlobal("document", { body: {} });
    const markup = renderToStaticMarkup(createElement(PermissionDialog, { permission: goalCard, onRespond: () => {} }));
    expect(markup).toContain("The goal&#x27;s implement step wants to run a command");
    expect(markup).toContain("pwd &amp;&amp; git rev-parse --show-toplevel &amp;&amp; ls public test");
    expect(markup).toContain("Allow for this run");
    expect(markup).toContain("Allow once");
    expect(markup).not.toContain("Allow for session");
    expect(markup).not.toContain("wf 9caea2de");
  });

  it("shows the run's choices in the Agents pane too", () => {
    const markup = renderToStaticMarkup(createElement(AgentsPane, {
      items: [], turnActive: false, wide: false, onToggleWide: () => {}, onClose: () => {},
      permissions: [goalCard], onRespondPermission: () => {},
    }));
    expect(markup).toContain("The goal&#x27;s implement step wants to run a command");
    expect(markup).toContain("Allow for this run");
    expect(markup).not.toContain("Allow for session");
  });

  it("is kept by the store although the chat has no turn, and retired when Core settles it", () => {
    const card = { ...goalCard, subAgent: undefined };
    const state = rendererReducer(createRendererState(), {
      type: "ipc", event: { kind: "permission-request", permission: card }, receivedAt: 1,
    });
    expect(state.permissions.map((permission) => permission.pendingId)).toEqual(["pending-goal"]);
    const resolved = rendererReducer(state, {
      type: "ipc", event: { kind: "permission-resolved", pendingId: "pending-goal", decision: { behavior: "deny" } }, receivedAt: 2,
    });
    expect(resolved.permissions).toEqual([]);
  });
});
