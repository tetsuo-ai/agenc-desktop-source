import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps session-search focus neutral while filtering, choosing and dismissing sessions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-session-search-"));
  const captures = process.env.AGENC_SESSION_SEARCH_CAPTURES ? await mkdtemp(join(tmpdir(), "agenc-session-search-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {SearchPalette} from './src/renderer/src/components/SearchPalette.tsx';import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root')),calls={picked:[],closed:0};let revision=0;
      const sessions=['a','b','c'].map(sessionId=>({sessionId,cwd:'/fixture/'+sessionId})),sessionMeta={a:{title:'Alpha project'},b:{title:'Beta project'},c:{title:'Other task'}};
      window.fixture={render:theme=>{document.documentElement.className=theme;flushSync(()=>root.render(<SearchPalette key={++revision} sessions={sessions} sessionMeta={sessionMeta}
        onPick={session=>calls.picked.push(session.sessionId)} onClose={()=>{calls.closed++;root.render(null)}}/>))},
        point:()=>{const r=document.querySelector('.search-box>input').getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}},
        snap:()=>{const box=document.querySelector('.search-box'),input=box?.querySelector('input'),focused=document.activeElement;
          const resolveColor=name=>{const span=document.createElement('span');span.style.color='var('+name+')';box.append(span);const color=getComputedStyle(span).color;span.remove();return color};
          const style=node=>{if(!node)return null;const s=getComputedStyle(node);return{outline:s.outlineStyle,outlineWidth:s.outlineWidth,outlineColor:s.outlineColor,outlineOffset:s.outlineOffset,
            shadow:s.boxShadow,border:s.borderBottomColor,borderWidth:s.borderBottomWidth,background:s.backgroundColor,focused:focused===node}};
          return{open:!!box,input:style(input),row:style(box?.querySelector('.search-row')),border:box?resolveColor('--ui-border'):null,muted:box?resolveColor('--ui-text-muted'):null,
            titles:[...document.querySelectorAll('.search-title')].map(n=>n.textContent),hot:document.querySelector('.search-row.hot .search-title')?.textContent,calls:JSON.parse(JSON.stringify(calls))}}};
      window.fixture.render('theme-dark');
    `, resolveDir: repo, sourcefile: "session-search-fixture.jsx", loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"),
      logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');app.setPath('userData',process.env.SEARCH_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:900,height:800,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=()=>new Promise(resolve=>setTimeout(resolve,90));
        const key=async keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await wait()},snap=()=>js('return window.fixture.snap()');
        try{await win.loadFile(process.env.SEARCH_HTML);win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});await wait();
          const scenarios=[];for(const theme of['theme-dark','theme-light','theme-dark theme-glass','theme-light theme-glass']){
            await js('window.fixture.render('+JSON.stringify(theme)+')');await wait();const autofocus=await snap();
            const p=await js('return window.fixture.point()');win.webContents.sendInputEvent({type:'mouseMove',...p});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...p});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...p});await wait();const pointer=await snap();
            await key('Tab');const rowFocus=await snap();await js('document.querySelector(".search-box>input").focus()');await win.webContents.insertText('project');await wait();const filtered=await snap();
            await key('Down');const highlighted=await snap();
            if(process.env.SEARCH_CAPTURES&&theme==='theme-dark'){const capture=await win.webContents.capturePage();await fs.writeFile(path.join(process.env.SEARCH_CAPTURES,'search-dark.png'),capture.toPNG())}
            await key('Return');const picked=await snap();await js('window.fixture.render('+JSON.stringify(theme)+')');await wait();await key('Escape');const escaped=await snap();
            scenarios.push({theme,autofocus,pointer,rowFocus,filtered,highlighted,picked,escaped});
          }await new Promise(resolve=>process.stdout.write('SEARCH_RESULT:'+JSON.stringify({scenarios,network,errors})+'\n',resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        SEARCH_PROFILE: join(directory, "profile"), SEARCH_HTML: join(directory, "index.html"), SEARCH_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Search fixture timeout: " + stderr)); }, 20000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(`Search fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(line => line.startsWith("SEARCH_RESULT:"));if (!line) throw Error("Missing session-search result");
    const result = JSON.parse(line.slice("SEARCH_RESULT:".length));expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
    for (const [index, scenario] of result.scenarios.entries()) {
      for (const state of ["autofocus", "pointer", "filtered", "highlighted"]) expect(scenario[state].input, `${scenario.theme} ${state}`).toMatchObject({ focused: true, outline: "none", shadow: "none", border: scenario[state].border, borderWidth: "1px" });
      expect(scenario.rowFocus.row, scenario.theme).toMatchObject({ focused: true, outline: "solid", outlineWidth: "2px", outlineOffset: "-2px", outlineColor: scenario.rowFocus.muted });
      expect(scenario.rowFocus.input.border, scenario.theme).toBe(scenario.rowFocus.border);
      expect(scenario.rowFocus.row.background, scenario.theme).not.toBe("rgba(0, 0, 0, 0)");
      expect(scenario.filtered.titles, scenario.theme).toEqual(["Alpha project", "Beta project"]);expect(scenario.highlighted.hot, scenario.theme).toBe("Beta project");
      expect(scenario.picked, scenario.theme).toMatchObject({ open: false, calls: { picked: Array(index + 1).fill("b"), closed: index * 2 + 1 } });
      expect(scenario.escaped, scenario.theme).toMatchObject({ open: false, calls: { picked: Array(index + 1).fill("b"), closed: index * 2 + 2 } });
    }
    if (captures) console.info("Session search capture: " + join(captures, "search-dark.png"));
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 25000);
