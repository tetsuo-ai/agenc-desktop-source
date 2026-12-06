// Run from Desktop with AGENC_PROTOCOL_DIR set to the matching, built clone.
const { app, ipcMain, BrowserWindow } = require("electron");
const { buildSync } = require("esbuild");
const { fork } = require("node:child_process");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const assert = require("node:assert/strict");
const dir = mkdtempSync(join(tmpdir(), "market-private-electron-"));
app.setPath("userData", dir);
app.disableHardwareAcceleration();
const protocol = resolve(process.env.AGENC_PROTOCOL_DIR || "../protocol");
const host = fork(join(__dirname, "market-private/fixture.mjs"), [], { execPath: "node",
  execArgv: ["--import", require.resolve("tsx", { paths: [protocol] })],
  env: { ...process.env, AGENC_PROTOCOL_DIR: protocol } });
let next = 0;
const pending = new Map();
host.on("message", ({ id, result, error }) => {
  const p = pending.get(id);
  if (p) { pending.delete(id); if (error) p.reject(Error(error)); else p.resolve(result); }
});
function call(op, arg) {
  const id = ++next;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); host.send({ id, op, arg }); });
}
const timeout = setTimeout(() => { console.error("Private job check timed out"); host.kill(); app.exit(1); }, 90000);
app.whenReady().then(async () => {
  let exit = 0, win;
  try {
    buildSync({ entryPoints: [join(__dirname, "market-private/panels.tsx")], jsx: "automatic", bundle: true,
      define: { "process.env.NODE_ENV": '"production"' }, outfile: join(dir, "panels.js") });
    writeFileSync(join(dir, "index.html"), '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><div id="root"></div><script src="panels.js"></script>');
    writeFileSync(join(dir, "preload.cjs"), 'const {contextBridge,ipcRenderer}=require("electron");contextBridge.exposeInMainWorld("fixture",{call:(op,arg)=>ipcRenderer.invoke("fixture",op,arg)});');
    win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, preload: join(dir, "preload.cjs"), contextIsolation: true } });
    ipcMain.handle("fixture", (event, op, arg) => {
      assert.equal(event.sender, win.webContents);
      return call(op, arg);
    });
    const js = s => win.webContents.executeJavaScript(s);
    const text = () => js("document.body.innerText");
    const until = async expected => {
      for (let i = 0; i < 200; i++) {
        if ((await text()).includes(expected)) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error("Panel did not show " + expected + "\n" + await text());
    };
    const click = name => js(`Array.from(document.querySelectorAll("button")).find(b=>b.textContent===${JSON.stringify(name)}).click()`);
    await win.loadFile(join(dir, "index.html"));
    await until("Public brief");
    await js(`(()=>{const t=new DataTransfer();t.items.add(new File(["secret sample"],"agenc-private-inputs.json"));const el=document.querySelector("input");el.files=t.files;el.dispatchEvent(new Event("change",{bubbles:true}));})()`);
    await until("agenc-private-inputs.json"); await click("Approve these files");
    await until("Release these files"); await click("Release these files");
    await until("Waiting for buyer"); await until("Room received version 1"); await until("Worker received version 1");
    await until("report.csv: missing promised file");
    await call("restart"); await win.loadFile(join(dir, "index.html")); await until("Which sample period?");
    await click("Reply");
    await js(`(()=>{const el=document.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"November");el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await click("Send reply"); await until("Repair and export"); await click("Repair and export");
    await until("Sample report is ready."); await click("report.csv"); await until("Read 60000 bytes");
    console.log("Private Market Electron passed: picker, exact grant, both receipts, missing output, restart/reply/resume, repaired delivery and full file.");
  } catch (e) { console.error(e); exit = 1; }
  finally { clearTimeout(timeout); host.disconnect(); win?.destroy(); app.exit(exit); }
});
