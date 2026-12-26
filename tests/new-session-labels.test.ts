import { act, createElement, Fragment } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buttonNamed, installMiniDom, MiniElement, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
const created = vi.fn();
const cancelled = vi.fn();
const restart = vi.fn(async () => {});
const pick = vi.fn(async (): Promise<string | null> => "/synthetic/picked");

const providers = [{ name: "alpha", defaultModel: "alpha-large" }, { name: "beta", defaultModel: null }];

async function render(timeline: boolean, dialogs = 1): Promise<void> {
  dom = installMiniDom();
  dom.window.agenc = { timeline, pickDirectory: pick, restartDaemon: restart };
  // The open Select menu reads its stylesheet size; there is no layout here.
  vi.stubGlobal("getComputedStyle", () => ({ width: "0px", height: "0px" }));
  const { createRoot } = await import("react-dom/client");
  const { NewSessionDialog } = await import("../src/renderer/src/components/NewSessionDialog.js");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(host as unknown as Element);
  const props = {
    busy: false, error: null, defaultCwd: "/synthetic/project", homeDir: "/synthetic/home",
    providers: providers as never, defaultProvider: "alpha", defaultModel: "alpha-large", initialProvider: "",
    onCancel: cancelled, onCreate: created,
  };
  await act(async () => root.render(createElement(Fragment, null,
    ...Array.from({ length: dialogs }, (_, index) => createElement(NewSessionDialog, { ...props, key: index })))));
}

beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const all = (selector: string) => dom.document.querySelectorAll(selector);
const labelled = (text: string) => all("label").filter(node => node.textContent === text);
/** The text input that the visible label points at through `for`. */
function inputFor(label: MiniElement): MiniElement {
  const id = label.getAttribute("for");
  expect(id).toBeTruthy();
  const matches = all(`[id="${id}"]`);
  expect(matches).toHaveLength(1);
  expect(matches[0]!.localName).toBe("input");
  return matches[0]!;
}
const combobox = (name: string) => all(`[role="combobox"][aria-label="${name}"]`);
const choose = async (name: string, option: string, dialog = 0): Promise<void> => {
  await click(combobox(name)[dialog]!);
  await click(all(`[role="option"][aria-label="${option}"]`)[0]!);
};
const type = (node: MiniElement, value: string) => act(async () => {
  node.value = value;
  node.dispatchEvent(new MiniEvent("input"));
});
const described = (node: MiniElement) => all(`[id="${node.getAttribute("aria-describedby")}"]`)[0]!.textContent;
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });

describe.each([["classic", false], ["timeline", true]] as const)("new session dialog control names (%s)", (_look, timeline) => {
  it("points the text labels at their inputs", async () => {
    await render(timeline);
    expect(inputFor(labelled("Working directory")[0]!).value).toBe("/synthetic/project");
    const model = inputFor(labelled("Model")[0]!);
    expect(model.getAttribute("placeholder")).toBe("alpha-large");
    expect(model.value).toBe("");
  });

  it("names both selects after their visible labels and keeps the value as description", async () => {
    await render(timeline);
    for (const [name, value] of [["Provider", "daemon default (alpha · alpha-large)"], ["Permission mode", "Ask for every tool"]] as const) {
      expect(labelled(name)).toHaveLength(1);
      expect(combobox(name)).toHaveLength(1);
      const trigger = combobox(name)[0]!;
      expect(described(trigger)).toBe(value);
      await click(trigger);
      expect(all(`[role="listbox"][aria-label="${name}"]`)).toHaveLength(1);
      await click(trigger);
    }
  });

  it("keeps ids independent across two mounted dialogs", async () => {
    await render(timeline, 2);
    for (const name of ["Working directory", "Model"]) {
      const [first, second] = labelled(name);
      expect(inputFor(first!)).not.toBe(inputFor(second!));
    }
    const ids = all("[id]").map(node => node.getAttribute("id"));
    expect(new Set(ids).size).toBe(ids.length);
    expect(combobox("Provider")).toHaveLength(2);
    expect(combobox("Permission mode")).toHaveLength(2);

    await type(inputFor(labelled("Working directory")[1]!), "/synthetic/second");
    await choose("Provider", "beta", 1);
    expect(labelled("Working directory").map(label => inputFor(label).value)).toEqual(["/synthetic/project", "/synthetic/second"]);
    expect(combobox("Provider").map(described)).toEqual(["daemon default (alpha · alpha-large)", "beta"]);
  });

  it("keeps Browse, selection, defaults and submission as before", async () => {
    await render(timeline);
    await click(buttonNamed(dom, "Create session")!);
    expect(created).toHaveBeenLastCalledWith({ cwd: "/synthetic/project", model: "", provider: "", permissionMode: "default" });
    await click(buttonNamed(dom, "Browse…")!);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(inputFor(labelled("Working directory")[0]!).value).toBe("/synthetic/picked");
    await choose("Provider", "alpha · alpha-large");
    expect(inputFor(labelled("Model")[0]!).value).toBe("alpha-large");
    await click(buttonNamed(dom, "Create session")!);
    expect(created).toHaveBeenLastCalledWith({ cwd: "/synthetic/picked", model: "alpha-large", provider: "alpha", permissionMode: "default" });
    await type(inputFor(labelled("Model")[0]!), " custom-model ");
    await choose("Permission mode", "Plan without changes");
    await click(buttonNamed(dom, "Create session")!);
    expect(created).toHaveBeenLastCalledWith({ cwd: "/synthetic/picked", model: "custom-model", provider: "alpha", permissionMode: "plan" });
    await choose("Provider", "beta");
    expect(inputFor(labelled("Model")[0]!).value).toBe("");
    expect(created).toHaveBeenCalledTimes(3);
    expect(cancelled).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
  });
});
