/**
 * The live count of local check commands beside the project workflow textarea.
 * The preload bridge is mocked, so nothing is executed or stored.
 */

import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_GIT_WORKFLOW } from "../src/shared/gitWorkflow.js";
import { buttonNamed, installMiniDom, MiniElement, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
const save = vi.fn();

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  save.mockReset();
});

async function open(timeline: boolean, stored: string[] = []): Promise<void> {
  dom = installMiniDom();
  const project = {
    root: "/example/repo", branch: "main", dirtyFiles: 0, branches: ["main"], remotes: [],
    identity: { name: "Example", email: "example@example.invalid" }, localIdentity: { name: null, email: null },
    preferences: { ...DEFAULT_GIT_WORKFLOW, verificationCommands: stored }, configured: true, revision: "r1",
  };
  save.mockImplementation(async ({ preferences }) => ({ ...project, preferences, revision: "r2" }));
  dom.window.agenc = {
    timeline, platform: "darwin",
    gitWorkflowGet: async () => project,
    gitWorkflowSave: save,
    gitPanelStatus: async () => ({ setup: { script: null } }),
  };
  const { createRoot } = await import("react-dom/client");
  const { GitProjectSettings } = await import("../src/renderer/src/components/GitProjectSettings.js");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(host as unknown as Element);
  await act(async () => root.render(createElement(GitProjectSettings, { projectCwd: "/example/repo" })));
}

const field = (): MiniElement => dom.document.querySelector("textarea")!;
const count = (): string | undefined => dom.document.querySelector('[id="git-local-checks-count"]')?.textContent;
const alert = (): string | undefined => dom.document.querySelector('[role="alert"]')?.textContent;
const saveButton = (): MiniElement => buttonNamed(dom, "Save workflow")!;
const lines = (total: number): string[] => Array.from({ length: total }, (_, index) => `check-${index + 1}`);

async function type(value: string): Promise<void> {
  const input = field();
  input.value = value;
  const props = Object.entries(input).find(([name]) => name.startsWith("__reactProps"))![1] as {
    onChange(event: { target: { value: string } }): void;
  };
  await act(async () => props.onChange({ target: { value } }));
}

const clickSave = () => act(async () => { saveButton().dispatchEvent(new MiniEvent("click")); });

describe.each([["chat look", true], ["classic look", false]])("local check count in the %s", (_look, timeline) => {
  it("shows the stored commands and is linked to the field without announcing each key", async () => {
    await open(timeline, ["npm run typecheck", "npm test"]);
    expect(count()).toBe("2 of 8 commands");
    expect(field().getAttribute("aria-describedby")).toBe("git-local-checks-count");
    const shown = dom.document.querySelector('[id="git-local-checks-count"]')!;
    expect(shown.getAttribute("role")).toBeNull();
    expect(shown.getAttribute("aria-live")).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it("counts only nonblank lines", async () => {
    await open(timeline);
    expect(count()).toBe("0 of 8 commands");
    await type("  \n\t\n\n   ");
    expect(count()).toBe("0 of 8 commands");
    await type("\r\n  npm run typecheck  \r\n\r\n \t \r\nnpm test\r\n\n");
    expect(count()).toBe("2 of 8 commands");
    await clickSave();
    expect(save.mock.calls[0]![0].preferences.verificationCommands).toEqual(["npm run typecheck", "npm test"]);
  });

  it("allows eight, shows nine without truncating, and recovers when one is removed", async () => {
    await open(timeline);
    await type(lines(8).join("\n"));
    expect(count()).toBe("8 of 8 commands");
    expect(alert()).toBeUndefined();
    expect(saveButton().hasAttribute("disabled")).toBe(false);

    const nine = lines(9).join("\n");
    await type(nine);
    expect(count()).toBe("9 of 8 commands");
    expect(field().value).toBe(nine);
    expect(alert()).toBe("Use up to 8 commands, at most 500 characters each.");
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    await clickSave();
    expect(save).not.toHaveBeenCalled();

    await type(lines(9).slice(1).join("\n"));
    expect(count()).toBe("8 of 8 commands");
    expect(alert()).toBeUndefined();
    await clickSave();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].preferences.verificationCommands).toEqual(lines(9).slice(1));
  });

  it("still rejects a command over 500 characters", async () => {
    await open(timeline);
    await type("x".repeat(501));
    expect(count()).toBe("1 of 8 commands");
    expect(alert()).toBe("Use up to 8 commands, at most 500 characters each.");
    expect(saveButton().hasAttribute("disabled")).toBe(true);
  });
});
