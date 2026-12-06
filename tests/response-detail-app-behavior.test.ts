import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// The whole App on the development bridge, in an offscreen sandboxed window.
// The fixture bridge confirms a level the way the main process does after
// Core accepts it: a sessions-updated row carrying Core's modelVerbosity.
it("response detail: per-conversation persistence, Core authority, and independence from model and effort", async () => {
  const dir = await mkdtemp(join(tmpdir(), "response-detail-app-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      if(!localStorage.getItem('fixture')){
        localStorage.clear();localStorage.setItem('fixture','1');
        localStorage.setItem('agenc-desktop:model-choice-seen','1');
        localStorage.setItem('agenc-desktop:app-theme','dark');
        localStorage.setItem('agenc-desktop:default-project-mode','none');
        localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({
          'mock-session-1':{title:'DeepSeek session',provider:'deepseek',model:'deepseek-v4-pro',reasoningEffort:'max'},
          'mock-session-2':{title:'Grok session',provider:'grok',model:'grok-4.7',reasoningEffort:'xhigh'}
        }));
      }
      installDevMock();window.agenc.platform='linux';
      const ready=window.agenc.getState().then(s=>{s.defaultProvider='grok';s.defaultModel='grok-4.7';
        s.sessions=s.sessions.map((r,i)=>({...r,provider:i?'grok':'deepseek',model:i?'grok-4.7':'deepseek-v4-pro'}));return s});
      window.agenc.getState=()=>ready;
      window.agenc.providerStatus=async()=>[{provider:'grok',usable:true,status:'usable'},{provider:'deepseek',usable:true,status:'usable'}];
      const calls=[];
      window.agenc.configGet=async()=> '';window.agenc.configSet=async()=>{};
      window.agenc.usage=async id=>({inputTokens:0,outputTokens:0,totalTokens:0,costUsd:0,reasoningEffort:id==='mock-session-1'?'max':'xhigh'});
      window.agenc.setSessionModel=async r=>({applied:true,provider:r.provider,model:r.model,runtimeSettingsEventId:'fixture',summary:'Switched'});
      const core={};
      window.agenc.prompt=async r=>{calls.push(r);
        if(r.reasoningEffort!==undefined)window.__mockEmit({kind:'session-effort-applied',sessionId:r.sessionId,operationId:r.operationId});
        if(r.modelVerbosity!==undefined){core[r.sessionId]=r.modelVerbosity;const s=await window.agenc.getState();
          window.__mockEmit({kind:'sessions-updated',sessions:s.sessions.map(row=>row.sessionId in core?{...row,modelVerbosity:core[row.sessionId]}:row)});}
        setTimeout(()=>window.__mockEmit({kind:'turn-result',sessionId:r.sessionId,operationId:r.operationId,result:{stopReason:'completed',exitCode:0,finalMessage:'done'}}),30);
        return{accepted:true,operationId:r.operationId}};
      window.fixture={calls,core};ready.then(()=>createRoot(document.getElementById('root')).render(<App/>));
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^https?:/.test(r.url)}));
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const wait=async s=>{for(let i=0;i<150;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,30))}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-600)'))};
        const pause=ms=>new Promise(r=>setTimeout(r,ms));
        const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
        const detail=()=>js('const r=document.querySelector(".composer .response-detail");return r&&{label:r.querySelector(".response-detail-label").textContent,disabled:r.querySelector(".response-detail-trigger").getAttribute("aria-disabled"),open:r.classList.contains("is-open"),title:r.getAttribute("title")}');
        const pill=()=>js('return document.querySelector(".composer .mep-pill")?.textContent');
        const open=async(id,effort)=>{await wait('document.querySelector(\'[data-session-id="'+id+'"] .session-item-main\')');await click('[data-session-id="'+id+'"] .session-item-main');await wait('document.querySelector(".composer .mep-pill")?.textContent.includes("'+effort+'") && document.querySelector(".composer .response-detail")');await pause(120);};
        const send=async text=>{const before=await js('return window.fixture.calls.length');await js('const t=document.querySelector(".composer textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,'+JSON.stringify(text||"detail probe")+');t.dispatchEvent(new Event("input",{bubbles:true}));');await pause(50);await js('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",bubbles:true}));');await wait('window.fixture.calls.length>'+before);await pause(150);return js('return window.fixture.calls.at(-1)');};
        const choose=async label=>{await click('.composer .response-detail-label');await wait('document.querySelector(".composer .response-detail.is-open")');await js('[...document.querySelectorAll(".composer .response-detail [role=radio]")].find(n=>n.textContent==='+JSON.stringify(label)+').click()');await wait('!document.querySelector(".composer .response-detail.is-open")');};
        const chooseEffort=async label=>{await click('.composer .mep-pill');await js('[...document.querySelectorAll(".mep-row-main")].find(n=>n.textContent.startsWith("Effort")).click()');await wait('document.querySelector(".mep-sub-title")');await js('[...document.querySelectorAll(".mep-sub-title")].find(n=>n.textContent==='+JSON.stringify(label)+').closest("button").click()');};
        const picked=r=>({session:r.sessionId,verbosity:'modelVerbosity' in r?r.modelVerbosity:'absent',effort:r.reasoningEffort});
        const result={};
        await win.loadFile(path.join(__dirname,'index.html'));

        // Each conversation owns its level; only a pick Core has not confirmed is sent.
        await open('mock-session-1','Max');result.initial=await detail();
        await choose('Concise');result.afterPick={detail:await detail(),pill:await pill()};
        result.first=picked(await send());
        await open('mock-session-2','Xhigh');result.other=await detail();
        result.second=picked(await send());
        await open('mock-session-1','Max');result.back=await detail();
        result.third=picked(await send());

        // Effort and model changes leave response detail alone, and the reverse.
        await chooseEffort('High');await wait('document.querySelector(".composer .mep-pill")?.textContent.includes("High")');
        result.afterEffort=await detail();result.fourth=picked(await send());
        await open('mock-session-2','Xhigh');await choose('Detailed');result.pillAfterDetail=await pill();
        await click('.composer .mep-pill');await js('[...document.querySelectorAll(".mep-row-main")].find(n=>n.textContent.startsWith("Model")).click()');
        await wait('document.querySelector(".mep-sub-item[aria-checked=false]")');await js('[...document.querySelectorAll(".mep-sub-title")].find(n=>n.textContent==="Grok 4.5").closest("button").click()');
        await wait('document.querySelector(".composer .mep-pill")?.textContent==="Grok 4.5High"');
        result.afterModel=await detail();result.fifth=picked(await send());
        result.meta=await js('const m=JSON.parse(localStorage.getItem("agenc-desktop:session-meta"));return {one:m["mock-session-1"].modelVerbosity,two:m["mock-session-2"].modelVerbosity}');

        // Reopen after a restart: local metadata paints first, Core's durable value wins.
        await win.reload();await pause(300);
        await open('mock-session-1','Max');result.reopenedLocal=await detail();
        await js('const s=await window.agenc.getState();window.__mockEmit({kind:"sessions-updated",sessions:s.sessions.map(r=>r.sessionId==="mock-session-1"?{...r,modelVerbosity:null}:r)})');
        await wait('document.querySelector(".composer .response-detail-label")?.textContent==="Balanced"');
        result.reopenedCore=await detail();
        result.metaAfterCore=await js('return JSON.parse(localStorage.getItem("agenc-desktop:session-meta"))["mock-session-1"].modelVerbosity');
        result.sixth=picked(await send());

        // A pick not yet confirmed by Core survives reload and the old Core report.
        await choose('Detailed');
        await wait('JSON.parse(localStorage.getItem("agenc-desktop:session-meta"))["mock-session-1"].modelVerbosityPending===true');
        result.pendingStored=await js('return JSON.parse(localStorage.getItem("agenc-desktop:session-meta"))["mock-session-1"]');
        await win.reload();await pause(300);
        await open('mock-session-1','Max');result.pendingReopened=await detail();
        await js('const s=await window.agenc.getState();window.__mockEmit({kind:"sessions-updated",sessions:s.sessions.map(r=>r.sessionId==="mock-session-1"?{...r,modelVerbosity:null}:r)})');
        result.pendingAfterCore=await detail();
        result.pendingSent=picked(await send());
        await wait('JSON.parse(localStorage.getItem("agenc-desktop:session-meta"))["mock-session-1"].modelVerbosityPending===false');
        result.pendingCleared=await js('return JSON.parse(localStorage.getItem("agenc-desktop:session-meta"))["mock-session-1"].modelVerbosityPending');

        // A Core without the capability: visible, inoperable, explained, never sent.
        await js('window.__mockEmit({kind:"daemon-status",status:"connected",detail:null,uptimeMs:1,responseDetailAvailable:false})');
        await pause(120);await click('.composer .response-detail-label');await pause(120);result.oldCore=await detail();
        await js('window.__mockEmit({kind:"daemon-status",status:"connected",detail:null,uptimeMs:1,responseDetailAvailable:true})');await pause(120);

        // The welcome composer starts Balanced and hands a chosen level to the new conversation only.
        await click('.side-primary-new-session');
        await wait('document.querySelector(".composer .response-detail") && !document.querySelector(".session-item.active, [data-session-id].active")');await pause(200);
        result.welcome=await detail();
        await choose('Detailed');
        result.welcomeFirst=picked(await send('start a conversation'));
        result.newSession=await detail();
        await click('.side-primary-new-session');await pause(300);result.nextWelcome=await detail();
        process.stdout.write('RESULT:'+JSON.stringify(result)+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, ["--no-sandbox", join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 50000);
      child.stdout.on("data", c => stdout += String(c)); child.stderr.on("data", c => stderr += String(c));
      child.on("error", fail); child.on("close", code => { clearTimeout(timer); code === 0 && stdout.includes("RESULT:") ? done(stdout) : fail(Error(stderr || stdout || "Electron exited without a result")); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    const balanced = { label: "Balanced", disabled: null, open: false, title: null };
    expect(result.initial).toEqual(balanced);
    expect(result.afterPick).toEqual({ detail: { ...balanced, label: "Concise" }, pill: "V4 ProMax" });
    expect(result.first).toEqual({ session: "mock-session-1", verbosity: "low", effort: "max" });
    expect(result.other).toEqual(balanced);
    expect(result.second).toEqual({ session: "mock-session-2", verbosity: "absent", effort: "xhigh" });
    expect(result.back.label).toBe("Concise");
    expect(result.third).toEqual({ session: "mock-session-1", verbosity: "absent", effort: "max" });
    expect(result.afterEffort.label).toBe("Concise");
    expect(result.fourth).toEqual({ session: "mock-session-1", verbosity: "absent", effort: "high" });
    expect(result.pillAfterDetail).toBe("Grok 4.7Xhigh");
    expect(result.afterModel.label).toBe("Detailed");
    expect(result.fifth).toEqual({ session: "mock-session-2", verbosity: "high", effort: "high" });
    expect(result.meta).toEqual({ one: "low", two: "high" });
    expect(result.reopenedLocal.label).toBe("Concise");
    expect(result.reopenedCore.label).toBe("Balanced");
    expect(result.metaAfterCore).toBeNull();
    expect(result.sixth).toEqual({ session: "mock-session-1", verbosity: "absent", effort: "max" });
    expect(result.pendingStored).toMatchObject({ modelVerbosity: "high", modelVerbosityPending: true });
    expect(result.pendingReopened.label).toBe("Detailed");
    expect(result.pendingAfterCore.label).toBe("Detailed");
    expect(result.pendingSent).toEqual({ session: "mock-session-1", verbosity: "high", effort: "max" });
    expect(result.pendingCleared).toBe(false);
    expect(result.oldCore).toEqual({ label: "Balanced", disabled: "true", open: false,
      title: "This AgenC Core cannot set response detail. Update AgenC Core to use it." });
    expect(result.welcome).toEqual(balanced);
    expect(result.welcomeFirst.verbosity).toBe("high");
    expect(result.newSession.label).toBe("Detailed");
    expect(result.welcomeFirst.session).toMatch(/^mock-\d+$/);
    // The next new conversation starts Balanced again.
    expect(result.nextWelcome).toEqual(balanced);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60000);
