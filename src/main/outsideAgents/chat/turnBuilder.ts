/**
 * One outside agent's turn as the shared turn model (src/shared/chatTurn.ts):
 * the engine's events go in, whole-object snapshots come out.
 *
 * Text deltas are buffered here and sent as a growing Message part at most
 * every `flushMs`, and once more when the message or the turn ends. A part
 * has one id for its whole life and is replaced whole, so whatever mix of
 * deltas and whole messages a CLI sends, a message is never drawn twice:
 *
 * - deltas, then the whole message with the same id: the whole text replaces
 *   what streamed;
 * - a whole message only: one part;
 * - deltas after the whole message: dropped (the message is final);
 * - the whole message under another id than its deltas (a CLI that names
 *   them differently): it takes over the streamed part when that part is the
 *   latest thing in the turn and its text is the start of the whole text.
 *
 * Pure apart from the timer: `now` and the scheduler are injected for tests.
 */

import { resolve } from "node:path";
import {
  CHILD_PROMPT_CAP, CHILD_RESULT_CAP, childTask, lineDiff, mergeToolChange, stepKindOf, unifiedDiffCounts,
  type TurnEnd, type TurnUsage, type WireChangedFile, type WireChatTurn, type WireChildPart, type WirePart, type WireStepPart,
} from "../../../shared/chatTurn.js";
import { isRecord, type OutsideAgentEvent, type OutsideAgentUsage, type OutsideFileChange } from "./engine.js";
import { wallNotice } from "../../../shared/wallNotice.js";

/** What a step keeps of a command's output (the end of it). */
export const STEP_OUTPUT_CAP = 64_000;
const INPUT_FIELD_CAP = 4_000;
/** What a child's own step keeps of its output: its timeline travels inside the parent's turn. */
export const CHILD_STEP_OUTPUT_CAP = 8_000;
/** How many sub-agents one turn keeps, and how many parts each child's timeline. */
const MAX_CHILDREN = 32;
const MAX_CHILD_PARTS = 300;

/** What changed since the last snapshot: the turn's head, its order, and the parts that changed. */
export interface TurnSnapshot {
  readonly turn: WireChatTurn;
  /** Ids of the parts that changed since the last snapshot (all of them on the first and the last). */
  readonly changed: readonly string[];
  readonly final: boolean;
}

export interface TurnBuilderOptions {
  readonly id: string;
  readonly agent: WireChatTurn["agent"];
  /** The person's message; a child's is the prompt its parent gave it; none for a turn the agent started. */
  readonly user?: { readonly id: string; readonly text: string };
  /** The chat's project folder: a changed file inside it is shown by its path there. */
  readonly cwd?: string;
  /** The person's home folder: a changed file elsewhere under it is shown as ~/... */
  readonly home?: string;
  readonly onSnapshot: (snapshot: TurnSnapshot) => void;
  readonly now?: () => number;
  /** How often growing text is sent. */
  readonly flushMs?: number;
  readonly schedule?: (run: () => void, ms: number) => { cancel(): void };
}

interface MessageState { readonly id: string; final: boolean }

function defaultSchedule(run: () => void, ms: number): { cancel(): void } {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return { cancel: () => clearTimeout(timer) };
}

/** A tool input safe to keep and send: long strings cut, depth bounded. */
export function boundedInput(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > INPUT_FIELD_CAP ? `${value.slice(0, INPUT_FIELD_CAP)}…` : value;
  if (value === null || typeof value !== "object") return value;
  if (depth >= 4) return Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) return value.slice(0, 50).map(entry => boundedInput(entry, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value).slice(0, 40)) out[key] = boundedInput(entry, depth + 1);
  return out;
}

function firstString(...values: readonly unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0);
}

function targetOf(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  const paths = Array.isArray(input.paths) ? input.paths.filter((p): p is string => typeof p === "string") : [];
  return firstString(input.cmd, input.command, input.file_path, input.filePath, input.path, input.filename, input.pattern, input.query, input.url,
    paths.length > 0 ? paths.join(", ") : undefined);
}

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
const ATTACHED_PICTURE = /(?:^|[\s("'`])((?:\/|~\/)[^\s"'`()<>]+\.(?:png|jpe?g|gif|webp|bmp|avif))(?=$|[\s)"'`.,;:!?])/gi;

function keepTail(text: string): { text: string; dropped: boolean } {
  return text.length > STEP_OUTPUT_CAP ? { text: text.slice(text.length - STEP_OUTPUT_CAP), dropped: true } : { text, dropped: false };
}

/** One file's change as apply_patch text and its line counts. */
function patchSection(change: OutsideFileChange): { section: string; added: number; removed: number } {
  const header = change.op === "add" ? "Add" : change.op === "delete" ? "Delete" : "Update";
  const head = [`*** ${header} File: ${change.path}`, ...(change.movedTo !== undefined ? [`*** Move to: ${change.movedTo}`] : [])];
  if (change.newText !== undefined) {
    const diff = lineDiff(change.oldText ?? "", change.newText);
    return { section: [...head, ...(header === "Update" ? ["@@"] : []), ...diff.hunk].join("\n"), added: diff.added, removed: diff.removed };
  }
  const diff = change.diff ?? "";
  if (/^@@/m.test(diff) || /^(---|\+\+\+) /m.test(diff)) {
    // A unified diff: its hunks under the file's header, the file headers left out.
    const lines = diff.split(/\r?\n/);
    const start = lines.findIndex(line => line.startsWith("@@"));
    const body = start < 0 ? [] : lines.slice(start).filter(line => /^[ +@-]/.test(line));
    const counts = unifiedDiffCounts(diff);
    return { section: [...head, ...body].join("\n"), added: counts.added, removed: counts.removed };
  }
  // No hunks: an added file's diff is its content; a deleted one's is what it held.
  const lines = diff.length === 0 ? [] : diff.replace(/\n$/, "").split("\n");
  if (change.op === "delete") return { section: [...head, ...lines.map(line => `-${line}`)].join("\n"), added: 0, removed: lines.length };
  return { section: [...head, ...lines.map(line => `+${line}`)].join("\n"), added: lines.length, removed: 0 };
}

export class OutsideTurnBuilder {
  readonly #options: TurnBuilderOptions;
  readonly #parts: WirePart[] = [];
  readonly #index = new Map<string, number>();
  readonly #changed = new Set<string>();
  readonly #messages = new Map<string, MessageState>();
  /** An engine message id taken over by a part of another id. */
  readonly #alias = new Map<string, string>();
  readonly #steps = new Map<string, string>();
  readonly #reasoning = new Map<string, string>();
  readonly #files = new Map<string, WireChangedFile>();
  /** Each file section of the turn's diff, with the file it belongs to and the step that made it. */
  readonly #sections: { readonly path: string; readonly section: string; readonly step: string }[] = [];
  readonly #asks = new Map<string, string>();
  #waitingSince: number | undefined;
  #waitedMs = 0;
  /** The agent's own sub-agents: each one's own builder, and what its stream said of it. */
  readonly #children = new Map<string, { builder: OutsideTurnBuilder; counted?: { totalTokens?: number; toolUses?: number } }>();
  /** Child timelines waiting to be folded into their part at the next flush. */
  readonly #childFlushes = new Set<() => void>();
  #stepCount = 0;
  #usage: OutsideAgentUsage | null = null;
  #end: TurnEnd | undefined;
  #endedAt: number | undefined;
  #model: string | undefined;
  #effort: string | undefined;
  /** The models the stream named for the turn's own messages. */
  readonly #messageModels = new Set<string>();
  #timer: { cancel(): void } | null = null;
  #sentOnce = false;
  readonly #startedAt: number;

  constructor(options: TurnBuilderOptions) {
    this.#options = options;
    this.#startedAt = this.#now();
    this.#model = options.agent.model;
    this.#effort = options.agent.effort;
    if (options.user !== undefined) {
      this.#put({ type: "message", id: options.user.id, role: "user", text: options.user.text, final: true });
      const attached = [...new Set([...options.user.text.matchAll(ATTACHED_PICTURE)].map(match => match[1]!))];
      if (attached.length > 0) this.#put({ type: "media", id: `media-attached-${options.id}`, paths: attached, origin: "attached" });
    }
    this.#flush();
  }

  get ended(): boolean { return this.#end !== undefined; }

  #now(): number { return this.#options.now?.() ?? Date.now(); }

  #put(part: WirePart): void {
    const at = this.#index.get(part.id);
    if (at === undefined) {
      this.#index.set(part.id, this.#parts.length);
      this.#parts.push(part);
    } else {
      this.#parts[at] = part;
    }
    this.#changed.add(part.id);
  }

  #get<T extends WirePart["type"]>(id: string, type: T): Extract<WirePart, { type: T }> | undefined {
    const at = this.#index.get(id);
    const part = at === undefined ? undefined : this.#parts[at];
    return part?.type === type ? (part as Extract<WirePart, { type: T }>) : undefined;
  }

  /** The model the agent reported for this turn. */
  setAgent(model: string | undefined, effort: string | undefined): void {
    if (model !== undefined) this.#model = model;
    if (effort !== undefined) this.#effort = effort;
  }

  /** True when a child of this turn may still report (a background agent). */
  get childrenRunning(): boolean {
    return [...this.#children.keys()].some(id => { const part = this.#get(id, "child"); return part?.state === "running" || part?.state === "waiting"; });
  }

  hasChild(childId: string): boolean { return this.#children.has(childId); }

  childIds(): string[] { return [...this.#children.keys()]; }

  apply(event: OutsideAgentEvent): void {
    // A child reports on its own clock: a background agent goes on after its parent's turn.
    if (event.type === "child") { this.#child(event); this.#schedule(); return; }
    if (event.type === "child_event") { this.#childEvent(event.childId, event.event); return; }
    if (this.#end !== undefined) return;
    switch (event.type) {
      case "text_delta": this.#delta(event.messageId, event.delta); return;
      case "message": this.#whole(event.messageId, event.text); return;
      case "tool_started": this.#toolStarted(event); return;
      case "tool_finished": this.#toolFinished(event); return;
      case "tool_output": this.#toolOutput(event.callId, event.delta); return;
      case "file_changes": this.#fileChanges(event.callId, event.files); break;
      case "reasoning_delta": this.#reasoningText(event.id, event.delta, false, false); return;
      case "reasoning": this.#reasoningText(event.id, event.text, true, event.redacted === true); return;
      case "plan":
        this.#put({ type: "plan", id: `${event.origin}-${this.#options.id}-${event.id}`, origin: event.origin,
          ...(event.title !== undefined ? { title: event.title } : {}), steps: event.steps.map(step => ({ ...step })) });
        break;
      case "media": this.#media(event.paths, event.origin); break;
      case "notice": this.#put({ type: "notice", id: `notice-${this.#options.id}-${this.#parts.length}`, tone: "info", text: event.text }); break;
      case "usage": this.#usage = mergeUsage(this.#usage, event.usage); return;
      case "message_model":
        if (this.#messageModels.has(event.model) || this.#messageModels.size >= 8) return;
        this.#messageModels.add(event.model);
        break;
      default: return;
    }
    this.#schedule();
  }

  #child(event: Extract<OutsideAgentEvent, { type: "child" }>): void {
    let entry = this.#children.get(event.childId);
    const existing = this.#get(event.childId, "child");
    if (entry === undefined) {
      if (this.#children.size >= MAX_CHILDREN) return;
      const prompt = typeof event.prompt === "string" ? event.prompt.slice(0, CHILD_PROMPT_CAP) : undefined;
      const builder = new OutsideTurnBuilder({
        id: event.childId,
        agent: { kind: event.agent?.kind ?? this.#options.agent.kind, ...(event.agent?.model !== undefined ? { model: event.agent.model } : {}),
          ...(event.agent?.effort !== undefined ? { effort: event.agent.effort } : {}) },
        ...(prompt !== undefined ? { user: { id: `${event.childId}:prompt`, text: prompt } } : {}),
        ...(this.#options.cwd !== undefined ? { cwd: this.#options.cwd } : {}),
        ...(this.#options.home !== undefined ? { home: this.#options.home } : {}),
        ...(this.#options.now !== undefined ? { now: this.#options.now } : {}),
        flushMs: 0,
        // The child's snapshots ride the parent's: its part is replaced whole at the parent's next flush.
        schedule: (run) => { this.#childFlushes.add(run); this.#schedule(); return { cancel: () => this.#childFlushes.delete(run) }; },
        onSnapshot: ({ turn }) => this.#putChildTurn(event.childId, turn),
      });
      entry = { builder };
      this.#children.set(event.childId, entry);
    }
    if (event.usage !== undefined) entry.counted = { ...entry.counted, ...event.usage };
    const prompt = typeof event.prompt === "string" ? event.prompt.slice(0, CHILD_PROMPT_CAP) : existing?.prompt;
    const state = event.state ?? existing?.state ?? "running";
    const ended = state !== "running" && state !== "waiting";
    const result = typeof event.result === "string" && event.result.trim().length > 0 ? event.result.trim().slice(0, CHILD_RESULT_CAP) : existing?.result;
    const agent = { ...(existing?.agent ?? { kind: this.#options.agent.kind }), ...(event.agent ?? {}) };
    const part: WireChildPart = {
      type: "child", id: event.childId, callId: existing?.callId ?? event.callId, agent,
      task: event.description !== undefined || existing === undefined ? childTask(event.description, prompt) : existing.task,
      ...(prompt !== undefined ? { prompt } : {}),
      state,
      ...(!ended && (event.step ?? existing?.step) !== undefined ? { step: event.step ?? existing!.step! } : {}),
      ...(result !== undefined ? { result } : {}),
      usage: existing?.usage ?? { mark: "missing" },
      ...(entry.counted?.toolUses !== undefined ? { toolUses: entry.counted.toolUses } : existing?.toolUses !== undefined ? { toolUses: existing.toolUses } : {}),
      startedAt: existing?.startedAt ?? this.#now(),
      ...(ended ? { endedAt: existing?.endedAt ?? this.#now() } : {}),
      ...(event.background === true || existing?.background === true ? { background: true } : {}),
      ...(existing?.turn !== undefined ? { turn: existing.turn } : {}),
    };
    this.#put({ ...part, usage: childUsage(part.turn, entry.counted) });
    if (existing === undefined) this.#putChildTurn(event.childId, entry.builder.snapshot());
    if (ended && !entry.builder.ended) {
      entry.builder.finish(state === "done" ? { state: "done" } : state === "stopped" ? { state: "stopped", by: "user" }
        : { state: "failed", message: "The sub-agent did not finish.", retry: "never", chatUsable: true });
    }
  }

  #childEvent(childId: string, event: OutsideAgentEvent): void {
    const entry = this.#children.get(childId);
    if (entry === undefined || event.type === "child" || event.type === "child_event") return;
    entry.builder.apply(event);
  }

  #putChildTurn(childId: string, turn: WireChatTurn): void {
    const part = this.#get(childId, "child");
    if (part === undefined) return;
    const parts = turn.parts.slice(-MAX_CHILD_PARTS).map((entry): WirePart => entry.type === "step" && entry.output !== undefined && entry.output.length > CHILD_STEP_OUTPUT_CAP
      ? { ...entry, output: entry.output.slice(entry.output.length - CHILD_STEP_OUTPUT_CAP), outputDropped: true } : entry);
    const kept: WireChatTurn = { ...turn, parts };
    this.#put({ ...part, turn: kept, usage: childUsage(kept, this.#children.get(childId)?.counted) });
  }

  /** The agent asks before a step (the card is Desktop's permission sheet). */
  ask(askId: string, tool: string, callId?: string): void {
    if (this.#end !== undefined) return;
    const id = `ask-${askId}`;
    if (this.#get(id, "ask") !== undefined) return;
    this.#waitingSince ??= this.#now();
    this.#asks.set(askId, id);
    this.#put({ type: "ask", id, kind: "permission", state: "pending", tool, ...(callId !== undefined ? { callId } : {}) });
    this.#schedule();
  }

  askClosed(askId: string, answer?: "allow" | "deny"): void {
    const id = this.#asks.get(askId);
    const part = id === undefined ? undefined : this.#get(id, "ask");
    if (part === undefined || part.state !== "pending") return;
    this.#asks.delete(askId);
    if (!this.#asks.size && this.#waitingSince !== undefined) {
      this.#waitedMs += Math.max(0, this.#now() - this.#waitingSince);
      this.#waitingSince = undefined;
    }
    this.#put({ ...part, state: answer === undefined ? "expired" : "answered", ...(answer !== undefined ? { answer } : {}) });
    if (this.#end === undefined) this.#schedule();
  }

  #messagePartId(engineId: string): string {
    return `${this.#options.id}:${this.#alias.get(engineId) ?? engineId}`.slice(0, 220);
  }

  #delta(engineId: string, delta: string): void {
    if (delta.length === 0) return;
    const id = this.#messagePartId(engineId);
    const state = this.#messages.get(id);
    if (state?.final === true) return;
    const part = this.#get(id, "message");
    this.#put({ type: "message", id, role: "agent", text: `${part?.text ?? ""}${delta}`, final: false });
    if (state === undefined) this.#messages.set(id, { id, final: false });
    this.#schedule();
  }

  #whole(engineId: string, text: string): void {
    let id = this.#messagePartId(engineId);
    if (!this.#messages.has(id)) {
      // Another id for text that streamed under one: the latest part, if it is a draft of this text.
      const last = this.#parts.at(-1);
      if (last?.type === "message" && last.role === "agent" && !last.final && text.startsWith(last.text) && last.text.length > 0) {
        const engineOfLast = last.id.slice(this.#options.id.length + 1);
        this.#alias.set(engineId, engineOfLast);
        id = last.id;
      }
    }
    const part = this.#get(id, "message");
    const finalText = text.length > 0 ? text : part?.text ?? "";
    if (finalText.trim().length === 0 && part === undefined) return;
    this.#put({ type: "message", id, role: "agent", text: finalText, final: true });
    this.#messages.set(id, { id, final: true });
    this.#schedule();
  }

  #stepId(callId: string): string {
    return `${this.#options.id}:step:${callId}`.slice(0, 220);
  }

  #toolStarted(event: Extract<OutsideAgentEvent, { type: "tool_started" }>): void {
    const id = this.#stepId(event.callId);
    const existing = this.#get(id, "step");
    const input = event.input !== undefined ? boundedInput(event.input) : existing?.input;
    const target = targetOf(input) ?? existing?.target;
    const kind = event.kind ?? existing?.kind ?? stepKindOf(event.toolName);
    const title = event.title ?? existing?.title;
    const step: WireStepPart = {
      type: "step", id, kind, tool: event.toolName, state: existing?.state ?? "running",
      startedAt: existing?.startedAt ?? this.#now(),
      ...(title !== undefined ? { title } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(input !== undefined ? { input } : {}),
      ...(existing?.output !== undefined ? { output: existing.output } : {}),
    };
    if (existing === undefined) { this.#stepCount += 1; this.#steps.set(event.callId, id); }
    this.#put(step);
    this.#schedule();
  }

  #toolFinished(event: Extract<OutsideAgentEvent, { type: "tool_finished" }>): void {
    const id = this.#stepId(event.callId);
    let step = this.#get(id, "step");
    if (step === undefined) {
      this.#toolStarted({ type: "tool_started", callId: event.callId, toolName: event.toolName ?? "tool",
        ...(event.input !== undefined ? { input: event.input } : {}), ...(event.title !== undefined ? { title: event.title } : {}) });
      step = this.#get(id, "step")!;
    }
    const input = event.input !== undefined ? boundedInput(event.input) : step.input;
    const target = targetOf(input) ?? step.target;
    const output = event.output !== undefined ? keepTail(event.output) : step.output !== undefined ? { text: step.output, dropped: step.outputDropped === true } : undefined;
    const measured = step.startedAt !== undefined ? Math.max(0, this.#now() - step.startedAt) : undefined;
    const durationMs = event.durationMs ?? measured;
    const media = step.kind === "read" && target !== undefined && PICTURE.test(target) && event.isError !== true ? [target] : step.media;
    const { outputDropped: _dropped, ...rest } = step;
    this.#put({
      ...rest,
      state: event.denied === true ? "denied" : event.isError === true ? "failed" : "done",
      ...(event.title !== undefined ? { title: event.title } : {}),
      ...(input !== undefined ? { input } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(output !== undefined ? { output: output.text, ...(output.dropped ? { outputDropped: true } : {}) } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
      ...(media !== undefined ? { media } : {}),
    });
    // Desktop's wall stopped a window or an app the command tried to open: say so in plain words, once a turn.
    const stopped = output !== undefined ? wallNotice(output.text) : null;
    if (stopped !== null) this.#put({ type: "notice", id: `notice-${this.#options.id}-wall-${stopped.kind}`, tone: "error", text: stopped.text });
    this.#schedule();
  }

  #toolOutput(callId: string, delta: string): void {
    const id = this.#stepId(callId);
    const step = this.#get(id, "step");
    if (step === undefined || step.state !== "running") return;
    const next = keepTail(`${step.output ?? ""}${delta}`);
    this.#put({ ...step, output: next.text, ...(next.dropped || step.outputDropped === true ? { outputDropped: true } : {}) });
    this.#schedule();
  }

  #fileChanges(callId: string, files: readonly OutsideFileChange[]): void {
    const stepId = this.#stepId(callId);
    for (const raw of files) {
      if (typeof raw.path !== "string" || raw.path.length === 0) continue;
      const change: OutsideFileChange = { ...raw, path: this.#relative(raw.path),
        ...(raw.movedTo !== undefined ? { movedTo: this.#relative(raw.movedTo) } : {}) };
      const path = change.movedTo ?? change.path;
      const edit = change.op === "write" ? { added: 0, removed: 0, linesUnknown: true as const } : patchSection(change);
      if ("section" in edit) this.#sections.push({ path, section: edit.section, step: stepId });
      this.#files.set(path, mergeToolChange(this.#files.get(path), { path, op: change.op, ...edit }, stepId));
    }
    if (this.#files.size === 0) return;
    // A partial diff would read as the whole file's change.
    const known = this.#sections.filter(entry => this.#files.get(entry.path)?.linesUnknown !== true);
    this.#put({ type: "changes", id: `changes-${this.#options.id}`, files: [...this.#files.values()],
      diff: ["*** Begin Patch", ...known.map(entry => entry.section), "*** End Patch"].join("\n"),
      sectionSteps: known.map(entry => entry.step), from: "tools" });
  }

  #relative(path: string): string {
    const cwd = this.#options.cwd?.replace(/\/+$/, "");
    if (cwd !== undefined && cwd.length > 0 && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1);
    const home = this.#options.home?.replace(/\/+$/, "");
    return home !== undefined && home.length > 1 && path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
  }

  #reasoningText(engineId: string, text: string, whole: boolean, redacted: boolean): void {
    let id = this.#reasoning.get(engineId);
    const existing = id === undefined ? undefined : this.#get(id, "reasoning");
    if (id === undefined) {
      if (!redacted && text.trim().length === 0) return;
      // Hidden thinking right after hidden thinking says nothing new: one row.
      const last = this.#parts.at(-1);
      if (redacted && last?.type === "reasoning" && last.redacted === true) {
        this.#reasoning.set(engineId, last.id);
        return;
      }
      id = `${this.#options.id}:reasoning:${engineId}`.slice(0, 220);
      this.#reasoning.set(engineId, id);
    }
    const full = redacted ? "" : whole ? text : `${existing?.text ?? ""}${text}`;
    const first = full.trim().split("\n").find(line => line.trim().length > 0)?.trim() ?? "";
    this.#put({
      type: "reasoning", id,
      preview: redacted ? "Thinking is hidden by the provider" : first.length > 140 ? `${first.slice(0, 139)}…` : first,
      ...(redacted ? { redacted: true } : { text: full.trim() }),
      afterTools: existing?.afterTools ?? this.#stepCount,
    });
    this.#schedule();
  }

  #media(paths: readonly string[], origin: "made" | "opened"): void {
    const id = `media-${origin}-${this.#options.id}`;
    const existing = this.#get(id, "media");
    const all = [...new Set([...(existing?.paths ?? []), ...paths.filter(path => typeof path === "string" && path.length > 0).map(path => this.#options.cwd ? resolve(this.#options.cwd, path) : path)])];
    if (all.length === 0) return;
    this.#put({ type: "media", id, paths: all, origin });
  }

  /**
   * Every child still said to run is stopped: its agent's process ended, so
   * nothing will report on it again.
   */
  stopChildren(): void {
    let changed = false;
    for (const id of this.#children.keys()) {
      const part = this.#get(id, "child");
      if (part === undefined || (part.state !== "running" && part.state !== "waiting")) continue;
      this.#child({ type: "child", childId: id, callId: part.callId, state: "stopped" });
      changed = true;
    }
    if (changed) this.#schedule();
  }

  /** The turn ended. Every message is final; a step still running ends with it. */
  finish(end: TurnEnd): TurnSnapshot {
    if (this.#end === undefined) {
      // A child in the foreground cannot outlive a turn that was stopped or failed.
      if (end.state !== "done") {
        for (const id of this.#children.keys()) {
          const part = this.#get(id, "child");
          if (part !== undefined && part.background !== true && (part.state === "running" || part.state === "waiting")) {
            this.#child({ type: "child", childId: id, callId: part.callId, state: "stopped" });
          }
        }
      }
      for (const part of [...this.#parts]) {
        if (part.type === "message" && !part.final) this.#put({ ...part, final: true });
        if (part.type === "step" && part.state === "running") this.#put({ ...part, state: end.state === "done" ? "done" : "failed" });
        if (part.type === "ask" && part.state === "pending") this.#put({ ...part, state: "expired" });
      }
      this.#end = end;
      this.#endedAt = this.#now();
    }
    return this.#flush();
  }

  /** The whole turn as it stands. */
  snapshot(): WireChatTurn {
    // Only against a model the agent reported for the turn, by its version: without one there is nothing to differ from.
    const reported = this.#model;
    const ranOn = reported === undefined || !/\d/.test(reported) ? []
      : [...this.#messageModels].filter(model => !sameModel(model, reported));
    return {
      id: this.#options.id,
      source: "outside",
      agent: { kind: this.#options.agent.kind, ...(this.#model !== undefined ? { model: this.#model } : {}),
        ...(this.#effort !== undefined ? { effort: this.#effort } : {}) },
      startedAt: this.#startedAt,
      ...(this.#endedAt !== undefined ? {
        endedAt: this.#endedAt,
        durationMs: Math.max(0, (this.#waitingSince ?? this.#endedAt) - this.#startedAt - this.#waitedMs),
      } : {}),
      ...(this.#end !== undefined ? { end: this.#end } : {}),
      usage: this.#end === undefined ? { mark: "missing" } : turnUsage(this.#usage),
      ...(ranOn.length > 0 ? { ranOn } : {}),
      parts: [...this.#parts],
    };
  }

  #schedule(): void {
    if (this.#timer !== null) return;
    if (this.#end !== undefined && this.#childFlushes.size === 0 && this.#changed.size === 0) return;
    this.#timer = (this.#options.schedule ?? defaultSchedule)(() => { this.#timer = null; this.#flush(); }, this.#options.flushMs ?? 60);
  }

  #flush(): TurnSnapshot {
    this.#timer?.cancel();
    this.#timer = null;
    for (const run of [...this.#childFlushes]) { this.#childFlushes.delete(run); run(); }
    const final = this.#end !== undefined;
    const turn = this.snapshot();
    const changed = !this.#sentOnce || final ? turn.parts.map(part => part.id) : [...this.#changed];
    this.#changed.clear();
    this.#sentOnce = true;
    const snapshot = { turn, changed, final };
    this.#options.onSnapshot(snapshot);
    return snapshot;
  }
}

/**
 * One model however a CLI spells it: a release date ("-20261001") or a
 * context mark ("[1m]") does not make it another model.
 */
export function sameModel(a: string, b: string): boolean {
  const plain = (id: string) => id.trim().toLowerCase().replace(/\[[^\]]*\]$/, "").replace(/-\d{8}$/, "");
  return plain(a) === plain(b);
}

/**
 * A child's usage: what its own timeline counted (Codex reports each model
 * call), else the total its parent's stream gave (Claude Code), else missing.
 */
export function childUsage(turn: WireChatTurn | undefined, counted: { readonly totalTokens?: number } | undefined): TurnUsage {
  if (turn?.usage.mark === "reported") return turn.usage;
  if (counted?.totalTokens !== undefined) return { total: counted.totalTokens, mark: "reported" };
  return { mark: "missing" };
}

/** Sums what a CLI reported per model call within one turn. */
export function mergeUsage(previous: OutsideAgentUsage | null, next: OutsideAgentUsage): OutsideAgentUsage {
  if (previous === null) return next;
  const add = (a?: number, b?: number) => a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
  const sum = {
    inputTokens: add(previous.inputTokens, next.inputTokens),
    outputTokens: add(previous.outputTokens, next.outputTokens),
    cachedInputTokens: add(previous.cachedInputTokens, next.cachedInputTokens),
    reasoningOutputTokens: add(previous.reasoningOutputTokens, next.reasoningOutputTokens),
    costUsd: add(previous.costUsd, next.costUsd),
  };
  return {
    ...previous, ...next,
    ...Object.fromEntries(Object.entries(sum).filter(([, value]) => value !== undefined)),
  };
}

/**
 * Marked per DESIGN.md 3.1: tokens the CLI counted for this turn are
 * "reported"; a cost is the CLI's own estimate at list price (Claude Code),
 * marked "estimated"; nothing reported is "missing", never zero.
 */
export function turnUsage(usage: OutsideAgentUsage | null): TurnUsage {
  if (usage === null || (usage.inputTokens === undefined && usage.outputTokens === undefined)) {
    return usage?.costUsd !== undefined ? { costUsd: usage.costUsd, costMark: "estimated", mark: "missing" } : { mark: "missing" };
  }
  return {
    ...(usage.inputTokens !== undefined ? { input: usage.inputTokens } : {}),
    ...(usage.outputTokens !== undefined ? { output: usage.outputTokens } : {}),
    ...(usage.cachedInputTokens !== undefined && usage.cachedInputTokens > 0 ? { cached: usage.cachedInputTokens } : {}),
    ...(usage.reasoningOutputTokens !== undefined && usage.reasoningOutputTokens > 0 ? { reasoning: usage.reasoningOutputTokens } : {}),
    ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd, costMark: "estimated" as const } : {}),
    mark: "reported",
  };
}
