// Pipe one local service-room.e2e fixture to this disposable Electron host.
const { app, BrowserWindow, ipcMain } = require("electron");
const { buildSync } = require("esbuild");
const { spawn } = require("node:child_process");
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const assert = require("node:assert/strict");
const data = JSON.parse(readFileSync(0, "utf8"));
const dir = mkdtempSync(join(tmpdir(), "service-card-"));
app.setPath("userData", dir);
app.disableHardwareAcceleration();
const deadline = setTimeout(() => app.exit(1), 120000);
app.whenReady().then(async () => {
  const entry = join(__dirname, "market-service", "panels.tsx");
  buildSync({ entryPoints: [entry], bundle: true, jsx: "automatic", loader: { ".svg": "text", ".png": "dataurl" }, outfile: join(dir, "panels.js"),
    define: { "process.env.NODE_ENV": '"production"' } });
  writeFileSync(join(dir, "index.html"), '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><div id="root"></div><script src="panels.js"></script>');
  writeFileSync(join(dir, "preload.cjs"), 'const {contextBridge,ipcRenderer}=require("electron"); contextBridge.exposeInMainWorld("fixture",{fixture:()=>ipcRenderer.invoke("data"),rehearse:(draft,sample)=>ipcRenderer.invoke("rehearse",draft,sample),decide:id=>ipcRenderer.invoke("decision",id)});');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, preload: join(dir, "preload.cjs") } });
  ipcMain.handle("data", event => { assert.equal(event.sender, win.webContents); return { mode: data.mode, quote: data.quote, offer: data.offer, usage: data.usage, credit: data.credit }; });
  let outcome;
  ipcMain.handle("decision", (event, id) => { assert.equal(event.sender, win.webContents); assert.equal(data.mode, "approve"); outcome = { id }; });
  ipcMain.handle("rehearse", (event, draft, sample) => {
    assert.equal(event.sender, win.webContents);
    assert.equal(data.mode, "rehearse");
    return new Promise((resolve, reject) => {
      const p = spawn(data.node, [data.program, "rehearse", data.stateDir, data.scratch, data.assets], { stdio: "pipe" });
      let out = "", err = "";
      p.stdout.on("data", b => out += b); p.stderr.on("data", b => err += b);
      p.on("error", reject); p.on("close", c => { if (c) reject(Error(err)); else { outcome = JSON.parse(out); resolve(outcome); } });
      p.stdin.end(JSON.stringify({ ...draft, sample, files: draft.files.map(f => ({ name: f.name, base64: Buffer.from(f.bytes).toString("base64") })) }));
    });
  });
  await win.loadFile(join(dir, "index.html"));
  const js = code => win.webContents.executeJavaScript(code, true);
  const until = async fn => { for (let n = 0; n < 1000; n++) { if (await fn()) return; await new Promise(r => setTimeout(r, 70)); } throw Error("Timed out. " + await js("document.body.innerText")); };
  if (data.mode === "rehearse") {
    await until(() => js('!!document.querySelector("input[type=file]")'));
    await js(`(()=>{const t=new DataTransfer();for(const f of ${JSON.stringify(data.sample.files)}) t.items.add(new File([Uint8Array.from(atob(f.base64),c=>c.charCodeAt(0))],f.name)); const e=document.querySelector("input[type=file]");e.files=t.files;e.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await until(() => js('!!document.querySelector("textarea")'));
    await js(`(()=>{const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;const fields=document.querySelectorAll("textarea");[${JSON.stringify(data.sample.outputs.join("\n"))},${JSON.stringify(data.sample.sample)}].forEach((v,i)=>{set.call(fields[i],v);fields[i].dispatchEvent(new Event("input",{bubbles:true}));});})()`);
    await until(() => js('!document.querySelector("button").disabled'));
    await js('document.querySelector("button").click()');
    await until(() => js('document.body.innerText.includes("Rehearsal passed")'));
  } else if (data.mode === "approve") {
    await until(() => js('!!document.querySelector("aside button")'));
    // The exact figures wait behind Details under the total (real test 5); open them to read every one.
    await js('document.querySelectorAll("details").forEach(d => { d.open = true; })');
    for (const el of ["article", "section", "aside"]) {
      const body = await js(`document.querySelector("${el}").innerText`);
      for (const label of ["Current agent balance", "Can be taken back now", "Claim deposits", "Registration rent", "Setup transaction fees"]) assert.ok(body.includes(label), label);
      assert.ok(body.includes(" SOL)"));
    }
    await js('document.querySelector("section .market-button-primary").click()');
    await until(() => outcome?.id === data.quote.quoteId);
  } else {
    await until(() => js('document.body.innerText.includes("Credit after model cost")'));
    const figures = await js('Array.from(document.querySelectorAll("dd"), e=>e.innerText)');
    assert.equal(figures[1], "$0.00");
    assert.equal(figures[2], data.expectedMargin);
    outcome = { figures };
  }
  process.stdout.write(JSON.stringify(outcome), () => { clearTimeout(deadline); app.exit(0); });
}).catch(e => { console.error(e); app.exit(1); });
