import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

// While the daemon is away the effect review read reports nothing (no card
// that claims a failed read). The chat is hydrated again when the daemon
// comes back, and the card must read again then: a review Core holds must
// show without waiting for another turn, a window focus change or a reopen.
const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("shows a pending effect review after the daemon reconnects, with no new turn", async () => {
  const dir = await mkdtemp(join(tmpdir(), "effect-review-reconnect-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      installDevMock();window.agenc.platform='linux';
      window.agenc.providerStatus=async()=>[{provider:'deepseek',usable:true,status:'usable'}];
      const review={attempt:{runId:'run-1',stepId:'tool:turn-1:call-0',unknownEventId:'event:10',unknownSequence:10},toolCallId:'call-0',toolName:'browser_evaluate',arguments:'{"expression":"1"}',output:'IPC connection lost',reason:'unknown_outcome',evidenceRef:'desktop-effect-review:sha256:'+'a'.repeat(64),evidenceSha256:'a'.repeat(64),evidence:'{"record":"exact fixture"}'};
      const fixture={reads:0,connected:false,listeners:[]};window.fixture=fixture;
      // The bridge answers null while the daemon is away, Core's pending list after.
      window.agenc.effectReviews=async id=>{fixture.reads+=1;return id!=='mock-session-1'?[]:fixture.connected?[review]:null;};
      const onEvent=window.agenc.onEvent;window.agenc.onEvent=l=>{fixture.listeners.push(l);return onEvent(l);};
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const until=async s=>{for(let i=0;i<150;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,30));}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-600)'));};
        await win.loadFile(path.join(__dirname,'index.html'));
        await until('document.querySelector("[data-session-id=mock-session-1] .session-item-main")');
        await js('document.querySelector("[data-session-id=mock-session-1] .session-item-main").click()');
        await until('window.fixture.reads>0');
        await new Promise(r=>setTimeout(r,300));
        const cardWhileAway=await js('return !!document.querySelector(".effect-review-card")');
        const readsBefore=await js('return window.fixture.reads');
        // The daemon goes away and comes back; nothing is sent in the chat.
        await js('window.fixture.connected=true;for(const l of window.fixture.listeners){l({kind:"daemon-status",status:"disconnected",detail:"Reconnecting to the daemon.",uptimeMs:null});}');
        await new Promise(r=>setTimeout(r,100));
        await js('for(const l of window.fixture.listeners){l({kind:"daemon-status",status:"connected",detail:null,uptimeMs:1});}');
        await until('document.querySelector(".effect-review-card")?.dataset.effectCall==="call-0"');
        console.log('RESULT:'+JSON.stringify({cardWhileAway,readsBefore,readsAfter:await js('return window.fixture.reads'),text:await js('return document.querySelector(".effect-review-card").innerText')}));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let text = ""; const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
      child.stdout.on("data", (x) => text += x); child.stderr.on("data", (x) => text += x);
      child.on("error", fail); child.on("close", (code) => { clearTimeout(timer); code === 0 ? done(text) : fail(Error(text)); });
    });
    const result = JSON.parse(output.split("\n").find((line) => line.startsWith("RESULT:"))!.slice(7));
    expect(result.cardWhileAway).toBe(false);
    expect(result.readsAfter).toBeGreaterThan(result.readsBefore);
    expect(result.text.length).toBeGreaterThan(0);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
