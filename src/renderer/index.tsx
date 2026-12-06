import { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./src/App.js";
import { FirstRunFlow } from "./src/components/FirstRunFlow.js";
import { StartupLoading } from "./src/components/StartupLoading.js";
import { applyTheme, loadSettings } from "./src/settings.js";
import { startWarmUp } from "./src/warmStartApp.js";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import "./modal-layout.css";
import "./motion.css";
// The chat's look with the timeline switch on: every rule sits under :root.tl-look.
import "./src/look/tokens.css";
import "./src/look/icons.css";
import "./src/look/prose.css";
import "./src/look/turn.css";
import "./src/look/composer.css";
import "./src/look/frame.css";
import "./src/look/lead.css";
import "./src/look/keyboard.css";

if (navigator.platform.toUpperCase().includes("MAC")) {
  // macOS builds use real under-window vibrancy; the in-app aurora
  // backdrop switches off so the desktop blur shows through.
  document.documentElement.classList.add("platform-mac");
} else if (navigator.platform.toUpperCase().includes("LINUX")) {
  // Linux runs frameless+transparent: the renderer rounds the window
  // and draws its own titlebar controls.
  document.documentElement.classList.add("platform-linux");
} else if (navigator.platform.toUpperCase().startsWith("WIN")) {
  document.documentElement.classList.add("platform-win32");
}

// Only the real app warms Market and Plugins, never the sample-data preview.
const nativeBridge = window.agenc !== undefined;
if (window.agenc === undefined) {
  if (!import.meta.env.DEV) {
    document.getElementById("root")?.append("AgenC Desktop requires its native bridge. Open the remote web client to connect from a browser.");
    throw new Error("Native bridge unavailable. Development mocks are disabled in production.");
  }
  // Plain-browser preview (vite dev server without Electron): install the
  // sample-data bridge so the UI can render. Never taken in the real app.
  const { installDevMock } = await import("./src/devMock.js");
  installDevMock();
}

// Set the saved appearance (or fresh-profile defaults) before waiting on any
// native window/onboarding state. App keeps these preferences live afterwards.
applyTheme(loadSettings());

// Subscribe before asking for the initial value so a native fullscreen
// transition during startup cannot be missed. Awaiting the getter keeps the
// root class correct before React's first render and avoids a titlebar jump.
const applyWindowFullscreen = (fullscreen: boolean): void => {
  document.documentElement.classList.toggle("window-fullscreen", fullscreen);
};
let fullscreenEventSeen = false;
const stopWindowFullscreen =
  window.agenc.onWindowFullscreen((fullscreen) => {
    fullscreenEventSeen = true;
    applyWindowFullscreen(fullscreen);
  });
try {
  const initialFullscreen = await window.agenc.windowFullscreen();
  if (!fullscreenEventSeen) applyWindowFullscreen(initialFullscreen);
} catch {
  // A closing/reloading BrowserWindow can reject the startup invoke. The
  // default non-fullscreen layout is safe and the push listener remains live.
  if (!fullscreenEventSeen) applyWindowFullscreen(false);
}
window.addEventListener("beforeunload", stopWindowFullscreen, { once: true });

const container = document.getElementById("root");
if (container === null) {
  throw new Error("missing #root mount point");
}

let needsFirstRun = false;
try {
  needsFirstRun = (await window.agenc.firstRunState()).needsOnboarding;
} catch {
  // A broken marker read must never strand returning users behind a blank
  // window. The normal app already has its own reconnect/recovery surface.
}

function Root({ initialFirstRun }: { readonly initialFirstRun: boolean }): ReactNode {
  const [firstRun, setFirstRun] = useState(initialFirstRun);
  // Only a run that actually passed through setup in THIS launch is a first
  // load. A returning user mounts App with the flag already false, and the
  // model choices must not greet them again.
  const [justOnboarded, setJustOnboarded] = useState(false);
  // Setup was left with "open anyway": the person already chose not to wait.
  const [openedAnyway, setOpenedAnyway] = useState(false);
  return firstRun ? (
    <FirstRunFlow
      onComplete={() => {
        setJustOnboarded(true);
        setFirstRun(false);
      }}
      onOpenAnyway={() => {
        setOpenedAnyway(true);
        setFirstRun(false);
      }}
    />
  ) : (
    <>
      <App justOnboarded={justOnboarded} />
      {/* Setup already waited for Core; a returning user waits under the curtain. */}
      {!justOnboarded && !openedAnyway && <StartupLoading />}
    </>
  );
}

createRoot(container).render(
  <StrictMode>
    <Root initialFirstRun={needsFirstRun} />
  </StrictMode>,
);

// Market and Plugins get ready while the person looks at the first screen
// (welcome and setup included): after it has painted, when the app is idle.
if (nativeBridge) startWarmUp();
