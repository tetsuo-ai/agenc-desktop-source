import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("dismisses queue and plugin-detail overflow menus without swallowing outside or inside actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-overflow-dismissal-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {QueuedMessages} from './src/renderer/src/components/QueuedMessages.tsx';
      import {PluginDetailView} from './src/renderer/src/components/plugins/PluginDetailView.tsx';
      import './src/renderer/src/components/plugins/plugin-polish.css';import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root')),calls={outside:0,side:[],uninstall:0,unexpected:[]};let revision=0;
      const plugin={id:'fixture',name:'Fixture plugin',description:'Isolated fixture.',source:'Fixture',scope:'public',category:'Featured',icon:'agenc',installed:true,enabled:true};
      const unexpected=(...args)=>calls.unexpected.push(args),stop=event=>event.stopPropagation();window.agenc={openExternal:unexpected};
      window.fixture={render:(kind,theme)=>{document.documentElement.className=theme;flushSync(()=>root.render(<React.Fragment key={++revision}>
        <button id="outside" onPointerDown={stop} onMouseDown={stop} onClick={event=>{stop(event);calls.outside++}}>Outside action</button>
        <div id="background" onPointerDown={stop} onMouseDown={stop} onClick={stop}>Nonfocusable background</div>
        <div className="plugin-polished" style={{marginTop:20}}>{kind==='queue'?<QueuedMessages items={[{id:'a',text:'First queued message'},{id:'b',text:'Second queued message'}]}
          onSteer={unexpected} onEdit={unexpected} onRemove={unexpected} onReorder={unexpected} onDisableQueueing={unexpected} onSideChat={id=>calls.side.push(id)}/>:
          <PluginDetailView plugin={plugin} busy={false} onBack={unexpected} onInstall={unexpected} onTry={unexpected} onUninstall={()=>calls.uninstall++}/>}</div>
      </React.Fragment>))},point:(selector,index=0)=>{const node=document.querySelectorAll(selector)[index];if(!node)throw Error('Missing '+selector);
        const r=node.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);if(!node.contains(document.elementFromPoint(x,y)))throw Error('Obscured '+selector);return{x,y}},
        snap:()=>({menus:document.querySelectorAll('.queue-menu,.plugin-detail-menu').length,
          expanded:[...document.querySelectorAll('button[aria-expanded]')].map(node=>node.getAttribute('aria-expanded')),
          focused:[...document.querySelectorAll('.queue-act[title="More"],.plugin-icon-button[aria-haspopup="menu"]')].indexOf(document.activeElement),
          calls:JSON.parse(JSON.stringify(calls))})};window.fixture.render('queue','theme-dark');
    `, resolveDir: repo, sourcefile: "overflow-fixture.jsx", loader: "jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>body{margin:0}#root{padding:24px}#outside,#background{height:32px;margin-bottom:8px}#background{width:260px}.queue-act{opacity:1}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron');app.setPath('userData',process.env.OVERFLOW_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:900,height:800,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=async source=>{const result=await win.webContents.executeJavaScript('(()=>{try{'+source+'}catch(error){return{fixtureError:String(error.stack||error)}}})()',true);
          if(result?.fixtureError)throw Error(source+': '+result.fixtureError);return result},wait=()=>new Promise(resolve=>setTimeout(resolve,80));
        const press=async(p,type)=>{win.webContents.sendInputEvent({type,button:'left',clickCount:1,...p});await wait()};
        const click=async(selector,index=0)=>{const p=await js('return window.fixture.point('+JSON.stringify(selector)+','+index+')');
          win.webContents.sendInputEvent({type:'mouseMove',...p});await press(p,'mouseDown');await press(p,'mouseUp')};
        const snap=()=>js('return window.fixture.snap()');
        try{await win.loadFile(process.env.OVERFLOW_HTML);win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});await wait();
          const scenarios=[];for(const theme of['theme-dark','theme-light'])for(const kind of['queue','plugin']){
            await js('window.fixture.render('+JSON.stringify(kind)+','+JSON.stringify(theme)+')');await wait();
            const trigger=kind==='queue'?'.queue-act[title="More"]':'.plugin-icon-button[aria-haspopup="menu"]',before=await snap();
            await click(trigger);const opened=await snap();await click('#outside');const outside=await snap();
            await click(trigger);const p=await js('return window.fixture.point("#background")');await press(p,'mouseDown');const background=await snap();await press(p,'mouseUp');
            await click(trigger);await click(trigger);const toggled=await snap();
            await click(trigger);win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await wait();const escaped=await snap();
            await click(trigger);await js('document.querySelector("#outside").click()');await wait();const clickOnly=await snap();
            await click(trigger);await js('window.dispatchEvent(new Event("blur"))');await wait();const blurred=await snap();
            await click(trigger,kind==='queue'?1:0);if(kind==='queue')await click(trigger);const switched=await snap();
            await click(kind==='queue'?'.queue-menu-item:nth-child(2)':'.plugin-detail-menu>button');const inside=await snap();
            scenarios.push({kind,theme,before,opened,outside,background,toggled,escaped,clickOnly,blurred,switched,inside});
          }await new Promise(resolve=>process.stdout.write('OVERFLOW_RESULT:'+JSON.stringify({scenarios,network,errors})+'\n',resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, TMPDIR: directory,
        ELECTRON_DISABLE_SECURITY_WARNINGS: "true", OVERFLOW_PROFILE: join(directory, "profile"), OVERFLOW_HTML: join(directory, "index.html") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Overflow fixture timed out: " + stderr)); }, 25000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(`Overflow fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(line => line.startsWith("OVERFLOW_RESULT:"));
    if (!line) throw Error("Missing overflow fixture result");
    const result = JSON.parse(line.slice("OVERFLOW_RESULT:".length));
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
    for (const scenario of result.scenarios) {
      const context = `${scenario.theme} ${scenario.kind}`;
      expect(scenario.opened.menus, context).toBe(1);
      for (const state of ["outside", "background", "toggled", "escaped", "clickOnly", "blurred", "inside"]) expect(scenario[state].menus, `${context} ${state}`).toBe(0);
      expect(scenario.outside.calls.outside, context).toBe(scenario.before.calls.outside + 1);
      expect(scenario.clickOnly.calls.outside, context).toBe(scenario.before.calls.outside + 2);
      expect(scenario.escaped.focused, context).toBe(0);
      expect(scenario.switched, context).toMatchObject({ menus: 1, expanded: scenario.kind === "queue" ? ["true", "false"] : ["true"] });
      expect(scenario.inside.calls.side, context).toEqual(scenario.kind === "queue" ? [...scenario.before.calls.side, "a"] : scenario.before.calls.side);
      expect(scenario.inside.calls.uninstall, context).toBe(scenario.before.calls.uninstall + (scenario.kind === "plugin" ? 1 : 0));
      expect(scenario.inside.calls.unexpected, context).toEqual([]);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30000);
