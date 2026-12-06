import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("centers modal families in the full viewport with blurred backdrops without moving anchored menus", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-modal-layout-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React,{useLayoutEffect,useRef} from 'react';import{createRoot}from'react-dom/client';import{createPortal,flushSync}from'react-dom';
      import{HelpDialog}from'./src/renderer/src/components/InfoDialogs.tsx';
      import{TextPrompt}from'./src/renderer/src/components/SessionMenu.tsx';
      import{ModelPickerDialog}from'./src/renderer/src/components/ModelPickerDialog.tsx';
      import{SearchPalette}from'./src/renderer/src/components/SearchPalette.tsx';
      import{ModalOverlay}from'./src/renderer/src/components/ModalOverlay.tsx';
      import'./src/renderer/styles.css';import'./src/renderer/routines.css';
      import'./src/renderer/src/components/plugins/plugin-polish.css';import'./src/renderer/modal-layout.css';
      const root=createRoot(document.getElementById('root'));let current='',revision=0;const leases=[];
      window.agenc={browserSuspend:async value=>leases.push(value),pickDirectory:async()=>null};
      const close=()=>flushSync(()=>root.render(null));
      function Native(){const ref=useRef(null);useLayoutEffect(()=>{ref.current.showModal();return()=>ref.current?.close()},[]);return createPortal(<dialog ref={ref} className="routine-confirm"><h2>Remove routine?</h2><p>Only this routine will be removed.</p><button onClick={close}>Cancel</button></dialog>,document.body)}
      function Surface({kind}){if(kind==='help')return <HelpDialog onClose={close}/>;
        if(kind==='rename')return <TextPrompt title="Rename session" initial="" placeholder="Name" onSave={()=>{}} onClose={close}/>;
        if(kind==='model')return <ModelPickerDialog providerName="Fixture" providerId="fixture" models={[{id:'one',label:'One'},{id:'two',label:'Two'}]} current="one" refreshing={false} onPick={()=>{}} onClose={close}/>;
        if(kind==='search')return <SearchPalette sessions={[{sessionId:'one',cwd:'/fixture'}]} sessionMeta={{one:{title:'A task'}}} onPick={()=>{}} onClose={close}/>;
        // The Plugins page's modal family, as its skill dialog draws it.
        if(kind==='plugin')return createPortal(<div className="plugin-modal-backdrop plugin-polished"><section className="plugin-skill-dialog" role="dialog" aria-modal="true" aria-label="A skill"><h1 className="plugin-skill-dialog-title">A skill</h1><p>What it does.</p></section></div>,document.body);
        if(kind==='sites')return <ModalOverlay className="dialog-backdrop" onClick={close}><div className="dialog sites-dialog"><h2>Sites in the browser panel</h2><button>Done</button></div></ModalOverlay>;
        return <Native/>;
      }
      window.fixture={render:(kind,theme)=>{current=kind;document.documentElement.className=theme;flushSync(()=>root.render(<div className="app" style={{position:'absolute',left:95,top:45,width:380,height:420,transform:'translateZ(0)',animation:'none'}}><main className="main" style={{width:270}}><section className="panel"><Surface key={++revision} kind={kind}/></section></main></div>))},close,
        snap:()=>{for(const animation of document.getAnimations()){if(animation.effect?.getTiming().iterations!==Infinity)animation.finish()}const overlay=document.querySelector('dialog[open],.mp-overlay,.plugin-modal-backdrop,.dialog-backdrop,.overlay');const card=overlay?.matches('dialog')?overlay:overlay?.querySelector('.dialog,.mp-dialog,.search-box,.plugin-skill-dialog');if(!overlay||!card)throw Error('Missing '+current);const r=card.getBoundingClientRect(),o=overlay.getBoundingClientRect();const s=getComputedStyle(overlay,overlay.matches('dialog')?'::backdrop':null);return{kind:current,viewport:{w:innerWidth,h:innerHeight},card:{x:r.x,y:r.y,w:r.width,h:r.height},overlay:{x:o.x,y:o.y,w:o.width,h:o.height},blur:s.backdropFilter,parentIsBody:overlay.parentElement===document.body,overflow:card.scrollWidth>card.clientWidth+1,lease:leases.at(-1)}}};
    `, resolveDir: repo, sourcefile: "modal-layout-fixture.jsx", loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"),
      logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><div id="anchored" class="session-menu" role="dialog" style="position:fixed;left:31px;top:47px;width:150px;height:80px">Anchored menu</div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron');app.setPath('userData',process.env.MODAL_PROFILE);
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:1200,height:850,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=()=>new Promise(r=>setTimeout(r,260));
        try{await win.loadFile(process.env.MODAL_HTML);const scenarios=[];
          for(const [width,height]of[[1200,850],[360,600],[900,420]]){win.setContentSize(width,height);
            for(const theme of['theme-dark','theme-light','theme-dark theme-glass','theme-light theme-glass']){
              for(const kind of['help','rename','model','search','plugin','sites','routine']){await js('window.fixture.render('+JSON.stringify(kind)+','+JSON.stringify(theme)+')');await wait();scenarios.push({...await js('return window.fixture.snap()'),theme});}
            }
          }
          await js('window.fixture.close()');await wait();const anchored=await js('const e=document.getElementById("anchored"),r=e.getBoundingClientRect();return{x:r.x,y:r.y,blur:getComputedStyle(e).backdropFilter}');
          process.stdout.write('MODAL_RESULT:'+JSON.stringify({scenarios,anchored,network,errors})+'\n');win.destroy();app.quit();
        }catch(e){process.stderr.write(String(e.stack||e));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", MODAL_PROFILE: join(directory, "profile"), MODAL_HTML: join(directory, "index.html") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Modal test timeout: " + stderr)); }, 45000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(stderr)); });
    });
    const line = output.split("\n").find(value => value.startsWith("MODAL_RESULT:"));
    expect(line).toBeDefined();
    const result = JSON.parse(line!.slice("MODAL_RESULT:".length));
    expect(result.scenarios).toHaveLength(84);
    for (const s of result.scenarios) {
      const label = `${s.kind} ${s.theme} ${s.viewport.w}x${s.viewport.h}`;
      expect(s.parentIsBody, label).toBe(true);
      expect(Math.abs(s.card.x + s.card.w / 2 - s.viewport.w / 2), label).toBeLessThanOrEqual(2);
      expect(Math.abs(s.card.y + s.card.h / 2 - s.viewport.h / 2), label).toBeLessThanOrEqual(2);
      expect(s.card.x, label).toBeGreaterThanOrEqual(10);
      expect(s.card.y, label).toBeGreaterThanOrEqual(10);
      expect(s.card.y + s.card.h, label).toBeLessThanOrEqual(s.viewport.h - 10);
      expect(s.overflow, label).toBe(false);
      expect(s.blur, label).toBe("blur(8px)");
      if (["help", "rename", "model", "search", "sites"].includes(s.kind)) expect(s.lease, label).toBe(true);
    }
    expect(result.anchored).toEqual({ x: 31, y: 47, blur: "none" });
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60000);
