import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it.each(["core", "newer-pick", "missing-field", "reconnect", "retry-read"])("review: waits for Core effort before sending a restored session (%s)", async mode => {
  const dir = await mkdtemp(join(tmpdir(), "session-effort-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      if(!localStorage.getItem('fixture')){
        localStorage.clear();localStorage.setItem('fixture','1');
        localStorage.setItem('agenc-desktop:model-choice-seen','1');
        localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({
          'mock-session-1':{title:'DeepSeek session',provider:'deepseek',model:'deepseek-v4-pro',reasoningEffort:'low'},
          'mock-session-2':{title:'Grok session',provider:'grok',model:'grok-4.7',reasoningEffort:'low'}
        }));
      }
      installDevMock();window.agenc.platform='linux';
      const ready=window.agenc.getState().then(s=>{s.defaultProvider='grok';s.defaultModel='grok-4.7';
        s.sessions=s.sessions.map((r,i)=>({...r,provider:i?'grok':'deepseek',model:i?'grok-4.7':'deepseek-v4-pro'}));return s});
      window.agenc.getState=()=>ready;
      window.agenc.providerStatus=async()=>[{provider:'grok',usable:true,status:'usable'},{provider:'deepseek',usable:true,status:'usable'}];
      const calls=[],writes=[],reads=[];
      const mode=FIXTURE_MODE;
      window.agenc.configGet=async()=> 'medium';window.agenc.configSet=async(k,v)=>{writes.push([k,v])};
      window.agenc.usage=async id=>{reads.push(id);const read=reads.length;await new Promise(resolve=>window.releaseEffort=resolve);if(mode==='retry-read'&&read===1)throw Error('temporary usage failure');return {inputTokens:0,outputTokens:0,totalTokens:0,costUsd:0,...(mode==='missing-field'?{}:{reasoningEffort:(mode==='reconnect'||mode==='retry-read')&&read>1?'high':id==='mock-session-1'?'max':'xhigh'})}};
      window.agenc.setSessionModel=async r=>({applied:true,provider:r.provider,model:r.model,runtimeSettingsEventId:'fixture',summary:'Switched'});
      window.agenc.prompt=async r=>{calls.push(r);setTimeout(()=>window.__mockEmit({kind:'turn-result',sessionId:r.sessionId,operationId:r.operationId,result:{stopReason:'completed',exitCode:0,finalMessage:'done'}}),30);return{accepted:true,operationId:r.operationId}};
      window.fixture={calls,writes,reads};ready.then(()=>createRoot(document.getElementById('root')).render(<App/>));
    `.replaceAll("FIXTURE_MODE", JSON.stringify(mode)), resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^https?:/.test(r.url)}));
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const wait=async s=>{for(let i=0;i<150;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,30))}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-1200)'))};
        const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
        const pill=()=>js('return document.querySelector(".composer .mep-pill")?.textContent');
        const open=async(id,effort)=>{await wait('document.querySelector(\'[data-session-id="'+id+'"] .session-item-main\')');await click('[data-session-id="'+id+'"] .session-item-main');await wait('window.fixture.reads.includes("'+id+'") && document.querySelector(".composer .mep-pill")?.textContent.includes("'+effort+'")');};
        const send=async()=>{await js('const t=document.querySelector(".composer textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"effort probe");t.dispatchEvent(new Event("input",{bubbles:true}));');await new Promise(r=>setTimeout(r,50));await js('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",bubbles:true}));');await new Promise(r=>setTimeout(r,150));};
        const chooseEffort=async label=>{await click('.composer .mep-pill');await js('[...document.querySelectorAll(".mep-row-main")].find(n=>n.textContent.startsWith("Effort")).click()');await wait('document.querySelector(".mep-sub-title")');await js('[...document.querySelectorAll(".mep-sub-title")].find(n=>n.textContent==='+JSON.stringify(label)+').closest("button").click()');};
        await win.loadFile(path.join(__dirname,'index.html'));
        await wait('document.querySelector(\'[data-session-id="mock-session-1"] .session-item-main\')');
        await click('[data-session-id="mock-session-1"] .session-item-main');
        await wait('window.fixture.reads.includes("mock-session-1")');
        if (FIXTURE_MODE === "newer-pick") await chooseEffort('High');
        await send();
        const beforeAuthority=await js('return window.fixture.calls');
        let afterOldGeneration=[];
        if (FIXTURE_MODE === "reconnect") {
          await js("window.releaseOldEffort = window.releaseEffort");
          await js('window.__mockEmit({kind:"daemon-status",status:"disconnected",detail:null,uptimeMs:null})');
          await new Promise(r=>setTimeout(r,50));
          await js('window.__mockEmit({kind:"daemon-status",status:"connected",detail:null,uptimeMs:1})');
          await new Promise(r=>setTimeout(r,50));
          await js('window.releaseOldEffort()');
          await wait('window.fixture.reads.length > 1');
          afterOldGeneration=await js('return window.fixture.calls');
        }
        if (FIXTURE_MODE === "retry-read") {
          await js('window.releaseEffort()');
          await wait('window.fixture.reads.length > 1');
          afterOldGeneration=await js('return window.fixture.calls');
        }
        await js('window.releaseEffort()');await new Promise(r=>setTimeout(r,200));
        process.stdout.write('RESULT:'+JSON.stringify({beforeAuthority,afterOldGeneration,pill:await pill(),afterAuthority:await js("return window.fixture.calls")})+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `.replaceAll("FIXTURE_MODE", JSON.stringify(mode)));
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, ["--no-sandbox", join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 40000);
      child.stdout.on("data", c => stdout += String(c)); child.stderr.on("data", c => stderr += String(c));
      child.on("error", fail); child.on("close", code => { clearTimeout(timer); code === 0 && stdout.includes("RESULT:") ? done(stdout) : fail(Error(stderr || stdout || "Electron exited without a result")); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    expect(result.beforeAuthority).toEqual([]);
    expect(result.afterOldGeneration).toEqual([]);
    expect(result.afterAuthority).toHaveLength(1);
    expect(result.afterAuthority[0].reasoningEffort).toBe((mode === "newer-pick" || mode === "reconnect" || mode === "retry-read") ? "high" : mode === "missing-field" ? "low" : "max");
    expect(result.pill).toBe((mode === "newer-pick" || mode === "reconnect" || mode === "retry-read") ? "V4 ProHigh" : mode === "missing-field" ? "V4 ProLow" : "V4 ProMax");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 50000);
