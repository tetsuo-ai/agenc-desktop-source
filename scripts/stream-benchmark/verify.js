// Additional UI checks after the timed samples.
export async function verifyStream(sessionId, until, frame) {
  const check = (condition, message) => { if (!condition) throw Error(message); };

  const viewport = document.querySelector(".tl-diff .diff-scroll");
  check(viewport, "Missing windowed diff");
  document.documentElement.classList.add("code-wrap");
  viewport.style.width = "95px";
  viewport.style.setProperty("--code-font", "18px");
  for (const position of [0.5, 1, 0, 1]) {
    viewport.scrollTop = position * (viewport.scrollHeight - viewport.clientHeight);
    await until(() => {
      const box = viewport.getBoundingClientRect();
      return Array.from(viewport.querySelectorAll(".diff-text")).some(line => {
        const r = line.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom;
      });
    });
    await frame();
    check(viewport.querySelectorAll(".diff-line").length <= 240, "Diff grew past five mounted pages");
    if (position === 0) check(viewport.textContent.includes("previous1 = 0;"), "Lost first diff line");
    if (position === 1) check(viewport.textContent.includes("sample1500 = 1;"), "Lost last diff line");
  }

  const entries = [];
  for (let i = 0; i < 120; i++) {
    for (const role of ["user", "assistant"]) {
      const id = role + "-" + i;
      entries.push({ id, role, turnId: "history-" + i, sequence: entries.length + 1, text: role === "user"
        ? "History question " + i : "History answer " + i + "\n\n" + "A long paragraph with a recorded answer. ".repeat(12) });
    }
  }
  window.__mockEmit({ kind: "transcript-updated", snapshot: { schemaVersion: 2, sessionId, runId: "mock-run-" + sessionId,
    historyEpoch: "mock-epoch-1", asOfSequence: 1000, entries } });
  await until(() => document.querySelectorAll(".long-history .msg-assistant").length >= 120);
  const scroller = document.querySelector(".transcript");
  const rows = Array.from(scroller.querySelectorAll(".msg-assistant"));
  const painted = row => row.querySelector(".md")?.checkVisibility({ contentVisibilityAuto: true });
  await until(() => rows.some(painted));
  const offscreen = rows.filter(row => !painted(row));
  check(offscreen.length > 60, "Long history did not skip offscreen content");
  const early = rows.find(row => row.querySelector(".md p")?.textContent === "History answer 2");
  check(early, "Missing earlier answer");
  early.scrollIntoView({ block: "center" });
  await until(() => early.querySelector(".md").checkVisibility({ contentVisibilityAuto: true }));
  check(early.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top, "Earlier answer did not scroll into view");

  const identity = { sessionId, operationId: "preview", clientMessageId: "preview-user", turnId: "preview-turn" };
  let sequence = 1100;
  const emit = event => window.__mockEmit({ kind: "turn-event", ...identity, event: { ...event, turnId: identity.turnId, sequence: sequence++ } });
  const send = delta => emit({ type: "text_delta", messageId: "preview-answer", delta });
  window.__mockEmit({ kind: "turn-state", turn: { ...identity, phase: "streaming", startedAt: new Date().toISOString(),
    permissionRequestIds: [], elicitationRequestIds: [] } });
  emit({ type: "user_message_committed", text: "Preview code.", messageId: identity.clientMessageId });
  send("Paragraph one.\n\n```ts\nconst result = 1;\nlet");
  const preview = () => document.querySelector(".md.live .code-block");
  await until(() => preview()?.querySelector(".code-line .hljs-keyword"));
  const block = preview();
  const token = block.querySelector(".hljs-keyword");
  send(" count = result;");
  await until(() => preview()?.textContent.includes("count = result;"));
  check(block === preview() && token === preview().querySelector(".hljs-keyword"), "Stable code or highlighted line remounted");
  send("\n```\n\nDone.");
  await until(() => preview()?.querySelectorAll(".hljs-keyword").length >= 2);
  const finished = preview().querySelector(".hljs-keyword");
  send(" More text.");
  await until(() => document.querySelector(".md.live").textContent.includes("More text."));
  check(finished === preview().querySelector(".hljs-keyword"), "Finished highlight remounted");
  return { diff: "wrapped, resized, first/middle/last pages", skippedAnswers: offscreen.length, openCode: "preserved highlighted lines" };
}
