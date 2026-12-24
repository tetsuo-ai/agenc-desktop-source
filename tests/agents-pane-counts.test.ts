import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tiny deterministic hook driver: the pane's hooks keep their slots between
 * renders, so state (the open drill-in) survives a props update the way it does
 * in the real app. No DOM and no extra dependencies needed.
 */
const driver = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useState<S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void] {
      const index = driver.cursor++;
      if (!(index in driver.slots)) {
        driver.slots[index] = typeof initial === "function" ? (initial as () => S)() : initial;
      }
      const set = (next: S | ((prev: S) => S)): void => {
        const prev = driver.slots[index] as S;
        driver.slots[index] = typeof next === "function" ? (next as (prev: S) => S)(prev) : next;
      };
      return [driver.slots[index] as S, set];
    },
    // The elapsed-time clock is irrelevant to counts; skip real timers.
    useEffect: () => {},
  };
});

import type { ToolItem } from "../src/renderer/src/sessionProjection.js";
import type { PendingPermission } from "../src/shared/types.js";
import { AgentsPane } from "../src/renderer/src/components/AgentsPane.js";

type PaneProps = Parameters<typeof AgentsPane>[0];

function spawn(id: string, taskName: string, status: "running" | "completed", threadId?: string): ToolItem {
  return {
    kind: "tool",
    id,
    requestId: id,
    toolName: "spawn_agent",
    input: { message: `Do ${taskName}`, task_name: taskName },
    state: "done",
    agent: { status, ...(threadId !== undefined ? { threadId } : {}) },
  } as ToolItem;
}

function props(items: readonly ToolItem[], extra: Partial<PaneProps> = {}): PaneProps {
  return {
    items: items as PaneProps["items"],
    turnActive: true,
    wide: false,
    onToggleWide: () => {},
    onClose: () => {},
    ...extra,
  };
}

function render(items: readonly ToolItem[], extra: Partial<PaneProps> = {}): string {
  return renderToStaticMarkup(createElement(AgentsPane, props(items, extra)));
}

function labels(markup: string): string[] {
  return [...markup.matchAll(/<div class="agents-group-label">([^<]*)<\/div>/g)].map((m) => m[1]!);
}

function cardTitles(markup: string): string[] {
  return [...markup.matchAll(/<div class="agents-card-title">([^<]*)<\/div>/g)].map((m) => m[1]!);
}

const childA = "11111111-1111-4111-8111-111111111111";
const approval: PendingPermission = {
  pendingId: "pending-a", sessionId: "conv-parent", requestId: "child-approval:ns:event:1",
  toolName: "exec_command", permissions: ["tool.use"], input: { cmd: "echo SYNTH" },
  reason: "Permission required to use exec_command",
  subAgent: { sessionId: childA, nickname: "Alpha", agentPath: "/root/alpha" },
};
const nestedApproval: PendingPermission = {
  ...approval, pendingId: "pending-nested", requestId: "child-approval:nested:event:2",
  subAgent: { sessionId: "22222222-grandchild", nickname: "Ghost", agentPath: "/root/alpha/inner" },
};

describe("agents pane group counts", () => {
  it("running only: counts the running cards and hides the empty Finished group", () => {
    const markup = render([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "running")]);
    expect(labels(markup)).toEqual(["Running (2)"]);
    expect(markup).not.toContain("Finished");
    expect(cardTitles(markup)).toEqual(["alpha", "bravo"]);
  });

  it("mixed list: counts each group from its own cards and keeps row order", () => {
    const markup = render([
      spawn("s1", "alpha", "completed"),
      spawn("s2", "bravo", "running"),
      spawn("s3", "charlie", "completed"),
      spawn("s4", "delta", "running"),
      spawn("s5", "echo", "running"),
    ]);
    expect(labels(markup)).toEqual(["Running (3)", "Finished (2)"]);
    expect(cardTitles(markup)).toEqual(["bravo", "delta", "echo", "alpha", "charlie"]);
  });

  it("a completion: the counts move with the agent that finished", () => {
    const before = render([
      spawn("s1", "alpha", "running"),
      spawn("s2", "bravo", "running"),
      spawn("s3", "charlie", "running"),
    ]);
    expect(labels(before)).toEqual(["Running (3)"]);
    const after = render([
      spawn("s1", "alpha", "running"),
      spawn("s2", "bravo", "completed"),
      spawn("s3", "charlie", "running"),
    ]);
    expect(labels(after)).toEqual(["Running (2)", "Finished (1)"]);
    expect(cardTitles(after)).toEqual(["alpha", "charlie", "bravo"]);

    const allDone = render([
      spawn("s1", "alpha", "completed"),
      spawn("s2", "bravo", "completed"),
      spawn("s3", "charlie", "completed"),
    ]);
    expect(labels(allDone)).toEqual(["Finished (3)"]);
    expect(allDone).not.toContain("Running (");
  });

  it("an empty turn: no group headings, just the empty state", () => {
    const markup = render([]);
    expect(labels(markup)).toEqual([]);
    expect(markup).toContain("No agents in this turn yet");
  });

  it("excludes permission requests from the Running and Finished counts", () => {
    const items = [
      spawn("s1", "alpha", "running", childA),
      spawn("s2", "bravo", "running"),
      spawn("s3", "charlie", "completed"),
    ];
    const without = render(items);
    const withRequests = render(items, { permissions: [approval, nestedApproval] });
    expect(labels(without)).toEqual(["Running (2)", "Finished (1)"]);
    expect(labels(withRequests)).toEqual(["Waiting for your approval", "Running (2)", "Finished (1)"]);
    expect(withRequests.match(/data-agents-approval=/g)?.length).toBe(2);
    expect(cardTitles(withRequests)).toEqual(cardTitles(without));
  });

  it("keeps a lane waiting on approval counted as a running card", () => {
    const markup = render([spawn("s1", "alpha", "running", childA)], { permissions: [approval] });
    expect(markup).toContain("needs approval");
    expect(labels(markup)).toEqual(["Waiting for your approval", "Running (1)"]);
  });
});

// ---- Stateful driver: selection across a completion update ----

interface Node { readonly type: unknown; readonly props: Record<string, unknown> }

function walk(node: ReactNode, out: Node[] = []): Node[] {
  if (Array.isArray(node)) {
    for (const child of node) walk(child as ReactNode, out);
  } else if (isValidElement(node)) {
    const element = node as ReactElement<Record<string, unknown>>;
    if (typeof element.type === "function") {
      walk((element.type as (p: unknown) => ReactNode)(element.props), out);
    } else {
      out.push({ type: element.type, props: element.props });
      walk(element.props.children as ReactNode, out);
    }
  }
  return out;
}

function textOf(value: unknown): string {
  if (value === null || value === undefined || typeof value === "boolean") return "";
  if (Array.isArray(value)) return value.map(textOf).join("");
  if (isValidElement(value)) return textOf((value as ReactElement<{ children?: unknown }>).props.children);
  return String(value);
}

class Pane {
  private tree: ReactNode = null;
  mount(p: PaneProps): void {
    driver.slots = [];
    this.update(p);
  }
  update(p: PaneProps): void {
    driver.cursor = 0;
    this.tree = AgentsPane(p);
  }
  nodes(): Node[] { return walk(this.tree); }
  labels(): string[] {
    return this.nodes().filter((n) => n.props.className === "agents-group-label").map((n) => textOf(n.props.children));
  }
  titles(): string[] {
    return this.nodes().filter((n) => n.props.className === "agents-card-title").map((n) => textOf(n.props.children));
  }
  headerTitle(): string {
    const title = this.nodes().find((n) => n.props.className === "agents-pane-title");
    return title === undefined ? "" : textOf(title.props.children);
  }
  inDetail(): boolean {
    return this.nodes().some((n) => n.props.className === "agents-detail");
  }
  openCard(title: string): void {
    const card = this.nodes().find((n) =>
      n.props.className === "agents-card" &&
      walk(n.props.children as ReactNode).some((c) => c.props.className === "agents-card-title" && textOf(c.props.children) === title));
    expect(card, `card ${title}`).toBeDefined();
    const button = walk(card!.props.children as ReactNode).find((n) => n.props.className === "agents-card-link");
    (button!.props.onClick as () => void)();
  }
  back(): void {
    const button = this.nodes().find((n) => n.props.className === "agents-back");
    (button!.props.onClick as () => void)();
  }
}

describe("agents pane selection across updates", () => {
  beforeEach(() => { driver.slots = []; driver.cursor = 0; });

  it("keeps the open drill-in selected when another agent finishes", () => {
    const pane = new Pane();
    pane.mount(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "running"), spawn("s3", "charlie", "running")]));
    expect(pane.labels()).toEqual(["Running (3)"]);
    pane.openCard("alpha");
    pane.update(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "running"), spawn("s3", "charlie", "running")]));
    expect(pane.inDetail()).toBe(true);
    expect(pane.headerTitle()).toBe("alpha");

    // bravo finishes while alpha's drill-in is open: the selection stays.
    pane.update(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "completed"), spawn("s3", "charlie", "running")]));
    expect(pane.inDetail()).toBe(true);
    expect(pane.headerTitle()).toBe("alpha");

    pane.back();
    pane.update(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "completed"), spawn("s3", "charlie", "running")]));
    expect(pane.inDetail()).toBe(false);
    expect(pane.labels()).toEqual(["Running (2)", "Finished (1)"]);
    expect(pane.titles()).toEqual(["alpha", "charlie", "bravo"]);
  });

  it("keeps the selected agent open when that same agent finishes", () => {
    const pane = new Pane();
    pane.mount(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "running")]));
    pane.openCard("bravo");
    pane.update(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "running")]));
    expect(pane.headerTitle()).toBe("bravo");

    pane.update(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "completed")]));
    expect(pane.inDetail()).toBe(true);
    expect(pane.headerTitle()).toBe("bravo");

    pane.back();
    pane.update(props([spawn("s1", "alpha", "running"), spawn("s2", "bravo", "completed")]));
    expect(pane.labels()).toEqual(["Running (1)", "Finished (1)"]);
  });
});
