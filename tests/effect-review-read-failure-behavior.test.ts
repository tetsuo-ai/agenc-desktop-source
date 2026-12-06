import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

// A failed read of the session's actions says nothing about whether one is
// paused: after a daemon restart Core 0.19.37 refused the read with
// RUN_ID_AMBIGUOUS in chats where nothing had paused. The card may say only
// that the read failed.
const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("says only that the read failed when Core does not return the session's actions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "effect-review-read-failure-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      installDevMock();window.agenc.platform='linux';
      window.agenc.providerStatus=async()=>[{provider:'deepseek',usable:true,status:'usable'}];
      const fixture={reads:0,fail:true};window.fixture=fixture;
      window.agenc.effectReviews=async id=>{fixture.reads+=1;if(id==='mock-session-1'&&fixture.fail)throw new Error('run id conv-fixture has conflicting or unproved journal/admission owners');return [];};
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
        await until('document.querySelector(".effect-review-card")');
        const text=await js('return document.querySelector(".effect-review-card").innerText');
        // Refresh reads again; with nothing waiting the card goes away.
        await js('window.fixture.fail=false;[...document.querySelectorAll(".effect-review-card button")].find(b=>b.textContent==="Refresh").click()');
        await until('!document.querySelector(".effect-review-card")');
        console.log('RESULT:'+JSON.stringify({text}));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let text = ""; const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
      child.stdout.on("data", (x) => text += x); child.stderr.on("data", (x) => text += x);
      child.on("error", fail); child.on("close", (code) => { clearTimeout(timer); code === 0 ? done(text) : fail(Error(text)); });
    });
    const { text } = JSON.parse(output.split("\n").find((line) => line.startsWith("RESULT:"))!.slice(7)) as { text: string };
    expect(text).toContain("Could not read this session's actions");
    expect(text).toContain("could not check whether an action in this session is waiting for your answer");
    // Nothing is known to have paused, and there may be no error naming a call.
    expect(text).not.toMatch(/paused/i);
    expect(text).not.toContain("the call id from the error");
    expect(text).not.toContain("—");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
