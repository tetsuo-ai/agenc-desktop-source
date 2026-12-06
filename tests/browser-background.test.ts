import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { it } from "vitest";

const electronPath = createRequire(import.meta.url)("electron") as string;

const page = `<!doctype html><title>Loading local page</title><p>Loading</p>
  <script>
    window.animationFrames = 0;
    window.ticks = 0;
    setInterval(() => window.ticks++, 10);
    requestAnimationFrame(function countFrame() {
      window.animationFrames++;
      requestAnimationFrame(countFrame);
    });
    requestAnimationFrame(() => {
      document.querySelector("p").textContent = "First frame";
      setTimeout(() => requestAnimationFrame(() => {
        document.querySelector("p").textContent = "Local page ready";
        document.title = "Local page ready";
      }), 350);
    });
  </script>`;

const harness = String.raw`
  const assert = require("node:assert/strict");
  const { EventEmitter, once } = require("node:events");
  const { createServer } = require("node:http");
  const { join } = require("node:path");
  const { setTimeout: sleep } = require("node:timers/promises");
  const { app, BrowserWindow } = require("electron");
  app.setPath("userData", join(__dirname, "profile"));
  const { BrowserPane } = require("./browser-pane.cjs");

  let releaseLoad;
  const server = createServer((request, response) => {
    if (request.url === "/hold") {
      releaseLoad = () => response.end();
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end(${JSON.stringify(page)} + (request.url === "/loading" ? '<img src="/hold">' : ""));
  });

  async function sample(contents) {
    const read = () => contents.mainFrame.executeJavaScript("[document.visibilityState, window.animationFrames, window.ticks]");
    const [, firstFrame, firstTick] = await read();
    await sleep(750);
    const [visibility, lastFrame, lastTick] = await read();
    return { visibility, frames: lastFrame - firstFrame, ticks: lastTick - firstTick };
  }

  async function expectThrottled(label, contents) {
    const counts = await sample(contents);
    console.log(label, counts);
    assert.equal(counts.visibility, "hidden", label);
    assert.equal(counts.frames, 0, label);
    assert.ok(counts.ticks <= 3, label + ": " + counts.ticks + " interval callbacks");
    assert.equal(contents.getBackgroundThrottling(), true, label);
  }

  async function expectRunning(label, contents) {
    const counts = await sample(contents);
    console.log(label, counts);
    assert.ok(counts.ticks >= 25, label + ": " + counts.ticks + " interval callbacks");
    assert.equal(counts.visibility, "visible", label);
    return counts;
  }

  async function waitForThrottling(contents) {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await contents.mainFrame.executeJavaScript("document.hidden")) return;
      await sleep(50);
    }
  }

  let phase = "starting Electron";
  const watchdog = setTimeout(() => {
    console.error("Browser pane timed out while " + phase);
    app.exit(1);
  }, 23_000);
  app.whenReady().then(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port + "/";
    const window = new BrowserWindow({ show: false, width: 900, height: 700,
      frame: false, transparent: process.platform === "linux",
      webPreferences: { backgroundThrottling: false } });
    await window.loadURL("about:blank");
    window.show();
    const hidden = once(window, "hide");
    window.hide();
    await hidden;
    assert.equal(window.isVisible(), false);

    const pane = new BrowserPane();
    const progress = new EventEmitter();
    pane.attach(window, state => {
      if (state.title === "Local page ready") progress.emit(state.url, state);
    });
    window.on("show", () => pane.setWindowVisible?.(true));
    window.on("hide", () => pane.setWindowVisible?.(false));
    pane.setVisible(true);
    phase = "loading the first page in the hidden window";
    const firstPage = once(progress, url + "loading");
    const navigation = pane.navigate(url + "loading");
    const [state] = await firstPage;
    assert.equal(window.isVisible(), false);
    const view = window.contentView.children.at(-1);
    const contents = view.webContents;
    assert.equal(await contents.mainFrame.executeJavaScript("document.querySelector('p').textContent"), "Local page ready");
    assert.equal(contents.isLoading(), true);
    const loadingCounts = await expectRunning("loading active tab in hidden window", contents);
    assert.ok(loadingCounts.frames >= 10, "frames during initial loading");
    releaseLoad();
    await navigation;
    await waitForThrottling(contents);
    await expectThrottled("idle active tab in hidden window", contents);

    pane.setVisible(false);
    assert.equal(window.contentView.children.includes(view), false);
    await expectThrottled("closed pane", contents);
    pane.setVisible(true);
    assert.equal(window.contentView.children.includes(view), true);
    assert.equal(pane.state.activeTabId, state.activeTabId);
    assert.equal(pane.state.title, state.title);

    const secondPage = once(progress, url + "address-bar");
    phase = "navigating from the address bar in the hidden window";
    // The shell animates the browser column and reports changing native
    // bounds while a user can already submit an address.
    let width = 32;
    const resizing = setInterval(() => {
      width = Math.min(420, width + 32);
      pane.setBounds({ x: 900 - width, y: 60, width, height: 600 });
      if (width === 420) clearInterval(resizing);
    }, 16);
    try {
      await pane.navigate(url + "address-bar");
      await secondPage;
    } finally { clearInterval(resizing); }
    assert.equal(window.isVisible(), false);

    pane.setVisible(false);
    phase = "opening an agent tab in the hidden window";
    const agentPage = once(progress, url + "agent");
    const owner = { windowId: window.id, sessionId: "browser-background", cwd: __dirname };
    const tab = await pane.openTab(owner, url + "agent");
    const [agentState] = await agentPage;
    assert.equal(agentState.activeTabId, tab.id);
    assert.equal(window.isVisible(), false);
    const agentContents = window.contentView.children.at(-1).webContents;
    await waitForThrottling(agentContents);

    // This tool starts from idle and waits for animation frames after the
    // short grace period would have passed.
    const action = pane.evaluate(
      "await new Promise(resolve => requestAnimationFrame(resolve));" +
      "await new Promise(resolve => setTimeout(resolve, 1800));" +
      "return await new Promise(resolve => requestAnimationFrame(() => resolve('frame advanced')));",
      { owner, tabId: tab.id },
    );
    phase = "driving the agent tab after it went idle";
    await sleep(200);
    const [result] = await Promise.all([
      action,
      expectRunning("agent-driven active tab in hidden window", agentContents),
      expectThrottled("inactive tab during agent work", contents),
    ]);
    assert.match(result, /frame advanced/);
    assert.equal(await agentContents.mainFrame.executeJavaScript("document.visibilityState"), "visible", "agent grace");
    await waitForThrottling(agentContents);
    await expectThrottled("agent tab after grace", agentContents);

    window.show();
    await sleep(500);
    await expectThrottled("inactive tab in shown window", contents);
    const visibleFrames = await sample(agentContents);
    assert.ok(visibleFrames.frames >= 10, "foreground frames resumed");
    assert.equal(agentContents.getBackgroundThrottling(), true);

    const destroyed = once(contents, "destroyed");
    pane.destroy();
    await destroyed;
    assert.equal(contents.isDestroyed(), true);
    clearTimeout(watchdog);
    console.log("Browser pane checks completed");
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
`;

it("keeps hidden navigation and agent work running while throttling idle or inactive pages", async () => {
  const root = await mkdtemp(join(tmpdir(), "agenc-browser-background-"));
  try {
    await build({
      entryPoints: [resolve(import.meta.dirname, "../src/main/browserPane.ts")],
      outfile: join(root, "browser-pane.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
    });
    const entry = join(root, "main.cjs");
    await writeFile(entry, harness);
    const result = await promisify(execFile)(electronPath, [entry], { timeout: 25_000 }).catch(error => {
      throw new Error(`Electron browser pane check failed.\n${error.stdout || ""}\n${error.stderr || error.message}`);
    });
    if (!result.stdout.includes("Browser pane checks completed")) {
      throw new Error(`Electron exited before the browser pane checks completed.\n${result.stdout}\n${result.stderr}`);
    }
    console.log(result.stdout.trim());
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 27_000);
