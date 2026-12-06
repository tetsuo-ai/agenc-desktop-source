import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("opens a pinned routine session through saved history after its routine is deleted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "routine-desktop-handler-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      localStorage.setItem('agenc-desktop:model-choice-seen','1');installDevMock();
      const originalState=window.agenc.getState,opening=[];let handler=null;const replies=[];let historyOnly=false;
      window.agenc.getState=async()=>{const state=await originalState();return {...state,sessions:[...state.sessions,{sessionId:'routine-conv',cwd:'/workspace',status:'active',objective:'Daily review'}]}};
      window.agenc.routineOpenSession=async args=>{opening.push(args);if(historyOnly&&!args.sessionId)throw Error('This routine or run no longer exists.');return{sessionId:'routine-conv',cwd:'/workspace',status:'closed',objective:'Daily review',permissionMode:'plan',provider:'anthropic',model:'claude-sonnet-5'}};
      window.agenc.onDesktopControl=callback=>{handler=callback;return()=>{handler=null}};
      window.agenc.desktopControlResponse=async response=>{replies.push(response)};
      window.fixture={opening,replies,ready:()=>!!handler,deleteRoutine:()=>{historyOnly=true},async call(command){const before=replies.length;handler({requestId:String(before),callerSessionId:'routine-live',command});for(let i=0;i<100&&replies.length===before;i++)await new Promise(resolve=>setTimeout(resolve,10));if(replies.length===before)throw Error('No Desktop response');return replies.at(-1)},meta:()=>JSON.parse(localStorage.getItem('agenc-desktop:session-meta')||'{}')['routine-conv']};
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: repo, loader: "tsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(dir, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="platform-mac theme-dark"><div id="root"></div><script src="renderer.js"></script></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
        await win.loadFile(path.join(__dirname,'index.html'));
        for(let i=0;i<150&&!await js('return window.fixture?.ready()');i++)await new Promise(resolve=>setTimeout(resolve,20));
        const owner={liveSessionId:'routine-live',durableSessionId:'routine-conv',routineId:'routine-1',runId:'run-1',session:{sessionId:'routine-conv',cwd:'/workspace',status:'active',objective:'Daily review'}};
        const registered=await js('return window.fixture.call({action:"routine.owner",owner:'+JSON.stringify(owner)+'})');
        const updated=await js('return window.fixture.call({action:"session.update",sessionId:"routine-conv",patch:{title:"Renamed run",pinned:true}})');
        const afterUpdate=await js('return window.fixture.meta()');
        await js('window.fixture.deleteRoutine()');
        const opened=await js('return window.fixture.call({action:"session.open",sessionId:"routine-conv"})');
        for(let i=0;i<100&&!await js('return window.fixture.opening.length');i++)await new Promise(resolve=>setTimeout(resolve,10));
        process.stdout.write('RESULT:'+JSON.stringify({registered,updated,afterUpdate,opened,opening:await js('return window.fixture.opening'),afterOpen:await js('return window.fixture.meta()')})+'\n');
      }catch(error){process.stderr.write(String(error.stack||error));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, ["--no-sandbox", join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
      child.stdout.on("data", chunk => stdout += String(chunk)); child.stderr.on("data", chunk => stderr += String(chunk));
      child.on("error", fail); child.on("close", (code, signal) => { clearTimeout(timer); code === 0 && stdout.includes("RESULT:") ? done(stdout) : fail(Error(stderr || stdout || `Electron exited without a result (code ${code}, signal ${signal})`)); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    expect(result.registered.ok).toBe(true);
    expect(result.updated.ok).toBe(true);
    expect(result.afterUpdate).toMatchObject({ title: "Renamed run", pinned: true, routineId: "routine-1", routineRunId: "run-1" });
    expect(result.opened.ok).toBe(true);
    // The routine flow opens the run, then hydration re-attaches the same run by
    // its session, exactly as when the user opens a run from Routines.
    expect(result.opening[0]).toEqual({ id: "routine-1", runId: "run-1", sessionId: "routine-conv" });
    expect(result.opening.slice(1)).toEqual(result.opening.slice(1).map(() => ({ id: "routine-1", runId: "run-1", sessionId: "routine-conv" })));
    expect(result.afterOpen).toMatchObject({ routineId: "routine-1", routineRunId: "run-1" });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 40000);
