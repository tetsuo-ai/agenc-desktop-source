import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("dismisses all sidebar context menus in capture without swallowing outside actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-context-dismissal-"));
  const profile = join(directory, "profile");
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {SessionMenu} from './src/renderer/src/components/SessionMenu.tsx';
      import {ProjectMenu} from './src/renderer/src/components/ProjectMenu.tsx';
      import {SidebarProfileMenu} from './src/renderer/src/components/SidebarProfileMenu.tsx';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      let kind='session',generation=0,holdClose=false,calls={close:0,outside:0,actions:[]};
      window.agenc={revealFolder:async()=>calls.actions.push('reveal'),clipboardWrite:async()=>calls.actions.push('copy')};
      const stop=event=>event.stopPropagation();
      const avatar='data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/%3E';
      function Harness(){
        const [open,setOpen]=React.useState(false),trigger=React.useRef(null);
        const close=()=>{calls.close++;if(!holdClose)setOpen(false)};
        return <><button id="outside" type="button" onPointerDown={stop} onMouseDown={stop}
          onClick={event=>{event.stopPropagation();calls.outside++}}>Outside action</button>
          {kind==='profile'?<SidebarProfileMenu personName="Fixture"
            avatarImage={avatar}
            onOpenSettings={()=>calls.actions.push('settings')}/>
          :<><button id="trigger" type="button" ref={trigger} aria-expanded={open} onClick={()=>setOpen(value=>!value)}>Options</button>
          {open&&(kind==='session'?<SessionMenu session={{sessionId:'fixture-session',cwd:'/fixture/project',
            status:'active',outsideAgent:'codex',title:'Outside chat\nSecond line'}} running={window.busy} meta={undefined}
            trigger={trigger.current} anchor={{top:140,left:20}} onMetaChange={()=>calls.actions.push('pin')}
            onForkSession={()=>calls.actions.push('fork')} onTerminateSession={()=>calls.actions.push('delete')} onClose={close}/>
            :<ProjectMenu name="Fixture" cwd="/fixture/project" trigger={trigger.current} anchor={{top:140,left:20}}
              onNewSession={()=>calls.actions.push('new-session')} onClose={close}/>)}</>}
        </>;
      }
      const reset=(next,hold=false)=>{kind=next;holdClose=hold;calls={close:0,outside:0,actions:[]};flushSync(()=>root.render(<Harness key={++generation}/>));};
      const trigger=()=>document.querySelector(kind==='profile'?'.profile-trigger':'#trigger');
      const menu=()=>document.querySelector('[role="menu"]');
      const emit=(node,type,pointerType='mouse')=>node.dispatchEvent(type==='pointerdown'
        ?new PointerEvent(type,{bubbles:true,cancelable:true,composed:true,pointerType})
        :new MouseEvent(type,{bubbles:true,cancelable:true,composed:true}));
      const tap=(node,mode='mouse')=>{
        if(mode==='click'){node.click();return;}
        if(mode==='mousedown'){emit(node,'mousedown');return;}
        emit(node,'pointerdown',mode==='touch'?'touch':'mouse');
        if(mode==='touch')return;
        emit(node,'mousedown');node.focus?.();emit(node,'mouseup');node.click();
      };
      const snap=()=>({kind,menu:!!menu(),calls:structuredClone(calls),focus:document.activeElement?.id,
        triggerFocus:document.activeElement===trigger(),portal:kind==='profile'||menu()?.parentElement===document.body});
      window.fixture={reset,snap,open:()=>trigger().click(),outside:mode=>tap(document.getElementById('outside'),mode),
        trigger:()=>tap(trigger()),insideBlank:()=>tap(menu()),insideAction:()=>tap(kind==='profile'?[...menu().querySelectorAll('[role="menuitem"]')].at(-1):menu().querySelector('[role="menuitem"],[role="menuitemcheckbox"]')),
        escape:()=>{menu()?.querySelector('button')?.focus();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));},
        blur:()=>{document.getElementById('outside').focus();window.dispatchEvent(new Event('blur'));},
        outsidePoint:()=>{const r=document.getElementById('outside').getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}}};
      reset('session');
    `, resolveDir: repo, sourcefile: "context-dismissal.jsx", loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>body{margin:0;padding:20px}#outside{position:fixed;right:24px;top:24px;padding:12px}.profile-menu-wrap{position:fixed;left:20px;bottom:20px;width:220px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.CONTEXT_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:800,height:600,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=()=>new Promise(r=>setTimeout(r,55));
        const call=async source=>{await js(source);await wait()},snap=()=>js('return window.fixture.snap();');
        const open=async(kind,hold=false)=>{await call('window.fixture.reset('+JSON.stringify(kind)+','+hold+');window.fixture.open();');};
        try{
          await win.loadFile(process.env.CONTEXT_HTML);const results=[];
          for(const kind of ['session','project','profile']){
            const outside=[];
            for(const mode of ['mouse','mousedown','click','touch']){await open(kind);const opened=await snap();await call('window.fixture.outside('+JSON.stringify(mode)+');');outside.push({mode,opened,...await snap()});}
            await open(kind);await call('window.fixture.insideBlank();');const insideBlank=await snap();
            await call('window.fixture.insideAction();');const insideAction=await snap();
            await open(kind);await call('window.fixture.trigger();');const toggled=await snap();
            await open(kind);await call('window.fixture.escape();');const escaped=await snap();
            await open(kind);await call('window.fixture.blur();');const blurred=await snap();
            let once=null;if(kind!=='profile'){await open(kind,true);await call('window.fixture.outside("mouse");window.fixture.blur();');once=await snap();}
            await open(kind);const point=await js('return window.fixture.outsidePoint();');win.webContents.focus();
            win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait();const native=await snap();
            results.push({kind,outside,insideBlank,insideAction,toggled,escaped,blurred,once,native});
          }
          const confirmations=[];
          for(const busy of [true,false]){
            await js('window.agenc.timeline=true;window.busy='+busy);
            await open('session');
            await call('document.querySelector(".session-menu-action.danger").click()');
            const question=await js('return document.querySelector("dialog p").textContent');
            await call(busy?'document.querySelector("dialog").dispatchEvent(new Event("cancel",{cancelable:true}))'
              :'document.querySelector("dialog").click()');
            confirmations.push({question,...await snap()});
          }
          await new Promise(done=>process.stdout.write('CONTEXT_RESULT:'+JSON.stringify({results,network,errors,confirmations})+'\n',done));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}finally{if(!win.isDestroyed())win.destroy()}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CONTEXT_PROFILE: profile, CONTEXT_HTML: join(directory, "index.html") }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL");reject(new Error("Context-menu fixture timed out: " + stderr)); }, 25_000);
      child.stdout.on("data", data => { stdout += String(data); });child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer);reject(error); });
      child.on("close", code => { clearTimeout(timer);code === 0 ? resolveOutput(stdout) : reject(new Error(`Context-menu fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("CONTEXT_RESULT:"));
    if (!line) throw new Error("Missing context-menu fixture result");
    const result = JSON.parse(line.slice("CONTEXT_RESULT:".length));
    for (const [index, dialog] of result.confirmations.entries()) {
      expect(dialog.question).toContain("Outside chat");
      expect(dialog.question).not.toContain("Second line");
      expect(dialog.question.includes("running turn will stop")).toBe(index === 0);
      expect(dialog.triggerFocus).toBe(true);
      expect(dialog.calls.actions).toEqual([]);
    }
    for (const menu of result.results) {
      for (const outside of menu.outside) {
        expect(outside.opened.menu, `${menu.kind}/${outside.mode} opens`).toBe(true);
        expect(outside.opened.portal).toBe(true);expect(outside.menu, `${menu.kind}/${outside.mode} dismisses`).toBe(false);
        expect(outside.calls.close).toBe(menu.kind === "profile" ? 0 : 1);
        expect(outside.calls.outside).toBe(["mouse", "click"].includes(outside.mode) ? 1 : 0);
        expect(outside.calls.actions).toEqual([]);
      }
      expect(menu.insideBlank.menu).toBe(true);expect(menu.insideBlank.calls.close).toBe(0);
      expect(menu.insideAction.menu).toBe(false);expect(menu.insideAction.calls.actions).toEqual([menu.kind === "session" ? "pin" : menu.kind === "project" ? "new-session" : "settings"]);
      expect(menu.toggled.menu).toBe(false);expect(menu.toggled.calls.close).toBe(0);expect(menu.toggled.calls.actions).toEqual([]);
      expect(menu.escaped.menu).toBe(false);expect(menu.escaped.triggerFocus).toBe(true);
      expect(menu.blurred.menu).toBe(false);expect(menu.blurred.focus).toBe("outside");expect(menu.blurred.triggerFocus).toBe(false);
      if (menu.once) { expect(menu.once.calls.close).toBe(1);expect(menu.once.calls.outside).toBe(1); }
      expect(menu.native.menu, menu.kind + " native outside dismisses").toBe(false);
      expect(menu.native.calls.outside, menu.kind + " native destination executes").toBe(1);
      expect(menu.native.calls.actions).toEqual([]);
    }
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35_000);
