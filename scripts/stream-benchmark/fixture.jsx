import React, { Profiler } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../src/renderer/src/App";
import { installDevMock } from "../../src/renderer/src/devMock";
import { applyTheme, loadSettings } from "../../src/renderer/src/settings";
import "../../src/renderer/styles.css";
import "../../src/renderer/modal-layout.css";
import "../../src/renderer/motion.css";
import "@xterm/xterm/css/xterm.css";

const sessionId = "mock-session-1";
const identity = { sessionId, operationId: "bench-op", clientMessageId: "bench-user", turnId: "bench-turn" };
localStorage.setItem("agenc-desktop:session-meta", JSON.stringify({ [sessionId]: { title: "Streaming benchmark" } }));
installDevMock();
document.documentElement.classList.add("platform-linux");
applyTheme(loadSettings());

const paragraph = "Each sample records how the project handles a change while keeping the previous result available for comparison. ";
const sections = Array.from({ length: 80 }, (_, i) => [
  "## Section " + (i + 1), paragraph.repeat(12).trim(),
  "```ts\nexport const sample" + i + " = (value: number) => value + " + i + ";\n```",
  "| Sample | Count |\n| --- | ---: |\n| Section " + (i + 1) + " | " + i + " |",
]);
const answer = sections.flat().join("\n\n") + "\n\nAnswer complete.";
const diff = ["--- a/samples.ts", "+++ b/samples.ts", "@@ -1,1500 +1,1500 @@"];
for (let i = 1; i <= 1500; i++) diff.push("-const previous" + i + " = 0;", "+const sample" + i + " = 1;");
window.agenc.turnFileDiff = async () => diff.join("\n");

let commits = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
async function until(test) {
  const end = performance.now() + 12000;
  while (!test()) {
    if (performance.now() > end) throw Error("Timed out waiting for " + test);
    await frame();
  }
}

window.runStream = async name => {
  let sequence = name === "history" ? 1000 : 100;
  const emit = event => window.__mockEmit({ kind: "turn-event", ...identity, event: { ...event, turnId: identity.turnId, sequence: sequence++ } });
  const send = delta => emit({ type: "text_delta", messageId: "bench-answer", delta });
  const tasks = [];
  const observe = entries => tasks.push(...entries.filter(entry => entry.duration > 50).map(entry => entry.duration));
  const observer = new PerformanceObserver(list => observe(list.getEntries()));
  observer.observe({ entryTypes: ["longtask"] });
  const start = performance.now();
  const startCommits = commits;
  window.__mockEmit({ kind: "turn-state", turn: { ...identity, phase: "streaming", startedAt: new Date().toISOString(), permissionRequestIds: [], elicitationRequestIds: [] } });
  emit({ type: "user_message_committed", text: name === "answer" ? "Show the sample report." : "Update the samples.", messageId: identity.clientMessageId });
  const end = name === "history" ? "History complete." : name === "diff" ? "Diff complete." : "Answer complete.";
  const text = name === "answer" ? answer : "Updated the samples. ".repeat(50) + end;
  const chunk = name === "answer" ? 768 : 24;
  send(text.slice(0, chunk));
  await until(() => document.querySelector(".md.live"));
  if (name === "diff") {
    emit({ type: "turn_changes", changes: { from: "checkpoint", files: [{ path: "samples.ts", op: "modified", added: 1500, removed: 1500 }], hasDiff: true } });
    await until(() => document.querySelector(".tl-file"));
    document.querySelector(".tl-file").click();
    await until(() => document.querySelector(".diff-line"));
  }
  let peakDiffRows = document.querySelectorAll(".tl-diff .diff-line").length;
  for (let offset = chunk; offset < text.length; offset += chunk) {
    await sleep(32);
    send(text.slice(offset, offset + chunk));
  }
  await frame();
  emit({ type: "message_committed", text, messageId: "bench-answer" });
  window.__mockEmit({ kind: "turn-result", ...identity, result: { stopReason: "completed", exitCode: 0, finalMessage: text } });
  await until(() => !document.querySelector(".md.live") && document.querySelector(".transcript").textContent.includes(end));
  if (name === "diff") {
    const file = document.querySelector(".tl-file");
    if (file.getAttribute("aria-expanded") !== "true") file.click();
    await until(() => document.querySelector(".tl-diff .diff-line"));
    peakDiffRows = Math.max(peakDiffRows, document.querySelectorAll(".tl-diff .diff-line").length);
    const reader = document.querySelector(".tl-diff [data-diff-scroll]") ?? document.querySelector(".transcript");
    reader.scrollTop = reader.scrollHeight;
    await until(() => document.querySelector(".tl-diff").textContent.includes("sample1500 = 1;"));
  } else if (name === "answer" && (document.querySelectorAll(".transcript table").length < 80 || document.querySelectorAll(".transcript .code-block").length < 80)) {
    throw Error("Missing finished tables or code");
  }
  await frame();
  await frame();
  await sleep(0);
  observe(observer.takeRecords());
  observer.disconnect();
  const elapsedMs = performance.now() - start;
  return { name, words: text.trim().split(/\s+/).length, chunks: Math.ceil(text.length / chunk), elapsedMs,
    commits: commits - startCommits, commitsPerSecond: (commits - startCommits) * 1000 / elapsedMs,
    longTasks: tasks.length, maxLongTaskMs: Math.max(0, ...tasks), peakDiffRows };
};
window.verifyRendering = async () => (await import("./verify.js")).verifyStream(sessionId, until, frame);
createRoot(document.getElementById("root")).render(<Profiler id="Desktop" onRender={() => commits++}><App justOnboarded /></Profiler>);
