import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("preserves the real glass sidebar cascade while flat themes, chat and popups stay opaque", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-sidebar-glass-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {Sidebar} from './src/renderer/src/components/Sidebar.tsx';
      import {avatarSrc} from './src/renderer/src/avatar.ts';
      import './src/renderer/styles.css';
      import './src/renderer/modal-layout.css';
      const noop=()=>{};
      window.agenc={platform:'darwin',onWindowFullscreen:()=>noop,windowFullscreen:async()=>false,
        setWindowButtonVisibility:async()=>{}};
      const sessions=[0,1].map(i=>({sessionId:'glass-session-'+i,cwd:'/fixture/glass',createdAt:'2026-09-07T12:00:00.000Z'}));
      flushSync(()=>createRoot(document.getElementById('root')).render(<div className="app">
        <Sidebar status="connected" activeSessionId="glass-session-0" sessions={sessions}
          sessionMeta={{'glass-session-0':{title:'Selected conversation'},'glass-session-1':{title:'Hover conversation'}}}
          knownWorkspaces={['/fixture/glass']} runningSessions={{}} attentionSessions={{}}
          avatarImage={avatarSrc({kind:'default',index:0})}
          onSelectSession={noop} onMetaChange={noop} onForkSession={noop} onOpenSettings={noop}
          onOpenPlugins={noop} pluginsActive={false} onOpenProfileSettings={noop}
          onTerminateSession={noop} onNewSession={noop} onNewSessionIn={noop} onToggleSidebar={noop}
          searchActive={false} onOpenSearch={noop} onReconnect={noop}/>
        <main className="main"><section id="chat" className="panel"><p>Opaque conversation surface</p></section></main>
        <div id="popup" className="dialog" role="dialog" aria-label="Surface fixture"><h2>Opaque popup</h2><p>Readable dialog text</p></div>
      </div>));
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
      const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((v,i)=>i===3?v/255:v);};
      const paint=(fg,bg)=>fg.slice(0,3).map((v,i)=>v*fg[3]+bg[i]*(1-fg[3]));
      const luminance=rgb=>rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
      const contrast=(fg,bg)=>{const a=luminance(fg),b=luminance(bg);return(Math.max(a,b)+.05)/(Math.min(a,b)+.05);};
      const surface=selector=>{const node=document.querySelector(selector),s=getComputedStyle(node);return{background:s.backgroundColor,rgba:rgba(s.backgroundColor),blur:s.backdropFilter,color:s.color,shadow:s.boxShadow,width:node.getBoundingClientRect().width};};
      const snap=()=>{
        const sidebar=surface('.app-sidebar'),root=getComputedStyle(document.documentElement);
        // Contrast is measured over the theme's representative opaque backing;
        // this does not claim a contrast guarantee for arbitrary OS wallpaper.
        const backing=rgba(root.getPropertyValue('--ui-surface-1').trim()),sidebarPaint=paint(sidebar.rgba,backing);
        const row=selector=>{const node=document.querySelector(selector),s=getComputedStyle(node),label=getComputedStyle(node.querySelector('.label'));
          const bg=paint(rgba(s.backgroundColor),sidebarPaint);return{background:s.backgroundColor,alpha:rgba(s.backgroundColor)[3],color:label.color,
            contrast:contrast(paint(rgba(label.color),bg),bg),hovered:node.matches(':hover'),shadow:s.boxShadow,filter:s.filter};};
        return{sidebar,selected:row('.session-item.active'),hover:row('.session-item:not(.active)'),chat:surface('#chat'),popup:surface('#popup'),
          expectedFlat:rgba(root.getPropertyValue('--ui-surface-1').trim()),text:rgba(root.getPropertyValue('--text').trim())};
      };
      window.fixture={snap,point:()=>{const node=document.querySelector('.session-item:not(.active) .session-item-main'),r=node.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};}};
    `, loader: "jsx", sourcefile: "sidebar-glass-fixture.jsx", resolveDir: repo }, bundle: true,
      platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}#chat{height:100%}#popup{position:fixed;right:24px;top:32px;width:280px;pointer-events:none}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron');
      app.setPath('userData',process.env.GLASS_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1440,height:900,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const errors=[],network=[];
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true),wait=()=>new Promise(resolve=>setTimeout(resolve,230));
        try{
          await win.loadFile(process.env.GLASS_HTML);await js('await document.fonts.ready;');const results=[];
          for(const width of [1440,900])for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,900);win.webContents.sendInputEvent({type:'mouseMove',x:width-10,y:850});
            await js('document.documentElement.className='+JSON.stringify('platform-mac '+theme)+';');await wait();
            const rest=await js('return window.fixture.snap();'),point=await js('return window.fixture.point();');
            win.webContents.sendInputEvent({type:'mouseMove',...point});await wait();
            results.push({width,theme,rest,hover:await js('return window.fixture.snap();')});
          }
          process.stdout.write('GLASS_RESULT:'+JSON.stringify({results,errors,network})+'\n');
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);return}
        finally{if(!win.isDestroyed())win.destroy()}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: {
        PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        GLASS_PROFILE: join(directory, "profile"), GLASS_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Glass cascade fixture timed out: " + stderr)); }, 25_000);
      child.stdout.on("data", data => { stdout += String(data); }); child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Glass fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(value => value.startsWith("GLASS_RESULT:"));
    expect(line).toBeDefined();
    const result = JSON.parse(line!.slice("GLASS_RESULT:".length));
    expect(result.errors).toEqual([]); expect(result.network).toEqual([]);
    expect(result.results).toHaveLength(8);
    for (const { width, theme, rest, hover } of result.results) {
      const context = JSON.stringify({ width, theme });
      // Width animation is covered by the dedicated sidebar-width fixture.
      expect(rest.sidebar.width, context).toBeGreaterThan(250);
      expect(rest.sidebar.shadow, context).toBe("none");
      if (theme.includes("theme-glass")) {
        expect(rest.sidebar.rgba[3], context).toBeGreaterThan(0);
        expect(rest.sidebar.rgba[3], context).toBeLessThan(1);
        expect(rest.sidebar.blur, context).toBe("blur(28px) saturate(1.5)");
      } else {
        expect(rest.sidebar.rgba, context).toEqual(rest.expectedFlat);
        expect(rest.sidebar.rgba[3], context).toBe(1);
        expect(rest.sidebar.blur, context).toBe("none");
      }
      for (const state of [rest, hover]) {
        for (const surface of [state.chat, state.popup]) {
          expect(surface.rgba[3], context).toBe(1);
          expect(surface.blur, context).toBe("none");
        }
        expect(state.selected.alpha, context).toBeGreaterThan(0);
        expect(state.selected.contrast, context).toBeGreaterThanOrEqual(4.5);
      }
      expect(hover.hover.hovered, context).toBe(true);
      expect(hover.hover.alpha, context).toBeGreaterThan(0);
      expect(hover.hover.contrast, context).toBeGreaterThanOrEqual(4.5);
      expect(hover.sidebar.background, context).toBe(rest.sidebar.background);
      expect(hover.sidebar.blur, context).toBe(rest.sidebar.blur);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);
