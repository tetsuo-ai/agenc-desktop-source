import { installDevMock } from "./src/devMock.js";
import type { TranscriptSnapshot } from "../shared/types.js";
import type { RendererApi } from "./src/rendererApi.js";
import type { SessionMetaMap } from "./src/sessionMeta.js";

if (!import.meta.env.DEV || new URLSearchParams(location.search).get("whisperPreview") !== "1") {
  throw new Error("Whisper design preview requires the dedicated local development URL.");
}
if (window.agenc !== undefined) {
  throw new Error("Whisper design preview must not run with the native Core bridge.");
}

// Only this dedicated origin/profile is seeded. Actual app settings and
// sessions are never read. The app below is the real Desktop React renderer.
if (localStorage.getItem("agenc:whisper-preview-seeded") !== "1") {
  localStorage.setItem("agenc-desktop:session-meta", JSON.stringify({
    "mock-session-1": { title: "Whisper mode", pinned: true },
    "mock-session-2": { title: "Review the interface" },
    "mock-session-3": { title: "Plan the next release" },
  }));
  localStorage.setItem("agenc:whisper-preview-seeded", "1");
}
installDevMock();
// Populate only this isolated preview so the fixed footer can be reviewed
// against a genuinely overflowing session list. No real session is created.
const fullSidebar = new URLSearchParams(location.search).get("sidebar") !== "compact";
const stressSessions = fullSidebar ? Array.from({ length: 28 }, (_, index) => ({
  sessionId: `whisper-visual-session-${index + 1}`,
  cwd: "/home/demo/projects/agenc-desktop",
  status: "idle" as const,
  createdAt: "2026-09-08T20:00:00.000Z",
})) : [];
const sampleTitles = ["Review the interface", "Refine the sidebar", "Plan the next release", "Explore voice interactions"];
try {
  const stored: SessionMetaMap = JSON.parse(localStorage.getItem("agenc-desktop:session-meta") ?? "{}");
  const fixtures = Object.fromEntries(stressSessions.map((session, index) => [session.sessionId, {
    title: `${sampleTitles[index % sampleTitles.length]} ${String(index + 1).padStart(2, "0")}`,
    pinned: true,
  }]));
  localStorage.setItem("agenc-desktop:session-meta", JSON.stringify({ ...stored, ...fixtures }));
} catch { /* An isolated preview remains usable if storage is unavailable. */ }
// installDevMock installs the property after the isolation guard above.
const previewApi = window.agenc as RendererApi;
Object.defineProperty(previewApi, "platform", {
  value: navigator.platform.toUpperCase().includes("MAC") ? "darwin" : "linux",
});
const readMockState = previewApi.getState;
Object.defineProperty(previewApi, "getState", { value: async () => {
  const state = await readMockState();
  return {
    ...state,
    sessions: [...state.sessions.map(session => ({
      ...session,
      cwd: session.cwd?.replace("marketplace-bot", "agenc-core"),
    })), ...stressSessions],
  };
} });
Object.defineProperty(previewApi, "transcript", { value: async (sessionId: string): Promise<TranscriptSnapshot> => ({
  schemaVersion: 2, sessionId, runId: `preview-${sessionId}`, historyEpoch: "whisper-preview", asOfSequence: 2,
  entries: [
    { id: "preview-user", role: "user", text: "Keep voice controls in the message input." },
    { id: "preview-assistant", role: "assistant", text: "Start Whisper with the microphone, then stop it from the same position. Your selected waveform stays inside the Stop control." },
  ],
}) });
await import("./index.js");
