import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { installDevMock } from "../../src/renderer/src/devMock.js";
import { Composer } from "../../src/renderer/src/components/Composer.js";
import { Transcript } from "../../src/renderer/src/components/Transcript.js";
import type { TranscriptItem } from "../../src/renderer/src/sessionProjection.js";
import "../../src/renderer/styles.css";

installDevMock();
const test = (window as any).pictureTest;
const file = (name: string) => test.directory + "/" + name;
let picked = 0;
const sends: unknown[] = [];
Object.assign(window.agenc, {
  ...test.bridge,
  resolveMessagePaths: async (_cwd: string, paths: string[]) => Object.fromEntries(paths.filter(p => p === "result.png").map(p => [p, { path: file(p), media: true }])),
  pickFile: async () => { picked++; return file("picked.png"); },
  pathForFile: () => "",
  savePastedText: async (name: string) => file(name),
  displayArtifactRead: async () => ({ ...test.artifact, data: test.png }),
});
const items: TranscriptItem[] = [
  { id: "u1", kind: "user", text: `Look at these shapes.\n\n![attachment](${file("circle (1).png")})\n![attachment](${file("second.png")})`, turnId: "one" },
  { id: "read", kind: "tool", requestId: "read", toolName: "FileRead", state: "done", settled: true, input: { path: file("square.png") }, turnId: "one" },
  { id: "shot", kind: "tool", requestId: "shot", toolName: "browser_screenshot", state: "done", settled: true, pictures: [file("screen.png")], turnId: "one" },
  { id: "made", kind: "media", paths: [file("diagram.png")], turnId: "one" },
  { id: "artifact", kind: "tool", requestId: "art", toolName: "Draw", state: "done", displayAttachments: [test.artifact], turnId: "one" },
  { id: "answer", kind: "assistant", text: "Here are the shapes and the screenshot.", turnId: "one" },
  { id: "end", kind: "turn-result", ok: true, text: "", turnId: "one" },
  { id: "u2", kind: "user", text: "Show the final picture.", turnId: "two" },
  { id: "answer2", kind: "assistant", text: "Here it is.\n\n![Result](result.png)", turnId: "two" },
  { id: "end2", kind: "turn-result", ok: true, text: "", turnId: "two" },
];

function Preview() {
  const [vision, setVision] = useState(true);
  Object.assign(window, { configureVision: setVision, pictureFacts: () => ({ picked, sends }) });
  return <main className="panel" style={{ width: "min(860px, 100%)", height: "100vh", margin: "auto", display: "flex", flexDirection: "column" }}>
    <Transcript items={items} sessionKey="pictures" streaming={false} cwd={test.directory} timeline />
    <Composer running={false} disabled={false} modelSeesImages={vision} projectCwd={test.directory} outsideControls={{ lead: null, trail: null }}
      onStop={() => {}} onSend={(...args) => { sends.push(args); return true; }} />
  </main>;
}
createRoot(document.querySelector("#root")!).render(<Preview />);
