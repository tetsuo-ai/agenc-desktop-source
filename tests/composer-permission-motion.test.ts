import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("animates the real permission selector without a composer border, checkmarks or resting fill", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-permission-test-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {Composer} from './src/renderer/src/components/Composer.tsx';
      import './src/renderer/styles.css';
      const calls=[];
      window.agenc=new Proxy({}, {get:()=>()=>Promise.resolve(undefined)});
      const options=[{value:'default',label:'Ask for every tool'},{value:'plan',label:'Plan without changes'},
        {value:'acceptEdits',label:'Approve edits automatically'},{value:'bypassPermissions',label:'Bypass permissions'}];
      const labels={default:'ask every tool',plan:'plan',acceptEdits:'auto edits',bypassPermissions:'bypass'};
      function Fixture(){const [value,setValue]=useState('bypassPermissions');return <div className="app"><main className="main">
        <Composer running={false} disabled={false} onSend={()=>true} onStop={()=>{}}
          chips={{modelLabel:'V4 Flash 0731',modelOptions:[],onPickModel:()=>{},permissionLabel:labels[value],permissionValue:value,
            permissionOptions:options,onPickPermission:next=>{calls.push(next);setValue(next);}}}/>
        </main></div>;}
      createRoot(document.getElementById('root')).render(<Fixture/>);
      window.permissionCalls=calls;
    `, resolveDir: repo, sourcefile: "permission-fixture.jsx", loader: "jsx" }, bundle: true,
      outfile: join(directory, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.app>.main{display:flex;flex-direction:column;justify-content:flex-end;min-width:0;padding:24px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:920,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,offscreen:true,backgroundThrottling:false}});
        win.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
        win.webContents.session.setPermissionCheckHandler(()=>false);
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const external=/^(https?|wss?):/.test(request.url);if(external)network.push(request.url);callback({cancel:external});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const click=async selector=>{
          const point=await js('const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};');
          win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait(25);
        };
        // The motion runs on rendered frames, not on this clock: a busy computer starts it late, so the fixed waits
        // below can end mid-transition (seen here at 219.99 of 220px, and a menu still visible after closing). Read the
        // values the motion animates only once the selector's own transitions, their delays included, have ended.
        const settled=()=>js('const all=document.querySelector(".composer-permission").getAnimations({subtree:true});return Promise.race([Promise.all(all.map(a=>a.finished.catch(()=>null))),new Promise(r=>setTimeout(r,3000))]).then(()=>all.length);');
        const key=async keyCode=>{win.webContents.focus();keyCode=keyCode.replace('Arrow','');win.webContents.sendInputEvent({type:'keyDown',keyCode});if(keyCode==='Enter')win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode});await wait(60);};
        const snapshot=()=>js('const t=document.querySelector(".permission-trigger"),m=document.querySelector(".permission-menu"),s=document.querySelector(".permission-menu-surface"),c=document.querySelector(".composer-inner");return {open:t.getAttribute("aria-expanded"),inert:m.inert,hidden:m.getAttribute("aria-hidden"),label:t.textContent,border:getComputedStyle(c).borderWidth,shadow:getComputedStyle(c).boxShadow,fill:getComputedStyle(t).backgroundColor,triggerShadow:getComputedStyle(t).boxShadow,visibility:getComputedStyle(m).visibility,surfaceOpacity:Number(getComputedStyle(s).opacity),width:t.getBoundingClientRect().width,menuWidth:m.getBoundingClientRect().width,above:m.getBoundingClientRect().bottom<t.getBoundingClientRect().top,icons:m.querySelectorAll("svg,.mi-check").length,text:m.textContent,centered:[...m.querySelectorAll("button")].every(b=>getComputedStyle(b).textAlign==="center"&&getComputedStyle(b).justifyContent==="center"),calls:[...window.permissionCalls]};');
        try {
          await win.loadFile(path.join(__dirname,'index.html'));await wait(200);
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          for(const theme of ['theme-dark','','theme-dark theme-glass','theme-glass']){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await wait(80);
            const closed=await snapshot();assert.equal(closed.border,'0px');assert.equal(closed.shadow,'none');assert.equal(closed.triggerShadow,'none');assert.equal(closed.fill,'rgba(0, 0, 0, 0)');assert.equal(closed.inert,true);
            await click('.permission-trigger');const moving=await snapshot();assert.equal(moving.open,'true');assert.equal(moving.inert,false);
            await wait(260);await settled();const opened=await snapshot();assert.equal(opened.width,220);assert.equal(opened.menuWidth,220);assert.equal(opened.above,true);assert.equal(opened.centered,true);assert.equal(opened.icons,0);assert.equal(opened.text.includes('✓'),false);assert.equal(opened.surfaceOpacity,1);
            if(process.env.AGENC_PERMISSION_CAPTURES){await fs.mkdir(process.env.AGENC_PERMISSION_CAPTURES,{recursive:true});await fs.writeFile(path.join(process.env.AGENC_PERMISSION_CAPTURES,(theme||'light').replaceAll(' ','-')+'.png'),(await win.webContents.capturePage()).toPNG());}
            await click('.composer textarea');await wait(250);await settled();assert.equal((await snapshot()).visibility,'hidden');assert.equal((await snapshot()).border,'0px');
          }
          await click('.permission-trigger');await wait(250);await click('.permission-options button:nth-child(2)');await wait(260);
          let state=await snapshot();assert.equal(state.label,'plan');assert.deepEqual(state.calls,['plan']);assert.equal(state.open,'false');assert.equal(state.inert,true);
          await key('ArrowDown');assert.equal(await js('return document.activeElement.textContent'),'Plan without changes');
          await key('End');assert.equal(await js('return document.activeElement.textContent'),'Bypass permissions');
          await key('Home');assert.equal(await js('return document.activeElement.textContent'),'Ask for every tool');
          await key('Enter');await wait(250);state=await snapshot();assert.equal(state.label,'ask every tool');assert.deepEqual(state.calls,['plan','default']);
          await key('ArrowUp');await key('Escape');await wait(250);assert.equal((await snapshot()).open,'false');assert.equal(await js('return document.activeElement.classList.contains("permission-trigger")'),true);
          // Rapid reversal leaves no stale close timer or actionable hidden rows.
          await click('.permission-trigger');await click('.permission-trigger');await click('.permission-trigger');await wait(260);assert.equal((await snapshot()).open,'true');
          await click('.mep-pill');await wait(250);assert.equal((await snapshot()).open,'false');await key('Escape');await wait(200);
          win.setContentSize(420,650);await wait(120);await click('.permission-trigger');await wait(250);
          assert.equal(await js('const r=document.querySelector(".permission-menu").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth'),true);
          await key('Escape');await wait(250);
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          await click('.permission-trigger');assert.equal(await js('return getComputedStyle(document.querySelector(".permission-menu-surface")).transitionDuration'),'0s');
          assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
          console.log('PERMISSION_MOTION_OK');win.destroy();app.quit();
        }catch(error){console.error(error);app.exit(1);}
      }).catch(error=>{console.error(error);app.exit(1);});
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let log = "";
      child.stdout.on("data", data => log += data);
      child.stderr.on("data", data => log += data);
      const timer = setTimeout(() => { child.kill(); reject(new Error(`Permission harness timed out: ${log}`)); }, 45_000);
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("exit", code => { clearTimeout(timer); code === 0 ? resolveOutput(log) : reject(new Error(log)); });
    });
    expect(output).toContain("PERMISSION_MOTION_OK");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
