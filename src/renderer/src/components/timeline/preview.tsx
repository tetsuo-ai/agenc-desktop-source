import { createRoot } from "react-dom/client";
import { ChangesCard } from "./ChangesCard.js";
import { PictureStrip } from "./PictureStrip.js";
import { PlanCard } from "./PlanCard.js";
import { ReasoningPreview } from "./ReasoningPreview.js";
import { CommandOutput } from "./CommandOutput.js";
import { TurnUsageRow } from "./TurnUsageRow.js";
import { TurnEndNotice } from "./TurnEndNotice.js";
import type { ChangesPart, PlanPart, TurnEnd, TurnUsage } from "./types.js";
import "../../../styles.css";
import "./preview.css";

const query = new URLSearchParams(location.search);
const theme = query.get("theme") || "light";
const page = query.get("page") || "work";
document.documentElement.className = `platform-linux ${theme === "dark" ? "theme-dark" : theme === "glass" ? "theme-dark theme-glass" : theme === "glass-light" ? "theme-glass" : ""}`;
document.documentElement.dataset.tlPreview = "true";
Object.assign(window, { __tlCopied: "" });

const changes: ChangesPart = { id: "c1", from: "tools", files: [
  { path: "src/chat/Turn.tsx", op: "update", added: 3, removed: 2 },
  { path: "src/chat/usage.ts", op: "add", added: 2, removed: 0 },
  { path: "src/chat/old-status.ts", op: "delete", added: 0, removed: 1 },
  { path: "assets/header.png", op: "rename", added: 0, removed: 0 },
], diff: `diff --git a/src/chat/Turn.tsx b/src/chat/Turn.tsx
--- a/src/chat/Turn.tsx
+++ b/src/chat/Turn.tsx
@@ -1,2 +1,3 @@
-const cost = usage.costUsd || 0;
-return <span>{cost}</span>;
+const cost = usage.costUsd;
+if (cost === undefined) return <span>Not reported</span>;
+return <span>{formatCost(cost)}</span>;
diff --git a/src/chat/usage.ts b/src/chat/usage.ts
--- /dev/null
+++ b/src/chat/usage.ts
@@ -0,0 +1,2 @@
+export const missingUsage = { mark: "missing" };
+export const planLabel = "Plan sign-in";
diff --git a/src/chat/old-status.ts b/src/chat/old-status.ts
--- a/src/chat/old-status.ts
+++ /dev/null
@@ -1 +0,0 @@
-export const cost = 0;` };
const plan: PlanPart = { id: "p1", steps: [
  { text: "Read the turn events", state: "done" },
  { text: "Draw the changed files and command output", state: "running" },
  { text: "Check light, dark and glass themes", state: "pending" },
] };
const copy = async (text: string) => { Object.assign(window, { __tlCopied: text }); };
const picture = (color: string, title: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480" viewBox="0 0 720 480"><rect width="720" height="480" fill="#192338"/><path d="M80 340 240 120 420 280 570 110 650 340Z" fill="${color}"/><circle cx="560" cy="90" r="24" fill="#faf5dd"/><text x="40" y="430" fill="white" font-family="sans-serif" font-size="28">${title}</text></svg>`)}`;
const srcs: Record<string, string> = { "mountains.png": picture("#95c5ca", "AgenC / picture study"), "sunset.png": picture("#e2af88", "AgenC / warm variant"), "sketch.png": picture("#baa4d3", "AgenC / attached sketch"), "missing.png": "data:image/png;base64,broken" };
const resolveSrc = (path: string) => srcs[path];
const usages: readonly [string, TurnUsage][] = [
  ["Reported", { input: 2450, output: 638, cached: 1200, reasoning: 80, costUsd: 0.0184, mark: "reported" }],
  ["Estimated", { input: 1500, output: 430, costUsd: 0.009, mark: "estimated" }],
  ["Not reported", { mark: "missing" }],
  ["Reported zero", { input: 0, output: 0, costUsd: 0, mark: "reported" }],
  ["Plan sign-in", { input: 2100, output: 814, costUsd: 0, planCall: true, mark: "reported" }],
  ["Tokens only", { input: 804, output: 190, mark: "reported" }],
  ["Cost only", { costUsd: 0.000001, mark: "estimated" }],
];
const ends: TurnEnd[] = [
  { state: "stopped", by: "user" },
  ...(["daemon_restart", "process_exit", "connection"] as const).flatMap(cause => [true, false].map(resumable => ({ state: "interrupted" as const, cause, resumable }))),
  ...(["now", "later", "never"] as const).flatMap(retry => [true, false].map(chatUsable => ({ state: "failed" as const, message: retry === "now" ? "The request did not finish." : retry === "later" ? "The provider is busy." : "This session cannot run that model.", retry, chatUsable, code: retry === "never" ? "model_unavailable" : undefined }))),
];
function Preview() {
  return <main className="tl-preview"><header className="tl-preview-title"><div><span>AgenC / chat parts</span><h1>{ { work: "Work and decisions", pictures: "Pictures", commands: "Command output", usage: "Usage and turn endings" }[page] }</h1></div><span>{theme}</span></header>
    <nav aria-label="Preview pages">{["work", "pictures", "commands", "usage"].map(item => <a key={item} href={`?page=${item}&theme=${theme}`} aria-current={page === item ? "page" : undefined}>{item}</a>)}</nav>
    {page === "work" ? <div className="tl-preview-grid">
      <div className="tl-preview-column"><h2>Changed files</h2><div data-test="changes"><ChangesCard part={changes} /></div><ChangesCard part={{ ...changes, id: "c2", from: "checkpoint", files: [{ path: "src/a/very/long/folder/name/with/a/long-file-name-that-must-stay-readable.ts", op: "update", added: 16, removed: 9 }] }} /><ChangesCard part={{ id: "empty", from: "tools", files: [] }} />
      <h2>Reasoning</h2><div data-test="reasoning"><ReasoningPreview part={{ id: "r1", preview: "Check the totals before showing a price", text: "Cached tokens are part of the input count.\nReasoning tokens may be part of the output count.\nKeep the source's counts separate so no tokens are counted twice." }} /></div><ReasoningPreview defaultOpen part={{ id: "r2", preview: "Only a preview was sent" }} /><ReasoningPreview defaultOpen part={{ id: "r3", preview: "Rendering is text only", text: '<script>alert("This stays text")</script>\nA long line stays inside the card.' }} /></div>
      <div className="tl-preview-column"><h2>Plans</h2><div data-test="plan"><PlanCard part={plan} onCopy={copy} /></div><PlanCard part={{ ...plan, id: "p2" }} defaultOpen={false} onCopy={copy} /><PlanCard part={{ id: "p3", steps: [{ text: "All checks passed", state: "done" }] }} onCopy={copy} /><PlanCard part={{ id: "p4", steps: [] }} /><div data-test="copy-failed"><PlanCard part={{ id: "p5", steps: [{ text: "Keep this step", state: "pending" }] }} onCopy={async () => { throw new Error("Fixture copy refused"); }} /></div></div>
    </div> : null}
    {page === "pictures" ? <div className="tl-preview-column">
      <PictureStrip part={{ id: "m1", origin: "made", paths: ["mountains.png", "sunset.png"] }} resolveSrc={resolveSrc} />
      <PictureStrip part={{ id: "m2", origin: "opened", paths: ["sunset.png"] }} resolveSrc={resolveSrc} />
      <PictureStrip part={{ id: "m3", origin: "attached", paths: ["sketch.png"] }} resolveSrc={resolveSrc} />
      <PictureStrip part={{ id: "m4", origin: "opened", paths: ["missing.png"] }} resolveSrc={resolveSrc} />
    </div> : null}
    {page === "commands" ? <div className="tl-preview-grid">{[
      { state: "done" as const, output: "\x1b[1;32mPASS\x1b[0m turn-usage.test.ts\n\x1b[36m32 tests passed\x1b[0m\n\x1b[33mDuration: 0.4s\x1b[0m\n<script>This is output, not markup</script>", exitCode: 0 },
      { state: "failed" as const, output: "\x1b[31mFAIL\x1b[0m expected reported usage\nReceived: missing\n\x1b[38;2;200;160;255mCheck the adapter's usage mark.\x1b[0m", exitCode: 1 },
      { state: "running" as const, output: "\x1b[34mBuilding\x1b[0m chat parts…\nWaiting for the test runner." },
      { state: "running" as const },
      { state: "denied" as const },
      { state: "done" as const },
      { state: "done" as const, output: Array.from({ length: 90 }, (_, i) => `line ${i + 1}: check completed`).join("\n"), outputDropped: true, exitCode: 0 },
      { state: "done" as const, output: "old output\n".repeat(7000) + "kept tail", exitCode: 0 },
    ].map((item, i) => <CommandOutput key={i} part={{ id: `s${i}`, kind: "command", tool: "Shell", title: i === 7 ? "large-output" : "npm test", ...item }} />)}</div> : null}
    {page === "usage" ? <div className="tl-preview-grid"><div className="tl-preview-column"><h2>Usage</h2>{usages.map(([label, usage]) => <section className="tl-preview-usage" key={label}><h3>{label}</h3><TurnUsageRow usage={usage} /></section>)}<h2>Stopped and interrupted</h2>{ends.slice(0, 4).map((end, i) => <TurnEndNotice key={i} end={end} />)}</div><div className="tl-preview-column"><h2>Interrupted and failed</h2>{ends.slice(4).map((end, i) => <TurnEndNotice key={i} end={end} />)}</div></div> : null}
  </main>;
}
createRoot(document.getElementById("root")!).render(<Preview />);
