import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// Setup used to wait for the 141 MB speech model: on 2026-11-21 a fresh
// install on a home connection took 57 s from launch to the app, 36 s of it
// the download. Setup now waits for Core only, and voice asks for the model
// where it is offered.
it("finishes setup on Core alone, never touches the speech model, and keeps the bar moving while another app has focus", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-first-run-no-speech-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {FirstRunFlow} from './src/renderer/src/components/FirstRunFlow.tsx';
      let focused=true, completed=0, renders=0, microphones=0, listener=null;
      const speech=[];
      const empty={health:false,providers:false,sessions:false,plugins:false,skills:false};
      let current={phase:'starting',detail:null,inventory:empty};
      // Everything the person was shown, from the first render to the last.
      window.seen={captions:[],text:new Set()};
      new MutationObserver(()=>{
        // The bar's value text: every step, before the caption line's readable hold merges fast ones.
        const caption=document.querySelector('[role=progressbar]')?.getAttribute('aria-valuetext');
        if(caption&&window.seen.captions.at(-1)!==caption)window.seen.captions.push(caption);
        window.seen.text.add(document.body.innerText);
      }).observe(document.getElementById('root'),{subtree:true,childList:true,characterData:true,attributes:true});
      Object.defineProperty(document,'hasFocus',{value:()=>focused});
      Object.defineProperty(document,'visibilityState',{get:()=>'visible'});
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{microphones++;throw Error('Unexpected microphone')}});
      const refuse=name=>(...args)=>{speech.push(name);throw Error('Setup must not touch the speech model: '+name)};
      window.agenc={platform:'darwin',
        onEvent:next=>{listener=next;return()=>{listener=null}},
        runtimeReadiness:async()=>current,
        whisper:{status:refuse('status'),install:refuse('install'),onInstallProgress:refuse('onInstallProgress'),transcribe:refuse('transcribe'),cancel:refuse('cancel')},
        completeFirstRun:async()=>{completed++},
        reconnect:async()=>{},openAnywayFirstRun:async()=>{}};
      window.qa={
        emit:(phase,patch={})=>{current={phase,detail:phase==='hydrating'?'Loading local runtime inventories':null,inventory:{...current.inventory,...patch}};listener?.({kind:'runtime-readiness',readiness:current})},
        focus:value=>{focused=value;window.dispatchEvent(new Event(value?'focus':'blur'))},
        snapshot:()=>({completed,renders,microphones,speech:[...speech],
          phase:document.querySelector('.first-run-root')?.dataset.phase??null,
          percent:Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')??NaN),
          captions:[...window.seen.captions],
          everShown:[...window.seen.text].join('\n')})};
      createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,
        React.createElement(FirstRunFlow,{onComplete:()=>{renders++},onOpenAnyway:()=>{}})));
    `, resolveDir: root, sourcefile: "first-run-no-speech-fixture.jsx", loader: "jsx" },
    bundle: true, outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent" });
    await writeFile(join(dir, "index.html"), `<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(root, "src/renderer/styles.css")).href}"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict');
      app.setPath('userData',require('node:path').join(__dirname,'profile'));
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:760,height:620,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true}});
        const requests=[];
        win.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
        win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{const external=/^https?:/.test(details.url);if(external)requests.push(details.url);callback({cancel:external})});
        const js=code=>win.webContents.executeJavaScript(code,true),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const until=async(code,ms=12000)=>{const end=Date.now()+ms;while(!(await js(code))){if(Date.now()>end)throw Error('Timed out: '+code+' '+JSON.stringify(await js('qa.snapshot()')));await pause(20)}};
        try{
          await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await win.loadFile(require('node:path').join(__dirname,'index.html'));
          await until('window.qa?.snapshot().phase==="preparing"');
          // Another app takes focus. The window stays in view.
          await js('qa.focus(false)');
          await js('qa.emit("hydrating",{health:true})');await pause(300);
          await js('qa.emit("hydrating",{providers:true,sessions:true})');await pause(300);
          await js('qa.emit("hydrating",{plugins:true,skills:true})');
          await js('qa.emit("ready")');
          // The bar follows Core to the end while unfocused, and does not
          // leave the person's view of it: the closing beat waits for them.
          await until('qa.snapshot().percent===100');
          await pause(1500);
          const unfocused=await js('qa.snapshot()');
          assert.equal(unfocused.phase,'preparing');assert.equal(unfocused.completed,0);
          assert.deepEqual(unfocused.captions,['getting things ready','setting up the essentials','preparing your workspace','bringing your tools together','taking care of the details','making sure everything is ready',"you're all set"]);
          await js('qa.focus(true)');
          await until('qa.snapshot().phase==="ready"',3000);
          await until('qa.snapshot().completed===1',9000);
          const done=await js('qa.snapshot()');
          assert.equal(done.renders,1);
          assert.deepEqual(done.speech,[]);assert.equal(done.microphones,0);assert.deepEqual(requests,[]);
          assert.doesNotMatch(done.everShown,/speech|whisper|MB\b|retry setup/i);
          console.log('NO_SPEECH_SETUP_OK');app.quit();
        }catch(error){console.error(error);app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`First run without the speech model timed out: ${stderr}`)); }, 40_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`First run without the speech model failed: ${stderr}`)); });
    });
    expect(output).toContain("NO_SPEECH_SETUP_OK");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
