/**
 * The sidebar re-renders on every store change, and with hundreds of
 * sessions its rows were most of the app's commit time (4,708 SessionRow
 * renders in 15 s on a live session while one status dot changed). A running
 * change on one session must re-render that session's row only, and a parent
 * render that changes none of the sidebar's inputs must not reach it at all.
 *
 * Renders are counted from each commit. react-dom hands every committed tree
 * to the React DevTools global hook, which the bundle installs before React
 * loads. Inside the part of the tree a commit re-created, a component rendered
 * exactly when React marked its fiber PerformedWork, the flag DevTools reads.
 * A memo bailout carries no such mark. This count needs no clock and includes
 * re-renders with equal props. React's DEV performance track, which this test
 * counted before, has neither property: it skips any subtree whose measured
 * render time is zero, and Chromium's performance.now() moves in 100
 * microsecond steps, so a one-row update that changes no DOM structure was
 * sometimes never reported. It also never reports a re-render whose props are
 * shallow-equal, so a SessionRow without memo passed.
 *
 * Each step runs inside act(), which resolves once that step's render has
 * committed and its effects, and any update they schedule, have flushed. No
 * step waits on a timer or an animation frame.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface RenderCounts {
  readonly SessionRow: number;
  readonly Sidebar: number;
  readonly seen: readonly string[];
  readonly rows: number;
  readonly runningRows: readonly string[];
}

interface HarnessResult {
  readonly mount: RenderCounts;
  readonly rowsForChangedSession: number;
  readonly afterParentRender: RenderCounts;
  readonly afterRunningChange: RenderCounts;
  readonly afterRunningCleared: RenderCounts;
  readonly afterSameSessionsNewArray: RenderCounts;
  readonly afterOneSessionReplaced: RenderCounts;
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

// react-dom registers with this hook when it loads, then reports each commit
// to it. The harness sets onCommit before its first render.
const devtoolsHook = [
  "window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {",
  "  supportsFiber: true,",
  "  inject() { this.injected = true; return 1; },",
  "  onCommitFiberRoot(rendererId, root) { this.onCommit?.(root); },",
  "  onCommitFiberUnmount() {},",
  "  onPostCommitFiberRoot() {},",
  "};",
].join("\n");

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-sidebar-render-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const stylesPath = join(harnessDir, "styles.css");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: [
          'import React, { act } from "react";',
          'import { createRoot } from "react-dom/client";',
          'import { Sidebar } from "./src/renderer/src/components/Sidebar.tsx";',
          "",
          'Object.defineProperty(window, "agenc", { value: {',
          '  platform: "darwin", revealFolder: async () => {}, clipboardWrite: async () => {},',
          "} });",
          "window.localStorage.clear();",
          "globalThis.IS_REACT_ACT_ENVIRONMENT = true;",
          "const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;",
          'if (hook.injected !== true) throw new Error("react-dom did not register with the DevTools hook");',
          "const renders = {};",
          "const seenNames = new Set();",
          "// The bundler renames an inner function that shadows its memo binding",
          "// (SessionRow -> SessionRow2), so trailing digits go.",
          "const count = (type) => {",
          '  const name = (type.displayName ?? type.name ?? type.render?.name ?? "?").replace(/\\d+$/, "");',
          "  renders[name] = (renders[name] ?? 0) + 1;",
          "  seenNames.add(name);",
          "};",
          "// Function, class, forwardRef and simple memo components. A memo with a",
          "// compare function renders through an inner function component fiber.",
          "const renderingTags = new Set([0, 1, 11, 15]);",
          "const performedWork = 1;",
          "// A commit re-creates the fibers React visited. A subtree it skipped keeps",
          "// its old child fibers, and nothing in it rendered.",
          "const countCommit = (fiber) => {",
          "  if (renderingTags.has(fiber.tag) && (fiber.flags & performedWork) !== 0) count(fiber.type);",
          "  if (fiber.alternate !== null && fiber.alternate.child === fiber.child) return;",
          "  for (let child = fiber.child; child !== null; child = child.sibling) countCommit(child);",
          "};",
          "hook.onCommit = (root) => countCommit(root.current);",
          "const reset = () => { for (const key of Object.keys(renders)) delete renders[key]; };",
          "",
          "// Three projects of four sessions each: twelve rows, all listed by default.",
          "const sessions = [];",
          'for (const project of ["a", "b", "c"]) {',
          "  for (let index = 0; index < 4; index += 1) {",
          "    sessions.push({ sessionId: `session-${project}-${index}`, cwd: `/work/${project}`,",
          '      createdAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(), status: "idle" });',
          "  }",
          "}",
          "const noop = () => {};",
          "const baseProps = {",
          '  status: "connected", activeSessionId: "session-a-0",',
          '  avatarImage: "", sessionMeta: {}, attentionSessions: {}, knownWorkspaces: ["/work/a", "/work/b", "/work/c"],',
          "  onMetaChange: noop, onForkSession: noop, onOpenSettings: noop, onOpenPlugins: noop, pluginsActive: false,",
          "  onOpenProfileSettings: noop, onSelectSession: noop, onTerminateSession: noop,",
          "  onNewSession: noop, onNewSessionIn: noop, onProjectFocused: noop, onToggleSidebar: noop,",
          "  showWindowNavigation: true, canGoBack: false, canGoForward: false, onGoBack: noop, onGoForward: noop,",
          "  searchActive: false, onOpenSearch: noop, onReconnect: noop,",
          "};",
          "let update = null;",
          "function Harness() {",
          "  const [state, setState] = React.useState({ running: {}, sessions, tick: 0 });",
          "  update = setState;",
          "  return React.createElement(Sidebar, { ...baseProps, sessions: state.sessions, runningSessions: state.running });",
          "}",
          "",
          'const root = createRoot(document.getElementById("root"));',
          "const snapshot = () => ({",
          "  SessionRow: renders.SessionRow ?? 0,",
          "  Sidebar: renders.Sidebar ?? 0,",
          "  seen: [...seenNames].slice(0, 40),",
          '  rows: document.querySelectorAll(".session-item").length,',
          '  runningRows: Array.from(document.querySelectorAll(".session-item:has(.session-status.running)"))',
          '    .map((row) => row.getAttribute("data-session-id")),',
          "});",
          "// Counts exactly what one change caused: act() resolves once it, its",
          "// effects and any update they schedule have all committed.",
          "const step = async (patch) => {",
          "  reset();",
          "  await act(async () => { update((current) => ({ ...current, ...patch(current) })); });",
          "  return snapshot();",
          "};",
          "",
          "window.__SIDEBAR_RENDER_RESULT = (async () => {",
          "  await act(async () => { root.render(React.createElement(Harness)); });",
          "  const mount = snapshot();",
          '  const rowsForChangedSession = document.querySelectorAll(\'.session-item[data-session-id="session-b-2"]\').length;',
          "  const afterParentRender = await step((current) => ({ tick: current.tick + 1 }));",
          '  const afterRunningChange = await step(() => ({ running: { "session-b-2": true } }));',
          "  const afterRunningCleared = await step(() => ({ running: {} }));",
          "  const afterSameSessionsNewArray = await step((current) => ({ sessions: [...current.sessions] }));",
          "  const afterOneSessionReplaced = await step((current) => ({",
          '    sessions: current.sessions.map((session) => session.sessionId === "session-c-1" ? { ...session, status: "closed" } : session),',
          "  }));",
          "  return { mount, rowsForChangedSession, afterParentRender, afterRunningChange, afterRunningCleared,",
          "    afterSameSessionsNewArray, afterOneSessionReplaced };",
          "})();",
        ].join("\n"),
        resolveDir: repoRoot,
        sourcefile: "sidebar-render-isolation-harness.jsx",
        loader: "jsx",
      },
      banner: { js: devtoolsHook },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      loader: { ".png": "dataurl", ".svg": "dataurl" },
      logLevel: "silent",
    });

    await copyFile(join(repoRoot, "src/renderer/styles.css"), stylesPath);
    await writeFile(
      htmlPath,
      [
        "<!doctype html><html><head>",
        '<link rel="stylesheet" href="styles.css">',
        '</head><body><div id="root"></div><script src="renderer.js"></script></body></html>',
      ].join(""),
      "utf8",
    );
    await writeFile(
      mainPath,
      [
        'const { app, BrowserWindow } = require("electron");',
        "const htmlPath = process.env.SIDEBAR_RENDER_HARNESS_HTML;",
        'app.commandLine.appendSwitch("disable-gpu");',
        "app.whenReady().then(async () => {",
        "  const window = new BrowserWindow({ show: false, webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true } });",
        "  try {",
        "    await window.loadFile(htmlPath);",
        '    const result = await window.webContents.executeJavaScript("window.__SIDEBAR_RENDER_RESULT", true);',
        '    process.stdout.write("SIDEBAR_RENDER_RESULT:" + JSON.stringify(result) + "\\n");',
        "    app.quit();",
        "  } catch (error) {",
        '    process.stderr.write(String(error && error.stack ? error.stack : error) + "\\n");',
        "    app.exit(1);",
        "  }",
        "});",
      ].join("\n"),
      "utf8",
    );

    const output = await new Promise<{ stdout: string; stderr: string }>((resolveOutput, reject) => {
      const child = spawn(
        electronPath,
        [process.platform === "linux" ? "--ozone-platform=headless" : "--headless", "--no-sandbox", "--disable-gpu", "--user-data-dir=" + profilePath, mainPath],
        {
          cwd: repoRoot,
          env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", SIDEBAR_RENDER_HARNESS_HTML: htmlPath },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("Electron render isolation harness timed out.\n" + stderr));
      }, 30_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code !== 0) {
          reject(new Error(`Electron render isolation harness exited with ${String(code)}.\n${stderr}`));
          return;
        }
        resolveOutput({ stdout, stderr });
      });
    });

    const marker = "SIDEBAR_RENDER_RESULT:";
    const resultLine = output.stdout.split("\n").find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error("Electron render isolation harness produced no result.\n" + output.stderr);
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe("sidebar row render isolation", () => {
  it("re-renders one row for one session's running change and skips unrelated parent renders", async () => {
    const result = await runRenderedHarness();

    // Every listed row rendered once on mount; this also proves the counter sees rows.
    expect(result.mount.rows).toBe(12);
    expect(result.mount.SessionRow, `component names seen: ${result.mount.seen.join(", ")}`).toBe(result.mount.rows);
    // The sidebar itself settles through its own state (PR polling, layout
    // capture); the rows do not follow those internal passes.
    expect(result.mount.Sidebar).toBeGreaterThanOrEqual(1);
    expect(result.rowsForChangedSession).toBe(1);

    // A parent render with the same inputs does not reach the memoized sidebar.
    expect(result.afterParentRender).toMatchObject({ Sidebar: 0, SessionRow: 0 });

    // One session starts running: the sidebar renders once and only that row.
    expect(result.afterRunningChange.runningRows).toEqual(["session-b-2"]);
    expect(result.afterRunningChange.Sidebar).toBeGreaterThanOrEqual(1);
    expect(result.afterRunningChange.SessionRow).toBe(result.rowsForChangedSession);
    expect(result.afterRunningCleared.runningRows).toEqual([]);
    expect(result.afterRunningCleared.SessionRow).toBe(result.rowsForChangedSession);

    // A fresh listing array with the same session objects (what the store hands
    // over when a refresh changed nothing) re-renders no row.
    expect(result.afterSameSessionsNewArray.Sidebar).toBeGreaterThanOrEqual(1);
    expect(result.afterSameSessionsNewArray.SessionRow).toBe(0);
    // One replaced session object re-renders that row alone.
    expect(result.afterOneSessionReplaced.Sidebar).toBeGreaterThanOrEqual(1);
    expect(result.afterOneSessionReplaced.SessionRow).toBe(1);
  }, 60_000);
});
