import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it.each(["two-sends", "failed-forever", "stuck-reconnect", "retry", "cancel", "deadline", "busy-invalidation", "busy-recovery"])("verifies effort before dispatch and retains blocked input (%s)", async mode => {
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
      window.agenc.usage=async id=>{
        reads.push(id);const read=reads.length;
        if((mode==='failed-forever'||mode==='retry'||mode==='cancel')&&!window.recovered)throw Error('authority service unavailable');
        if(mode==='busy-invalidation'&&read>1)throw Error('authority service unavailable');
        const usage={inputTokens:0,outputTokens:0,totalTokens:0,costUsd:0};
        if(mode.startsWith('busy-')&&read===1)return {...usage,reasoningEffort:'max'};
        await new Promise(resolve=>window.releaseEffort=resolve);
        return {...usage,reasoningEffort:mode==='busy-recovery'&&read>1?'high':id==='mock-session-1'?'max':'xhigh'};
      };
      window.agenc.setSessionModel=async r=>({applied:true,provider:r.provider,model:r.model,runtimeSettingsEventId:'fixture',summary:'Switched'});
      window.agenc.prompt=async r=>{calls.push(r);if(mode.startsWith('busy-')&&calls.length===1)return {accepted:false,code:'TURN_IN_PROGRESS',operationId:r.operationId};setTimeout(()=>window.__mockEmit({kind:'turn-result',sessionId:r.sessionId,operationId:r.operationId,result:{stopReason:'completed',exitCode:0,finalMessage:'done'}}),30);return{accepted:true,operationId:r.operationId}};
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
        const send=async()=>{await js('const t=document.querySelector(".composer textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"effort probe");t.dispatchEvent(new Event("input",{bubbles:true}));');await new Promise(r=>setTimeout(r,50));await js('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",bubbles:true}));');await new Promise(r=>setTimeout(r,150));};
        await win.loadFile(path.join(__dirname,'index.html'));
        await wait('document.querySelector(\'[data-session-id="mock-session-1"] .session-item-main\')');
        await click('[data-session-id="mock-session-1"] .session-item-main');
        await wait('window.fixture.reads.includes("mock-session-1")');
        if (FIXTURE_MODE.startsWith("busy-")) await new Promise(r=>setTimeout(r,150));
        await send();
        if (FIXTURE_MODE.startsWith("busy-")) {
          await wait('window.fixture.calls.length === 1');
          await js('window.__mockEmit({kind:"session-observer-invalidated",sessionId:"mock-session-1"})');
        }
        if (FIXTURE_MODE === "two-sends") await send();
        const beforeAuthority=await js('return window.fixture.calls');
        if (FIXTURE_MODE === "stuck-reconnect") {
          await js('window.__mockEmit({kind:"daemon-status",status:"disconnected",detail:null,uptimeMs:null})');
          await new Promise(r=>setTimeout(r,50));
          await js('window.__mockEmit({kind:"daemon-status",status:"connected",detail:null,uptimeMs:1})');
        }
        if (FIXTURE_MODE === "two-sends") {
          await js('window.releaseEffort()');
          await wait('window.fixture.calls.length === 2');
        } else { await new Promise(r=>setTimeout(r,FIXTURE_MODE === "deadline" ? 31000 : 6500)); }
        if (process.env.EFFORT_CAPTURE_DIR && FIXTURE_MODE === "failed-forever") {
          for (const theme of ["dark", "glass"]) {
            await js('document.documentElement.classList.remove("theme-dark","theme-glass");document.documentElement.classList.add("theme-'+theme+'")');
            await new Promise(r=>setTimeout(r,100));
            require('node:fs').writeFileSync(path.join(process.env.EFFORT_CAPTURE_DIR,'round2-authority-'+theme+'.png'),(await win.webContents.capturePage()).toPNG());
          }
        }
        const exhaustedBody=await js('return document.body.innerText');
        const exhaustedReads=await js('return window.fixture.reads.length');
        if (FIXTURE_MODE === "busy-recovery") {
          await js('window.releaseEffort()');
          await wait('window.fixture.calls.length === 2');
          await new Promise(r=>setTimeout(r,2200));
        }
        if (FIXTURE_MODE === "retry") {
          await js('window.recovered=true;[...document.querySelectorAll(".session-notice button")].find(b=>b.textContent==="Retry").click()');
          await wait('window.fixture.reads.length === 4');
          await js('window.releaseEffort()');
          await wait('window.fixture.calls.length === 1');
        }
        if (FIXTURE_MODE === "cancel") {
          await js('[...document.querySelectorAll(".session-notice button")].find(b=>b.textContent==="cancel").click()');
          await new Promise(r=>setTimeout(r,1200));
        }
        process.stdout.write('RESULT:'+JSON.stringify({exhaustedBody,exhaustedReads,beforeAuthority,pill:await pill(),calls:await js('return window.fixture.calls'),writes:await js('return window.fixture.writes'),reads:await js('return window.fixture.reads'),body:await js('return document.body.innerText')})+'\n');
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
    expect(result.writes).toEqual([]);
    if (!mode.startsWith("busy-")) expect(result.beforeAuthority).toEqual([]);
    if (mode === "two-sends") {
      expect(result.calls).toHaveLength(2);
      expect(result.calls.map((r: any) => r.reasoningEffort)).toEqual(["max", "max"]);
      expect(new Set(result.calls.map((r: any) => r.clientMessageId)).size).toBe(2);
    } else if (mode === "retry") {
      expect(result.exhaustedReads).toBe(3);
      expect(result.exhaustedBody).toContain("Effort could not be verified. Your message was not sent.");
      expect(result.calls).toHaveLength(1);
      expect(result.calls[0].reasoningEffort).toBe("max");
    } else if (mode === "cancel") {
      expect(result.reads).toHaveLength(3);
      expect(result.calls).toEqual([]);
      expect(result.body).not.toContain("effort probe");
    } else if (mode === "busy-recovery") {
      expect(result.calls).toHaveLength(2);
      expect(result.calls.map((r: any) => r.reasoningEffort)).toEqual(["max", "high"]);
      expect(result.calls[0].clientMessageId).toBe(result.calls[1].clientMessageId);
    } else if (mode === "busy-invalidation") {
      expect(result.calls).toHaveLength(1);
      expect(result.reads).toHaveLength(4);
      expect(result.body).toContain("cancel");
      expect(result.body).toContain("Effort could not be verified. Your message was not sent.");
      expect(result.body).toContain("Retry");
    } else {
      expect(result.calls).toEqual([]);
      if(mode === "failed-forever") {
        expect(result.reads).toHaveLength(3);
        expect(result.body).toContain("Effort could not be verified. Your message was not sent.");
        expect(result.body).toContain("Retry");
        expect(result.body).toContain("cancel");
        expect(result.body).not.toContain("you can keep chatting");
      } else if (mode === "deadline") {
        expect(result.reads).toHaveLength(1);
        expect(result.body).toContain("Effort could not be verified. Your message was not sent.");
      } else {
        expect(result.reads).toHaveLength(2);
        expect(result.body).toContain("Verifying effort before sending your message.");
      }
      expect(result.body).toContain("effort probe");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 50000);
