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

// Owner, 2026-11-22: a failed setup showed two lines of technical text under
// the bar ("whisper's local engine is unavailable. check the local runtime and
// whisper installation, then retry setup."). Under the bar there is only ever
// one short plain line now, and Core's reason goes to the app log.
it("says one plain line when setup stops, keeps it through Core's retries, and never shows Core's words", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-first-run-paused-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {FirstRunFlow} from './src/renderer/src/components/FirstRunFlow.tsx';
      let listener=null,reconnects=0,openedAnyway=0;
      const empty={health:false,providers:false,sessions:false,plugins:false,skills:false};
      let current={phase:'starting',detail:null,inventory:empty};
      window.seen={text:new Set()};
      new MutationObserver(()=>window.seen.text.add(document.body.innerText))
        .observe(document.getElementById('root'),{subtree:true,childList:true,characterData:true,attributes:true});
      Object.defineProperty(document,'hasFocus',{value:()=>true});
      Object.defineProperty(document,'visibilityState',{get:()=>'visible'});
      window.agenc={platform:'darwin',
        onEvent:next=>{listener=next;return()=>{listener=null}},
        runtimeReadiness:async()=>current,
        completeFirstRun:async()=>{},
        reconnect:async()=>{reconnects++},
        openAnywayFirstRun:async()=>{openedAnyway++}};
      // What a person can see: the screen reader's copy of the caption is not.
      const visibleText=el=>{const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);const parts=[];
        while(walker.nextNode()){if(!walker.currentNode.parentElement.closest('.visually-hidden'))parts.push(walker.currentNode.textContent)}
        return parts.join('').replace(/\s+/g,' ').trim()};
      window.qa={
        emit:(phase,detail,patch={})=>{current={phase,detail,inventory:{...current.inventory,...patch}};listener?.({kind:'runtime-readiness',readiness:current})},
        snapshot:()=>{
          const section=document.querySelector('.first-run-preparing');
          const bar=document.querySelector('[role=progressbar]');
          const status=section?.querySelector(':scope > p[role=status]');
          const below=section?[...section.children].filter(el=>bar&&el.compareDocumentPosition(bar)&Node.DOCUMENT_POSITION_PRECEDING):[];
          return {reconnects,openedAnyway,
            phase:document.querySelector('.first-run-root')?.dataset.phase??null,
            caption:bar?.getAttribute('aria-valuetext')??null,
            line:status?.querySelector('.first-run-status-text:not(.is-leaving)')?.textContent??null,
            lineHeight:status?.getBoundingClientRect().height??null,
            buttons:[...(section?.querySelectorAll('button')??[])].map(button=>button.textContent),
            // Everything a person can read under the bar, in order.
            underBar:below.map(el=>el.querySelector('button')?[...el.querySelectorAll('button')].map(button=>button.textContent).join(' | '):visibleText(el)).filter(Boolean),
            everShown:[...window.seen.text].join('\n')};
        },
        point:text=>{const button=[...document.querySelectorAll('button')].find(el=>el.textContent===text);const r=button.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}}};
      createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,
        React.createElement(FirstRunFlow,{onComplete:()=>{},onOpenAnyway:()=>{}})));
    `, resolveDir: root, sourcefile: "first-run-paused-fixture.jsx", loader: "jsx" },
    bundle: true, outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent" });
    await writeFile(join(dir, "index.html"), `<!doctype html><html class="theme-light platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(root, "src/renderer/styles.css")).href}"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict');
      app.setPath('userData',require('node:path').join(__dirname,'profile'));
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:760,height:620,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true}});
        const requests=[];
        win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{const external=/^https?:/.test(details.url);if(external)requests.push(details.url);callback({cancel:external})});
        const js=code=>win.webContents.executeJavaScript(code,true),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const until=async(code,ms=12000)=>{const end=Date.now()+ms;while(!(await js(code))){if(Date.now()>end)throw Error('Timed out: '+code+' '+JSON.stringify(await js('qa.snapshot()')));await pause(20)}};
        const click=async text=>{const p=await js('qa.point('+JSON.stringify(text)+')');for(const type of ['mouseMove','mouseDown','mouseUp'])win.webContents.sendInputEvent({type,x:p.x,y:p.y,button:'left',clickCount:1});await pause(60)};
        const PAUSED="setup paused. let's try that again.";
        // Core's reason, as technical as it gets: a path, a code, component names.
        const REASON="EACCES: permission denied, connect '/Users/someone/.agenc/daemon.sock' (AGENC_DAEMON_UNAVAILABLE): Whisper's local engine is unavailable, check the local runtime";
        const pausedNow='(s=>s.caption==='+JSON.stringify(PAUSED)+'&&s.line==='+JSON.stringify(PAUSED)+'&&s.buttons.length===2)(qa.snapshot())';
        const assertPaused=async label=>{
          // The caption's own line updates one render after the bar's label.
          await until(pausedNow,3000);
          const shot=await js('qa.snapshot()');
          assert.equal(shot.caption,PAUSED,label);
          assert.equal(shot.line,PAUSED,label);
          assert.ok(shot.lineHeight<=20,label+': one line, '+shot.lineHeight+'px');
          assert.deepEqual(shot.buttons,['try again','open anyway'],label);
          assert.deepEqual(shot.underBar,[PAUSED,'try again | open anyway'],label+' '+JSON.stringify(shot.underBar));
        };
        try{
          await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          await win.loadFile(require('node:path').join(__dirname,'index.html'));
          await until('qa.snapshot().phase==="preparing"');
          await js('qa.emit("starting",'+JSON.stringify(REASON)+')');
          await until('qa.snapshot().caption==='+JSON.stringify(PAUSED));
          await until('qa.snapshot().buttons.length===2');
          await assertPaused('failed start');
          // The main process tries again every five seconds: the line stays,
          // every moment of the attempt.
          await js('qa.emit("starting",null)');
          for(let sample=0;sample<8;sample++){assert.ok(await js(pausedNow),'during a retry, sample '+sample+' '+JSON.stringify(await js('qa.snapshot()')));await pause(50)}
          await assertPaused('during a retry');
          await js('qa.emit("starting",'+JSON.stringify(REASON)+')');await pause(100);
          await assertPaused('the retry failed too');
          // Try again: setup says it is on its way while Core tries.
          await click('try again');
          await until('qa.snapshot().reconnects===1');
          // The main process drops Core on purpose first, then starts it.
          await js('qa.emit("starting","reconnecting")');
          await until('qa.snapshot().caption==="getting things ready"');
          await js('qa.emit("starting",null)');await pause(100);
          assert.equal((await js('qa.snapshot()')).caption,'getting things ready');
          assert.deepEqual((await js('qa.snapshot()')).buttons,[]);
          await js('qa.emit("starting",'+JSON.stringify(REASON)+')');
          await until('qa.snapshot().caption==='+JSON.stringify(PAUSED));
          await assertPaused('failed again after try again');
          // Core gets further: the captions come back and the buttons go.
          await js('qa.emit("hydrating","Loading local runtime inventories",{health:true})');
          await until('qa.snapshot().caption==="setting up the essentials"');
          assert.deepEqual((await js('qa.snapshot()')).buttons,[]);
          const done=await js('qa.snapshot()');
          // The buttons never sat under a step caption: they came with their line.
          for(const shown of await js('[...window.seen.text]'))assert.ok(!/try again/.test(shown)||shown.includes(PAUSED),'buttons without their line: '+JSON.stringify(shown));
          assert.equal(done.openedAnyway,0);assert.deepEqual(requests,[]);
          assert.doesNotMatch(done.everShown,/core|daemon|runtime|engine|whisper|speech|EACCES|AGENC_|\.agenc|\/Users|permission denied|unavailable|retry setup/i);
          console.log('PAUSED_SETUP_OK');app.quit();
        }catch(error){console.error(error);app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Paused setup check timed out: ${stderr}`)); }, 40_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Paused setup check failed: ${stderr}`)); });
    });
    expect(output).toContain("PAUSED_SETUP_OK");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
