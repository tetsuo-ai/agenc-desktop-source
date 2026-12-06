import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/**
 * The real BrowserPane in Electron, with web pages from local servers and a local document on disk.
 * Nothing on the OS is launched: the question dialog, shell.openExternal and the lookup of the app
 * for a scheme are stubbed, and every permission the pane grants is recorded, then refused to Chromium.
 */
const HARNESS = String.raw`
  const electron = require("electron");
  const { app, BrowserWindow } = electron;
  const fs = require("node:fs"); const http = require("node:http"); const path = require("node:path");
  const root = process.env.BOUNDARY_ROOT;
  app.setPath("userData", path.join(root, "profile"));
  if (app.dock) app.dock.hide();
  const fail = error => { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); };
  process.on("uncaughtException", fail);
  const asked = [], opened = [], decisions = [];
  electron.dialog.showMessageBox = async (_window, options) => { asked.push({ message: options.message, detail: options.detail }); return { response: options.cancelId }; };
  electron.shell.openExternal = async url => { opened.push(url); };
  electron.app.getApplicationNameForProtocol = url => /^mailto:/i.test(url) ? "Mail.app" : "";
  const page = body => "<!doctype html><meta charset=utf-8><title>page</title>" + body;
  const listen = handler => new Promise(done => { const server = http.createServer(handler); server.listen(0, "127.0.0.1", () => done(server)); });
  const pause = ms => new Promise(done => setTimeout(done, ms));
  app.whenReady().then(async () => {
    const proto = Object.getPrototypeOf(electron.session.fromPartition("boundary-probe"));
    const register = proto.setPermissionRequestHandler;
    proto.setPermissionRequestHandler = function (handler) {
      return register.call(this, handler === null ? null : (contents, permission, callback, details) =>
        handler(contents, permission, granted => { decisions.push(permission + "=" + granted); callback(false); }, details));
    };
    const stubbed = String(electron.dialog.showMessageBox).includes("asked.push") && String(electron.shell.openExternal).includes("opened.push")
      && String(electron.session.fromPartition("persist:agenc-agent-browser").setPermissionRequestHandler).includes("decisions.push");
    if (!stubbed) throw new Error("The stubs did not take; refusing to run.");
    const { BrowserPane } = require(process.env.BOUNDARY_PANE);
    const other = await listen((_request, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end(page("<p>frame</p>")); });
    const B = "http://127.0.0.1:" + other.address().port;
    const server = await listen((request, response) => {
      const url = new URL(request.url, "http://x");
      if (url.pathname === "/go") { response.writeHead(302, { location: url.searchParams.get("to") }); response.end(); return; }
      const body = {
        "/auto": "<script>location.href = 'mailto:auto@site.test'</script>",
        "/framed": "<iframe src='" + B + "/frame'></iframe>",
        "/data-frame": "<iframe src='data:text/html,<b>inside</b>'></iframe>",
      }[url.pathname] ?? "<p>page</p>";
      response.writeHead(200, { "content-type": "text/html" }); response.end(page(body));
    });
    const A = "http://127.0.0.1:" + server.address().port;
    const win = new BrowserWindow({ show: false, width: 1200, height: 800 });
    const pane = new BrowserPane(); pane.attach(win, () => {});
    pane.newTab(); pane.setVisible(true);
    const contents = win.contentView.children.at(-1).webContents;
    const typed = url => pane.navigate(url, false, undefined, "any");
    const run = (code, wait = 600) => contents.executeJavaScript(code, true).catch(error => "threw " + error.message).then(async out => { await pause(wait); return out; });
    const click = async () => {
      for (const type of ["mouseDown", "mouseUp"]) contents.sendInputEvent({ type, x: 30, y: 30, button: "left", clickCount: 1 });
      await pause(200);
    };
    const until = async (check, ms = 4000) => { const end = Date.now() + ms; while (!check() && Date.now() < end) await pause(50); };
    const result = {};
    const step = async (name, body) => { try { result[name] = await body(); } catch (error) { result[name] = { error: String(error && error.message || error) }; } };

    await step("gesture", async () => {
      await typed(A + "/auto"); await pause(1200);
      const onLoad = { asked: asked.length, decisions: decisions.slice() };
      await click(); await run("location.href = 'mailto:click@site.test'");
      await until(() => asked.length > onLoad.asked);
      return { onLoad, afterClick: asked.length, message: asked.at(-1)?.message ?? null };
    });

    await step("attribution", async () => {
      await typed(A + "/framed"); await until(() => contents.mainFrame.frames[0]?.url.startsWith(B)); await pause(200);
      const frame = contents.mainFrame.frames[0];
      const before = asked.length;
      await click(); await frame.executeJavaScript("void window.open('mailto:popup@site.test')", true); await pause(1000);
      const popupFromFramedPage = asked.length - before;
      await click(); await frame.executeJavaScript("location.href = 'mailto:frame@site.test'", true).catch(() => {}); await pause(1000);
      const requestFromFrame = asked.length - before - popupFromFramedPage;
      await typed(A + "/page");
      const link = "mailto:someone@site.test?body=" + "a".repeat(300);
      const count = asked.length;
      await click(); await run("void window.open(" + JSON.stringify(link) + ")");
      await until(() => asked.length > count);
      const shown = asked.length > count ? asked.at(-1).detail : "";
      const longer = asked.length;
      await click(); await run("void window.open(" + JSON.stringify("mailto:someone@site.test?body=" + "b".repeat(2000)) + ")", 1000);
      return { popupFromFramedPage, requestFromFrame, pageNamed: shown.startsWith(A.slice(7) + " wants to open a mailto: link in Mail."),
        wholeLinkShown: shown.replace(/\n/g, "").includes(link), longestLine: Math.max(0, ...shown.split("\n").map(line => line.length)),
        tooLongAsked: asked.length - longer };
    });

    await step("frames", async () => {
      await typed(A + "/data-frame"); await pause(1000);
      const dataFrame = contents.mainFrame.frames.map(frame => frame.url);
      await typed(A + "/page");
      await run("location.href = " + JSON.stringify(A + "/go?to=" + encodeURIComponent("ws://127.0.0.1:9/")), 1200);
      const wsRedirect = contents.getURL();
      await typed(A + "/page");
      const before = decisions.length;
      await click(); await run("location.href = " + JSON.stringify(A + "/go?to=" + encodeURIComponent("agenc-media://secret")), 1200);
      const mediaRedirect = decisions.slice(before);
      await typed(A + "/page");
      await run("(() => { const frame = document.createElement('iframe'); frame.src = " + JSON.stringify(A + "/go?to=" + encodeURIComponent("ws://127.0.0.1:9/")) + "; document.body.append(frame); })()", 1200);
      const wsFrame = contents.mainFrame.frames.map(frame => frame.url);
      return { dataFrame, wsRedirect, mediaRedirect, wsFrame };
    });

    await step("direct", async () => {
      const outcome = {};
      for (const url of ["chrome://gpu", "data:text/html,<b>direct</b>", "devtools://devtools/bundled/inspector.html"]) {
        await typed(A + "/page");
        outcome[url.split(":")[0]] = await typed(url).then(() => "loaded " + contents.getURL().slice(0, 12), () => "refused");
      }
      const local = path.join(root, "site", "index.html");
      await typed(A + "/page");
      outcome.agentLocalFile = await pane.navigate(local, true).then(() => "loaded " + contents.getURL().slice(0, 7), () => "refused");
      await typed(A + "/page");
      outcome.typedLocalFile = await typed(local).then(() => "loaded " + contents.getURL().slice(0, 7), () => "refused");
      return outcome;
    });

    await step("local", async () => {
      await typed(path.join(root, "site", "index.html")); await pause(300);
      const file = relative => JSON.stringify("file://" + path.join(root, relative));
      const image = relative => "new Promise(done => { const image = new Image(); image.onload = () => { const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1; canvas.getContext('2d').drawImage(image, 0, 0); try { canvas.toDataURL(); done('read'); } catch { done('tainted'); } }; image.onerror = () => done('blocked'); image.src = " + file(relative) + "; })";
      const script = (relative, check) => "new Promise(done => { const script = document.createElement('script'); script.onload = () => done(" + check + "); script.onerror = () => done('blocked'); script.src = " + file(relative) + "; document.head.append(script); })";
      const read = {
        fetchSecret: await run("fetch(" + file("home/.ssh/id_rsa") + ").then(response => response.text(), () => 'blocked')", 100),
        xhrInFolder: await run("new Promise(done => { const request = new XMLHttpRequest(); request.onload = () => done(request.responseText); request.onerror = () => done('blocked'); request.open('GET', " + file("site/data.json") + "); request.send(); })", 100),
        frameSecret: await run("new Promise(done => { const frame = document.createElement('iframe'); frame.onload = () => { try { done(String(frame.contentDocument && frame.contentDocument.body && frame.contentDocument.body.innerText)); } catch { done('blocked'); } }; frame.src = " + file("home/.ssh/id_rsa") + "; document.body.append(frame); setTimeout(() => done('blocked'), 1500); })", 100),
        photoOutside: await run(image("home/photo.png"), 100),
        logoInside: await run(image("site/logo.png"), 100),
        scriptInside: await run(script("site/app.js", "window.appLoaded === true"), 100),
        envScript: await run(script("site/.env", "typeof KEY === 'string' ? KEY : 'blocked'"), 100),
      };
      await run("location.href = 'details.html'", 800);
      read.afterLink = path.basename(new URL(contents.getURL()).pathname);
      return read;
    });

    const text = () => contents.executeJavaScript("document.body ? document.body.innerText : ''", true).catch(() => "");
    await step("userLoads", async () => {
      await typed(path.join(root, "site", "index.html")); await pause(300);
      const typedText = await text();
      pane.reload(); await pause(800);
      const reloaded = await text();
      await typed(A + "/page"); await pause(300);
      await pane.goBack(); await pause(800);
      const back = [path.basename(new URL(contents.getURL()).pathname), await text()];
      await pane.goForward(); await pause(800);
      return { typedText, reloaded, back, forward: contents.getURL().startsWith(A) };
    });

    await step("pageLoads", async () => {
      pane.setDownloadDir(root);
      await typed(path.join(root, "site", "index.html")); await pause(300);
      const file = relative => JSON.stringify("file://" + path.join(root, relative));
      await run("(() => { const link = document.createElement('a'); link.href = " + file("home/.ssh/id_rsa") + "; link.download = 'copied'; document.body.append(link); link.click(); })()", 1500);
      const saved = path.join(root, ".agenc", "downloads");
      const downloaded = fs.existsSync(saved) ? fs.readdirSync(saved) : [];
      const pushed = await run("(() => { try { history.pushState({}, '', " + file("home/.ssh/id_rsa") + "); return 'pushed'; } catch (error) { return 'refused ' + error.name; } })()", 100);
      await run("location.reload()", 1500);
      return { downloaded, pushed, secretShown: String(await text()).includes("TOPSECRET") };
    });

    pane.destroy(); win.destroy(); server.close(); other.close();
    process.stdout.write("RESULT:" + JSON.stringify({ result, opened }) + "\n", () => app.quit());
  }).catch(fail);
`;

let directory = "";
let outcome: Record<string, any> = {};
let opened: string[] = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "agenc-user-tab-boundaries-"));
  await mkdir(join(directory, "home", ".ssh"), { recursive: true });
  await mkdir(join(directory, "site"), { recursive: true });
  await writeFile(join(directory, "home", ".ssh", "id_rsa"), "TOPSECRET private key");
  await writeFile(join(directory, "home", "photo.png"), Buffer.from(PNG, "base64"));
  await writeFile(join(directory, "site", "index.html"), "<!doctype html><title>report</title><p>report</p>");
  await writeFile(join(directory, "site", "details.html"), "<!doctype html><title>details</title><p>details</p>");
  await writeFile(join(directory, "site", "logo.png"), Buffer.from(PNG, "base64"));
  await writeFile(join(directory, "site", "app.js"), "window.appLoaded = true;");
  await writeFile(join(directory, "site", ".env"), 'KEY="TOPSECRET env value"');
  await writeFile(join(directory, "site", "data.json"), '{"secret":"TOPSECRET json"}');
  const panePath = join(directory, "pane.cjs");
  const mainPath = join(directory, "main.cjs");
  await build({ entryPoints: [join(repoRoot, "src/main/browserPane.ts")], bundle: true,
    platform: "node", format: "cjs", external: ["electron"], outfile: panePath, logLevel: "silent" });
  await writeFile(mainPath, HARNESS);
  const output = await new Promise<string>((resolveRun, reject) => {
    const child = spawn(electronPath, [mainPath], { cwd: repoRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: "",
      BOUNDARY_ROOT: directory, BOUNDARY_PANE: panePath }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`User tab boundary harness timed out\n${stderr}`)); }, 110_000);
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`User tab boundary harness exited ${code}\n${stderr}`)); });
  });
  const marker = output.indexOf("RESULT:");
  if (marker < 0) throw new Error(`No user tab boundary result\n${output}`);
  ({ result: outcome, opened } = JSON.parse(output.slice(marker + 7).split("\n")[0]!));
}, 120_000);

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it("lets a page ask about another app only right after a click in its tab", () => {
  expect(outcome.gesture.onLoad).toEqual({ asked: 0, decisions: ["openExternal=false"] });
  expect(outcome.gesture.afterClick).toBe(1);
  expect(outcome.gesture.message).toBe("Open Mail?");
  expect(opened).toEqual([]);
});

it("asks only for the page on screen and shows the whole link", () => {
  expect(outcome.attribution).toMatchObject({ popupFromFramedPage: 0, requestFromFrame: 0, pageNamed: true, wholeLinkShown: true, tooLongAsked: 0 });
  expect(outcome.attribution.longestLine).toBeLessThanOrEqual(80);
});

it("keeps frames and server redirects of a user tab on the web", () => {
  expect(outcome.frames.dataFrame.some((url: string) => url.startsWith("data:"))).toBe(false);
  expect(outcome.frames.wsRedirect).not.toMatch(/^ws:/);
  expect(outcome.frames.mediaRedirect).toEqual([]);
  expect(outcome.frames.wsFrame.some((url: string) => url.startsWith("ws:"))).toBe(false);
});

it("refuses internal addresses typed into the address bar, and local files for the agent", () => {
  expect(outcome.direct).toEqual({ chrome: "refused", data: "refused", devtools: "refused", agentLocalFile: "refused", typedLocalFile: "loaded file://" });
});

it("keeps the user's own local loads working: typed, reload, back and forward", () => {
  expect(outcome.userLoads).toEqual({ typedText: "report", reloaded: "report", back: ["index.html", "report"], forward: true });
});

it("never lets a local page copy another local file or open one at the top level", () => {
  expect(outcome.pageLoads.downloaded).toEqual([]);
  expect(outcome.pageLoads.secretShown).toBe(false);
});

it("keeps a local document from reading other local files", () => {
  const local = outcome.local;
  for (const key of ["fetchSecret", "xhrInFolder", "frameSecret", "envScript"]) expect(String(local[key]), key).not.toContain("TOPSECRET");
  expect(local).toMatchObject({ photoOutside: "blocked", logoInside: "read", scriptInside: true, envScript: "blocked", afterLink: "index.html" });
});
