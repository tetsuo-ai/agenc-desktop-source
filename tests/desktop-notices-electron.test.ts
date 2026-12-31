// Desktop notices in Electron, with the app's own permission rule: the app's window may show them, a page of another address in the
// same session may not, and nothing else opens with them.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const MAIN = String.raw`
  const { app, BrowserWindow } = require("electron");
  const { join } = require("node:path"), { pathToFileURL } = require("node:url"), http = require("node:http");
  const { installVoicePermission } = require("./permission.cjs");
  app.setPath("userData", join(__dirname, "profile"));
  app.commandLine.appendSwitch("disable-gpu");
  app.whenReady().then(async () => {
    const page = join(__dirname, "app", "index.html"), webPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false };
    const server = http.createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end("<!doctype html><body>another page"); });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    const address = "http://127.0.0.1:" + server.address().port + "/";
    const own = new BrowserWindow({ show: false, webPreferences }), other = new BrowserWindow({ show: false, webPreferences });
    const asked = [], shared = own.webContents.session, install = shared.setPermissionCheckHandler.bind(shared);
    shared.setPermissionCheckHandler = rule => install((page, permission, origin, details) => {
      const answer = rule(page, permission, origin, details);
      if (permission === "notifications") asked.push({ page: page === own.webContents ? "own" : page === other.webContents ? "other" : page, origin: origin.replace(address, "http://other/"), main: details.isMainFrame, answer });
      return answer;
    });
    installVoicePermission(own.webContents, pathToFileURL(page).href);
    await own.loadFile(page);
    await other.loadURL(address);
    const state = "Notification.permission", request = "Notification.requestPermission()";
    const result = {
      own: await own.webContents.executeJavaScript(state), ownAsks: await own.webContents.executeJavaScript(request, true),
      other: await other.webContents.executeJavaScript(state), otherAsks: await other.webContents.executeJavaScript(request, true),
      microphone: await own.webContents.executeJavaScript("navigator.permissions.query({ name: 'microphone' }).then(p => p.state)"),
      place: await own.webContents.executeJavaScript("navigator.permissions.query({ name: 'geolocation' }).then(p => p.state)"),
      asked,
    };
    process.stdout.write("NOTICES:" + JSON.stringify(result) + "\n");
    server.close();
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
`;

it("lets the app's own window show notices and no other page", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-notices-"));
  try {
    await mkdir(join(directory, "app"));
    await writeFile(join(directory, "app", "index.html"), "<!doctype html><body>the app");
    await build({ bundle: true, logLevel: "silent", entryPoints: [join(repo, "src/main/voicePermission.ts")], platform: "node", format: "cjs", external: ["electron"], outfile: join(directory, "permission.cjs") });
    await writeFile(join(directory, "main.cjs"), MAIN);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [join(directory, "main.cjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", chunk => { output += String(chunk); });
    child.stderr.on("data", chunk => { errors += String(chunk); });
    const code = await new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("exit", done); });
    expect(code, errors).toBe(0);
    const { asked, ...result } = JSON.parse(/^NOTICES:(.+)$/m.exec(output)![1]!) as Record<string, unknown>;
    expect(result, JSON.stringify(asked)).toEqual({ own: "granted", ownAsks: "granted", other: "denied", otherAsks: "denied", microphone: "denied", place: "denied" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
