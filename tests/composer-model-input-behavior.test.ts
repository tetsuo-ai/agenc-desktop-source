import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps a new chat ready for native typing after model selection while defaults are saving", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-model-input-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      localStorage.clear();localStorage.setItem('agenc-desktop:last-provider','anthropic');
      localStorage.setItem('agenc-desktop:default-model','claude-sonnet-5');
      localStorage.setItem('agenc-desktop:model-choice-seen','1');installDevMock();
      const ready=window.agenc.getState().then(s=>{s.sessions=[];s.defaultProvider='anthropic';s.defaultModel='claude-sonnet-5';return s});
      window.agenc.getState=()=>ready;window.agenc.platform='linux';
      window.agenc.providerStatus=async()=>[{provider:'anthropic',usable:true,status:'usable',model:'claude-sonnet-5'}];
      let held=false,release;const calls={writes:0,pending:false,models:[]};
      window.agenc.setDefaultModel=async(provider,model)=>{calls.writes++;calls.models.push({provider,model});if(held){calls.pending=true;await new Promise(r=>release=r);calls.pending=false}};
      window.agenc.configGet=async()=>'';window.agenc.configSet=async()=>{};window.agenc.reloadDaemon=async()=>{};
      window.fixture={calls,hold:()=>held=true,release:()=>{held=false;release?.()},snap:()=>{const t=document.querySelector('.composer textarea');return{focused:document.activeElement===t,active:document.activeElement?.outerHTML.slice(0,200),disabled:t?.disabled,value:t?.value,pending:calls.pending,selected:calls.models.at(-1)}}};
      ready.then(()=>createRoot(document.getElementById('root')).render(<App/>));
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron');const path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1100,height:820,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^https?:/.test(r.url)}));
        await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
        await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
        await win.loadFile(path.join(__dirname,'index.html'));
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const wait=async s=>{for(let i=0;i<100;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,25))}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-800)'))};
        const click=async selector=>{const p=await js('const e=document.querySelector('+JSON.stringify(selector)+');if(!e)throw Error("Missing click target");const r=e.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}');for(const type of['mouseMove','mouseDown','mouseUp'])win.webContents.sendInputEvent({type,button:'left',clickCount:1,...p});};
        await wait('document.querySelector(".composer textarea")&&window.fixture.calls.writes>0');
        const type=async text=>{for(const keyCode of text){win.webContents.sendInputEvent({type:'keyDown',keyCode:keyCode===' '?'Space':keyCode});win.webContents.sendInputEvent({type:'char',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode:keyCode===' '?'Space':keyCode})}await new Promise(r=>setTimeout(r,25))};
        const results=[];
        for(const browser of[false,true]){
          await js('window.fixture.hold();document.querySelector(".composer textarea").focus()');
          await type(browser?' browser draft':'draft');
          await click('.mep-pill');await wait('document.querySelector(".mep-menu")');
          if(browser){
            await js('[...document.querySelectorAll(".mep-menu button")].find(n=>n.textContent.includes("All models")).click()');
            await wait('document.querySelector(".mp-row:not(.selected)")');
            await js('const row=[...document.querySelectorAll(".mp-row")].find(n=>n.textContent.toLowerCase().includes("haiku 4.5"));if(!row)throw Error("Missing Haiku 4.5 picker row");row.dataset.reviewedTarget="yes"');
            await click('[data-reviewed-target=yes]');
          }else{
            await click('.mep-row-main');await wait('document.querySelector(".mep-sub-item[aria-checked=false]")');
            await js('const row=[...document.querySelectorAll(".mep-sub-item")].find(n=>n.textContent.toLowerCase().includes("sonnet 5.5"));if(!row)throw Error("Missing Sonnet 5.5 submenu row");row.dataset.reviewedTarget="yes"');
            await click('[data-reviewed-target=yes]');
          }
          await wait('window.fixture.calls.pending');
          const before=await js('return window.fixture.snap()');
          await type(' typed');
          await new Promise(r=>setTimeout(r,200));
          const after=await js('return window.fixture.snap()');
          // A deliberate click must also accept input without waiting for Core.
          await click('.composer textarea');await type(' clicked');
          const clicked=await js('return window.fixture.snap()');results.push({browser,before,after,clicked});
          await js('window.fixture.release()');await wait('!window.fixture.calls.pending');
        }
        const writes=await js('return window.fixture.calls.writes');
        await click('.mep-pill');await wait('document.querySelector(".mep-menu")');
        await click('.mep-row-main');await wait('document.querySelector(".mep-sub-item[aria-checked=true]")');
        await click('.mep-sub-item[aria-checked=true]');
        await type(' same');
        if(!await js('return window.fixture.snap().focused&&window.fixture.snap().value.includes(" same")&&window.fixture.calls.writes==='+writes))throw Error('Reselecting the current model lost focus or rewrote the default');
        process.stdout.write('MODEL_INPUT_RESULT:'+JSON.stringify(results)+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, ["--no-sandbox", join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
      child.stdout.on("data", chunk => stdout += String(chunk)); child.stderr.on("data", chunk => stderr += String(chunk));
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(stderr)); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("MODEL_INPUT_RESULT:"))!.slice("MODEL_INPUT_RESULT:".length));
    for (const state of result) {
      expect(state.before, JSON.stringify(state)).toMatchObject({ focused: true, disabled: false, pending: true });
      expect(state.before.selected).toEqual({ provider: "anthropic", model: state.browser ? "claude-haiku-4-5-20251001" : "claude-sonnet-5-5" });
      expect(state.after.value).toBe(state.before.value + " typed");
      expect(state.clicked.focused).toBe(true);
      expect(state.clicked.value).toContain(" clicked");
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 25000);
