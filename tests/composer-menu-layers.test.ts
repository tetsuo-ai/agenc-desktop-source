/**
 * Menus opened from the composer paint above everything attached to it: the
 * Goal strip and the permission and question sheets. The bug this guards came
 * from the shell, not the menus: `.app` held the last frame of its entrance
 * animation, an identity transform that made the whole shell one stacking
 * context, so every z-index inside it lost to anything portalled to <body>.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
const styles = readFileSync(join(repo, "src/renderer/styles.css"), "utf8");

/** The body of a standalone rule: the selector opens the block itself. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(new RegExp(`(?<!,)\\n${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

function layer(name: string): number {
  const match = styles.match(new RegExp(`--${name}:\\s*(\\d+);`));
  expect(match, `missing --${name}`).not.toBeNull();
  return Number(match![1]);
}

describe("composer layers", () => {
  it("lets the shell enter without holding a transform afterwards", () => {
    const entrance = styles.match(/\n\.app\s*\{\s*animation:\s*view-in\b([^;]*);/);
    expect(entrance, "missing the .app entrance").not.toBeNull();
    expect(entrance![1]).toMatch(/\bbackwards\b/);
    expect(entrance![1]).not.toMatch(/\b(both|forwards)\b/);
  });

  it("orders strip, modal backdrop, sheet, menu and submenu on one scale", () => {
    const overlay = Number(rule(".overlay").match(/z-index:\s*(\d+);/)![1]);
    expect(layer("z-composer-strip")).toBeLessThan(overlay);
    expect(overlay).toBeLessThan(layer("z-composer-sheet"));
    expect(layer("z-composer-sheet")).toBeLessThan(layer("z-composer-menu"));
    expect(layer("z-composer-menu")).toBeLessThan(layer("z-composer-submenu"));

    expect(rule(".goal-stage-line")).toContain("z-index: var(--z-composer-strip);");
    expect(rule(".perm-sheet")).toContain("z-index: var(--z-composer-sheet);");
    for (const menu of [
      ".add-menu",
      ".queue-menu",
      ".mep-menu",
      ".effort-card",
      ".composer-mention-menu",
      ".composer-permission.is-open",
      ".composer-ws-wrap:has(> .ws-menu)",
    ]) {
      expect(rule(menu), menu).toContain("z-index: var(--z-composer-menu);");
    }
    expect(rule(".mep-submenu")).toContain("z-index: var(--z-composer-submenu);");
  });

  it("paints the real menus over the Goal strip and the permission sheet in every theme", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agenc-composer-layers-test-"));
    try {
      await build({ stdin: { contents: String.raw`
        import React,{useState} from 'react';
        import {createRoot} from 'react-dom/client';
        import {Composer} from './src/renderer/src/components/Composer.tsx';
        import {GoalStageLine} from './src/renderer/src/components/GoalStageLine.tsx';
        import {PermissionDialog} from './src/renderer/src/components/PermissionDialog.tsx';
        import './src/renderer/styles.css';
        // The "+" sheet refreshes its plugin rows on open; leave that pending.
        window.agenc=new Proxy({}, {get:(_target,key)=>key==='pluginStatus'?()=>new Promise(()=>{}):()=>Promise.resolve(undefined)});
        const options=[{value:'default',label:'Ask for every tool'},{value:'plan',label:'Plan without changes'},
          {value:'acceptEdits',label:'Approve edits automatically'},{value:'bypassPermissions',label:'Bypass permissions'}];
        const permission={pendingId:'p-1',sessionId:'s-1',requestId:'r-1',toolName:'Bash',permissions:['Bash'],
          input:{command:'npm test'},reason:'Run the tests'};
        function Fixture(){
          const [attached,setAttached]=useState('strip');
          window.attach=setAttached;
          return <div className="app"><main className="main">
            <Composer running={false} disabled={false} onSend={()=>true} onStop={()=>{}}
              chips={{modelLabel:'V4 Flash',modelOptions:[],onPickModel:()=>{},permissionLabel:'Bypass',
                permissionValue:'bypassPermissions',permissionOptions:options,onPickPermission:()=>{}}}/>
            </main>
            {attached==='strip'&&<GoalStageLine stage="workflow.implement" control={{runId:'g-1',state:'paused',suspensionId:'s'}}
              onResume={()=>{}} onCancel={()=>{}}/>}
            {attached==='sheet'&&<PermissionDialog permission={permission} onRespond={()=>{}}/>}
          </div>;
        }
        createRoot(document.getElementById('root')).render(<Fixture/>);
      `, resolveDir: repo, sourcefile: "composer-layers-fixture.jsx", loader: "jsx" }, bundle: true,
        outfile: join(directory, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
        plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
          bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
          bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
        } }],
        loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
      await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.app>.main{display:flex;flex-direction:column;justify-content:flex-end;min-width:0;padding:24px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
      await writeFile(join(directory, "main.cjs"), String.raw`
        const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict'),path=require('node:path');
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
          const escape=async()=>{win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await wait(300);};
          // Every sampled point where the menu and the attached layer overlap
          // must hit the menu: elementFromPoint follows the paint order.
          const onTop=(menu,below)=>js('const m=document.querySelector('+JSON.stringify(menu)+'),b=document.querySelector('+JSON.stringify(below)+');'+
            'if(!m||!b)return {missing:[!m&&'+JSON.stringify(menu)+',!b&&'+JSON.stringify(below)+'].filter(Boolean)};'+
            'const p=m.getBoundingClientRect(),q=b.getBoundingClientRect(),l=Math.max(p.left,q.left),r=Math.min(p.right,q.right),t=Math.max(p.top,q.top),u=Math.min(p.bottom,q.bottom);'+
            'if(r-l<8||u-t<8)return {overlap:false};const misses=[];'+
            'for(const fx of [.15,.5,.85])for(const fy of [.15,.5,.85]){const x=l+(r-l)*fx,y=t+(u-t)*fy,h=document.elementFromPoint(x,y);if(!h||!m.contains(h))misses.push([Math.round(x),Math.round(y),h&&h.className]);}'+
            'return {overlap:true,misses};');
          const check=async(menu,below,theme)=>{const result=await onTop(menu,below);assert.deepEqual(result,{overlap:true,misses:[]},menu+' over '+below+' in '+(theme||'light'));};
          try {
            await win.loadFile(path.join(__dirname,'index.html'));await wait(400);
            win.webContents.debugger.attach('1.3');
            await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
            // Entered, the shell is no stacking context of its own.
            assert.equal(await js('return getComputedStyle(document.querySelector(".app")).transform'),'none');
            for(const theme of ['theme-dark','','theme-dark theme-glass','theme-glass']){
              await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';window.attach("strip");');await wait(300);
              assert.match(await js('return document.querySelector(".goal-stage-line").textContent'),/Goal paused/);
              await click('.permission-trigger');await wait(300);
              await check('.permission-menu','.goal-stage-line',theme);
              // Closing keeps the menu layer until the exit has played.
              const closing=await js('const c=document.querySelector(".composer-permission");document.querySelector(".permission-trigger").click();'+
                'return new Promise(r=>setTimeout(()=>r({open:c.classList.contains("is-open"),z:getComputedStyle(c).zIndex,'+
                'menu:getComputedStyle(document.documentElement).getPropertyValue("--z-composer-menu").trim()}),0));');
              assert.equal(closing.open,false);assert.equal(closing.z,closing.menu);
              await wait(320);
              assert.equal(await js('return getComputedStyle(document.querySelector(".composer-permission")).zIndex'),'1');
              await click('.mep-pill');await wait(300);
              await check('.mep-menu','.goal-stage-line',theme);
              await escape();
              await js('window.attach("sheet");');await wait(400);
              await click('.permission-trigger');await wait(300);
              await check('.permission-menu','.perm-sheet',theme);
              await click('.permission-trigger');await wait(320);
              await click('.mep-pill');await wait(300);
              await check('.mep-menu','.perm-sheet',theme);
              await escape();
              await click('.add-btn');await wait(300);
              await check('.composer-add-menu','.perm-sheet',theme);
              await click('.add-btn');await wait(200);
            }
            assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
            console.log('COMPOSER_LAYERS_OK');win.destroy();app.quit();
          }catch(error){console.error(error);app.exit(1);}
        }).catch(error=>{console.error(error);app.exit(1);});
      `);
      const output = await new Promise<string>((resolveOutput, reject) => {
        const child = spawn(electron, [join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
        let log = "";
        child.stdout.on("data", data => log += data);
        child.stderr.on("data", data => log += data);
        const timer = setTimeout(() => { child.kill(); reject(new Error(`Composer layers harness timed out: ${log}`)); }, 45_000);
        child.on("error", error => { clearTimeout(timer); reject(error); });
        child.on("exit", code => { clearTimeout(timer); code === 0 ? resolveOutput(log) : reject(new Error(log)); });
      });
      expect(output).toContain("COMPOSER_LAYERS_OK");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
