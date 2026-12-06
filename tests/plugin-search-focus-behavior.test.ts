import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("uses one neutral search focus ring in Plugins, Skills and the compact manager", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-search-focus-"));
  const captures = process.env.AGENC_SEARCH_FOCUS_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-search-focus-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {PluginsPane} from './src/renderer/src/components/plugins/PluginsPane.tsx';
      import './src/renderer/src/components/plugins/plugin-polish.css';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      const empty={plugins:[],skills:[],apps:[],mcps:[],marketplaces:[]};
      let revision=0;
      window.fixture={
        render:manager=>flushSync(()=>root.render(<div className="plugin-workspace-scroll"><PluginsPane key={++revision}
          initialSnapshot={empty} initialManagerTab={manager?'plugins':null} actions={{refresh:async()=>empty}}/></div>)),
        snap:()=>{
          const search=document.querySelector('.plugin-search'),input=search.querySelector('input'),clear=search.querySelector('button');
          const s=getComputedStyle(search),i=getComputedStyle(input),b=clear&&getComputedStyle(clear),r=search.getBoundingClientRect();
          return {value:input.value,label:input.getAttribute('aria-label'),height:r.height,width:r.width,
            color:s.outlineColor,muted:s.getPropertyValue('--plugin-muted').trim(),accent:s.getPropertyValue('--ui-accent').trim(),background:s.backgroundColor,
            outline:s.outlineWidth,outlineStyle:s.outlineStyle,shadow:s.boxShadow,
            inputOutline:i.outlineWidth,inputBorder:i.borderTopWidth,inputShadow:i.boxShadow,
            inputFocused:document.activeElement===input,inputVisible:input.matches(':focus-visible'),
            clearFocused:document.activeElement===clear,clearVisible:clear?.matches(':focus-visible'),clearOutline:b?.outlineWidth,clearColor:b?.outlineColor,
            overflow:document.documentElement.scrollWidth>innerWidth+1||r.left<0||r.right>innerWidth};
        },
        point:selector=>{const node=document.querySelector(selector);if(!node)throw Error('Missing '+selector);const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}}
      };window.fixture.render(false);
    `, resolveDir: repo, loader: "jsx", sourcefile: "plugin-search-fixture.jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{margin:0;width:100%;min-height:100%}#root{padding:18px;box-sizing:border-box}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.SEARCH_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:700,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/.test(request.url);if(remote)network.push(request.url);cb({cancel:remote})});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=()=>new Promise(r=>setTimeout(r,70));
        const click=async selector=>{const point=await js('return window.fixture.point('+JSON.stringify(selector)+');');
          win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait()};
        const key=async keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});if(keyCode==='Enter')win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode});await wait()};
        try{
          await win.loadFile(process.env.SEARCH_HTML);win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          const results=[];
          for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass'])for(const width of [900,360])for(const view of ['plugins','skills','manager']){
            win.setContentSize(width,700);await js('document.documentElement.className='+JSON.stringify(theme)+';window.fixture.render('+JSON.stringify(view==='manager')+');');await wait();
            if(view==='skills')await click('#plugin-browse-tab-skills');
            const resting=await js('return window.fixture.snap();');
            await click('.plugin-search input');await win.webContents.insertText('dds');await wait();const input=await js('return window.fixture.snap();');
            if(process.env.SEARCH_CAPTURES&&width===900&&view!=='manager')await fs.writeFile(path.join(process.env.SEARCH_CAPTURES,(theme||'light').replaceAll(' ','-')+'-'+view+'.png'),(await win.webContents.capturePage()).toPNG());
            await key('Tab');const clear=await js('return window.fixture.snap();');await key('Enter');const cleared=await js('return window.fixture.snap();');
            results.push({theme,width,view,resting,input,clear,cleared});
          }
          process.stdout.write('SEARCH_RESULT:'+JSON.stringify({results,network,errors})+'\n');app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: {
        PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        SEARCH_PROFILE: join(directory, "profile"), SEARCH_HTML: join(directory, "index.html"), SEARCH_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Search fixture timed out: " + stderr)); }, 30000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(`Search fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(line => line.startsWith("SEARCH_RESULT:"));
    if (!line) throw Error("Missing search fixture result");
    const result = JSON.parse(line.slice("SEARCH_RESULT:".length));
    if (captures) console.log("Search captures: " + captures);
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);expect(result.results).toHaveLength(24);
    for (const { theme, width, view, resting, input, clear, cleared } of result.results) {
      const context = `${theme || "light"} ${width} ${view}`;
      const color = theme.includes("theme-dark") ? "rgb(161, 161, 170)" : "rgb(98, 98, 108)";
      expect(resting.outline, context).toBe("0px");
      expect(input, context).toMatchObject({ value: "dds", inputFocused: true, inputVisible: true, outline: "1px", outlineStyle: "solid",
        color, inputOutline: "0px", inputBorder: "0px", inputShadow: "none", shadow: "none" });
      expect(clear, context).toMatchObject({ clearFocused: true, clearVisible: true, clearOutline: "2px", clearColor: color, outline: "0px" });
      expect(cleared.value, context).toBe("");
      for (const state of [resting, input, clear, cleared]) {
        expect(state.overflow, context).toBe(false);expect(state.height, context).toBe(resting.height);expect(state.width, context).toBe(resting.width);
      }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35000);
