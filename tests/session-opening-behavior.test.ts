import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("shows delayed session loading, clears on ready or failure, and never flashes on fast opens", async () => {
  const dir = await mkdtemp(join(tmpdir(), "session-opening-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import{applyTheme,loadSettings}from'./src/renderer/src/settings.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      localStorage.clear();localStorage.setItem('agenc-desktop:model-choice-seen','1');
      localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({
        'mock-session-1':{title:'Slow session'},'mock-session-2':{title:'Fast session'},'mock-session-3':{title:'Failed session'}
      }));
      installDevMock();window.agenc.platform='linux';
      const getState=window.agenc.getState;
      window.agenc.getState=async()=>{const s=await getState();return {...s,sessions:[...s.sessions,{...s.sessions[0],sessionId:'mock-session-3'}]}};
      const snapshot=id=>({schemaVersion:2,sessionId:id,historyEpoch:'initial',asOfSequence:1,entries:[{role:'assistant',text:'The transcript is ready.',messageId:'answer',committedSequence:1}]});
      window.agenc.transcript=id=>id==='mock-session-2'?Promise.resolve(snapshot(id)):new Promise((resolve,reject)=>{window.finishOpen=()=>resolve(snapshot(id));window.failOpen=()=>reject(Error('open failed'))});
      window.reviewReads=[];window.agenc.effectReviews=async id=>{window.reviewReads.push(id);return []};
      window.agenc.usage=async()=>({inputTokens:0,outputTokens:0,totalTokens:0,costUsd:0});
      window.qaTheme=theme=>applyTheme({...loadSettings(),appTheme:theme,glassTheme:false});window.qaTheme('dark');
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path'),fs=require('node:fs');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:true,width:1200,height:900,webPreferences:{backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^https?:/.test(r.url)}));
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const delay=ms=>new Promise(r=>setTimeout(r,ms));
        const wait=async s=>{for(let i=0;i<250;i++){if(await js('return '+s))return;await delay(20)}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-1200)'))};
        const click=id=>js('document.querySelector(\'[data-session-id="'+id+'"] .session-item-main\').click()');
        const geometry=()=>js('const zone=document.querySelector(".transcript-zone").getBoundingClientRect(),logo=document.querySelector(".session-opening-logo").getBoundingClientRect(),loader=document.querySelector(".session-opening").getBoundingClientRect();return {zone:{x:zone.x,y:zone.y,width:zone.width,height:zone.height},logo:{x:logo.x,y:logo.y,width:logo.width,height:logo.height},loader:{x:loader.x,y:loader.y,width:loader.width,height:loader.height},composer:document.querySelector(".composer").getBoundingClientRect().top,color:getComputedStyle(document.querySelector(".session-opening")).color,animation:getComputedStyle(document.querySelector(".session-opening .ticker-activity-ink")).animationName}');
        const capture=async name=>{if(!process.env.AGENC_SESSION_OPEN_CAPTURES)return;const r=await win.webContents.debugger.sendCommand('Page.captureScreenshot',{format:'png',fromSurface:false});fs.mkdirSync(process.env.AGENC_SESSION_OPEN_CAPTURES,{recursive:true});fs.writeFileSync(path.join(process.env.AGENC_SESSION_OPEN_CAPTURES,name+'.png'),Buffer.from(r.data,'base64'))};
        await win.loadFile(path.join(__dirname,'index.html'));win.webContents.debugger.attach('1.3');
        await wait('document.querySelector(\'[data-session-id="mock-session-1"] .session-item-main\')');
        await click('mock-session-1');
        const immediate=await js('return !!document.querySelector(".session-opening")');
        await wait('document.querySelector(".session-opening .ticker-activity-ink")');
        const readsWhileOpening=await js('return window.reviewReads');const dark=await geometry();await capture('loading-dark');
        await js('window.qaTheme("light")');await delay(100);const light=await geometry();await capture('loading-light');
        await win.setSize(760,800);await delay(100);const narrow=await geometry();await capture('loading-light-narrow');
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        const reduced=await geometry();
        await js('window.finishOpen()');await wait('document.querySelector(".transcript")?.textContent.includes("The transcript is ready.")');
        await wait('window.reviewReads.includes("mock-session-1")');
        const ready=await js('return {loading:!!document.querySelector(".session-opening"),composer:document.querySelector(".composer").getBoundingClientRect().top}');
        await js('window.loaderAppeared=false;window.observeLoader=new MutationObserver(()=>{if(document.querySelector(".session-opening"))window.loaderAppeared=true});window.observeLoader.observe(document.body,{subtree:true,childList:true})');
        await click('mock-session-2');await delay(300);const fast=await js('window.observeLoader.disconnect();return window.loaderAppeared');
        await click('mock-session-3');await wait('document.querySelector(".session-opening")');await js('window.failOpen()');await wait('document.querySelector(".transcript")?.textContent.includes("Couldn")');
        const failed=await js('return {loading:!!document.querySelector(".session-opening"),text:document.querySelector(".transcript").textContent}');
        process.stdout.write('RESULT:'+JSON.stringify({readsWhileOpening,immediate,dark,light,narrow,reduced,ready,fast,failed})+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, ["--no-sandbox", join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "", AGENC_HOME: join(dir, "home") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 45000);
      child.stdout.on("data", c => stdout += String(c)); child.stderr.on("data", c => stderr += String(c));
      child.on("error", fail); child.on("close", code => { clearTimeout(timer); code === 0 && stdout.includes("RESULT:") ? done(stdout) : fail(Error(stderr || stdout || "Electron exited without a result")); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    expect(result.readsWhileOpening).toEqual([]);
    expect(result.immediate).toBe(false);
    expect(result.dark.animation).not.toBe("none");
    expect(result.dark.color).not.toBe(result.light.color);
    for (const { zone, loader, logo } of [result.dark, result.light, result.narrow]) {
      expect(loader).toEqual(zone);
      expect(Math.abs(logo.x + logo.width / 2 - zone.x - zone.width / 2)).toBeLessThan(1);
    }
    expect(result.reduced.animation).toBe("none");
    expect(result.ready.loading).toBe(false);
    expect(result.ready.composer).toBe(result.narrow.composer);
    expect(result.fast).toBe(false);
    expect(result.failed.loading).toBe(false);
    expect(result.failed.text).toContain("Couldn't open this chat.");
    expect(result.failed.text).toContain("Try again");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60000);
