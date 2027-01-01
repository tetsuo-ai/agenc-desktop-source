import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

const renderer = String.raw`
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { App } from "./src/renderer/src/App";
  import { installDevMock } from "./src/renderer/src/devMock";
  import "./src/renderer/styles.css";
  installDevMock();
  const api = window.agenc;
  api.timeline = true;
  api.platform = "darwin";
  api.workspaceTrusted = async () => true;
  localStorage.setItem("agenc-desktop:model-choice-seen", "1");
  localStorage.setItem("agenc-desktop:session-meta", JSON.stringify({"mock-session-1": {title:"Notes", pinned:true}}));
  window.__mockMarketStatus("starting");
  const calls = window.calls = { browser: [], panel: 0, methods: [], chat: false, offline: false };
  const show = api.browserShow;
  api.browserShow = (visible, source) => {
    if (visible) calls.browser.push(source);
    return show(visible);
  };
  const state = api.marketState;
  api.marketState = panel => { if (panel) calls.panel++; return state(panel); };
  const call = api.marketCall;
  api.marketCall = (method, ...args) => { calls.methods.push(method); return call(method, ...args); };
  const q = window.q = selector => document.querySelector(selector);
  new MutationObserver(() => {
    if (q(".composer")) calls.chat = true;
    if (q(".market-workspace")?.textContent.includes("Offline")) calls.offline = true;
  }).observe(document.body, {subtree:true, childList:true, characterData:true});
  window.typeText = text => {
    const box = q(".composer textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, text);
    box.dispatchEvent(new Event("input", {bubbles:true}));
  };
  window.market = () => [...document.querySelectorAll(".side-primary-item")].find(b => b.textContent.startsWith("Market")).click();
  createRoot(q("#root")).render(<App/>);
`;

const main = String.raw`
  import { app, BrowserWindow } from "electron";
  import { join } from "node:path";
  import assert from "node:assert/strict";
  import { saveBeforeExit } from "./src/main/saveBeforeExit";
  app.setPath("userData", join(__dirname, "profile"));
  app.on("window-all-closed", () => {});
  app.whenReady().then(async () => {
    let win;
    const open = async () => {
      win = new BrowserWindow({width:1400, height:900, show:false,
        webPreferences:{sandbox:true, contextIsolation:true, backgroundThrottling:false, offscreen:true}});
      win.webContents.session.webRequest.onBeforeRequest((r, cb) => cb({cancel:/^(https?|wss?):/i.test(r.url)}));
      await win.loadFile(join(__dirname, "index.html"));
    };
    const js = source => win.webContents.executeJavaScript("(() => { " + source + " })()", true);
    const wait = async condition => {
      for (let i=0; i<300; i++) {
        if (await js("return !!(" + condition + ")")) return;
        await new Promise(done => setTimeout(done, 20));
      }
      throw Error("Missing " + condition + " " + await js("return document.body.innerText.slice(-400)"));
    };
    const click = async selector => {
      const element = "q(" + JSON.stringify(selector) + ")";
      await wait(element);
      await js(element + ".click()");
    };
    const chat = '[data-session-id="mock-session-1"] .session-item-main';
    const browser = '[aria-label="Open the browser"]';
    const terminal = '[aria-label="Open a terminal"]';
    try {
      await open();
      await wait('q(".composer textarea")');
      await js('typeText("New question"); market()');
      await wait('q(".market-workspace") && calls.panel');
      const pressed = await js("return calls");
      assert.equal(pressed.offline, false);
      await click(".side-primary-new-session");
      await wait('q(".composer textarea")?.value === "New question"');
      await click(chat);
      await wait('q(".session-item.active") && q(".composer textarea")?.value === ""');
      await click(browser);
      await click('[title="Widen the panel"]');
      await click(terminal);
      await wait('q(".side-divider")');
      await js('q(".side-divider").dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}))');
      await wait('q(".side-divider").getAttribute("aria-valuenow") === "15"');
      await js('typeText("Final words"); market()');
      // Deliberately skip unload, like the app.exit path.
      await saveBeforeExit(win.webContents);
      win.destroy();
      await open();
      await wait('q(".market-workspace") && calls.panel');
      const restored = await js("return calls");
      assert.deepEqual(restored, {...pressed, chat:false, browser:[]});
      await click(chat);
      await wait('q(".composer textarea")?.value === "Final words"');
      await click(browser);
      await click(terminal);
      await wait('q(".side-stack.wide .side-divider")?.getAttribute("aria-valuenow") === "15"');
      assert.deepEqual(await js("return calls.browser"), ["toolbar"]);
      await click(".side-primary-new-session");
      await wait('q(".composer textarea")?.value === "New question"');
      console.log("WINDOW RESTORED");
    } catch (error) { console.error(error); process.exitCode = 1; }
    finally { win?.destroy(); app.quit(); }
  });
`;

it("reopens Market directly and restores both drafts and the pane layout in a new window", async () => {
  const dir = await mkdtemp(join(tmpdir(), "remember-window-"));
  try {
    await build({
      stdin: { contents: renderer, resolveDir: repo, loader: "jsx" }, platform: "browser", bundle: true,
      define: { "import.meta.env.DEV": "true" }, outfile: join(dir, "renderer.js"),
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl", ".worklet.js": "file" },
    });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await build({ stdin: { contents: main, resolveDir: repo }, bundle: true, platform: "node", external: ["electron"], outfile: join(dir, "main.cjs") });
    const flags = process.platform === "linux" ? ["--ozone-platform=headless", "--ozone-override-screen-size=1600,1200", "--no-sandbox"] : [];
    const { stdout } = await promisify(execFile)(electronPath, [...flags, "--disable-gpu", join(dir, "main.cjs")],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, timeout: 45000, killSignal: "SIGKILL" });
    expect(stdout).toContain("WINDOW RESTORED");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60000);
