import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("keeps continuation actions visible when source inspection expands the card", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "goal-continuation-viewport-"));
  const dir = `${temporary}.noindex`;
  await rename(temporary, dir);
  await mkdir(join(dir, "home.noindex"));
  await mkdir(join(dir, "agenc.noindex"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {GoalContinue} from './src/renderer/src/components/GoalContinue.tsx';
      import './src/renderer/styles.css';
      window.fixture={submitted:0};
      window.agenc={goalStatus:()=>new Promise(resolve=>{window.fixture.resolve=()=>resolve({
        runId:'wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9',status:'completed',terminal:true,tokens:0,steps:[],costUsd:0.01,
        completedResult:{headCommit:'a'.repeat(40),baseCommit:'b'.repeat(40),specDigest:'digest',cumulativeCostUsd:0.01}
      })})};
      createRoot(document.getElementById('content')).render(<><div style={{height:1000}}>Earlier Goal evidence</div>
        <GoalContinue target={{runId:'wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9',cwd:'/fixture',commit:'a'.repeat(40)}}
          onContinue={async()=>{window.fixture.submitted++}}/></>);
    `, resolveDir: resolve(import.meta.dirname, ".."), loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), `<!doctype html><html class="theme-dark"><link rel="stylesheet" href="renderer.css"><style>#viewport{position:absolute;top:20px;left:30px;width:650px;height:520px;overflow:auto}#content{padding:10px}#composer{position:absolute;top:540px;left:30px;width:650px;height:140px;background:#222}</style><div id="viewport"><div id="content"></div></div><div id="composer">Fixed composer</div><script src="renderer.js"></script></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile.noindex'));app.commandLine.appendSwitch('use-mock-keychain');app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:760,height:720,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const until=async s=>{for(let i=0;i<200;i++){if(await js('return !!('+s+')'))return;await new Promise(r=>setTimeout(r,25));}throw Error('Missing '+s)};
        await win.loadFile(path.join(__dirname,'index.html'));
        await until('document.querySelector(".goal-apply-btn")');
        await js('const v=document.getElementById("viewport");v.scrollTop=v.scrollHeight;document.querySelector(".goal-apply-btn").click()');
        await until('window.fixture.resolve');
        await js('window.fixture.resolve()');
        await until('document.querySelector(".goal-continuation input")');
        await new Promise(r=>setTimeout(r,100));
        const bounds=await js('const b=[...document.querySelectorAll("button")].find(b=>b.textContent==="Start continuation");const r=b.getBoundingClientRect();const v=document.getElementById("viewport").getBoundingClientRect();return {top:r.top,bottom:r.bottom,viewportTop:v.top,viewportBottom:v.bottom,x:r.x+r.width/2,y:r.y+r.height/2,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b}');
        win.webContents.sendInputEvent({type:'mouseDown',x:Math.round(bounds.x),y:Math.round(bounds.y),button:'left',clickCount:1});
        win.webContents.sendInputEvent({type:'mouseUp',x:Math.round(bounds.x),y:Math.round(bounds.y),button:'left',clickCount:1});
        await until('window.fixture.submitted===1');
        console.log('RESULT:'+JSON.stringify(bounds));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const electron = createRequire(import.meta.url)("electron") as string;
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { env: { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, HOME: join(dir, "home.noindex"), AGENC_HOME: join(dir, "agenc.noindex"), ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
      child.stdout.on("data", chunk => text += chunk);
      child.stderr.on("data", chunk => text += chunk);
      child.on("error", fail);
      child.on("close", code => { clearTimeout(timer); code === 0 ? done(text) : fail(new Error(text)); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    expect(result.top).toBeGreaterThanOrEqual(result.viewportTop);
    expect(result.bottom).toBeLessThanOrEqual(result.viewportBottom);
    expect(result.hit).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);
