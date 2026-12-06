/**
 * The lineage tree of a chat (pw-lineage DESIGN.md section 2): its root
 * chat, the chats forked from it or moved to another agent, every agent's
 * own sub-agents (live and past) and, through `registerLineageJobs`, the
 * Market jobs a chat or a child hired (pw-delegate).
 *
 * Pure: built from what the renderer already holds (the session list, the
 * session meta's lineage edges, the chats' turns). It never asks the daemon.
 */

import type { TurnUsage, WireChildPart, WirePart } from "../../shared/chatTurn.js";
import type { ChatTurn, ChildPart } from "./turnModel.js";

export type LineageKind = "chat" | "fork" | "transfer" | "child" | "job";
export type LineageState = "running" | "waiting" | "done" | "failed" | "stopped" | "idle";

export interface LineageUsage {
  readonly input?: number;
  readonly output?: number;
  /** A total the source gave without the split. */
  readonly total?: number;
  readonly costUsd?: number;
  readonly mark: "reported" | "estimated" | "missing";
  readonly costMark?: "reported" | "estimated";
}

export type LineageOpen =
  | { readonly kind: "chat"; readonly sessionId: string }
  | { readonly kind: "child"; readonly sessionId: string; readonly childId: string }
  | { readonly kind: "job"; readonly jobId: string };

export interface LineageNode {
  readonly id: string;
  readonly kind: LineageKind;
  readonly parentId: string | null;
  readonly rootId: string;
  readonly title: string;
  readonly agent: { readonly kind: string; readonly model?: string };
  readonly state: LineageState;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly usage: LineageUsage;
  readonly open: LineageOpen;
}

/** A node in drawing order, with its depth under the root. */
export interface LineageRow {
  readonly node: LineageNode;
  readonly depth: number;
}

/** The edge a fork or a transfer leaves in the new chat's session meta. */
export interface LineageEdge {
  readonly parent: string;
  readonly relation: "fork" | "transfer";
}

export interface LineageChat {
  readonly sessionId: string;
  readonly title: string;
  readonly agentKind: string;
  readonly model?: string;
  readonly running: boolean;
  readonly startedAt?: number;
}

export interface LineageInput {
  /** The chat on screen. */
  readonly focus: string;
  readonly chats: readonly LineageChat[];
  /** Session id to the edge its meta keeps. */
  readonly edges: Readonly<Record<string, LineageEdge | undefined>>;
  /** The turns of the chats the renderer holds (the one on screen at least). */
  readonly turns: Readonly<Record<string, readonly ChatTurn[] | undefined>>;
  /** Job nodes (pw-delegate); each names the chat or child node that hired it. */
  readonly jobs?: readonly LineageNode[];
}

export const chatNodeId = (sessionId: string): string => `chat:${sessionId}`;

/** A chat's usage over the turns the renderer holds: reported only when every counted turn was. */
export function chatUsage(turns: readonly ChatTurn[] | undefined): LineageUsage {
  if (turns === undefined) return { mark: "missing" };
  let input = 0;
  let output = 0;
  let cost = 0;
  let counted = 0;
  let costed = 0;
  let estimated = false;
  let costEstimated = false;
  for (const turn of turns) {
    if (turn.end === undefined || turn.usage.mark === "missing") continue;
    counted += 1;
    input += turn.usage.input ?? 0;
    output += turn.usage.output ?? 0;
    if (turn.usage.mark === "estimated") estimated = true;
    if (turn.usage.costUsd !== undefined) {
      costed += 1;
      cost += turn.usage.costUsd;
      if (turn.usage.costMark !== "reported") costEstimated = true;
    }
  }
  if (counted === 0) return { mark: "missing" };
  return {
    input, output, mark: estimated ? "estimated" : "reported",
    ...(costed === counted ? { costUsd: cost, costMark: costEstimated ? "estimated" as const : "reported" as const } : {}),
  };
}

function usageOf(usage: TurnUsage): LineageUsage {
  return {
    ...(usage.input !== undefined ? { input: usage.input } : {}),
    ...(usage.output !== undefined ? { output: usage.output } : {}),
    ...(usage.total !== undefined ? { total: usage.total } : {}),
    ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
    ...(usage.costMark !== undefined ? { costMark: usage.costMark } : {}),
    mark: usage.mark,
  };
}

function childNodes(part: WireChildPart & { stale?: boolean }, parentId: string, rootId: string, sessionId: string, out: LineageNode[]): void {
  out.push({
    id: part.id, kind: "child", parentId, rootId, title: part.task,
    agent: { kind: part.agent.kind, ...(part.agent.model !== undefined ? { model: part.agent.model } : {}) },
    state: part.stale === true ? "stopped" : part.state,
    ...(part.startedAt !== undefined ? { startedAt: part.startedAt } : {}),
    ...(part.endedAt !== undefined ? { endedAt: part.endedAt } : {}),
    usage: usageOf(part.usage),
    open: { kind: "child", sessionId, childId: part.id },
  });
  for (const nested of part.turn?.parts ?? []) {
    if (nested.type === "child") childNodes(nested, part.id, rootId, sessionId, out);
  }
}

/** The tree around `focus`, in drawing order. */
export function buildLineage(input: LineageInput): readonly LineageRow[] {
  const byId = new Map(input.chats.map((chat) => [chat.sessionId, chat]));
  if (!byId.has(input.focus)) return [];
  // Up to the root, through edges whose parent the person still has.
  let root = input.focus;
  const seen = new Set<string>([root]);
  for (;;) {
    const parent = input.edges[root]?.parent;
    if (parent === undefined || !byId.has(parent) || seen.has(parent)) break;
    seen.add(parent);
    root = parent;
  }
  const rootId = chatNodeId(root);
  // Down: every chat whose edge points into the tree.
  const kids = new Map<string, string[]>();
  for (const chat of input.chats) {
    const edge = input.edges[chat.sessionId];
    if (edge === undefined || !byId.has(edge.parent) || chat.sessionId === root) continue;
    kids.set(edge.parent, [...(kids.get(edge.parent) ?? []), chat.sessionId]);
  }
  const nodes: LineageNode[] = [];
  const inTree = new Set<string>();
  const walk = (sessionId: string, parentId: string | null): void => {
    if (inTree.has(sessionId)) return;
    inTree.add(sessionId);
    const chat = byId.get(sessionId)!;
    const id = chatNodeId(sessionId);
    const turns = input.turns[sessionId];
    nodes.push({
      id, kind: parentId === null ? "chat" : input.edges[sessionId]!.relation, parentId, rootId, title: chat.title,
      agent: { kind: chat.agentKind, ...(chat.model !== undefined ? { model: chat.model } : {}) },
      state: chat.running ? "running" : "idle",
      ...(chat.startedAt !== undefined ? { startedAt: chat.startedAt } : {}),
      usage: chatUsage(turns),
      open: { kind: "chat", sessionId },
    });
    for (const turn of turns ?? []) {
      for (const part of turn.parts) if (part.type === "child") childNodes(part as ChildPart, id, rootId, sessionId, nodes);
    }
    const later = (kids.get(sessionId) ?? []).sort((a, b) => (byId.get(a)!.startedAt ?? 0) - (byId.get(b)!.startedAt ?? 0));
    for (const next of later) walk(next, id);
  };
  walk(root, null);
  // Jobs hang under the node that hired them, or the root when that node is not in this tree.
  const ids = new Set(nodes.map((node) => node.id));
  for (const job of input.jobs ?? []) {
    if (ids.has(job.id)) continue;
    nodes.push({ ...job, kind: "job", parentId: job.parentId !== null && ids.has(job.parentId) ? job.parentId : rootId, rootId });
    ids.add(job.id);
  }
  return order(nodes, rootId);
}

/** Depth-first from the root, children in the order they were added. */
function order(nodes: readonly LineageNode[], rootId: string): LineageRow[] {
  const children = new Map<string, LineageNode[]>();
  for (const node of nodes) {
    if (node.parentId === null) continue;
    children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
  }
  const rows: LineageRow[] = [];
  const visit = (node: LineageNode, depth: number): void => {
    rows.push({ node, depth });
    for (const child of children.get(node.id) ?? []) visit(child, depth + 1);
  };
  const root = nodes.find((node) => node.id === rootId);
  if (root !== undefined) visit(root, 0);
  return rows;
}

/** The chats that belong in a tree with this one: worth showing the panel's button only then. */
export function hasLineage(rows: readonly LineageRow[]): boolean {
  return rows.length > 1;
}

// ---------------------------------------------------------------------------
// Market jobs (pw-delegate): one provider, asked for the sessions in a tree.

type JobsProvider = (sessionIds: readonly string[]) => readonly LineageNode[];
let jobsProvider: JobsProvider | null = null;

/** pw-delegate calls this once with a function that lists the jobs the given chats hired. */
export function registerLineageJobs(provider: JobsProvider | null): void {
  jobsProvider = provider;
}

type JobOpener = (jobId: string) => void;
let jobOpener: JobOpener | null = null;

/** pw-delegate calls this once with what opens a job (its job room or job view). */
export function registerLineageJobOpener(opener: JobOpener | null): void {
  jobOpener = opener;
}

/** Opens a job node; false when nothing can open it here. */
export function openLineageJob(jobId: string): boolean {
  if (jobOpener === null) return false;
  jobOpener(jobId);
  return true;
}

export function lineageJobs(sessionIds: readonly string[]): readonly LineageNode[] {
  if (jobsProvider === null) return [];
  try { return jobsProvider(sessionIds); } catch { return []; }
}

/** Children of wire parts (an outside chat's kept turns), for tests and callers without ChatTurns. */
export function wireChildren(parts: readonly WirePart[]): readonly WireChildPart[] {
  return parts.filter((part): part is WireChildPart => part.type === "child");
}
