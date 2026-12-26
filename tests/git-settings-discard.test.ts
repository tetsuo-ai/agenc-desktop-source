import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

// Settings > Git: "Discard edits" for the global identity draft.

interface Identity { readonly name: string; readonly email: string }

let dom: MiniDom;
let actual: Identity;
let gitConfig: ReturnType<typeof vi.fn<() => Promise<Identity>>>;
let gitConfigSet: ReturnType<typeof vi.fn<(name: string, email: string) => Promise<void>>>;
let projectWrite: ReturnType<typeof vi.fn<() => Promise<never>>>;
let leave: () => Promise<void>;

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
  actual = { name: "Fixture", email: "fixture@example.test" };
  gitConfig = vi.fn(async () => ({ ...actual }));
  gitConfigSet = vi.fn(async (name: string, email: string) => { actual = { name, email }; });
  projectWrite = vi.fn(async () => { throw new Error("unexpected project write"); });
  dom.window.agenc = { platform: "browser", githubStatus: async () => ({ installed: true }), gitConfig, gitConfigSet };
});
afterEach(async () => {
  await leave();
  vi.unstubAllGlobals();
});

async function visit(projectCwd?: string): Promise<void> {
  const { createRoot } = await import("react-dom/client");
  const { GitSettings } = await import("../src/renderer/src/components/GitSettings.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(GitSettings, { onSignIn: () => {}, ...(projectCwd ? { projectCwd } : {}) })); });
  leave = async () => { await act(async () => { root.unmount(); }); container.remove(); };
}

type Input = MiniElement & { value: string };
const input = (label: string): Input => dom.document.querySelector(`input[aria-label="${label}"]`) as Input;
const values = (): string[] => [input("Git name").value, input("Git email").value];
const type = (label: string, value: string) => act(async () => {
  input(label).value = value;
  input(label).dispatchEvent(new MiniEvent("input"));
});
const button = (label: string): MiniElement | undefined => buttonNamed(dom, label);
const enabled = (label: string): boolean => button(label) !== undefined && !button(label)!.hasAttribute("disabled");
const click = (label: string) => act(async () => { button(label)!.dispatchEvent(new MiniEvent("click")); });
const submit = () => act(async () => { dom.document.querySelector("form")!.dispatchEvent(new MiniEvent("submit")); });
const text = (): string => dom.document.querySelector(".git-identity-card")!.textContent;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

describe("Settings > Git: discard identity edits", () => {
  it("restores both fields without writing, and works again on a later edit", async () => {
    await visit();
    expect(button("Discard edits")).toBeUndefined();
    await type("Git name", "Draft name");
    await type("Git email", "draft@example.test");
    expect(button("Discard edits")!.getAttribute("type")).toBe("button");
    expect(enabled("Discard edits")).toBe(true);

    await click("Discard edits");
    expect(values()).toEqual(["Fixture", "fixture@example.test"]);
    expect(button("Discard edits")).toBeUndefined();
    expect(enabled("Save")).toBe(false);
    expect(dom.document.activeElement).toBe(input("Git name"));

    await type("Git email", "again@example.test");
    expect(values()).toEqual(["Fixture", "again@example.test"]);
    await click("Discard edits");
    expect(values()).toEqual(["Fixture", "fixture@example.test"]);
    expect(gitConfigSet).not.toHaveBeenCalled();
    expect(gitConfig).toHaveBeenCalledTimes(1);
  });

  it("is absent once typing returns to the loaded values", async () => {
    await visit();
    await type("Git name", "Other");
    await type("Git name", "Fixture");
    expect(button("Discard edits")).toBeUndefined();
  });

  it("is absent while the first load runs and when it fails", async () => {
    const read = deferred<Identity>();
    gitConfig.mockImplementationOnce(() => read.promise);
    await visit();
    expect(input("Git name").getAttribute("placeholder")).toBe("Loading…");
    expect(button("Discard edits")).toBeUndefined();
    await act(async () => { read.reject(new Error("git is missing")); });
    expect(text()).toContain("git is missing");
    expect(input("Git name").hasAttribute("disabled")).toBe(true);
    expect(button("Discard edits")).toBeUndefined();
  });

  it("restores the shown identity during a background read, which then updates both fields", async () => {
    const data = await import("../src/renderer/src/settingsData.js");
    await data.refreshGitHubData();
    await data.refreshGitIdentityData();
    // Old enough for the visit to read again without a busy state.
    data.settingsCache.gitReadAt = 0;
    const read = deferred<Identity>();
    gitConfig.mockImplementationOnce(() => read.promise);
    await visit();
    expect(gitConfig).toHaveBeenCalledTimes(2);
    await type("Git name", "Draft name");
    await type("Git email", "draft@example.test");
    await click("Discard edits");
    expect(values()).toEqual(["Fixture", "fixture@example.test"]);
    await act(async () => { read.resolve({ name: "Outside", email: "outside@example.test" }); });
    expect(values()).toEqual(["Outside", "outside@example.test"]);
    expect(button("Discard edits")).toBeUndefined();
    expect(gitConfigSet).not.toHaveBeenCalled();
  });

  it("is disabled while Refresh loads, then restores what Refresh read", async () => {
    await visit();
    await type("Git name", "Draft name");
    const read = deferred<Identity>();
    gitConfig.mockImplementationOnce(() => read.promise);
    await click("Refresh");
    expect(enabled("Discard edits")).toBe(false);
    await act(async () => { read.resolve({ name: "Outside", email: "outside@example.test" }); });
    expect(values()).toEqual(["Draft name", "outside@example.test"]);
    await click("Discard edits");
    expect(values()).toEqual(["Outside", "outside@example.test"]);
    expect(gitConfigSet).not.toHaveBeenCalled();
  });

  it("is disabled while saving, and later restores the saved values", async () => {
    await visit();
    await type("Git name", "Saved name");
    const write = deferred<void>();
    gitConfigSet.mockImplementationOnce(async (name, email) => { await write.promise; actual = { name, email }; });
    await submit();
    expect(enabled("Discard edits")).toBe(false);
    await act(async () => { write.resolve(); });
    expect(button("Discard edits")).toBeUndefined();

    await type("Git name", "Later draft");
    await click("Discard edits");
    expect(values()).toEqual(["Saved name", "fixture@example.test"]);
    expect(gitConfigSet).toHaveBeenCalledTimes(1);
  });

  it("still discards after a failed save, and keeps the warning about the write", async () => {
    await visit();
    await type("Git name", "Draft name");
    gitConfigSet.mockRejectedValueOnce(new Error("config is locked"));
    await submit();
    expect(enabled("Discard edits")).toBe(true);
    await click("Discard edits");
    expect(values()).toEqual(["Fixture", "fixture@example.test"]);
    expect(text()).toContain("Save could not be confirmed.");
    expect(gitConfigSet).toHaveBeenCalledTimes(1);
  });

  it("clears the message about an empty draft along with the draft", async () => {
    await visit();
    await type("Git name", "");
    await submit();
    expect(text()).toContain("Enter both a name and an email.");
    await click("Discard edits");
    expect(text()).not.toContain("Enter both a name and an email.");
    expect(gitConfigSet).not.toHaveBeenCalled();
  });

  it("leaves a project override draft alone", async () => {
    const identity = { name: "Project", email: "project@example.test" };
    Object.assign(dom.window.agenc as object, {
      platform: "darwin",
      gitWorkflowGet: async () => ({
        root: "/fixture/project", branch: "main", dirtyFiles: 0, remotes: [], branches: [], configured: true, revision: "r1",
        identity, localIdentity: identity,
        preferences: { workspaceMode: "current", baseRef: "", branchPrefix: "agenc/", commitStyle: "repository", verificationCommands: [], prMode: "draft", mergeMethod: "squash" },
      }),
      gitProjectIdentitySave: projectWrite,
      gitWorkflowSave: projectWrite,
      gitPanelStatus: async () => ({ setup: null }),
      gitPanelSetSetup: projectWrite,
    });
    await visit("/fixture/project");
    await type("Project Git name", "Project draft");
    await type("Git name", "Draft name");
    await click("Discard edits");
    expect(values()).toEqual(["Fixture", "fixture@example.test"]);
    expect(input("Project Git name").value).toBe("Project draft");
    expect(projectWrite).not.toHaveBeenCalled();
    expect(gitConfigSet).not.toHaveBeenCalled();
  });
});
