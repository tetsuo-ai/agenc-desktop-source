import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

/*
 * The chat's column shares the composer's left and right edges at every
 * width, in a short chat and in one that scrolls (with its scrollbar
 * showing), and the live ticker band lines up with it. The real Transcript
 * and the real stylesheet, in the app's own panel.
 */
it("lines the chat's column up with the composer, scrolling or not, narrow or wide", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-chat-column-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {Transcript} from './src/renderer/src/components/Transcript.tsx';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root')),errors=[];
      addEventListener('error',event=>errors.push(String(event.error?.stack||event.message)));
      addEventListener('unhandledrejection',event=>errors.push(String(event.reason?.stack||event.reason)));
      window.agenc=new Proxy({platform:'linux',clipboardWrite:async()=>{},readLocalPageTitle:async()=>null,terminalAvailable:async()=>false,terminalRunShells:async()=>({})},{get:(target,key)=>key in target?target[key]:()=>{throw Error('Unexpected API '+String(key))}});
      const line='The column holds the conversation, and its edges are the composer\'s edges at every width.';
      const pair=i=>[{kind:'user',id:'user-'+i,text:'Question '+i+': where does the column start?'},{kind:'assistant',id:'assistant-'+i,text:line+' '+line}];
      const set=(length,streaming)=>{
        const items=Array.from({length},(_,i)=>pair(i)).flat();
        flushSync(()=>root.render(<div className="app"><main className="main"><div className="main-column"><div className="work-row"><div className="panel">
          <Transcript key={length+'-'+streaming} items={items} streaming={streaming} turnStartedAt={Date.now()} sessionKey="chat-column-fixture"/>
          <div className="composer"><div className="composer-inner"><textarea rows="2" defaultValue="Ask anything"/></div></div>
        </div></div></div></main></div>));
      };
      const rect=node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right}};
      const snapshot=()=>{
        const scroller=document.querySelector('.transcript'),inner=document.querySelector('.transcript-inner');
        scroller.scrollTop=scroller.scrollHeight;
        const ticker=document.querySelector('.ticker-overlay .turn-ticker');
        return{column:rect(inner),composer:rect(document.querySelector('.composer')),
          firstMessage:rect(document.querySelector('.msg-assistant')),ticker:ticker?rect(ticker):null,
          gutters:scroller.offsetWidth-scroller.clientWidth,scrolls:scroller.scrollHeight>scroller.clientHeight+1,
          sideways:scroller.scrollWidth>scroller.clientWidth+1,errors:[...errors]};
      };
      window.fixture={set,snapshot};
    `, resolveDir: repo, loader: "jsx", sourcefile: "chat-column-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow,Menu}=require('electron');
      app.setPath('userData',process.env.CHAT_COLUMN_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1400,height:800,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        win.webContents.session.setPermissionRequestHandler((_owner,_permission,respond)=>respond(false));
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>cb({cancel:/^(https?|wss?|agenc-media):/i.test(request.url)}));
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
        const settle=()=>js('await document.fonts.ready;await new Promise(resolve=>setTimeout(resolve,120));await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));');
        try{
          await win.loadFile(process.env.CHAT_COLUMN_HTML);await settle();const cases=[];
          for(const width of [560,1400])for(const [length,streaming] of [[1,false],[24,false],[24,true]]){
            win.setContentSize(width,800);await js('window.fixture.set('+length+','+streaming+');');await settle();
            cases.push({width,length,streaming,state:await js('return window.fixture.snapshot();')});
          }
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify({cases}),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", CHAT_COLUMN_PROFILE: join(directory, "profile"),
        CHAT_COLUMN_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => child.kill("SIGKILL"), 35_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Chat column fixture exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const { cases } = JSON.parse(output.slice(marker + 7));
    expect(cases).toHaveLength(6);
    for (const { width, length, streaming, state } of cases) {
      const context = JSON.stringify({ width, length, streaming, state });
      expect(state.errors, context).toEqual([]);
      // Scrolling or not, both edges are the composer's.
      expect(Math.abs(state.column.left - state.composer.left), context).toBeLessThanOrEqual(0.5);
      expect(Math.abs(state.column.right - state.composer.right), context).toBeLessThanOrEqual(0.5);
      expect(Math.abs(state.firstMessage.left - state.composer.left), context).toBeLessThanOrEqual(0.5);
      // The gutters are reserved on both sides whether the chat scrolls or not.
      expect(state.gutters, context).toBe(12);
      expect(state.scrolls, context).toBe(length > 1);
      expect(state.sideways, context).toBe(false);
      if (streaming) {
        expect(state.ticker, context).not.toBeNull();
        expect(Math.abs(state.ticker.left - state.composer.left), context).toBeLessThanOrEqual(0.5);
        expect(state.ticker.right, context).toBeLessThanOrEqual(state.composer.right + 0.5);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
