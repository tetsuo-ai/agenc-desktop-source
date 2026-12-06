// ELECTRON_OZONE_PLATFORM_HINT=headless electron --headless --no-sandbox scripts/stream-benchmark/run.cjs
// STREAM_RESULTS writes JSON. STREAM_CAPTURES saves the finished views.
// STREAM_VERIFY=1 also checks code preview, wrapped diffs and long histories.
// STREAM_HISTORY=1 measures opening a 300-turn chat and streaming turn 301.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const directory = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "agenc-stream-"));
app.setPath("userData", path.join(directory, "profile"));
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});

async function main() {
  const { createServer } = await import("vite");
  const server = await createServer({ root: path.resolve(__dirname, "../.."), configFile: false,
    cacheDir: path.join(directory, "vite"), optimizeDeps: { entries: ["scripts/stream-benchmark/index.html"] },
    esbuild: { jsx: "automatic" }, server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT ?? 0), strictPort: true }, logLevel: "error" });
  let win;
  const results = [];
  try {
    await server.listen();
    const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/scripts/stream-benchmark/index.html?timeline=1';
    await app.whenReady();
    win = new BrowserWindow({ width: 1280, height: 900, show: true,
      webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true } });
    const wc = win.webContents;
    let paints = 0;
    wc.debugger.on("message", (_e, method) => { if (method === "LayerTree.layerPainted") paints++; });
    wc.setFrameRate(60);
    wc.startPainting();
    wc.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !details.url.startsWith(new URL(url).origin + "/") && !/^(blob:|data:|about:)/.test(details.url) }));
    const js = code => wc.executeJavaScript("(async()=>{" + code + "})()");
    const metrics = async () => Object.fromEntries((await wc.debugger.sendCommand("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
    const taskMs = async () => (await metrics()).TaskDuration * 1000;
    const memory = async () => {
      await wc.debugger.sendCommand("HeapProfiler.collectGarbage");
      const renderer = app.getAppMetrics().find(metric => metric.pid === wc.getOSProcessId());
      return { heapMiB: (await metrics()).JSHeapUsedSize / 1048576, workingSetMiB: renderer.memory.workingSetSize / 1024 };
    };
    for (const name of process.env.STREAM_HISTORY === "1" ? ["history"] : ["answer", "diff"]) {
      console.error("Loading " + name);
      await win.loadURL(url);
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach("1.3");
        await wc.debugger.sendCommand("LayerTree.enable");
        await wc.debugger.sendCommand("Performance.enable", {timeDomain: "timeTicks"});
      }
      let opening;
      if (name === "history") {
        const openMs = await js('const history = await import("/scripts/stream-benchmark/long-history.js"); return history.openLongHistory()');
        opening = { openMs, opened: await memory() };
        await js('document.querySelector(".tl-fold .tl-work-head").click(); const s = document.querySelector(".transcript"); s.scrollTop = s.scrollHeight;');
      } else await js(`const until = async fn => { const end = Date.now()+30000; while (!fn()) { if(Date.now()>end) throw Error("App did not open: "+document.body.innerText.slice(0,600)); await new Promise(r=>setTimeout(r,40)); }};
        await until(()=>document.querySelector(".session-item-main"));
        document.querySelector('[data-session-id="mock-session-1"] .session-item-main').click();
        await until(()=>document.querySelector(".session-meta")); await document.fonts.ready;`);
      await new Promise(resolve => setTimeout(resolve, 500));
      if (process.env.STREAM_CPU_PROFILE) {
        await wc.debugger.sendCommand("Profiler.enable");
        await wc.debugger.sendCommand("Profiler.start");
      }
      const beforePaints = paints;
      const before = await taskMs();
      const counted = await metrics();
      const result = await js("return window.runStream(" + JSON.stringify(name) + ")");
      result.mainThreadMs = await taskMs() - before;
      // Counts do not depend on how busy the machine is; durations do.
      const after = await metrics();
      for (const key of ["RecalcStyleCount", "LayoutCount", "ScriptDuration", "RecalcStyleDuration", "LayoutDuration"]) {
        result[key] = key.endsWith("Duration") ? Math.round((after[key] - counted[key]) * 1000) : after[key] - counted[key];
      }
      result.paints = paints - beforePaints;
      if (process.env.STREAM_CPU_PROFILE) {
        const { profile } = await wc.debugger.sendCommand("Profiler.stop");
        fs.writeFileSync(process.env.STREAM_CPU_PROFILE, JSON.stringify(profile));
      }
      if (opening) {
        Object.assign(result, opening, { finished: await memory() });
        await js('if (!document.querySelector(".tl-fold.open") || document.querySelectorAll(".transcript table").length !== 300 || document.querySelectorAll(".msg-user-wrap").length !== 301) throw Error("Lost history or expanded work during the stream");');
      }
      if (result.paints < 2 || result.commits < 2) throw Error("Missing paint or commit samples " + JSON.stringify(result));
      results.push(result);
      console.log(JSON.stringify(result));
      if (process.env.STREAM_CAPTURES) {
        fs.mkdirSync(process.env.STREAM_CAPTURES, { recursive: true });
        await js('const scroller = document.querySelector(".transcript"); scroller.scrollTop = scroller.scrollHeight;');
        for (const theme of ["light", "dark", "glass"]) {
          await js('document.documentElement.classList.toggle("theme-dark", ' + (theme === "dark") + '); document.documentElement.classList.toggle("theme-glass", ' + (theme === "glass") + ');');
          await new Promise(resolve => setTimeout(resolve, 300));
          const image = await wc.capturePage();
          if (image.isEmpty()) throw Error("Empty capture");
          fs.writeFileSync(path.join(process.env.STREAM_CAPTURES, name + "-" + theme + ".png"), image.toPNG());
        }
      }
    }
    if (process.env.STREAM_VERIFY) console.log(await js(process.env.STREAM_HISTORY === "1"
      ? 'const history = await import("/scripts/stream-benchmark/long-history.js"); return history.verifyLongHistory()'
      : "return window.verifyRendering()"));
    if (process.env.STREAM_RESULTS) fs.writeFileSync(process.env.STREAM_RESULTS, JSON.stringify(results, null, 2) + "\n");
  } finally {
    win?.destroy();
    await server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
const deadline = setTimeout(() => { console.error("Streaming benchmark timed out"); app.exit(1); }, 240000);
main().then(() => { clearTimeout(deadline); app.quit(); }, error => { console.error(error); app.exit(1); });
