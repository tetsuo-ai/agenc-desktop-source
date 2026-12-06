import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({ onContinue: undefined as (() => boolean) | undefined }));
vi.mock("../src/renderer/src/components/Transcript.js", () => ({
  Transcript: (props: { onContinue?: () => boolean }) => { captured.onContinue = props.onContinue; return null; },
}));
import { SessionView } from "../src/renderer/src/components/SessionView.js";

it("routes the actual Continue control to its session callback even when the composer is in Goal mode", () => {
  const sent: { sessionId: string; text: string }[] = [];
  const goalRuns: string[] = [];
  // Evaluate the exact callback expression wired by App, then pass it through
  // SessionView's real Continue control. This catches either side reusing onSend.
  const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
  const binding = app.match(/onContinue=\{(\(content\) => submitOrQueue\(activeSession\.sessionId, content\))\}/u);
  expect(binding).not.toBeNull();
  const onContinue = new Function("submitOrQueue", "activeSession", `return ${binding![1]}`)(
    (sessionId: string, text: string) => { sent.push({ sessionId, text }); return true; },
    { sessionId: "interrupted-session" },
  ) as (text: string) => boolean;
  renderToStaticMarkup(createElement(SessionView, {
    session: { sessionId: "interrupted-session", cwd: "/tmp/project", status: "idle", createdAt: "2026-09-24T00:00:00.000Z" },
    items: [{ kind: "error", id: "interruption", text: "The daemon stopped during this turn.", abortReason: "daemon_shutdown" }],
    running: false, model: "grok-4.6", queued: [], composerModes: ["goal"],
    onSend: (text: string) => { goalRuns.push(text); return true; },
    onContinue,
    onRetry: () => false, onStop: () => {}, onQueueSteer: () => {}, onQueueEdit: () => {},
    onQueueRemove: () => {}, onQueueSideChat: () => {}, onQueueDisable: () => {}, onQueueReorder: () => {},
  } as never));
  expect(captured.onContinue?.()).toBe(true);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.sessionId).toBe("interrupted-session");
  expect(goalRuns).toEqual([]);
});
