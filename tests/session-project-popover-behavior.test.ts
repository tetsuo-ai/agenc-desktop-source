import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface Geometry {
  readonly width: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly expectedLeft: number;
  readonly expectedTop: number;
  readonly noHorizontalScroll: boolean;
  readonly titleTruncated: boolean;
  readonly pathTruncated: boolean;
}

interface Appearance {
  readonly theme: string;
  readonly width: number;
  readonly padding: string;
  readonly radius: string;
  readonly background: string;
  readonly backdrop: string;
  readonly titleSize: string;
  readonly metadataSize: string;
  readonly pathSize: string;
  readonly actionSizes: readonly string[];
  readonly rowHeights: readonly number[];
  readonly iconSizes: readonly { width: number; height: number }[];
  readonly folderBackground: string;
  readonly folderBorder: string;
  readonly folderShadow: string;
  readonly titleContrast: number;
  readonly metadataContrast: number;
  readonly pathContrast: number;
  readonly actionContrasts: readonly number[];
  readonly selectablePath: string;
}

interface HarnessResult {
  readonly behavior: Record<string, unknown>;
  readonly appearances: readonly Appearance[];
  readonly shortAppearances: readonly Appearance[];
  readonly native: {
    readonly pointer: { readonly open: boolean; readonly dialogFocused: boolean; readonly dialogOutlineWidth: string; readonly firstFocused: boolean; readonly firstOutlineWidth: string; readonly firstBackground: string };
    readonly pointerTabFocused: string;
    readonly resizeFocused: string;
    readonly keyboard: { readonly focused: string; readonly outlineWidth: string; readonly outlineColor: string };
    readonly tabFocused: string;
    readonly shiftTabFocused: string;
    readonly escape: { readonly closed: boolean; readonly triggerFocused: boolean };
  };
  readonly rightEdge: Geometry;
  readonly narrow: Geometry;
  readonly reducedMotion: { readonly animationName: string; readonly actionTransitions: readonly string[]; readonly actionTransitionProperties: readonly string[] };
  readonly captureDirectory: string;
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runPopoverHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-project-popover-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");
  const captureDirectory = await mkdtemp(join(tmpdir(), "agenc-project-popover-captures-"));

  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { SessionView } from "./src/renderer/src/components/SessionView.tsx";

          const project = "a-project-with-a-deliberately-long-name-for-truncation-checks";
          const cwd = "/Users/demo/workspaces/a-long-parent-directory/" + project;
          const calls = { copy: [], reveal: [], context: 0, closeSessionMenu: 0 };
          window.agenc = {
            clipboardWrite: async (path) => { calls.copy.push(path); },
            revealFolder: async (path) => { calls.reveal.push(path); },
          };
          const noop = () => {};
          const props = {
            session: { sessionId: "popover-test", cwd, status: "idle" },
            headerHost: document.getElementById("header-host"),
            items: [], running: false, model: null, daemonOffline: false, queued: [],
            onQueueSteer: noop, onQueueEdit: noop, onQueueRemove: noop,
            onQueueSideChat: noop, onQueueDisable: noop, onQueueReorder: noop,
            onSend: () => true, onRetry: () => true, onStop: noop,
            onOpenSessionContext: () => { calls.context += 1; },
            onCloseSessionMenu: () => { calls.closeSessionMenu += 1; },
            projectTaskCount: 3, projectActiveCount: 1,
          };
          const root = createRoot(document.getElementById("root"));
          const render = (extra = {}) => flushSync(() =>
            root.render(React.createElement(SessionView, { ...props, ...extra })),
          );
          render();

          const settle = async () => {
            for (let frame = 0; frame < 4; frame += 1) {
              await new Promise((resolve) => requestAnimationFrame(resolve));
            }
          };
          const text = (node) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
          const trigger = () => document.querySelector(".session-title-btn");
          const menu = () => document.getElementById("session-project-popover");
          const actions = () => Array.from(menu().querySelectorAll(".session-project-actions button"));
          let openAttempt = 0;
          const open = async () => {
            openAttempt += 1;
            trigger().focus();
            trigger().click();
            await settle();
            if (!menu()) throw new Error("Project popover did not open on attempt " + openAttempt +
              "; expanded=" + trigger().getAttribute("aria-expanded"));
          };
          const escape = async () => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await settle();
          };
          const contrast = (foreground, background) => {
            const channels = (color) => color.match(/[\d.]+/g).map(Number);
            const bg = channels(background);
            const fg = channels(foreground);
            const alpha = fg[3] ?? 1;
            const luminance = (rgb) => rgb.slice(0, 3).map((value) => {
              const channel = value / 255;
              return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
            const foregroundLuminance = luminance(fg.slice(0, 3).map((value, index) =>
              value * alpha + bg[index] * (1 - alpha),
            ));
            const backgroundLuminance = luminance(bg);
            return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
              (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
          };
          const geometry = () => {
            const popup = menu();
            const rect = popup.getBoundingClientRect();
            const anchor = trigger().getBoundingClientRect();
            const truncated = (selector) => {
              const node = popup.querySelector(selector);
              const style = getComputedStyle(node);
              return node.scrollWidth > node.clientWidth && style.textOverflow === "ellipsis" &&
                style.whiteSpace === "nowrap" && style.overflowX === "hidden";
            };
            return {
              width: rect.width, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
              viewportWidth: innerWidth, viewportHeight: innerHeight,
              expectedLeft: Math.max(12, Math.min(anchor.left, innerWidth - rect.width - 12)),
              expectedTop: Math.max(12, Math.min(anchor.bottom + 6, innerHeight - rect.height - 12)),
              noHorizontalScroll: popup.scrollWidth <= popup.clientWidth,
              titleTruncated: truncated(".session-project-copy strong"),
              pathTruncated: truncated(".session-project-path > span"),
            };
          };
          const appearance = async (theme) => {
            document.documentElement.className = "platform-mac " + theme;
            await settle();
            const popup = menu();
            await Promise.all(popup.getAnimations({ subtree: true }).map((animation) =>
              animation.finished.catch(() => {}),
            ));
            const style = getComputedStyle(popup);
            const title = getComputedStyle(popup.querySelector(".session-project-copy strong"));
            const metadata = getComputedStyle(popup.querySelector(".session-project-copy > span"));
            const path = getComputedStyle(popup.querySelector(".session-project-path > span"));
            const folder = getComputedStyle(popup.querySelector(".session-project-folder"));
            return {
              theme, width: popup.getBoundingClientRect().width,
              padding: style.padding, radius: style.borderRadius,
              background: style.backgroundColor, backdrop: style.backdropFilter,
              titleSize: title.fontSize, metadataSize: metadata.fontSize, pathSize: path.fontSize,
              actionSizes: actions().map((button) => getComputedStyle(button).fontSize),
              rowHeights: actions().map((button) => button.getBoundingClientRect().height),
              iconSizes: Array.from(popup.querySelectorAll("svg")).map((icon) => {
                const rect = icon.getBoundingClientRect();
                return { width: rect.width, height: rect.height };
              }),
              folderBackground: folder.backgroundColor, folderBorder: folder.borderWidth, folderShadow: folder.boxShadow,
              titleContrast: contrast(title.color, style.backgroundColor),
              metadataContrast: contrast(metadata.color, style.backgroundColor),
              pathContrast: contrast(path.color, style.backgroundColor),
              actionContrasts: actions().map((button) => contrast(getComputedStyle(button).color, style.backgroundColor)),
              selectablePath: path.userSelect,
            };
          };

          window.__PROJECT_POPOVER_HARNESS = {
            async behavior() {
              await open();
              const initial = {
                role: menu().getAttribute("role"), label: menu().getAttribute("aria-label"),
                hasPopup: trigger().getAttribute("aria-haspopup"),
                expanded: trigger().getAttribute("aria-expanded"),
                controls: trigger().getAttribute("aria-controls"),
                portal: menu().parentElement === document.body,
                focus: text(document.activeElement),
                actions: actions().map(text),
                metadata: text(menu().querySelector(".session-project-copy > span")),
                path: text(menu().querySelector(".session-project-path > span")),
                fullPath: menu().querySelector(".session-project-path").title,
              };
              const copy = actions()[2];
              copy.focus();
              copy.click();
              await settle();
              const copied = {
                calledWithFullPath: calls.copy.length === 1 && calls.copy[0] === cwd,
                stillOpen: menu() !== null, label: text(copy),
                live: copy.querySelector("span").getAttribute("aria-live"),
              };
              await new Promise((resolve) => setTimeout(resolve, 1250));
              await settle();
              const copyLabelRestored = text(copy) === "Copy path";
              await escape();
              const escaped = {
                closed: menu() === null, focusRestored: document.activeElement === trigger(),
                expanded: trigger().getAttribute("aria-expanded"),
              };
              await open();
              actions()[0].click();
              await settle();
              const context = calls.context === 1 && menu() === null;
              await open();
              actions()[1].click();
              await settle();
              const reveal = calls.reveal.length === 1 && calls.reveal[0] === cwd && menu() === null;
              await open();
              document.getElementById("outside").focus();
              // A hidden native window updates activeElement without always
              // delivering focusin; dispatch the same bubbling browser event.
              document.getElementById("outside").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
              await settle();
              const outsideFocus = menu() === null;
              await open();
              document.getElementById("outside").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
              await settle();
              const outsidePointer = menu() === null;
              await open();
              trigger().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
              trigger().click();
              await settle();
              const triggerToggle = menu() === null;
              await open();
              render({ sessionMenuOpen: true });
              await settle();
              const closesForSessionMenu = menu() === null;
              render();
              await settle();
              await open();
              render({ session: { ...props.session, sessionId: "another-session" } });
              await settle();
              const closesForSessionChange = menu() === null;
              render();
              await settle();
              await open();
              return {
                initial, copied, copyLabelRestored, escaped, context, reveal,
                outsideFocus, outsidePointer, triggerToggle, closesForSessionMenu,
                closesForSessionChange, closesOtherMenuOnOpen: calls.closeSessionMenu > 0,
              };
            },
            appearance,
            async prepareNative() {
              if (menu()) await escape();
              trigger().focus();
              await settle();
            },
            triggerPoint() {
              const rect = trigger().getBoundingClientRect();
              return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
            },
            async pointerResult() {
              await settle();
              const first = actions()[0];
              const style = getComputedStyle(first);
              return { open: menu() !== null, dialogFocused: document.activeElement === menu(),
                dialogOutlineWidth: getComputedStyle(menu()).outlineWidth, firstFocused: document.activeElement === first,
                firstOutlineWidth: style.outlineWidth, firstBackground: style.backgroundColor };
            },
            async resizeFocusResult() {
              const host = document.getElementById("header-host");
              host.style.left = "48px";
              window.dispatchEvent(new Event("resize"));
              await settle();
              const focused = text(document.activeElement);
              host.style.left = "24px";
              window.dispatchEvent(new Event("resize"));
              await settle();
              return focused;
            },
            async keyboardResult() {
              await settle();
              const style = getComputedStyle(document.activeElement);
              return { focused: text(document.activeElement), outlineWidth: style.outlineWidth, outlineColor: style.outlineColor };
            },
            async focusedText() { await settle(); return text(document.activeElement); },
            async closedResult() {
              await settle();
              return { closed: menu() === null, triggerFocused: document.activeElement === trigger() };
            },
            async reducedMotionResult() {
              await settle();
              return { animationName: getComputedStyle(menu()).animationName,
                actionTransitions: actions().map(button => getComputedStyle(button).transitionDuration),
                actionTransitionProperties: actions().map(button => getComputedStyle(button).transitionProperty) };
            },
            async sample(kind) {
              if (menu()) await escape();
              const short = kind === "short";
              render({ session: { ...props.session, sessionId: short ? "short-project" : "long-project",
                cwd: short ? "/Users/demo/Downloads/research dog" : cwd },
                projectTaskCount: short ? 15 : 3, projectActiveCount: short ? 0 : 1 });
              await settle();
            },
            async atEdge() {
              const host = document.getElementById("header-host");
              host.style.left = "calc(100vw - 140px)";
              host.style.top = "calc(100vh - 60px)";
              host.style.width = "120px";
              window.dispatchEvent(new Event("resize"));
              await settle();
              await Promise.all(menu().getAnimations({ subtree: true }).map(animation =>
                animation.finished.catch(() => {}),
              ));
              return geometry();
            },
          };
        `,
        resolveDir: repoRoot,
        sourcefile: "project-popover-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      // Components import the agents' PNG logos, SVG icons and fonts, as in the other UI tests.
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      logLevel: "silent",
      plugins: [{
        name: "isolate-session-header",
        setup(builder) {
          // Keep SessionView and its header real; unrelated transcript and
          // composer effects are outside this focused regression's scope.
          builder.onResolve({ filter: /^\.\/(Transcript|Composer|QueuedMessages|TodoCard|GitRail)\.js$/ }, (args) => {
            if (!args.importer.endsWith("/SessionView.tsx")) return undefined;
            return { path: args.path, namespace: "header-child" };
          });
          builder.onLoad({ filter: /.*/, namespace: "header-child" }, () => ({
            contents: "export const Transcript = () => null; export const Composer = () => null; export const QueuedMessages = () => null; export const TodoCard = () => null; export const GitRail = () => null; export const latestTodos = () => []; export const checklistWrittenInLatestTurn = () => false; export const visibleUserMessageFrom = (text) => ({ text });",
            loader: "js",
          }));
        },
      }],
    });

    await writeFile(htmlPath, `<!doctype html><html class="platform-mac"><head>
      <link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}">
      <style>#header-host { position: fixed; left: 24px; top: 24px; width: 340px; }
      #outside { position: fixed; left: 12px; bottom: 12px; }</style>
      </head><body><div id="header-host"></div><div id="root"></div>
      <button id="outside">Outside</button><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`, "utf8");
    await writeFile(mainPath, String.raw`
      const { app, BrowserWindow } = require("electron");
      const { writeFile } = require("node:fs/promises");
      const { join } = require("node:path");
      app.setPath("userData", process.env.PROJECT_POPOVER_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const win = new BrowserWindow({
          width: 1000, height: 700, show: false,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
        });
        const js = (expression) => win.webContents.executeJavaScript("(async () => " + expression + ")()", true);
        const key = async (keyCode, modifiers = []) => {
          win.webContents.focus();
          win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
          await js("window.__PROJECT_POPOVER_HARNESS.focusedText()");
        };
        const clickTrigger = async () => {
          const point = await js("window.__PROJECT_POPOVER_HARNESS.triggerPoint()");
          win.webContents.sendInputEvent({ type: "mouseMove", ...point });
          win.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
          win.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
          await js("window.__PROJECT_POPOVER_HARNESS.focusedText()");
        };
        const capture = async (name, narrow = false) => {
          await new Promise(resolve => setTimeout(resolve, 220));
          const image = narrow ? await win.webContents.capturePage() :
            await win.webContents.capturePage({ x: 0, y: 0, width: 400, height: 340 });
          await writeFile(join(process.env.PROJECT_POPOVER_CAPTURES, name + ".png"), image.toPNG());
        };
        try {
          await win.loadFile(process.env.PROJECT_POPOVER_HTML);
          const behavior = await win.webContents.executeJavaScript("(async () => window.__PROJECT_POPOVER_HARNESS.behavior())()", true);
          const appearances = [];
          for (const theme of ["", "theme-dark", "theme-glass", "theme-glass theme-dark"]) {
            appearances.push(await win.webContents.executeJavaScript(
              "(async () => window.__PROJECT_POPOVER_HARNESS.appearance(" + JSON.stringify(theme) + "))()", true,
            ));
          }
          await capture("long-labels-dark");
          await js("window.__PROJECT_POPOVER_HARNESS.prepareNative()");
          await clickTrigger();
          const pointer = await js("window.__PROJECT_POPOVER_HARNESS.pointerResult()");
          await key("Tab");
          const pointerTabFocused = await js("window.__PROJECT_POPOVER_HARNESS.focusedText()");
          await key("Tab");
          const resizeFocused = await js("window.__PROJECT_POPOVER_HARNESS.resizeFocusResult()");
          await key("Escape");
          await key("Space");
          const keyboard = await js("window.__PROJECT_POPOVER_HARNESS.keyboardResult()");
          await capture("keyboard-focus-dark");
          await key("Tab");
          const tabFocused = await js("window.__PROJECT_POPOVER_HARNESS.focusedText()");
          await key("Tab", ["shift"]);
          const shiftTabFocused = await js("window.__PROJECT_POPOVER_HARNESS.focusedText()");
          await key("Escape");
          const escaped = await js("window.__PROJECT_POPOVER_HARNESS.closedResult()");
          const native = { pointer, pointerTabFocused, resizeFocused, keyboard, tabFocused, shiftTabFocused, escape: escaped };
          await js("window.__PROJECT_POPOVER_HARNESS.sample('short')");
          const shortAppearances = [];
          for (const theme of ["", "theme-dark", "theme-glass", "theme-glass theme-dark"]) {
            await clickTrigger();
            shortAppearances.push(await js("window.__PROJECT_POPOVER_HARNESS.appearance(" + JSON.stringify(theme) + ")"));
            await capture("research-dog-" + (theme || "light").replaceAll(" ", "-"));
            await key("Escape");
          }
          await js("window.__PROJECT_POPOVER_HARNESS.sample('long')");
          await clickTrigger();
          const rightEdge = await win.webContents.executeJavaScript("(async () => window.__PROJECT_POPOVER_HARNESS.atEdge())()", true);
          win.setContentSize(250, 220);
          const narrow = await win.webContents.executeJavaScript("(async () => window.__PROJECT_POPOVER_HARNESS.atEdge())()", true);
          await capture("narrow-long-labels-dark", true);
          win.webContents.debugger.attach("1.3");
          await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "reduce" }],
          });
          const reducedMotion = await js("window.__PROJECT_POPOVER_HARNESS.reducedMotionResult()");
          process.stdout.write("PROJECT_POPOVER_RESULT:" + JSON.stringify({ behavior, appearances, shortAppearances, native, rightEdge, narrow, reducedMotion,
            captureDirectory: process.env.PROJECT_POPOVER_CAPTURES }) + "\n");
          app.quit();
        } catch (error) {
          process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
          app.exit(1);
        }
      });
    `, "utf8");

    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PROJECT_POPOVER_PROFILE: profilePath, PROJECT_POPOVER_HTML: htmlPath,
          PROJECT_POPOVER_CAPTURES: captureDirectory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Project popover harness timed out.\n${stderr}`));
      }, 20_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error(`Project popover harness exited with ${String(code)}.\n${stderr}`));
        else resolveOutput(stdout);
      });
    });
    const marker = "PROJECT_POPOVER_RESULT:";
    const line = output.split("\n").find((entry) => entry.startsWith(marker));
    if (line === undefined) throw new Error(`Missing project popover harness result.\n${output}`);
    return JSON.parse(line.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

// Match the other native-focus Electron harnesses: headless Linux does not
// reliably synthesize the same focus behavior as the desktop application.
describe.skipIf(process.platform === "linux")("rendered session project popover", () => {
  it("keeps compact neutral styling, accessible actions, and viewport bounds", async () => {
    const result = await runPopoverHarness();
    const project = "a-project-with-a-deliberately-long-name-for-truncation-checks";
    const cwd = `/Users/demo/workspaces/a-long-parent-directory/${project}`;

    expect(result.behavior).toEqual({
      initial: {
        role: "dialog", label: `Project details for ${project}`, hasPopup: "dialog",
        expanded: "true", controls: "session-project-popover", portal: true,
        focus: "Session context", actions: ["Session context", "Show in file manager", "Copy path"],
        metadata: "3 tasks · 1 active", path: `~/workspaces/a-long-parent-directory/${project}`, fullPath: cwd,
      },
      copied: { calledWithFullPath: true, stillOpen: true, label: "Copied", live: "polite" },
      copyLabelRestored: true,
      escaped: { closed: true, focusRestored: true, expanded: "false" },
      context: true, reveal: true, outsideFocus: true, outsidePointer: true, triggerToggle: true,
      closesForSessionMenu: true, closesForSessionChange: true, closesOtherMenuOnOpen: true,
    });

    expect(result.appearances).toHaveLength(4);
    expect(result.shortAppearances).toHaveLength(4);
    for (const appearance of [...result.appearances, ...result.shortAppearances]) {
      expect(appearance.width, appearance.theme).toBeCloseTo(256, 0);
      expect(appearance.padding).toBe("8px");
      expect(appearance.radius).toBe("12px");
      expect(appearance.background).toBe(appearance.theme.includes("theme-dark") ? "rgb(28, 28, 31)" : "rgb(247, 247, 248)");
      expect(appearance.backdrop).toBe("none");
      expect(appearance.titleSize).toBe("12px");
      expect(appearance.metadataSize).toBe("11px");
      expect(appearance.pathSize).toBe("11px");
      expect(appearance.actionSizes).toEqual(["12px", "12px", "12px"]);
      for (const height of appearance.rowHeights) expect(height).toBeCloseTo(28, 0);
      expect(appearance.iconSizes.length).toBeGreaterThanOrEqual(4);
      for (const size of appearance.iconSizes) {
        expect(size.width).toBeCloseTo(14, 0);
        expect(size.height).toBeCloseTo(14, 0);
      }
      expect(appearance.folderBackground).toBe("rgba(0, 0, 0, 0)");
      expect(appearance.folderBorder).toBe("0px");
      expect(appearance.folderShadow).toBe("none");
      expect(appearance.selectablePath).toBe("text");
      for (const ratio of [appearance.titleContrast, appearance.metadataContrast, appearance.pathContrast, ...appearance.actionContrasts]) {
        expect(ratio, `text contrast in ${appearance.theme || "light"}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    expect(result.native.pointer).toEqual({ open: true, dialogFocused: true, dialogOutlineWidth: "0px", firstFocused: false,
      firstOutlineWidth: "0px", firstBackground: "rgba(0, 0, 0, 0)" });
    expect(result.native.pointerTabFocused).toBe("Session context");
    expect(result.native.resizeFocused).toBe("Show in file manager");
    expect(result.native.keyboard.focused).toBe("Session context");
    expect(result.native.keyboard.outlineWidth).toBe("1px");
    expect(result.native.keyboard.outlineColor).not.toBe("rgb(0, 0, 0)");
    expect(result.native.tabFocused).toBe("Show in file manager");
    expect(result.native.shiftTabFocused).toBe("Session context");
    expect(result.native.escape).toEqual({ closed: true, triggerFocused: true });

    for (const geometry of [result.rightEdge, result.narrow]) {
      expect(geometry.width).toBeCloseTo(Math.min(256, geometry.viewportWidth - 24), 0);
      expect(geometry.left).toBeGreaterThanOrEqual(11.5);
      expect(geometry.top).toBeGreaterThanOrEqual(11.5);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth - 11.5);
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight - 11.5);
      expect(geometry.left).toBeCloseTo(geometry.expectedLeft, 0);
      expect(geometry.top).toBeCloseTo(geometry.expectedTop, 0);
      expect(geometry.noHorizontalScroll).toBe(true);
      expect(geometry.titleTruncated).toBe(true);
      expect(geometry.pathTruncated).toBe(true);
    }
    expect(result.reducedMotion.animationName).toBe("none");
    expect(result.reducedMotion.actionTransitionProperties).toEqual(["none", "none", "none"]);
    // The shared reduced-motion reset sets a 0.01ms !important duration,
    // even when this component has no transition property to animate.
    for (const duration of result.reducedMotion.actionTransitions) expect(parseFloat(duration)).toBeLessThanOrEqual(0.001);
    process.stdout.write(`Project popover captures: ${result.captureDirectory}\n`);
  }, 25_000);
});
