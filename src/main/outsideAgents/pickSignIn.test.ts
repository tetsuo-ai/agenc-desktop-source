/**
 * Sign in from the Agent list: only for an agent its own check marked, the
 * CLI's own login in one terminal tab, Back to chat ends it, and its end makes
 * the list check again. The IPC answers only the main window, and nothing with
 * the timeline switch off.
 */
import { describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) } }));
import { OUTSIDE_AGENT_SIGN_IN_BACK_CHANNEL, OUTSIDE_AGENT_SIGN_IN_CHANNEL, OUTSIDE_AGENTS_SIGN_IN_CHANNEL, registerOutsideAgentsIpc } from "./outsideAgentsIpc.js";
import { PickSignIn } from "./pickSignIn.js";
import { SignInStates, type CheckedAgent, type SignInState } from "./signInState.js";
import type { TerminalLogin } from "./signIn.js";
import type { OutsideAgentLauncher } from "./launcher.js";

interface Opened { readonly harness: CheckedAgent; readonly windowId: number; readonly cwd: string; readonly login: TerminalLogin; readonly onEnd: () => void }

function setup(answers: Partial<Record<CheckedAgent, SignInState>>, options: { failOpen?: boolean; failClose?: boolean } = {}) {
  const asked: CheckedAgent[] = [];
  const states = new SignInStates({ read: async harness => { asked.push(harness); return answers[harness] ?? "unknown"; } });
  const opened: Opened[] = [];
  const changes: Array<{ signedOut: readonly string[]; signingIn: readonly string[] }> = [];
  const ended: string[] = [];
  const signIn = new PickSignIn({
    states,
    open: async request => {
      if (options.failOpen) throw new Error("Install bubblewrap to use your own agents with Market.");
      opened.push(request);
      return { close: () => { if (options.failClose) throw new Error("This tab cannot be closed from here."); request.onEnd(); } };
    },
    changed: state => changes.push({ signedOut: [...state.signedOut], signingIn: [...state.signingIn] }),
    ended: harness => ended.push(harness),
  });
  return { signIn, states, asked, opened, changes, ended };
}

describe("Sign in from the Agent list", () => {
  it("opens the agent's own login once, for an agent its check marked, and Back to chat ends it", async () => {
    const { signIn, asked, opened, changes, ended } = setup({ "claude-code": "signed-out", codex: "signed-in" });
    expect(await signIn.state()).toEqual({ signedOut: ["claude-code"], signingIn: [] });
    expect(await signIn.open("claude-code", 7, "/work/project")).toEqual({ ok: true });
    expect(await signIn.open("claude-code", 7, "/work/project")).toEqual({ ok: true });
    expect(opened).toEqual([expect.objectContaining({ harness: "claude-code", windowId: 7, cwd: "/work/project", login: { args: ["auth", "login"] } })]);
    // Each change carries what is kept: nothing is checked for it.
    expect(changes).toEqual([{ signedOut: ["claude-code"], signingIn: ["claude-code"] }]);
    expect(await signIn.state()).toEqual({ signedOut: ["claude-code"], signingIn: ["claude-code"] });
    expect(signIn.back("claude-code")).toEqual({ ok: true });
    expect(changes).toEqual([{ signedOut: ["claude-code"], signingIn: ["claude-code"] }, { signedOut: [], signingIn: [] }]);
    expect(ended).toEqual(["claude-code"]);
    // The login may have worked: the next ask checks Claude Code again, and Codex's answer is still kept.
    asked.length = 0;
    await signIn.state();
    expect(asked).toEqual(["claude-code"]);
    expect(signIn.back("claude-code")).toEqual({ ok: true });
    expect(changes).toHaveLength(2);
  });

  it("opens nothing for an agent its check did not mark, or one with no check", async () => {
    const { signIn, opened } = setup({ "claude-code": "signed-in", codex: "unknown" });
    expect(await signIn.open("codex", 1, "/work")).toMatchObject({ ok: false });
    await signIn.state();
    for (const harness of ["claude-code", "codex", "grok", "gemini", "acp:Peer", "cursor", 42]) {
      expect(await signIn.open(harness, 1, "/work")).toEqual({ ok: false, message: "Sign-in unavailable." });
    }
    expect(signIn.back("grok")).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
  });

  it("opens Codex's own login, and ends the login's place when its tab cannot be opened or closed", async () => {
    const failing = setup({ codex: "signed-out" }, { failOpen: true });
    await failing.signIn.state();
    expect(await failing.signIn.open("codex", 1, "/work")).toEqual({ ok: false, message: "Install bubblewrap to use your own agents with Market." });
    expect(failing.signIn.signingIn).toEqual([]);
    const stuck = setup({ codex: "signed-out" }, { failClose: true });
    await stuck.signIn.state();
    expect(await stuck.signIn.open("codex", 1, "/work")).toEqual({ ok: true });
    expect(stuck.opened[0]!.login).toEqual({ args: ["login"] });
    expect(stuck.signIn.back("codex")).toEqual({ ok: true });
    expect(stuck.signIn.signingIn).toEqual([]);
    expect(stuck.ended).toEqual(["codex"]);
    // The tab's own end after that changes nothing more.
    stuck.opened[0]!.onEnd();
    expect(stuck.ended).toEqual(["codex"]);
  });

  it("checks again when the agent's login may have changed elsewhere", async () => {
    const { signIn, asked, changes } = setup({ codex: "signed-out" });
    await signIn.state();
    signIn.forget("codex");
    signIn.forget("grok");
    expect(changes).toEqual([{ signedOut: [], signingIn: [] }]);
    await signIn.state();
    expect(asked).toEqual(["claude-code", "codex", "codex"]);
  });
});

describe("its IPC", () => {
  const cwd = process.cwd();

  it("answers nothing and opens nothing with the switch off or for another window", async () => {
    handlers.clear();
    const detect = vi.fn();
    registerOutsideAgentsIpc({ launcher: {} as OutsideAgentLauncher, detect, trustedWindow: () => 1 });
    expect(await handlers.get(OUTSIDE_AGENTS_SIGN_IN_CHANNEL)!({})).toEqual({ signedOut: [], signingIn: [] });
    expect(await handlers.get(OUTSIDE_AGENT_SIGN_IN_CHANNEL)!({}, { harness: "claude-code", cwd })).toMatchObject({ ok: false });
    expect(await handlers.get(OUTSIDE_AGENT_SIGN_IN_BACK_CHANNEL)!({}, "claude-code")).toMatchObject({ ok: false });
    const { signIn, asked, opened } = setup({ "claude-code": "signed-out" });
    registerOutsideAgentsIpc({ launcher: {} as OutsideAgentLauncher, signIn, detect, trustedWindow: () => null });
    expect(await handlers.get(OUTSIDE_AGENTS_SIGN_IN_CHANNEL)!({})).toEqual({ signedOut: [], signingIn: [] });
    expect(await handlers.get(OUTSIDE_AGENT_SIGN_IN_CHANNEL)!({}, { harness: "claude-code", cwd })).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
    expect(opened).toEqual([]);
    expect(detect).not.toHaveBeenCalled();
  });

  it("checks the folder and hands the login the trusted window", async () => {
    handlers.clear();
    const { signIn, opened } = setup({ "claude-code": "signed-out" });
    registerOutsideAgentsIpc({ launcher: {} as OutsideAgentLauncher, signIn, detect: vi.fn(), trustedWindow: () => 4 });
    expect(await handlers.get(OUTSIDE_AGENTS_SIGN_IN_CHANNEL)!({})).toEqual({ signedOut: ["claude-code"], signingIn: [] });
    for (const folder of [undefined, "", "relative/path", `${cwd}/no-such-folder`, "x".repeat(5000)]) {
      expect(await handlers.get(OUTSIDE_AGENT_SIGN_IN_CHANNEL)!({}, { harness: "claude-code", cwd: folder }))
        .toEqual({ ok: false, message: "Pick a project folder first." });
    }
    expect(await handlers.get(OUTSIDE_AGENT_SIGN_IN_CHANNEL)!({}, { harness: "claude-code", cwd, windowId: 99 })).toEqual({ ok: true });
    expect(opened).toEqual([expect.objectContaining({ harness: "claude-code", windowId: 4, cwd })]);
    expect(await handlers.get(OUTSIDE_AGENT_SIGN_IN_BACK_CHANNEL)!({}, "claude-code")).toEqual({ ok: true });
    expect(signIn.signingIn).toEqual([]);
  });
});
