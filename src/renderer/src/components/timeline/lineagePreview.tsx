/**
 * Standalone fixture for pw-lineage's parts (npx vite --config
 * vite.timeline-parts.config.ts, then /lineage-parts.html?theme=dark):
 * sub-agent rows in every state for Claude Code, Codex and Core, the child
 * view of a recorded-shape Claude Code child, and the lineage panel. No
 * Desktop main, preload, daemon or wallet.
 */
import { createRoot } from "react-dom/client";

import type { WireChatTurn } from "../../../../shared/chatTurn.js";
import type { ChildPart } from "../../turnModel.js";
import { buildLineage } from "../../lineage.js";
import { LineagePanel } from "../LineagePanel.js";
import { ChildRow } from "./ChildCard.js";
import { ChildView } from "./ChildView.js";
import "../../../styles.css";
import "./preview.css";

const query = new URLSearchParams(location.search);
const theme = query.get("theme") || "light";
document.documentElement.className = `platform-linux ${theme === "dark" ? "theme-dark" : theme === "glass" ? "theme-dark theme-glass" : ""}`;
document.documentElement.dataset.tlPreview = "true";

const childTurn: WireChatTurn = {
  id: "claude:toolu_01", source: "outside", agent: { kind: "claude-code", model: "claude-haiku-5-5" }, startedAt: 1, endedAt: 3456, end: { state: "done" },
  usage: { mark: "missing" },
  parts: [
    { type: "message", id: "p", role: "user", text: "Read notes.txt and reply with its first line only.", final: true },
    { type: "step", id: "s1", kind: "read", tool: "Read", target: "/work/project/notes.txt", state: "done", input: { file_path: "/work/project/notes.txt", limit: 1 },
      output: "1\tkestrel over the harbour", durationMs: 41, startedAt: 2 },
    { type: "step", id: "s2", kind: "command", tool: "Bash", target: "wc -l notes.txt", state: "done", input: { command: "wc -l notes.txt" },
      output: "2 notes.txt", exitCode: 0, durationMs: 230, startedAt: 3 },
    { type: "message", id: "m1", role: "agent", text: "kestrel over the harbour", final: true },
  ],
};
const parts: readonly [string, ChildPart][] = [
  ["Claude Code, running", { type: "child", id: "claude:a", callId: "a", agent: { kind: "claude-code", role: "general-purpose" }, task: "Read notes.txt first line",
    state: "running", step: "Reading notes.txt", usage: { total: 24351, mark: "reported" }, toolUses: 1 }],
  ["Claude Code, done", { type: "child", id: "claude:b", callId: "b", agent: { kind: "claude-code", role: "general-purpose" }, task: "Read notes.txt first line",
    state: "done", result: "kestrel over the harbour", usage: { total: 26689, mark: "reported" }, toolUses: 1, turn: childTurn }],
  ["Claude Code, background", { type: "child", id: "claude:c", callId: "c", agent: { kind: "claude-code", role: "explore" }, task: "Survey the test folder for flaky tests and list the three slowest files",
    state: "running", background: true, step: "Searching tests for retry", usage: { mark: "missing" } }],
  ["Codex, done", { type: "child", id: "codex:d", callId: "d", agent: { kind: "codex", model: "gpt-6-luna", effort: "low", name: "read_first_line" }, task: "read first line",
    state: "done", result: "kestrel over the harbour", usage: { input: 34121, output: 10, cached: 33920, mark: "reported" } }],
  ["Codex, failed", { type: "child", id: "codex:e", callId: "e", agent: { kind: "codex", name: "migrate_db" }, task: "migrate db",
    state: "failed", result: "The migration needs a database the sandbox cannot reach.", usage: { input: 9000, output: 220, mark: "reported" } }],
  ["Core, no more updates", { type: "child", id: "core:f", callId: "f", agent: { kind: "agenc", name: "Juanita", role: "Netrunner" }, task: "check tests",
    state: "running", stale: true, usage: { total: 1200, mark: "reported" }, toolUses: 3 }],
  ["Core, stopped", { type: "child", id: "core:g", callId: "g", agent: { kind: "agenc" }, task: "Sub-agent", state: "stopped", usage: { mark: "missing" } }],
];

const rows = buildLineage({
  focus: "fork",
  chats: [
    { sessionId: "root", title: "Fix the flaky upload test", agentKind: "agenc", running: false, startedAt: 1 },
    { sessionId: "fork", title: "Fix the flaky upload test, second try", agentKind: "claude-code", running: true, startedAt: 2 },
    { sessionId: "moved", title: "Same fix with Codex", agentKind: "codex", running: false, startedAt: 3 },
  ],
  edges: { fork: { parent: "root", relation: "fork" }, moved: { parent: "fork", relation: "transfer" } },
  turns: { fork: [{ id: "t", source: "outside", parts: [parts[0]![1], parts[1]![1]], span: [], running: true, lastItemId: "t",
    usage: { mark: "missing" } }, { id: "t0", source: "outside", parts: [], span: [], running: false, lastItemId: "t0", end: { state: "done" },
    usage: { input: 52000, output: 1900, costUsd: 0.0081, costMark: "estimated", mark: "reported" } }] },
  jobs: [{ id: "job:poems", kind: "job", parentId: "claude:b", rootId: "", title: "Lighthouse poems", agent: { kind: "market" }, state: "running",
    usage: { costUsd: 0.2, costMark: "reported", mark: "missing" }, open: { kind: "job", jobId: "poems" } }],
});

function Preview() {
  return <main className="tl-preview"><header className="tl-preview-title"><div><span>AgenC / lineage parts</span><h1>Sub-agents and lineage</h1></div><span>{theme}</span></header>
    <div className="tl-preview-grid">
      <div className="tl-preview-column"><h2>Sub-agent rows</h2>
        {parts.map(([label, part]) => <section key={label} data-test={label}><h3>{label}</h3><div className="tl-work-steps"><ChildRow part={part} onOpen={() => {}} /></div></section>)}
      </div>
      <div className="tl-preview-column">
        <h2>Child view</h2>
        <div className="lp-child-view-frame" style={{ position: "relative", height: 560 }}><ChildView part={parts[1]![1]} onClose={() => {}} formatDuration={(ms) => `${Math.round(ms / 1000)}s`} /></div>
        <h2>Lineage</h2>
        <div className="lineage-dock" style={{ height: 300, width: "100%", padding: 0 }}><LineagePanel rows={rows} focusId="fork" onOpen={() => {}} onClose={() => {}} /></div>
      </div>
    </div>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Preview />);
