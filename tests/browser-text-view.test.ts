import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const linuxTextViews = ["run.sh", "run.fish", "run.csh", "run.ps1", "run.bat", "query.sql", "app.desktop",
  "main.rb", "main.pl", "main.php", "captions.srt"];
const linuxNativeText = ["build.log", "app.ini", "app.conf", "app.cfg", ".env", "app.env", "app.properties",
  "notes.md", "deps.lock", "README", "run.SH"];

/**
 * A YAML or CSV file the chat shows, or the person types into the address bar or picks with Open file, in
 * the real BrowserPane in Electron. Chromium saves such a file instead of showing it, and the pane never
 * downloads a file: URL, so the tab used to stay empty. The pane now shows the file's text itself: nothing
 * in it runs, nothing downloads, and only for a load the person asked for.
 */
const HARNESS = String.raw`
  const electron = require("electron");
  const { app, BrowserWindow } = electron;
  const fs = require("node:fs"); const http = require("node:http"); const path = require("node:path");
  const root = process.env.TEXT_ROOT;
  app.setPath("userData", path.join(root, "profile"));
  if (app.dock) app.dock.hide();
  const fail = error => { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); };
  process.on("uncaughtException", fail);
  const pause = ms => new Promise(done => setTimeout(done, ms));
  app.whenReady().then(async () => {
    const downloads = [];
    electron.session.fromPartition("persist:agenc-agent-browser").on("will-download", (_event, item) => downloads.push(item.getFilename()));
    const server = await new Promise(done => { const s = http.createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<title>page</title><p>page</p>"); }); s.listen(0, "127.0.0.1", () => done(s)); });
    const web = "http://127.0.0.1:" + server.address().port + "/page";
    const fileIO = require("node:fs/promises");
    const open = fileIO.open;
    const reads = [];
    fileIO.open = (file, ...args) => {
      if (typeof file === "string" && path.dirname(file) === path.join(root, "project")) reads.push(file);
      return open(file, ...args);
    };
    const { BrowserPane } = require(process.env.TEXT_PANE);
    const win = new BrowserWindow({ show: false, width: 1200, height: 800 });
    const pane = new BrowserPane(); pane.attach(win, () => {}); pane.setVisible(true); pane.setDownloadDir(root);
    const active = () => win.contentView.children.at(-1).webContents;
    const read = () => active().executeJavaScript("({ pre: document.querySelector('pre')?.textContent ?? null, title: document.title, scripts: document.scripts.length, url: location.href, origin: self.origin, body: document.body ? document.body.innerText : '' })", true);
    const yaml = path.join(root, "project", "deploy.yaml");
    const result = {};
    const refused = load => load.then(() => "loaded", error => String(error && error.message || error));

    // Without the chat look's switch a typed YAML file loads as before: Chromium asks to save it, the pane
    // cancels, the tab stays empty and the address bar says the load failed.
    pane.newTab(); await pause(300);
    result.switchOff = await refused(pane.navigate(yaml, false, undefined, "any")); await pause(1200);
    result.asPage = { ...(await read()), downloads: downloads.length };
    // The agent never gets a local file, and a transcript card opens local pages only: no text is read.
    const beforeRefused = reads.length;
    result.agent = await refused(pane.navigate(yaml, true, undefined, "any", true));
    result.card = await refused(pane.navigate(yaml, false, undefined, "html", true));
    const owner = { windowId: win.id, cwd: root, sessionId: "text-view-test" };
    const owned = await pane.openTab(owner, web);
    result.owned = await refused(pane.navigate(yaml, false, { owner, tabId: owned.id }, "any", true));
    pane.closeOwnedTab(owner, owned.id);
    result.afterRefused = { url: pane.state.url, pre: (await read()).pre, reads: reads.length - beforeRefused };
    // The address bar with the switch: the path as typed, in the tab it was typed in.
    const tabsBefore = pane.state.tabs.length;
    await pane.navigate(yaml, false, undefined, "any", true); await pause(200);
    result.typed = { ...(await read()), downloads: downloads.length, newTabs: pane.state.tabs.length - tabsBefore };
    result.typedState = { url: pane.state.url, title: pane.state.title };
    result.privateVisit = await refused(pane.navigate(result.typed.url + "#line", false, undefined, "any", true));
    // Open file, and a file: URL typed in: the same.
    await pane.navigate(require("node:url").pathToFileURL(path.join(root, "project", "rows.csv")).toString(), false, undefined, "any", true); await pause(200);
    result.picked = { pre: (await read()).pre, url: pane.state.url, downloads: downloads.length };
    // A refused preview stays in the empty tab. Chromium never gets a second open of the path.
    pane.newTab(); await pause(300);
    result.binaryLoad = await refused(pane.navigate(path.join(root, "project", "binary.csv"), false, undefined, "any", true));
    const link = path.join(root, "project", "link.csv");
    fs.symlinkSync(yaml, link);
    result.linkLoad = await refused(pane.navigate(link, false, undefined, "any", true));
    result.binaryPage = { ...(await read()), downloads: downloads.length };

    result.shown = await pane.showTextFile(yaml); await pause(300);
    result.text = await read();
    result.state = { url: pane.state.url, title: pane.state.title, tab: pane.state.tabs.at(-1) };
    fs.writeFileSync(yaml, "name: changed\n");
    pane.reload(); await pause(800);
    result.reloaded = (await read()).pre;
    result.csv = await pane.showTextFile(path.join(root, "project", "rows.csv")) ? (await read()).pre : null;
    const tabs = pane.state.tabs.length;
    result.binary = { shown: await pane.showTextFile(path.join(root, "project", "binary.csv")), newTabs: pane.state.tabs.length - tabs };
    await pane.navigate(web, false, undefined, "any"); await pause(300);
    result.away = { url: pane.state.url, title: pane.state.title };

    // Follow Chromium's traversal to its committed document, then wait for a text view to paint.
    const visit = async (direction, title) => {
      const contents = active();
      if (direction === "back" ? !pane.state.canGoBack : !pane.state.canGoForward) return null;
      const loaded = new Promise(done => contents.once("did-finish-load", done));
      if (direction === "back") await pane.goBack(); else await pane.goForward();
      await loaded;
      let page = await read();
      const until = Date.now() + 1500;
      while (title && page.title !== title && Date.now() < until) { await pause(10); page = await read(); }
      return { pre: page.pre, title: page.title, address: pane.state.url, scripts: page.scripts };
    };
    // A file opened from chat is the first page of its own tab. Back from a web page restores it.
    result.chatBack = await visit("back", "rows.csv");
    result.chatForward = await visit("forward", "page");
    // Two files opened in the same tab each have a place in history, even next to a real blank page.
    await pane.navigate(yaml, false, undefined, "any", true);
    await pane.navigate(path.join(root, "project", "rows.csv"), false, undefined, "any", true);
    fs.writeFileSync(yaml, "name: from history\n");
    result.previousText = await visit("back", "deploy.yaml");
    result.nextText = await visit("forward", "rows.csv");
    await pane.navigate("about:blank");
    result.backFromBlank = await visit("back", "rows.csv");
    result.forwardToBlank = await visit("forward");

    const csv = path.join(root, "project", "rows.csv");
    fs.unlinkSync(csv);
    fs.symlinkSync(yaml, csv);
    result.replaced = await visit("back", "rows.csv");
    fs.unlinkSync(csv);
    fs.writeFileSync(csv, "restored regular file\n");
    await pane.navigate(web);
    const beforePageBack = reads.length;
    const pageBack = new Promise(done => active().once("did-finish-load", done));
    await active().executeJavaScript("history.back()");
    await pageBack;
    result.pageBackReads = reads.length - beforePageBack;

    const first = path.join(root, "first");
    const second = path.join(root, "second");
    const alias = path.join(root, "chosen");
    for (const folder of [first, second]) {
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, "config.yaml"), path.basename(folder));
    }
    fs.symlinkSync(first, alias, "dir");
    await pane.navigate(path.join(alias, "config.yaml"), false, undefined, "any", true);
    result.chosenFolder = { pre: (await read()).pre, address: pane.state.url };
    await pane.navigate(web);
    fs.unlinkSync(alias);
    fs.symlinkSync(second, alias, "dir");
    result.changedFolder = await visit("back", "config.yaml");

    if (process.platform === "linux") {
      const before = downloads.length;
      result.formats = {};
      for (const name of ${JSON.stringify([...linuxTextViews, ...linuxNativeText])}) {
        const file = path.join(root, "project", name);
        fs.writeFileSync(file, "plain text\n<script>document.title = 'ran'</script>\n");
        await pane.navigate(file, false, undefined, "any", true);
        result.formats[name] = await read();
      }
      result.formatDownloads = downloads.length - before;
    }
    result.downloads = downloads.length;
    result.saved = fs.existsSync(path.join(root, ".agenc", "downloads")) ? fs.readdirSync(path.join(root, ".agenc", "downloads")) : [];
    pane.destroy(); win.destroy(); server.close();
    process.stdout.write("RESULT:" + JSON.stringify(result) + "\n", () => app.quit());
  }).catch(fail);
`;

let directory = "";
let outcome: Record<string, any> = {};

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "agenc-text-view-")));
  await mkdir(join(directory, "project"), { recursive: true });
  await writeFile(join(directory, "project", "deploy.yaml"), "name: demo\n<script>document.title = 'ran'</script>\n");
  await writeFile(join(directory, "project", "rows.csv"), "region,p50\neu-west-1,12\n");
  await writeFile(join(directory, "project", "binary.csv"), Buffer.from([0x61, 0x2c, 0x00, 0x62]));
  const panePath = join(directory, "pane.cjs");
  const mainPath = join(directory, "main.cjs");
  await build({ entryPoints: [join(repoRoot, "src/main/browserPane.ts")], bundle: true,
    platform: "node", format: "cjs", external: ["electron"], outfile: panePath, logLevel: "silent" });
  await writeFile(mainPath, HARNESS);
  const output = await new Promise<string>((resolveRun, reject) => {
    const child = spawn(electronPath, [mainPath], { cwd: repoRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: "",
      TEXT_ROOT: directory, TEXT_PANE: panePath }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Text view harness timed out\n${stderr}`)); }, 60_000);
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`Text view harness exited ${code}\n${stderr}`)); });
  });
  const marker = output.indexOf("RESULT:");
  if (marker < 0) throw new Error(`No text view result\n${output}`);
  outcome = JSON.parse(output.slice(marker + 7).split("\n")[0]!);
}, 90_000);

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it("without the switch, a typed YAML file loads as before: the tab shows nothing, and downloads nothing", () => {
  expect(outcome.switchOff).toMatch(/ERR_FAILED|ERR_ABORTED/);
  expect(outcome.asPage).toMatchObject({ pre: null, url: "about:blank", body: "", downloads: 1 });
  expect(outcome.saved).toEqual([]);
});

it("shows a YAML file typed into the address bar as text, in the same tab, without a download", () => {
  expect(outcome.typed).toEqual({ pre: "name: demo\n<script>document.title = 'ran'</script>\n", title: "deploy.yaml", scripts: 0,
    url: expect.stringMatching(/^about:blank\?/), origin: "null", body: "name: demo\n<script>document.title = 'ran'</script>\n", downloads: 1, newTabs: 0 });
  expect(outcome.typedState).toEqual({ url: `file://${join(directory, "project", "deploy.yaml")}`, title: "deploy.yaml" });
});

it("shows a CSV file picked with Open file as text", () => {
  expect(outcome.picked).toEqual({ pre: "region,p50\neu-west-1,12\n", url: `file://${join(directory, "project", "rows.csv")}`, downloads: 1 });
});

it("keeps a text visit's private blank address out of direct navigation, including a fragment", () => {
  expect(outcome.privateVisit).toMatch(/does not open this address/);
});

it("reads no file for the agent or a transcript card", () => {
  expect(outcome.agent).toMatch(/http/i);
  expect(outcome.card).toMatch(/Open local files by typing their path in the address bar or with Open file/);
  expect(outcome.owned).toMatch(/http/i);
  expect(outcome.afterRefused).toMatchObject({ pre: null, reads: 0 });
});

it("refuses a binary or a linked text file before Chromium can open it", () => {
  expect(outcome.binaryLoad).toBe("Could not read this file as text.");
  expect(outcome.linkLoad).toBe(outcome.binaryLoad);
  expect(outcome.binaryPage).toMatchObject({ pre: null, url: "about:blank", body: "", downloads: 1 });
  expect(outcome.saved).toEqual([]);
});

it("shows a YAML file's text in a new tab, as text: nothing in it runs", () => {
  expect(outcome.shown).toBe(true);
  expect(outcome.text).toEqual({ pre: "name: demo\n<script>document.title = 'ran'</script>\n", title: "deploy.yaml", scripts: 0,
    url: expect.stringMatching(/^about:blank\?/), origin: "null", body: "name: demo\n<script>document.title = 'ran'</script>\n" });
});

it("names the file in the tab and the address bar", () => {
  const url = `file://${join(directory, "project", "deploy.yaml")}`;
  expect(outcome.state).toMatchObject({ url, title: "deploy.yaml", tab: { url, title: "deploy.yaml" } });
});

it("reads the file again on reload, shows a CSV too, and leaves a binary file alone", () => {
  expect(outcome.reloaded).toBe("name: changed\n");
  expect(outcome.csv).toBe("region,p50\neu-west-1,12\n");
  expect(outcome.binary).toEqual({ shown: false, newTabs: 0 });
});

it("lets the tab go elsewhere, and never downloads a file: URL", () => {
  expect(outcome.away).toMatchObject({ title: "page" });
  expect(outcome.away.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/page$/);
  // The switch-off YAML download was cancelled before it made a file.
  expect(outcome.downloads).toBe(1);
  expect(outcome.saved).toEqual([]);
});

it("restores a chat file on Back and its web page on Forward", () => {
  expect(outcome.chatBack).toEqual({ pre: "region,p50\neu-west-1,12\n", title: "rows.csv",
    address: `file://${join(directory, "project", "rows.csv")}`, scripts: 0 });
  expect(outcome.chatForward).toMatchObject({ pre: null, title: "page", address: outcome.away.url });
});

it("restores adjacent text files by entry and leaves a real blank page empty", () => {
  expect(outcome.previousText).toEqual({ pre: "name: from history\n", title: "deploy.yaml",
    address: `file://${join(directory, "project", "deploy.yaml")}`, scripts: 0 });
  const csv = { pre: "region,p50\neu-west-1,12\n", title: "rows.csv",
    address: `file://${join(directory, "project", "rows.csv")}`, scripts: 0 };
  expect(outcome.nextText).toEqual(csv);
  expect(outcome.backFromBlank).toEqual(csv);
  expect(outcome.forwardToBlank).toMatchObject({ pre: null, title: "", address: "about:blank" });
});

it("checks the file again on Back and grants no file read to a page's own history traversal", () => {
  expect(outcome.replaced).toEqual({ pre: "Could not read this file as text.", title: "rows.csv",
    address: `file://${join(directory, "project", "rows.csv")}`, scripts: 0 });
  expect(outcome.pageBackReads).toBe(0);
});

it("retains the chosen address and refuses a folder link that now leads elsewhere", () => {
  const address = `file://${join(directory, "chosen", "config.yaml")}`;
  expect(outcome.chosenFolder).toEqual({ address, pre: "first" });
  expect(outcome.changedFolder).toMatchObject({ address, pre: "Could not read this file as text.", scripts: 0 });
});

it.runIf(process.platform === "linux")("previews downloaded text formats and preserves Chromium's native text pages", () => {
  for (const name of linuxTextViews) {
    expect(outcome.formats[name], name).toMatchObject({ url: expect.stringMatching(/^about:blank\?/), origin: "null",
      title: name, pre: "plain text\n<script>document.title = 'ran'</script>\n", scripts: 0 });
  }
  for (const name of linuxNativeText) {
    expect(outcome.formats[name], name).toMatchObject({ url: `file://${join(directory, "project", name)}`,
      pre: "plain text\n<script>document.title = 'ran'</script>\n", scripts: 0 });
  }
  expect(outcome.formatDownloads).toBe(0);
});
