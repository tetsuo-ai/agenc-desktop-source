import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { CommandOutput, COMMAND_OUTPUT_CAP, type CommandOutputProps } from "../src/renderer/src/components/timeline/CommandOutput.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.unstubAllGlobals();
});

type Part = CommandOutputProps["part"];
const command = (id: string, extra: Partial<Part> = {}): Part =>
  ({ id, kind: "command", tool: "Shell", title: `Ran ${id}`, state: "done", output: `${id}\n`, ...extra }) as Part;

async function mount(...parts: Part[]) {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop.push(() => root.unmount());
  const render = (...next: Part[]) => act(async () => root.render(createElement("div", null,
    ...next.map(part => createElement(CommandOutput, { key: part.id, part })))));
  await render(...parts);
  return { render, sections: () => dom.document.querySelectorAll("section") };
}

const toggle = (section: MiniElement) => section.querySelectorAll("button").find(button => button.textContent === "Wrap lines")!;
const terminal = (section: MiniElement) => section.querySelector("pre")!;
const state = (section: MiniElement) => [toggle(section).getAttribute("aria-pressed"), terminal(section).getAttribute("data-wrap")];
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const wrapped = ["true", "true"];
const unwrapped = ["false", "false"];

it("offers a native, keyboard reachable Wrap lines toggle that starts wrapped and says so", async () => {
  const view = await mount(command("one"));
  const [section] = view.sections();
  const button = toggle(section!);
  expect(button.localName).toBe("button");
  expect(button.getAttribute("type")).toBe("button");
  expect(button.getAttribute("tabindex")).toBeNull();
  expect(button.getAttribute("disabled")).toBeNull();
  expect(state(section!)).toEqual(wrapped);
});

it("offers the toggle only once there is printable output to wrap", async () => {
  const view = await mount(command("one", { state: "running", output: undefined }));
  expect(view.sections()[0]!.querySelectorAll("button")).toHaveLength(0);
  await view.render(command("one", { output: "first\n" }));
  expect(state(view.sections()[0]!)).toEqual(wrapped);
});

it("does not let a mouse press on the toggle clear a selection in the output", async () => {
  const view = await mount(command("one"));
  const press = new MiniEvent("mousedown");
  await act(async () => { toggle(view.sections()[0]!).dispatchEvent(press); });
  expect(press.defaultPrevented).toBe(true);
});

it("toggles both ways and keeps two outputs independent", async () => {
  const view = await mount(command("one"), command("two"));
  const [one, two] = view.sections();
  await click(toggle(one!));
  expect([state(one!), state(two!)]).toEqual([unwrapped, wrapped]);
  await click(toggle(two!));
  await click(toggle(one!));
  expect([state(one!), state(two!)]).toEqual([wrapped, unwrapped]);
  await click(toggle(two!));
  expect([state(one!), state(two!)]).toEqual([wrapped, wrapped]);
});

it("keeps the choice while output streams in, is capped and finishes", async () => {
  const running = command("one", { state: "running", output: "start\n" });
  const view = await mount(running, command("two"));
  await click(toggle(view.sections()[0]!));
  for (const part of [
    command("one", { state: "running", output: "first\n" }),
    command("one", { state: "running", output: "first\n  second\n" }),
    command("one", { state: "running", output: "x".repeat(COMMAND_OUTPUT_CAP) + "tail", outputDropped: true }),
    command("one", { state: "failed", output: "done\n", exitCode: 2 }),
  ]) {
    await view.render(part, command("two"));
    const [one, two] = view.sections();
    expect([state(one!), state(two!)]).toEqual([unwrapped, wrapped]);
    expect(terminal(one!).textContent).toBe(part.output!.slice(-COMMAND_OUTPUT_CAP));
  }
  expect(view.sections()[0]!.textContent).toContain("Exit code 2");
});

it("leaves indentation, ANSI styling, selected nodes, the cap, the warning, long tokens and exit status alone", async () => {
  const token = "t".repeat(4000);
  const output = "DROPPED" + "y".repeat(COMMAND_OUTPUT_CAP) + `\n    indented\tcell\n\x1b[1;32mPASS\x1b[0m ${token}\n`;
  const view = await mount(command("one", { output, exitCode: 1 }));
  const [section] = view.sections();
  const spans = () => terminal(section!).querySelectorAll("span");
  const snapshot = () => ({ text: section!.textContent, styles: spans().map(span => ({ ...span.style })) });
  const before = snapshot();
  const nodes = spans();
  expect(before.text).toContain("Earlier output was dropped.");
  expect(before.text).not.toContain("DROPPED");
  expect(before.text).toContain("    indented\tcell\n");
  expect(before.text).toContain(token);
  expect(before.text).toContain("Exit code 1");
  expect(before.styles.some(style => String(style.fontWeight) === "700" && String(style.color).includes("#7ee787"))).toBe(true);
  for (const expected of [unwrapped, wrapped]) {
    await click(toggle(section!));
    expect(state(section!)).toEqual(expected);
    expect(snapshot()).toEqual(before);
    // The same text nodes stay mounted, and the press below keeps the browser from dropping the selection.
    spans().forEach((span, i) => expect(span).toBe(nodes[i]));
  }
});

it("wraps long tokens by default and scrolls aligned lines sideways when unwrapped", () => {
  const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.tl-command \.tl-terminal \{\s*white-space: pre-wrap;\s*overflow-wrap: anywhere;\s*\}/);
  expect(css).toMatch(/\.tl-terminal \{[^}]*overflow: auto;/);
  expect(css).toMatch(/\.tl-command \.tl-terminal\[data-wrap="false"\] \{\s*white-space: pre;\s*overflow-wrap: normal;\s*\}/);
  // The pressed fill needs to outrank the shared `.tl-part button:hover` background.
  expect(css).toMatch(/\.tl-command \.tl-command-bar button\[aria-pressed="true"\] \{\s*background: var\(--ui-accent-soft\);\s*\}/);
  expect(renderToStaticMarkup(createElement(CommandOutput, { part: command("one") }))).toContain('data-wrap="true"');
});
