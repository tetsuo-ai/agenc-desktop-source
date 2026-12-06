// Scenes for the motion clips and frame-time checks (scripts/motion-capture/run.cjs).
// The same file runs on the base build and this branch: motion.css loads only where it exists.
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../src/renderer/src/App";
import { installDevMock } from "../../src/renderer/src/devMock";
import { applyTheme, loadSettings } from "../../src/renderer/src/settings";
import "../../src/renderer/styles.css";
import "../../src/renderer/modal-layout.css";
import "@xterm/xterm/css/xterm.css";

import.meta.glob("../../src/renderer/motion.css", { eager: true });

const sessionId = "mock-session-1";
localStorage.setItem("agenc-desktop:session-meta", JSON.stringify({
  "mock-session-1": { title: "Motion study" }, "mock-session-2": { title: "Marketplace bot" },
}));
installDevMock();
document.documentElement.classList.add("platform-linux");
applyTheme(loadSettings());

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
async function until(test, ms = 10000) {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) throw Error("Timed out waiting for " + test);
    await frame();
  }
}
const $ = selector => document.querySelector(selector);

let turn = 0;
function startTurn(prompt) {
  turn++;
  const identity = { sessionId, operationId: "op-" + turn, clientMessageId: "user-" + turn, turnId: "turn-" + turn };
  let sequence = 100;
  const emit = event => window.__mockEmit({ kind: "turn-event", ...identity, event: { ...event, turnId: identity.turnId, sequence: sequence++ } });
  window.__mockEmit({ kind: "turn-state", turn: { ...identity, phase: "streaming", startedAt: new Date().toISOString(), permissionRequestIds: [], elicitationRequestIds: [] } });
  emit({ type: "user_message_committed", text: prompt, messageId: identity.clientMessageId });
  const answerId = "answer-" + turn;
  return {
    emit,
    text: delta => emit({ type: "text_delta", messageId: answerId, delta }),
    tool: async (name, input, ms, output = "ok") => {
      const requestId = "req-" + turn + "-" + sequence;
      emit({ type: "tool_call", requestId, toolName: name, input });
      await sleep(ms);
      emit({ type: "tool_result", requestId, toolName: name, output, durationMs: ms });
    },
    end: async text => {
      emit({ type: "message_committed", text, messageId: answerId });
      window.__mockEmit({ kind: "turn-result", ...identity, result: { stopReason: "completed", exitCode: 0, finalMessage: text } });
      await sleep(50);
    },
  };
}

// Model-like delivery: small token groups, the odd pause, the odd big burst.
async function stream(t, text, seed = 7) {
  let random = seed;
  const next = () => (random = (random * 16807) % 2147483647) / 2147483647;
  let offset = 0;
  while (offset < text.length) {
    const burst = next() < 0.08 ? 120 + Math.floor(next() * 160) : 4 + Math.floor(next() * 18);
    t.text(text.slice(offset, offset + burst));
    offset += burst;
    await sleep(next() < 0.06 ? 380 : 28 + next() * 40);
  }
}

const answer = [
  "The cache misses because each worker builds its own key from the request path, and two of them normalise the trailing slash differently. ",
  "So the same page lands under two keys and the second worker never sees the first one's entry.\n\n",
  "## What to change\n\n",
  "Normalise once, in the router, before any worker sees the request:\n\n",
  "```ts\nexport function cacheKey(path: string): string {\n  const clean = path.replace(/\\/+$/, \"\");\n  return clean === \"\" ? \"/\" : clean;\n}\n```\n\n",
  "| Worker | Before | After |\n| --- | ---: | ---: |\n| render | 41% | 93% |\n| search | 38% | 91% |\n| static | 77% | 97% |\n\n",
  "With one key per page the hit rate settles above ninety percent within a minute of a deploy, and the cold start no longer doubles the load on the origin.",
].join("");

async function openChat() {
  await until(() => $(".session-item-main"));
  document.querySelector('[data-session-id="' + sessionId + '"] .session-item-main').click();
  await until(() => $(".session-meta"));
  await document.fonts.ready;
  await sleep(300);
}

async function finishedTurn(prompt, text) {
  const t = startTurn(prompt);
  await t.tool("Read", { file_path: "src/router.ts" }, 60, "export function route() {}");
  await t.tool("Grep", { pattern: "cacheKey" }, 60, "src/router.ts:12");
  await t.tool("Bash", { command: "npm test -- router" }, 60, "12 passed");
  t.text(text);
  await sleep(60);
  await t.end(text);
}

const scenes = {
  "history-scroll": () => window.scrollLongHistory(),
  // A streaming answer: the live step line first, then prose, code and a table.
  async stream() {
    const t = startTurn("Why does the page cache miss after a deploy?");
    await sleep(500);
    await t.tool("Read", { file_path: "src/cache/worker.ts" }, 700);
    await t.tool("Grep", { pattern: "cacheKey(" }, 600);
    await t.tool("Bash", { command: "npm test -- cache" }, 800);
    await stream(t, answer);
    await sleep(400);
    await t.end(answer);
    await sleep(900);
  },
  // A finished turn's work folds under one line: open it, then close it.
  async fold() {
    await finishedTurn("Run the router tests and fix what fails.", "All twelve router tests pass now. The failing one expected a trailing slash.");
    await sleep(700);
    const head = () => $(".tl-fold .tl-work-head");
    await until(head);
    head().click();
    await sleep(1300);
    head().click();
    await sleep(900);
    head().click();
    await sleep(1100);
    head().click();
    await sleep(800);
  },
  // Cards: the plan and the changed files arrive with the turn.
  async cards() {
    const t = startTurn("Plan the cache fix, then make it.");
    await sleep(400);
    t.emit({ type: "plan_update", planItemId: "plan-1", title: "Plan", delta: "1. Normalise the key in the router\n2. Drop the per-worker normalising\n3. Add a test for the trailing slash", done: false });
    await sleep(900);
    t.emit({ type: "plan_update", planItemId: "plan-1", done: true, finalText: "1. Normalise the key in the router\n2. Drop the per-worker normalising\n3. Add a test for the trailing slash" });
    await t.tool("Edit", { file_path: "src/router.ts" }, 500);
    await t.tool("Edit", { file_path: "src/cache/worker.ts" }, 500);
    t.emit({ type: "turn_changes", changes: { from: "checkpoint", files: [
      { path: "src/router.ts", op: "modified", added: 6, removed: 1 },
      { path: "src/cache/worker.ts", op: "modified", added: 1, removed: 4 },
      { path: "test/router.test.ts", op: "added", added: 18, removed: 0 }], hasDiff: false } });
    await sleep(700);
    // An approval arrives in the chat, is answered, and the turn goes on.
    const permission = { pendingId: "perm-" + turn, sessionId, requestId: "req-perm-" + turn, callId: "call-perm-" + turn,
      operationId: "op-" + turn, clientMessageId: "user-" + turn, turnId: "turn-" + turn, toolName: "Bash",
      permissions: ["shell"], input: { command: "npm test -- router" }, reason: "Runs the router tests" };
    window.__mockEmit({ kind: "permission-request", permission });
    await sleep(1600);
    window.__mockEmit({ kind: "permission-resolved", pendingId: permission.pendingId, decision: { behavior: "allow", scope: "once" } });
    await t.tool("Bash", { command: "npm test -- router" }, 400, "13 passed");
    await stream(t, "Done: the router normalises the key once and the workers use it as is.");
    await t.end("Done: the router normalises the key once and the workers use it as is.");
    await sleep(1400);
  },
  // The picker and its side lists.
  async picker() {
    const pill = () => $(".mep-pill");
    await until(pill);
    pill().click();
    await sleep(700);
    const rows = [...document.querySelectorAll(".mep-menu .mep-row")];
    for (const row of rows.slice(0, 3)) {
      const target = row.querySelector(".mep-row-main") ?? row;
      target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      target.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      target.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
      await sleep(900);
    }
    const sub = $(".mep-submenu");
    sub?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    sub?.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false, relatedTarget: document.body }));
    await sleep(700);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await sleep(800);
  },
  // The sidebar: a chat joins the list, then leaves it.
  async sidebar() {
    const state = await window.agenc.getState();
    const base = state.sessions;
    const meta = JSON.parse(localStorage.getItem("agenc-desktop:session-meta") ?? "{}");
    const add = (id, title) => {
      meta[id] = { title };
      localStorage.setItem("agenc-desktop:session-meta", JSON.stringify(meta));
      window.dispatchEvent(new StorageEvent("storage", { key: "agenc-desktop:session-meta" }));
    };
    const fresh = [
      { sessionId: "mock-new-1", cwd: base[0].cwd, status: "idle", createdAt: new Date().toISOString() },
      { sessionId: "mock-new-2", cwd: base[0].cwd, status: "idle", createdAt: new Date(Date.now() + 1000).toISOString() },
    ];
    await sleep(500);
    add("mock-new-1", "Cache keys after deploy");
    window.__mockEmit({ kind: "sessions-updated", sessions: [...base, fresh[0]] });
    await sleep(1100);
    add("mock-new-2", "Router trailing slash");
    window.__mockEmit({ kind: "sessions-updated", sessions: [...base, ...fresh] });
    await sleep(1100);
    window.__mockEmit({ kind: "sessions-updated", sessions: [...base, fresh[1]] });
    await sleep(1100);
    window.__mockEmit({ kind: "sessions-updated", sessions: base });
    await sleep(900);
  },
};

// Frame times: every rAF delta while a scene plays.
window.runScene = async name => {
  const deltas = [];
  let last = performance.now();
  let running = true;
  // performance.now(), not the frame's own timestamp: a late callback must show as a long frame.
  const tick = () => { const now = performance.now(); deltas.push(now - last); last = now; if (running) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const tasks = [];
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().map(entry => entry.duration)));
  observer.observe({ entryTypes: ["longtask"] });
  const start = performance.now();
  await scenes[name]();
  running = false;
  await frame();
  tasks.push(...observer.takeRecords().map(entry => entry.duration));
  observer.disconnect();
  const sorted = [...deltas].sort((a, b) => a - b);
  const pick = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return { name, ms: Math.round(performance.now() - start), frames: deltas.length,
    p50: +pick(0.5).toFixed(1), p95: +pick(0.95).toFixed(1), p99: +pick(0.99).toFixed(1), max: +Math.max(0, ...deltas).toFixed(1),
    over25: deltas.filter(d => d > 25).length, over34: deltas.filter(d => d > 34).length,
    longTasks: tasks.length, maxLongTaskMs: Math.round(Math.max(0, ...tasks)),
    motion: document.documentElement.classList.contains("tl-motion") };
};
window.openChat = openChat;
window.setTheme = theme => {
  document.documentElement.classList.toggle("theme-dark", theme === "dark");
  document.documentElement.classList.toggle("theme-glass", theme === "glass");
};
createRoot(document.getElementById("root")).render(<App justOnboarded />);
