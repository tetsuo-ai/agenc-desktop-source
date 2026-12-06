const { app, BrowserWindow, clipboard, dialog, nativeImage, protocol } = require("electron");
app.setPath("userData", require("node:path").join(process.argv.at(-2), "profile"));
const { join } = require("node:path");
const { readFileSync, writeFileSync, existsSync } = require("node:fs");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const [directory, captures] = process.argv.slice(-2);
const fixture = readFileSync(join(__dirname, "../../src/main/outsideAgents/chat/fixtures/claude-pictures.jsonl"), "utf8");
const images = JSON.parse(fixture.split("\n")[0]).record.message.content.filter(b => b.type === "image").map(b => Buffer.from(b.source.data, "base64"));
const names = ["circle (1).png", "square.png", "screen.png", "diagram.png", "result.png", "picked.png", "second.png"];
names.forEach((name, i) => writeFileSync(join(directory, name), images[i % 2]));
const digest = createHash("sha256").update(images[0]).digest("hex");
const artifact = { id: digest, digest, title: "Rendered image", mimeType: "image/png", kind: "image", size: images[0].length };
const preload = join(directory, "preload.cjs");
writeFileSync(preload, `const { ipcRenderer, contextBridge } = require("electron");
contextBridge.exposeInMainWorld("pictureTest", {directory:${JSON.stringify(directory)}, png:${JSON.stringify(images[0].toString("base64"))},
  artifact:${JSON.stringify(artifact)}, bridge:{ copyPictureAt:(...a)=>ipcRenderer.invoke("agenc:copyPictureAt",...a), savePicture:(...a)=>ipcRenderer.invoke("agenc:savePicture",...a) }});`);
protocol.registerSchemesAsPrivileged([{ scheme: "agenc-media", privileges: { standard: false, secure: true, supportFetchAPI: true } }]);
app.disableHardwareAcceleration();
const guard = setTimeout(() => app.exit(1), 75000);
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1080, height: 940, show: false, webPreferences: { sandbox: true, contextIsolation: true, offscreen: true, preload } });
  try {
    require(join(directory, "ipc.cjs")).registerPictureViewerIpc();
    const saved = join(directory, "saved.png");
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved });
    protocol.handle("agenc-media", request => {
      const path = decodeURIComponent(request.url.slice("agenc-media://".length));
      return names.some(name => join(directory, name) === path) ? new Response(readFileSync(path), { headers: { "content-type": "image/png" } }) : new Response(null, { status: 404 });
    });
    const js = source => window.webContents.executeJavaScript(`(async()=>{${source}})()`, true);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const until = async (label, predicate) => {
      for (let i = 0; i < 80; i++) { if (await predicate()) return; await wait(50); }
      throw new Error("Timed out waiting for " + label);
    };
    const ready = (script, name) => until(name, () => js(script));
    const key = (key, options = {}) => js(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {bubbles:true, key:${JSON.stringify(key)}, ...${JSON.stringify(options)}}));`);
    const wheel = options => js(`document.querySelector(".tl-viewer-canvas").dispatchEvent(new WheelEvent("wheel", {bubbles:true, cancelable:true, ...${JSON.stringify(options)}}));`);
    const open = async (selector) => {
      await js(`const button=document.querySelector(${JSON.stringify(selector)});button.focus();button.click();`);
      await ready('return document.querySelector(".tl-viewer[open] img")?.naturalWidth > 0;', "viewer");
    };
    const close = async () => {
      await js('document.querySelector("[aria-label=\\\"Close viewer\\\"]").click();');
      await ready('return !document.querySelector(".tl-viewer");', "close");
    };
    await window.loadFile(join(directory, "index.html"), { query: { timeline: "1" } });
    await ready('return document.querySelectorAll(".tl-picture img, .display-attachment-image img").length === 7;', "sent, read, screenshot, made, artifact and relative output thumbnails");
    assert.equal(await js('return document.querySelector(".msg-user-text").textContent;'), "Look at these shapes.");
    assert.equal(await js('return document.querySelectorAll(".tl-turn-cards .tl-pictures").length;'), 2);
    assert.equal(await js('return document.querySelector(".tl-turn-cards .tl-pictures").querySelectorAll("img").length;'), 4);
    for (const name of ["light", "dark", "glass"]) {
      await js(`document.documentElement.className=${JSON.stringify(name === "light" ? "platform-linux" : "platform-linux theme-dark" + (name === "glass" ? " theme-glass" : ""))};`);
      await wait(180);
      const image = await window.webContents.capturePage();
      assert.ok(!image.isEmpty());
      writeFileSync(join(captures, `turn-strip-${name}.png`), image.toPNG());
    }
    await open(".tl-sent-pictures .tl-picture");
    await wheel({ deltaX: 80 });
    await ready('return document.querySelector("[aria-label=\\\"Picture number\\\"]").textContent === "2 / 2";', "trackpad next");
    await wheel({ deltaY: -80, ctrlKey: true, clientX: 320, clientY: 390 });
    await ready('return document.querySelector(".tl-viewer-canvas").dataset.zoomed === "true";', "pinch zoom");
    const before = await js('return document.querySelector(".tl-viewer-canvas").scrollLeft;');
    await key("ArrowRight", { shiftKey: true });
    await ready(`return document.querySelector(".tl-viewer-canvas").scrollLeft > ${before};`, "pan");
    await key("0");
    await key("ArrowLeft");
    await ready('return document.querySelector("[aria-label=\\\"Picture number\\\"]").textContent === "1 / 2";', "first picture");
    await key("c", { ctrlKey: true });
    await until("native clipboard", () => clipboard.readImage().getSize().width === 320);
    assert.deepEqual(clipboard.readImage().toBitmap(), nativeImage.createFromBuffer(images[0]).toBitmap());
    await key("s", { ctrlKey: true });
    await until("native save", () => existsSync(saved));
    assert.deepEqual(readFileSync(saved), images[0]);
    await close();
    assert.equal(await js('return document.activeElement.closest(".tl-sent-pictures") !== null;'), true);
    await open(".display-attachment-image");
    await key("s", { ctrlKey: true });
    await ready('return document.querySelector(".tl-viewer .tl-picture-status")?.textContent === "Saved";', "save verified blob");
    assert.deepEqual(readFileSync(saved), images[0]);
    await key("ArrowRight");
    await ready('return document.querySelector(".tl-viewer strong")?.textContent === "result.png";', "next turn");
    await close();
    await js('window.configureVision(false);');
    const add = 'document.querySelector(".composer [aria-label=Add]").click();';
    await js(add);
    // An outside agent's + menu lists files only when the agent takes them (7e5e26ee): none while it cannot.
    assert.equal(await js('return document.querySelector(".composer-add-menu button") === null;'), true);
    const drop = 'const t=new DataTransfer();t.items.add(new File(["orchard"],"note.txt",{type:"text/plain"}));document.querySelector(".transcript").dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:t}));';
    await js(drop);
    assert.equal(await js('return document.querySelectorAll(".composer-attachment").length;'), 0);
    await js('window.configureVision(true);');
    await ready('const item=document.querySelector(".composer-add-menu button");return item !== null && !item.disabled;', "enabled picker");
    await js('document.querySelector(".composer-add-menu button").click();');
    await ready('return document.querySelectorAll(".composer-attachment").length === 1;', "picked file");
    await js(drop);
    await ready('return document.querySelectorAll(".composer-attachment").length === 2;', "dropped text");
    assert.deepEqual(await js('return window.pictureFacts();'), { picked: 1, sends: [] });
    const enter = 'document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));';
    await js('window.configureVision(false);');
    await ready('return /cannot accept pictures/.test(document.querySelector(".attach-hint")?.textContent);', "pending attachment blocked after model change");
    await js(enter);
    assert.deepEqual(await js('return window.pictureFacts().sends;'), []);
    await js('window.configureVision(true);');
    await ready('return !document.querySelector(".attach-hint");', "picture capability restored");
    await js(enter);
    const sent = await js('return window.pictureFacts().sends[0];');
    assert.deepEqual(sent.slice(1), [[join(directory, "picked.png")], [join(directory, "note.txt")]]);
    console.log("Passed transcript, composer, keyboard, trackpad, clipboard and save checks in isolated Electron.");
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
}).finally(() => clearTimeout(guard));
