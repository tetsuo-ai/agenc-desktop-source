// Motion clips and frame times for AgenC Desktop's timeline build.
// ELECTRON_OZONE_PLATFORM_HINT=headless electron --headless --no-sandbox scripts/motion-capture/run.cjs
//   MOTION_ROOT    the checkout to serve (default: this one), so the same scenes run on an older build
//   MOTION_SCENES  stream,fold,cards,picker,sidebar,history-scroll
//   MOTION_THEMES  dark,light
//   MOTION_VIDEO   folder: record each scene instead (CDP screencast frames, assembled by ffmpeg into mp4)
//   MOTION_RESULTS file: frame times as JSON (recorded without the screencast running)
//   MOTION_LABEL   name prefix for the clips (before, after)
//   MOTION_REDUCED 1: emulate prefers-reduced-motion
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agenc-motion-"));
app.setPath("userData", path.join(directory, "profile"));
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});

const root = path.resolve(process.env.MOTION_ROOT ?? path.join(__dirname, "../.."));
const scenes = (process.env.MOTION_SCENES ?? "stream,fold,cards,picker,sidebar").split(",");
const themes = (process.env.MOTION_THEMES ?? "dark,light").split(",");
const label = process.env.MOTION_LABEL ?? "after";

async function main() {
  // The scenes live in this checkout; copy them into the served one when it is another.
  const sceneDir = path.join(root, "scripts/motion-capture");
  if (path.resolve(__dirname) !== sceneDir) {
    fs.mkdirSync(sceneDir, { recursive: true });
    for (const file of ["fixture.jsx", "index.html"]) fs.copyFileSync(path.join(__dirname, file), path.join(sceneDir, file));
    if (scenes.includes("history-scroll")) {
      const fixture = "scripts/stream-benchmark/long-history.js";
      fs.mkdirSync(path.dirname(path.join(root, fixture)), { recursive: true });
      fs.copyFileSync(path.join(__dirname, "../..", fixture), path.join(root, fixture));
    }
  }
  const { createServer } = await import("vite");
  const server = await createServer({ root, configFile: false, cacheDir: path.join(directory, "vite"),
    optimizeDeps: { entries: ["scripts/motion-capture/index.html"] }, esbuild: { jsx: "automatic" },
    server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT ?? 0), strictPort: true }, logLevel: "error" });
  let win;
  const results = [];
  try {
    await server.listen();
    const url = "http://127.0.0.1:" + server.httpServer.address().port + "/scripts/motion-capture/index.html?timeline=1";
    await app.whenReady();
    win = new BrowserWindow({ width: 1180, height: 780, show: true, webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true } });
    const wc = win.webContents;
    wc.setFrameRate(60);
    wc.startPainting();
    wc.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !details.url.startsWith(new URL(url).origin + "/") && !/^(blob:|data:|about:)/.test(details.url) }));
    const js = code => wc.executeJavaScript("(async()=>{" + code + "})()");
    let frames = [];
    wc.debugger.on("message", (_event, method, params) => {
      if (method !== "Page.screencastFrame") return;
      frames.push({ data: params.data, at: params.metadata.timestamp });
      wc.debugger.sendCommand("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
    });
    for (const theme of themes) for (const scene of scenes) for (const pass of process.env.MOTION_VIDEO ? ["video"] : ["times"]) {
      await win.loadURL(url);
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      if (process.env.MOTION_REDUCED === "1") await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      if (scene === "history-scroll") {
        await js('const history = await import("/scripts/stream-benchmark/long-history.js"); await history.openLongHistory(); window.scrollLongHistory = history.scrollLongHistory;');
      } else await js("await window.openChat();");
      await js("window.setTheme(" + JSON.stringify(theme) + ");");
      if (scene === "picker" || scene === "fold" || scene === "cards") await new Promise(resolve => setTimeout(resolve, 200));
      await new Promise(resolve => setTimeout(resolve, 500));
      if (pass === "times") {
        // MOTION_STILLS folder: a still every 700 ms while the scene plays, to check what it shows.
        let shots = null;
        if (process.env.MOTION_STILLS) {
          fs.mkdirSync(process.env.MOTION_STILLS, { recursive: true });
          let n = 0;
          shots = setInterval(async () => {
            const image = await wc.capturePage();
            fs.writeFileSync(path.join(process.env.MOTION_STILLS, `${label}-${scene}-${theme}-${String(n++).padStart(2, "0")}.png`), image.toPNG());
          }, 700);
        }
        const result = await js("return window.runScene(" + JSON.stringify(scene) + ")");
        if (shots !== null) clearInterval(shots);
        results.push({ label, theme, ...result });
        console.log(JSON.stringify(results[results.length - 1]));
        continue;
      }
      frames = [];
      await wc.debugger.sendCommand("Page.startScreencast", { format: "jpeg", quality: 82, everyNthFrame: 1 });
      await js("return window.runScene(" + JSON.stringify(scene) + ")");
      await wc.debugger.sendCommand("Page.stopScreencast");
      const name = `${label}-${scene}-${theme}`;
      const frameDir = path.join(directory, name);
      fs.mkdirSync(frameDir);
      const list = [];
      frames.forEach((frame, i) => {
        const file = path.join(frameDir, String(i).padStart(5, "0") + ".jpg");
        fs.writeFileSync(file, Buffer.from(frame.data, "base64"));
        const duration = i + 1 < frames.length ? Math.max(0.001, frames[i + 1].at - frame.at) : 0.5;
        list.push(`file '${file}'`, `duration ${duration.toFixed(4)}`);
      });
      if (frames.length > 0) list.push(`file '${path.join(frameDir, String(frames.length - 1).padStart(5, "0") + ".jpg")}'`);
      const concat = path.join(frameDir, "list.txt");
      fs.writeFileSync(concat, list.join("\n") + "\n");
      fs.mkdirSync(process.env.MOTION_VIDEO, { recursive: true });
      const out = path.join(process.env.MOTION_VIDEO, name + ".mp4");
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", concat, "-vf", "fps=60,format=yuv420p,scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-c:v", "libx264", "-preset", "medium", "-crf", "22", "-t", "19.5", out]);
      console.log("clip " + out + " (" + frames.length + " frames)");
      fs.rmSync(frameDir, { recursive: true, force: true });
    }
    if (process.env.MOTION_RESULTS) fs.writeFileSync(process.env.MOTION_RESULTS, JSON.stringify(results, null, 2) + "\n");
  } finally {
    win?.destroy();
    await server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
const deadline = setTimeout(() => { console.error("Motion capture timed out"); app.exit(1); }, 600000);
main().then(() => { clearTimeout(deadline); app.quit(); }, error => { console.error(error); app.exit(1); });
