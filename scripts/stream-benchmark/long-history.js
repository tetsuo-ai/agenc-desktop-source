// Both drivers open the same Core-shaped snapshot through the sidebar.
// Load the chat styles in entry-point order before measuring the click.
import "../../src/renderer/src/look/tokens.css";
import "../../src/renderer/src/look/icons.css";
import "../../src/renderer/src/look/prose.css";
import "../../src/renderer/src/look/turn.css";
import "../../src/renderer/src/look/composer.css";
import "../../src/renderer/src/look/frame.css";
import "../../src/renderer/src/look/lead.css";

const turns = 300;
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

function historySnapshot(sessionId) {
  const entries = [];
  const turnResults = [];
  const timelineTurns = [];
  let sequence = 0;
  for (let i = 1; i <= turns; i++) {
    const turnId = "history-" + i;
    const sample = "sample" + i;
    entries.push({ turnId, id: turnId + "-user", role: "user", sequence: ++sequence,
      text: "Check the cache hit rate for " + sample + "." });
    timelineTurns.push({ turnId, toolCalls: [
      { callId: turnId + "-read", toolName: "FileRead", inputDigest: { file_path: "src/cache.ts" }, durationMs: 42 },
      { callId: turnId + "-test", toolName: "Bash", inputDigest: { command: "npm test -- " + sample }, durationMs: 740 },
    ] });
    entries.push({ turnId, id: turnId + "-answer", role: "assistant", sequence: ++sequence,
      text: [
        "The cache check for " + sample + " passed. Both workers now use the same key.",
        "| Worker | Hits |\n| --- | ---: |\n| Render | " + (i + 4) + " |\n| Search | " + i + " |",
        "```ts\nconst " + sample + " = cache.get(key);\nreturn " + sample + ";\n```",
      ].join("\n\n") });
    turnResults.push({ turnId, committedSequence: ++sequence, outcome: "completed",
      durationMs: 2400 + i, inputTokens: 400 + i, outputTokens: 90 });
  }
  return { schemaVersion: 2, sessionId, runId: "mock-run-" + sessionId, historyEpoch: "mock-epoch-1",
    asOfSequence: sequence, entries, turnResults, timelineTurns };
}

export async function openLongHistory() {
  const sessionId = "mock-session-1";
  const snapshot = historySnapshot(sessionId);
  const transcript = window.agenc.transcript;
  window.agenc.transcript = async (id, ...args) => id === sessionId ? snapshot : transcript(id, ...args);
  const selector = '[data-session-id="' + sessionId + '"] .session-item-main';
  const deadline = performance.now() + 30000;
  while (!document.querySelector(selector)) {
    if (performance.now() > deadline) throw Error("Long chat missing from sidebar");
    await frame();
  }
  await document.fonts.ready;
  const start = performance.now();
  document.querySelector(selector).click();
  while (document.querySelectorAll(".long-history .tl-fold").length !== turns) {
    if (performance.now() > deadline) throw Error("Long chat did not open: " + document.body.innerText.slice(-300));
    await frame();
  }
  await document.fonts.ready;
  await frame();
  await frame();
  const openMs = performance.now() - start;
  const history = document.querySelector(".tl-look .long-history");
  if (!history || getComputedStyle(history).getPropertyValue("--look-hairline").trim() !== "1px" ||
      history.querySelectorAll("table").length !== turns || history.querySelectorAll(".code-block").length !== turns) {
    throw Error("Missing chat look, tables or code blocks");
  }
  const scroller = history.parentElement;
  scroller.scrollTop = scroller.scrollHeight;
  await frame();
  return openMs;
}

export async function scrollLongHistory() {
  const scroller = document.querySelector(".transcript");
  // Traverse the full history in both directions, with a fixed number of frame
  // opportunities. Read the range again as content-visibility resolves heights.
  for (const direction of [-1, 1]) {
    for (let i = 1; i <= 150; i++) {
      const fraction = direction < 0 ? 1 - i / 150 : i / 150;
      scroller.scrollTop = fraction * (scroller.scrollHeight - scroller.clientHeight);
      await frame();
    }
    const distance = direction < 0 ? scroller.scrollTop : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (distance > scroller.clientHeight) throw Error("Scroll missed the end of the chat");
  }
}

// Run outside the timers. An older message and its open fold can both receive
// corrections from a fresh transcript while the same chat stays on screen.
export async function verifyLongHistory() {
  const scroller = document.querySelector(".transcript");
  const first = scroller.querySelector(".msg-user-wrap");
  const marker = document.querySelector(`.prompt-navigation-marker[data-prompt-id="${first.dataset.itemId}"]`);
  const wait = async (test, message) => {
    const deadline = performance.now() + 8000;
    while (!test()) {
      if (performance.now() > deadline) throw Error(message);
      await frame();
    }
  };
  marker.click();
  await wait(() => {
    const row = first.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    return marker.getAttribute("aria-current") === "location" && row.top >= view.top - 1 && row.bottom <= view.bottom;
  }, "First prompt did not come into view after the rail jump");
  const snapshot = historySnapshot("mock-session-1");
  snapshot.entries[1].text += "\n\nThe corrected cache check passed.";
  snapshot.timelineTurns[0].toolCalls.push({ callId: "late-read", toolName: "FileRead", inputDigest: { file_path: "src/second.ts" } });
  window.__mockEmit({ kind: "transcript-updated", snapshot: { ...snapshot, asOfSequence: 2000 } });
  await wait(() => scroller.querySelector(".msg-assistant").textContent.includes("The corrected cache check passed.") &&
    scroller.querySelector(".tl-fold.open")?.querySelectorAll(".ag-step").length === 3,
    "Earlier answer or expanded fold missed the history update");
  return "Reached the first prompt via the rail and refreshed its answer and three expanded steps";
}
