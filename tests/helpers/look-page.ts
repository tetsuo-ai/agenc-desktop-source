import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const repo = resolve(import.meta.dirname, "../..");
const electron = createRequire(import.meta.url)("electron") as string;

/** The root classes the app sets for each theme with the chat look on. */
export const LOOK_THEMES = {
  light: "platform-mac tl-motion tl-look",
  dark: "platform-mac theme-dark tl-motion tl-look",
  glass: "platform-mac theme-glass theme-dark tl-motion tl-look",
  glassLight: "platform-mac theme-glass tl-motion tl-look",
} as const;

/**
 * Renders a fixture with the app's stylesheets and the chat look's in an offscreen Electron window, and
 * reads what its `window.measure()` returns under each set of root classes. The fixture is JSX bundled from
 * the repository root: it imports what it draws and sets `window.measure`.
 *
 * With `widths`, the window's page is made each of those widths in turn (so the stylesheets' own width
 * queries apply) and measured at each: the results are then keyed "<theme> <width>", as "light 380".
 *
 * An offscreen window has no focus, so `:focus` matches nothing in it. With `focused` its page believes it has.
 */
export async function measureInLook<T>(fixture: string, themes: Readonly<Record<string, string>> = LOOK_THEMES,
  options: { disableSecureStorage?: boolean; widths?: readonly number[]; height?: number; focused?: boolean } = {}): Promise<Record<string, T>> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-look-page-"));
  try {
    await build({
      stdin: { contents: String.raw`
        import './src/renderer/styles.css';
        import './src/renderer/motion.css';
        import './src/renderer/src/look/tokens.css';
        import './src/renderer/src/look/prose.css';
        import './src/renderer/src/look/turn.css';
        import './src/renderer/src/look/composer.css';
        import './src/renderer/src/look/frame.css';
        import './src/renderer/src/look/lead.css';
        window.agenc = new Proxy({ timeline: true, platform: 'darwin' }, { get: (target, key) => key in target ? target[key] : () => Promise.resolve(null) });
        ${fixture}
      `, resolveDir: repo, loader: "jsx", sourcefile: "look-page-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "page.js"), logLevel: "silent",
      loader: { ".worklet.js": "file", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="page.css"></head><body><div id="root"></div><script src="page.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const { app, BrowserWindow, Menu, safeStorage } = require("electron");
      if (process.env.LOOK_PAGE_CUSTODY === "off") Object.defineProperty(safeStorage, "isEncryptionAvailable", { value: () => false });
      app.setPath("userData", process.env.LOOK_PAGE_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        Menu.setApplicationMenu(null);
        const win = new BrowserWindow({ width: 900, height: 700, show: false, webPreferences: { sandbox: true, contextIsolation: true, offscreen: true, backgroundThrottling: false } });
        win.webContents.session.webRequest.onBeforeRequest((request, cb) => cb({ cancel: /^(https?|wss?|agenc-media):/i.test(request.url) }));
        const js = source => win.webContents.executeJavaScript("(async () => {" + source + "})()", true);
        try {
          await win.loadFile(process.env.LOOK_PAGE_HTML);
          if (process.env.LOOK_PAGE_FOCUSED === "yes") {
            win.webContents.debugger.attach("1.3");
            await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
          }
          const out = {};
          const widths = JSON.parse(process.env.LOOK_PAGE_WIDTHS || "null");
          for (const [name, classes] of Object.entries(JSON.parse(process.env.LOOK_PAGE_THEMES))) {
            for (const width of widths ?? [null]) {
              if (width !== null) {
                // The page takes the new width on a later frame: wait for it, so the width queries have run.
                win.setContentSize(width, ${options.height ?? 700});
                await js("for (let frame = 0; frame < 120 && window.innerWidth !== " + width + "; frame++) await new Promise(done => requestAnimationFrame(done));"
                  + "if (window.innerWidth !== " + width + ") throw new Error('The page is ' + window.innerWidth + 'px wide, not " + width + "px.');");
              }
              // The theme's colours ease in (a card's background has a transition): measure once they have.
              out[width === null ? name : name + " " + width] = await js("document.documentElement.className = " + JSON.stringify(classes) + "; await document.fonts.ready;"
                + "await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));"
                + "await Promise.all(document.getAnimations().filter(animation => animation.timeline === document.timeline).map(animation => animation.finished.catch(() => {}))); return window.measure();");
            }
          }
          await new Promise(done => process.stdout.write("RESULT:" + JSON.stringify(out) + "\n", done));
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error)); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [...(process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY ? ["--ozone-platform=headless", "--ozone-override-screen-size=1600,1200", "--no-sandbox"] : []), join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_RUN_AS_NODE: "",
        LOOK_PAGE_CUSTODY: options.disableSecureStorage ? "off" : "default", LOOK_PAGE_PROFILE: join(directory, "profile"), LOOK_PAGE_HTML: join(directory, "index.html"), LOOK_PAGE_THEMES: JSON.stringify(themes),
        LOOK_PAGE_WIDTHS: JSON.stringify(options.widths ?? null), LOOK_PAGE_FOCUSED: options.focused ? "yes" : "" },
      stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 50_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`Look page exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    if (marker < 0) throw new Error(`No look page result\n${output}`);
    return JSON.parse(output.slice(marker + 7).split("\n")[0]!) as Record<string, T>;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
