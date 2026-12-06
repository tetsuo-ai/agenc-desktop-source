// Local data for the production renderer. The test runs without a daemon.
import { installDevMock } from "../../src/renderer/src/devMock.js";
import type { PromptRequest, StateSnapshot } from "../../src/shared/types.js";

installDevMock();
const query = new URLSearchParams(location.search);
const empty = query.has("empty");
const theme = query.get("theme") ?? "light";
const projects = ["shop-cart", "catalog", "checkout", "docs", "invoices", "orders", "profile", "receipts", "reports"]
  .map(name => "/fixture/projects/" + name);
const titles = ["Describe the shapes in this picture and compare their sizes", "Calculate cart totals", "Add cart tests", "Refresh the catalog", "Find stale prices", "Review the product list", "Check the order summary", "Add payment options", "Review validation", "Update the guide", "Check the links", "Explain setup", "Round invoice totals", "Verify tax rules", "Format the receipt"];
const sessions: StateSnapshot["sessions"] = empty ? [] : titles.map((title, i) => ({
  sessionId: "chat-" + i, cwd: projects[Math.floor(i / 3)]!, title,
  permissionMode: "default", provider: "anthropic", model: "claude-sonnet-5",
  createdAt: new Date(Date.now() - (i + 1) * 540000).toISOString(),
  ...(i % 3 === 1 ? { outsideAgent: "claude-code" } : i % 3 === 2 ? { outsideAgent: "codex" } : {}),
}));
localStorage.clear();
const put = (key: string, value: string) => localStorage.setItem("agenc-desktop:" + key, value);
put("session-meta", JSON.stringify(Object.fromEntries(sessions.map((session, i) =>
  [session.sessionId, { lastOpenedAt: session.createdAt, ...(i === 3 ? {} : { title: titles[i] }) }]))));
put("workspaces", JSON.stringify(empty ? [] : projects));
put("last-cwd", empty ? "" : projects[0]!);
put("default-project-mode", empty ? "none" : "project");
put("model-choice-taken", "1");
put("app-theme", theme === "glass" ? "dark" : theme);
put("theme-glass", theme === "glass" ? "1" : "0");

const getState = window.agenc.getState;
Object.assign(window.agenc, {
  getState: async () => {
    const state = await getState();
    const activeTurns = empty ? [] : [1, 2].map(i => ({
      sessionId: "chat-" + i, operationId: "op-" + i, clientMessageId: "message-" + i,
      phase: "streaming", startedAt: new Date().toISOString(), permissionRequestIds: [], elicitationRequestIds: [],
    }));
    return { ...state, sessions, activeTurns, pendingPermissions: empty ? [] : [
      { sessionId: "chat-2", pendingId: "ask", operationId: "op-2", toolName: "Edit", toolUseId: "edit", input: {} },
    ] };
  },
  transcript: async (sessionId: string) => ({
    sessionId, schemaVersion: 2, runId: "fixture", historyEpoch: "one", asOfSequence: 3,
    entries: [
      { id: "question", turnId: "one", sequence: 1, role: "user", text: "Describe this picture.\n\n![attachment](/fixture/shapes.png)" },
      { id: "answer", turnId: "one", sequence: 2, role: "assistant", text: "A red circle on a pale background." },
    ],
    generatedMedia: [{ turnId: "one", origin: "made", paths: ["/fixture/detail.png"] }],
    turnResults: [{ turnId: "one", committedSequence: 3, outcome: "completed", durationMs: 2400 }],
  }),
  composerSkills: async () => [
    ...["review-layout", "check-cart", "check-prices", "review-tests", "test-checkout", "review-docs", "format-receipts", "review-changes"].map(name =>
      ({ name, description: "Review changes in the current project", origin: "project" })),
    { name: "solana-market", description: "Explore the marketplace", origin: "built-in" },
  ],
  pickFile: async () => "/fixture/shapes.png",
});

if (query.has("slowEffort")) {
  put("last-provider", "deepseek");
  put("default-model", "deepseek-flash");
  const { configGet, createSession } = window.agenc;
  const sent: PromptRequest[] = [];
  let release!: (value: string) => void;
  const effort = new Promise<string>(resolve => { release = resolve; });
  const probe = { created: false, sent, release: () => release("low") };
  Object.assign(window, { effortProbe: probe });
  Object.assign(window.agenc, {
    configGet: (key: string) => key === "reasoning_effort" ? effort : configGet(key),
    createSession: async (...args: Parameters<typeof createSession>) => {
      const session = await createSession(...args);
      probe.created = true;
      return session;
    },
    prompt: async (request: PromptRequest) => {
      sent.push(request);
      return { accepted: true, operationId: request.operationId };
    },
  });
}
