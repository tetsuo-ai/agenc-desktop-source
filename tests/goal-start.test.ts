import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { GoalRunRequest } from "../src/shared/types.js";
import { goalStartErrorNotice, goalStartModel, sendGoalStart, type GoalModelSource } from "../src/renderer/src/goalStart.js";
import { withDefaultSessionModel } from "../src/renderer/src/defaultSessionModel.js";
import { LOST, NO_AUTOMATION } from "../src/shared/chatRefusals.js";

const snapshot = {
  defaultProvider: "deepseek",
  defaultModel: "deepseek-flash",
  providers: [
    { name: "deepseek", defaultModel: "deepseek-flash" },
    { name: "openai", defaultModel: "gpt-5.6-sol" },
  ],
};
const request: GoalRunRequest = {
  goal: "Fix the failing test",
  cwd: "/work/project",
  verification: [{ label: "npm test", script: "npm test" }],
};
const openai = { provider: "openai", model: "gpt-5.6-sol" };

describe("Goal start model selection", () => {
  it("sends the new provider and model on the first start, before Core's defaults catch up", async () => {
    let settings = { defaultProvider: "deepseek", defaultModel: "deepseek-flash" };
    const readSource = vi.fn(() => ({ settings, snapshot }));
    const goalStart = vi.fn(async (_request: GoalRunRequest) => ({ runId: "run-test" }));
    // Repository setup or project trust is still pending when the pick changes.
    let finishSetup!: () => void;
    const setup = new Promise<void>(resolve => { finishSetup = resolve; });
    const pending = setup.then(() => sendGoalStart(goalStart, request, readSource));
    settings = withDefaultSessionModel(settings, { provider: "openai", model: "gpt-5.5" });
    settings = withDefaultSessionModel(settings, openai);
    expect(goalStartModel(readSource())).toEqual(openai); // narration chat uses the same pair
    readSource.mockClear();
    finishSetup();
    await expect(pending).resolves.toEqual({ runId: "run-test" });
    expect(readSource).toHaveBeenCalledTimes(1);
    // Ask for every tool is Core's default, left unset by the Goal composer.
    expect(goalStart).toHaveBeenCalledExactlyOnceWith({ ...request, ...openai });
    expect(snapshot.defaultProvider).toBe("deepseek");
  });

  it.each([true, false])("sends the Light setting as it stands at dispatch, here %s", async (defaultLightMode) => {
    let settings = { defaultProvider: "openai", defaultModel: "gpt-5.6-sol", defaultLightMode: !defaultLightMode };
    const goalStart = vi.fn(async (_request: GoalRunRequest) => ({ runId: "run-test" }));
    // Repository setup is still pending when the person flips the switch.
    const pending = Promise.resolve().then(() => sendGoalStart(goalStart, request, () => ({ settings, snapshot })));
    settings = { ...settings, defaultLightMode };
    await pending;
    expect(goalStart).toHaveBeenCalledExactlyOnceWith({ ...request, ...openai, lightMode: defaultLightMode });
  });

  it("keeps session creation's default update paired when a later model was picked during setup", () => {
    const settings = { defaultProvider: "openai", defaultModel: "gpt-5.6-sol" };
    const next = withDefaultSessionModel(settings, { provider: "deepseek", model: "deepseek-flash" });
    expect(goalStartModel({ settings: next, snapshot })).toEqual({ provider: "deepseek", model: "deepseek-flash" });
  });

  it("uses a confirmed session switch even before rendered metadata catches up", async () => {
    const source: GoalModelSource = {
      settings: { defaultProvider: "deepseek", defaultModel: "deepseek-flash" },
      snapshot,
      session: { provider: "deepseek", model: "deepseek-flash" },
      stored: { provider: "deepseek", model: "deepseek-flash" },
      confirmed: openai,
    };
    const goalStart = vi.fn(async (_request: GoalRunRequest) => ({ runId: "run-test" }));
    await sendGoalStart(goalStart, request, () => source);
    expect(goalStart).toHaveBeenCalledExactlyOnceWith({ ...request, ...openai });
  });

  it("does not borrow Core's old model for a newly selected provider without a default", async () => {
    const goalStart = vi.fn(async (_request: GoalRunRequest) => ({ runId: "run-test" }));
    await sendGoalStart(goalStart, request, () => ({
      settings: { defaultProvider: "agenc", defaultModel: "" }, snapshot,
    }));
    expect(goalStart).toHaveBeenCalledExactlyOnceWith({ ...request, provider: "agenc" });
  });

  it("wires the home pick and both Goal requests to complete identities", () => {
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    const start = app.slice(app.indexOf("const startGoalRun = ("), app.indexOf("const cancelGoalRun = ("));
    expect(start).toContain("settings: inSession === undefined ? draftSettingsRef.current : settingsRef.current");
    expect(start).toContain("snapshot: stateRef.current.snapshot");
    expect(start).toContain("...goalStartModel(readModelSource())");
    expect(start).toMatch(/sendGoalStart\([\s\S]*?readModelSource,/);
    expect(start).not.toMatch(/activeModelName|activeProviderName/);
    expect(start).toContain("setSessionNotice(goalStartErrorNotice(error, dispatchedProvider ?? goalStartModel(readModelSource()).provider))");
    expect(app).toContain("pickDraftModel({ provider: effectiveProvider, model: value })");
    expect(app).toContain("timelineEnabled() ? current : withDefaultSessionModel(current, request)");
  });
});

describe("Goal start refusal notices", () => {
  const wrapped = (message: string) => new Error(`Error invoking remote method 'agenc:goalStart': AgencRpcError: ${message}`);

  it.each([NO_AUTOMATION, LOST])("gives the chat's own reason, never another model: %s", text => {
    expect(goalStartErrorNotice(new Error(`Error invoking remote method 'agenc:goalStart': Error: ${text}`), "deepseek"))
      .toEqual({ tone: "error", text });
  });

  it.each([
    "AgenC daemon connection closed",
    new Error("AgenC daemon connection closed"),
    wrapped("AgenC daemon connection closed"),
  ])("recommends reconnecting to AgenC for daemon disconnection: %s", error => {
    expect(goalStartErrorNotice(error)).toEqual({
      tone: "error",
      text: "The Goal could not connect to AgenC. Reconnect in Settings, then try again.",
    });
  });

  it.each([
    "connect ECONNREFUSED /private/internal/daemon.sock",
    "read ECONNRESET",
    "write EPIPE",
    "AgenC daemon connection is closed",
    "connection closed",
  ])("preserves daemon transport origin through IPC: %s", message => {
    for (const error of [message, new Error(message),
      new Error(`Error invoking remote method 'agenc:goalStart': Error: ${message}`)]) {
      expect(goalStartErrorNotice(error)).toEqual({
        tone: "error",
        text: "The Goal could not connect to AgenC. Reconnect in Settings, then try again.",
      });
    }
  });

  it.each(["connect ECONNREFUSED", "read ECONNRESET", "connection closed"])(
    "keeps RPC provider connection failures separate from daemon transport errors: %s", message => {
      const rpcError = Object.assign(new Error(message), { name: "AgencRpcError" });
      for (const error of [rpcError, wrapped(message)]) {
        expect(goalStartErrorNotice(error).text).toBe(
          "The Goal could not connect to the selected provider. Check your connection and try again.",
        );
      }
    },
  );

  it("explains the live provider mismatch without exposing identifiers", () => {
    expect(goalStartErrorNotice(wrapped("model 'gpt-5.6-sol' belongs to provider 'openai', not explicitly selected provider 'deepseek'"))).toEqual({
      tone: "error",
      text: "The selected model and provider do not match. Choose the model again, then start the Goal.",
    });
  });

  it.each([
    ["unknown model 'private-model-id'", "The selected model is not available."],
    ["provider 'private-provider-id' not configured", "The selected model is not available."],
    ["No API key for private-provider-id", "Check its sign-in or API key in Settings"],
    ["Bypass permissions mode requires project trust", "Check the project's trust and permission settings"],
    ["not a git repository: /private/internal", "The Goal needs a Git repository."],
    ["INTERNAL_CODE wf-private-id: /private/internal", "The Goal could not start. Try again."],
  ])("words the refusal %s", (message, expected) => {
    const notice = goalStartErrorNotice(wrapped(message));
    expect(notice.tone).toBe("error");
    expect(notice.text).toContain(expected);
    expect(notice.text).not.toMatch(/Error invoking remote method|AgencRpcError|agenc:goalStart|private|INTERNAL_CODE|ECONNREFUSED|—/);
  });

  it.each([undefined, null, {}, "unexpected_internal_code"])("uses safe fallback text for %j", error => {
    expect(goalStartErrorNotice(error).text).toBe("The Goal could not start. Try again. If it still fails, choose another model.");
  });
});


describe("Goal stop evidence precedes credential hints", () => {
  it.each([
    ["unpriced_provider_response provider meta model muse-spark-1.3 API key", "Core could not price"],
    ["execution admission deny: unpriced_model_under_hard_cap", "Core could not price"],
    ["budget_exhausted", "spending limit"],
    ["budget_exceeded", "budget limit"],
    ["token limit", "token limit"],
    ["verification_failed", "check did not pass"],
    ["execution admission deny: context_window_exceeded", "could not admit"],
    ["provider error HTTP 429 check API key", "limiting requests"],
    ["provider error HTTP 402 invalid API key", "no credits left"],
    ["insufficient_credits API key", "no credits left"],
    ["provider rejected HTTP 403 policy", "provider rejected"],
  ])("explains %s without claiming connection failure", (message, expected) => {
    const text = goalStartErrorNotice(new Error(message)).text;
    expect(text).toContain(expected);
    expect(text).not.toMatch(/could not connect|—/);
  });
  it.each(["invalid API key", "authentication failed HTTP 401"])("recognizes %s", message => {
    expect(goalStartErrorNotice(new Error(message)).text).toContain("rejected authentication");
  });
});
