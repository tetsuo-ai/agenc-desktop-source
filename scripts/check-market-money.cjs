// Electron release check of Track A's cards against a private LiteSVM peer.
const { app, BrowserWindow, ipcMain } = require("electron");
const { buildSync } = require("esbuild");
const { fork } = require("node:child_process");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { once } = require("node:events");
const assert = require("node:assert/strict");

const dir = mkdtempSync(join(tmpdir(), "money-card-"));
const fixture = join(__dirname, "market-money");
const protocol = resolve(process.env.AGENC_PROTOCOL_DIR || resolve(__dirname, "../../protocol"));
app.setPath("userData", join(dir, "profile"));
app.disableHardwareAcceleration();
let peer;
const deadline = setTimeout(() => { peer?.kill(); app.exit(1); }, 90000);
app.whenReady().then(async () => {
  buildSync({ entryPoints: [join(fixture, "view.tsx")], bundle: true, platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }, outfile: join(dir, "view.js") });
  writeFileSync(join(dir, "index.html"), '<meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><div id="root"></div><script src="./view.js"></script>');
  peer = fork(join(fixture, "peer.mjs"), [], { execPath: process.env.AGENC_TEST_NODE || "node",
    env: { ...process.env, AGENC_PROTOCOL_DIR: protocol }, execArgv: [] });
  const [ready] = await Promise.race([once(peer, "message"), once(peer, "exit").then(() => { throw Error("Wallet fixture exited"); })]);
  assert.ok(ready.ready);
  let seq = 0;
  ipcMain.handle("money-fixture", (_e, action, ...args) => new Promise((ok, fail) => {
    const id = ++seq;
    const receive = msg => {
      if (msg.id !== id) return;
      peer.off("message", receive);
      msg.error ? fail(Error(msg.error)) : ok(msg.state);
    };
    peer.on("message", receive);
    peer.send({ id, action, args });
  }));
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, preload: join(fixture, "preload.cjs") } });
  await win.loadFile(join(dir, "index.html"));
  // Executed in the visible renderer, exercising the actual form controls.
  const result = await win.webContents.executeJavaScript(`(async () => {
    const wait = async test => { for (let i=0;i<250;i++) { const v=test(); if(v)return v; await new Promise(r=>setTimeout(r,40)); } throw Error(document.body.innerText); };
    const section = name => document.querySelector('[aria-label="'+name+'"]');
    const button = name => Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes(name));
    const transfer = await wait(()=>section("Transfer quote"));
    if (!transfer.innerText.includes("0.999995 SOL") || !transfer.innerText.includes("0.000005 SOL")) throw Error(transfer.innerText);
    button("Confirm transfer").click();
    const pending = await wait(()=>transfer.innerText.match(/Transfer pending\\. Receipt (\\S+)/)?.[1]);
    button("Reconnect wallet").click();
    const reopened = await wait(()=>section("Pending transfers"));
    if (!reopened.innerText.includes(pending)) throw Error("The reopened panel lost the original receipt");
    button("Check status").click();
    await wait(()=>reopened.innerText.includes("Last checked") && !button("Check status").disabled);
    button("Retry signed transfer").click();
    const confirmed = await wait(()=>reopened.innerText.match(/Transfer confirmed\\. Receipt (\\S+)/)?.[1]);
    const text = document.querySelector("textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(text,"Delivered the requested poem.");
    text.dispatchEvent(new Event("input",{bubbles:true}));
    (await wait(()=>!button("Sign and publish").disabled && button("Sign and publish"))).click();
    await wait(()=>section("Job review").innerText.includes("Verified creator review"));
    if (!section("Job review").innerText.includes("the provider's reputation on the marketplace")) throw Error("Missing settlement reputation");
    const score = section("Hired service").querySelector("select");
    score.value = "4"; score.dispatchEvent(new Event("change",{bubbles:true}));
    button("Review rating cost").click();
    (await wait(()=>button("Confirm rating"))).click();
    await wait(()=>section("Hired service").innerText.includes("4 of 5 stars"));
    button("Retire identity").click();
    await wait(()=>section("Contest registration").innerText.includes("confirmed. Credited"));
    const history = section("Wallet history");
    const first = history.querySelector("li button").textContent;
    button("Older transactions").click();
    await wait(()=>button("Latest transactions") && history.querySelector("li button").textContent !== first);
    button("Latest transactions").click();
    await wait(()=>history.querySelector("li button").textContent === first);
    button("Receipt ").click();
    await wait(()=>document.querySelector("output").textContent);
    return { pending, confirmed };
  })()`);
  assert.equal(result.pending, result.confirmed);
  console.log("Passed exact all, pending receipt, restart confirmation, creator review, settlement reputation, listing rating, stake credit and history receipt.");
  peer.disconnect();
  clearTimeout(deadline);
  app.exit(0);
}).catch(e => { console.error(e); peer?.kill(); clearTimeout(deadline); app.exit(1); });
