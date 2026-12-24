import { readFileSync } from "node:fs";
import { act, createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { TodoCard, latestTodos, type Todo } from "../src/renderer/src/components/TodoCard.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.unstubAllGlobals();
});

const mixed: Todo[] = [
  { content: "Read the files", status: "completed" },
  { content: "Write the parser", status: "in_progress", activeForm: "Writing the parser" },
  { content: "Run the tests", status: "pending" },
];

function Pane({ todos, working }: { todos: readonly Todo[]; working: boolean }) {
  const [open, setOpen] = useState(true);
  return createElement(TodoCard, { todos, working, open, onToggle: () => setOpen(value => !value) });
}

async function mount(todos: readonly Todo[], working = true) {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop.push(() => root.unmount());
  const show = (next: readonly Todo[], running = true) =>
    act(async () => root.render(createElement(Pane, { todos: next, working: running })));
  await show(todos, working);
  return { dom, show };
}

type Dom = Awaited<ReturnType<typeof mount>>["dom"];
const rows = (dom: Dom) => dom.document.querySelectorAll("li.todo-row");
/** What a screen reader gets for each row, in list order. */
const spoken = (dom: Dom) => rows(dom).map(row => row.textContent);
const count = (dom: Dom) => dom.document.querySelector(".todo-card-title")!.textContent;
const mark = (row: MiniElement) => row.querySelector(".todo-mark")!;
const shapes = (row: MiniElement) =>
  mark(row).querySelectorAll("circle, path").map(node =>
    `${node.localName} ${node.getAttribute("r") ?? node.getAttribute("d")} ${node.getAttribute("fill")}`);
const liveRegions = (dom: Dom) =>
  dom.document.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"]');

it("says pending, running and completed with the task text in a mixed list, in order", async () => {
  const { dom } = await mount(mixed);
  expect(spoken(dom)).toEqual(["Completed: Read the files", "Running: Write the parser", "Pending: Run the tests"]);
  expect(count(dom)).toBe("1 out of 3 tasks completed");
});

it("hides the status words visually and leaves them readable inside the task text", async () => {
  const { dom } = await mount(mixed);
  for (const row of rows(dom)) {
    const label = row.querySelector(".todo-text")!.querySelector(".visually-hidden")!;
    expect(label.textContent).toMatch(/^(Completed|Running|Pending): $/u);
    expect(label.getAttribute("aria-hidden")).toBeNull();
  }
  // The hidden word is positioned against its own row, so it scrolls and clips with it.
  const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
  expect(/\n\.todo-row \{[^}]*position: relative;/u.test(css)).toBe(true);
});

it("says paused, not running, for an in-progress item whose work stopped", async () => {
  const { dom } = await mount(mixed, false);
  expect(spoken(dom)).toEqual(["Completed: Read the files", "Paused: Write the parser", "Pending: Run the tests"]);
  expect(rows(dom)[1]!.getAttribute("class")).toBe("todo-row in_progress paused");
  expect(count(dom)).toBe("1 out of 3 tasks completed");
});

it("keeps each status icon and labels every row only once", async () => {
  const { dom, show } = await mount(mixed);
  expect(rows(dom).map(shapes)).toEqual([
    ["circle 5.4 currentColor"],
    ["circle 5.4 none", "circle 2.4 currentColor"],
    ["circle 5.4 none"],
  ]);
  await show(mixed, false);
  expect(shapes(rows(dom)[1]!)).toEqual(["circle 5.4 none", "path M4.8 7h4.4 none"]);
  for (const row of rows(dom)) {
    expect(row.textContent.match(/Completed:|Running:|Paused:|Pending:/gu)).toHaveLength(1);
    expect(mark(row).textContent).toBe("");
    expect(mark(row).querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    for (const node of [row, mark(row), mark(row).querySelector("svg")!]) {
      expect(node.getAttribute("aria-label")).toBeNull();
      expect(node.getAttribute("title")).toBeNull();
    }
  }
});

it("follows progress updates in the same rows without announcing the list", async () => {
  const { dom, show } = await mount(mixed);
  const before = rows(dom);
  const step = async (todos: readonly Todo[], working: boolean, expected: string[], header: string) => {
    await show(todos, working);
    expect(spoken(dom)).toEqual(expected);
    expect(count(dom)).toBe(header);
    rows(dom).forEach((row, index) => expect(row).toBe(before[index]));
    expect(liveRegions(dom)).toHaveLength(0);
  };
  await step(mixed, false,
    ["Completed: Read the files", "Paused: Write the parser", "Pending: Run the tests"], "1 out of 3 tasks completed");
  await step(mixed, true,
    ["Completed: Read the files", "Running: Write the parser", "Pending: Run the tests"], "1 out of 3 tasks completed");
  await step([mixed[0]!, { ...mixed[1]!, status: "completed" }, { ...mixed[2]!, status: "in_progress" }], true,
    ["Completed: Read the files", "Completed: Write the parser", "Running: Run the tests"], "2 out of 3 tasks completed");
});

it("keeps collapsing and reopening, with the statuses still on the rows", async () => {
  const { dom } = await mount(mixed);
  const head = () => dom.document.querySelector("button.todo-card-head")!;
  const card = () => dom.document.querySelector(".todo-card")!;
  const toggle = () => act(async () => { head().dispatchEvent(new MiniEvent("click")); });
  const expected = ["Completed: Read the files", "Running: Write the parser", "Pending: Run the tests"];
  expect(head().getAttribute("aria-expanded")).toBe("true");
  await toggle();
  expect(head().getAttribute("aria-expanded")).toBe("false");
  expect(card().getAttribute("class")).toContain("collapsed");
  expect(spoken(dom)).toEqual(expected);
  expect(head().textContent).toBe("1 out of 3 tasks completed");
  await toggle();
  expect(head().getAttribute("aria-expanded")).toBe("true");
  expect(card().getAttribute("class")).not.toContain("collapsed");
  expect(spoken(dom)).toEqual(expected);
});

it("still removes a finished list, leaving no status behind", async () => {
  const { dom, show } = await mount(mixed);
  expect(spoken(dom)[1]).toBe("Running: Write the parser");
  const finished = mixed.map(todo => ({ ...todo, status: "completed" as const }));
  await show(finished, false);
  expect(dom.document.body.textContent).toBe("");
  await show(finished, true);
  expect(dom.document.body.textContent).toBe("");
});

it("labels the list the existing event parsing produces, without changing it", () => {
  const call = (toolName: string, input: unknown, extra: object = {}) =>
    ({ kind: "tool", toolName, input, acceptedAnswer: true, ...extra });
  const todos = latestTodos([
    call("TodoWrite", { todos: [{ content: "Plan", status: "completed" }, { content: "Build", status: "unknown" }] }),
    call("TaskCreate", { subject: "Verify" }, { output: "Created task #7" }),
    call("TaskUpdate", { taskId: 7, status: "in_progress" }),
    call("TaskUpdate", { subject: "Build", status: "paused" }),
    call("TodoWrite", { todos: [] }, { acceptedAnswer: false }),
  ]);
  expect(todos).toEqual([
    { content: "Plan", status: "completed" },
    { content: "Build", status: "pending" },
    { content: "Verify", status: "in_progress" },
  ]);
  const markup = renderToStaticMarkup(createElement(TodoCard, { todos, open: true, working: false, onToggle: () => {} }));
  const texts = [...markup.matchAll(/<span class="todo-text"><span class="visually-hidden">(.*?)<\/span>(.*?)<\/span>/gu)]
    .map(([, label, content]) => `${label!.replace(/<!-- -->/gu, "")}${content}`);
  expect(texts).toEqual(["Completed: Plan", "Pending: Build", "Paused: Verify"]);
});
