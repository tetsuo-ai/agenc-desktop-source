import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("updates the live chat header when the window menu moves a session, preserving its actual workspace", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-session-group-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React,{useState}from'react';import{createRoot}from'react-dom/client';
      import{SessionView}from'./src/renderer/src/components/SessionView.tsx';
      import{SessionMenu}from'./src/renderer/src/components/SessionMenu.tsx';
      import{buildSidebarModel}from'./src/renderer/src/sidebarModel.ts';
      import'./src/renderer/styles.css';
      const session={sessionId:'task',cwd:'/worktrees/original-task'},noop=()=>{};
      const calls={copy:[],reveal:[]};
      window.agenc={clipboardWrite:async path=>calls.copy.push(path),revealFolder:async path=>calls.reveal.push(path)};
      function Fixture(){
        const[meta,setMeta]=useState(()=>JSON.parse(localStorage.getItem('fixture-meta')||'null')||{sourceProjectCwd:'/projects/original',group:'original',pinned:true});
        const[trigger,setTrigger]=useState(null);
        const model=buildSidebarModel({sessions:[session],sessionMeta:{task:meta},knownWorkspaces:['/projects/original']});
        return <>
          <div id="current-group">{model.projects.find(project=>project.sessions.length)?.name||'Pinned'}</div>
          <SessionView session={session} sourceProjectCwd={meta.sourceProjectCwd} group={meta.group}
            headerHost={document.getElementById('header-host')} items={[]} running={false} model={null} daemonOffline={false} queued={[]}
            onQueueSteer={noop} onQueueEdit={noop} onQueueRemove={noop} onQueueSideChat={noop} onQueueDisable={noop} onQueueReorder={noop}
            onSend={()=>true} onRetry={()=>true} onStop={noop} sessionMenuOpen={!!trigger}
            onOpenSessionMenu={setTrigger} onCloseSessionMenu={()=>setTrigger(null)}/>
          {trigger&&<SessionMenu session={session} meta={meta} anchor={{top:60,left:20}} trigger={trigger}
            onClose={()=>setTrigger(null)} onForkSession={noop} onTerminateSession={noop}
            onMetaChange={(_,patch)=>setMeta(previous=>{const next={...previous,...patch};localStorage.setItem('fixture-meta',JSON.stringify(next));return next})}/>}
        </>;
      }
      createRoot(document.getElementById('root')).render(<Fixture/>);
      window.fixture={snap:()=>({title:document.querySelector('.session-name')?.textContent,group:document.getElementById('current-group')?.textContent,
        tooltip:document.querySelector('.session-title-btn')?.title,cwd:session.cwd,calls:JSON.parse(JSON.stringify(calls))}),
        click:text=>{const node=[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===text);if(!node)throw Error('Missing '+text);node.click()}};
    `, resolveDir: repo, loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      plugins: [{ name: "isolate-chat-header", setup(builder) {
        // Exercise the real header and menu; unrelated transcript/composer surfaces are inert.
        builder.onResolve({ filter: /^\.\/(Transcript|GitRail|Composer|QueuedMessages|TodoCard|WhisperRecovery)\.js$/ }, args =>
          args.importer.endsWith("SessionView.tsx") ? { path: args.path, namespace: "header-child" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "header-child" }, () => ({ contents:
          "export const Transcript=()=>null,GitRail=()=>null,Composer=()=>null,QueuedMessages=()=>null,TodoCard=()=>null,WhisperRecovery=()=>null,latestTodos=()=>[],checklistWrittenInLatestTurn=()=>false,visibleUserMessageFrom=text=>({text});", loader: "js" }));
      } }],
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark"><link rel="stylesheet" href="renderer.css"><style>#header-host{position:fixed;left:24px;top:24px;width:400px}#current-group{margin-top:100px}</style><div id="header-host"></div><div id="root"></div><script src="renderer.js"></script></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:900,height:650,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^https?:/.test(r.url)}));
        const js=s=>win.webContents.executeJavaScript('(()=>{'+s+'})()',true),pause=()=>new Promise(r=>setTimeout(r,100));
        await win.loadFile(path.join(__dirname,'index.html'));await pause();
        const initial=await js('return window.fixture.snap()'),states=[];
        for(const group of['Release planning','Another group','']){
          await js('document.querySelector(".session-header-menu-btn").click()');await pause();
          await js('window.fixture.click("Move to group…")');await pause();
          await js('const input=document.querySelector(".secret-input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,'+JSON.stringify(group)+');input.dispatchEvent(new Event("input",{bubbles:true}));');await pause();
          await js('window.fixture.click("Save")');await pause();
          const moved=await js('return window.fixture.snap()');
          await win.loadFile(path.join(__dirname,'index.html'));await pause();
          states.push({group,moved,reloaded:await js('return window.fixture.snap()')});
        }
        await js('document.querySelector(".session-title-btn").click()');await pause();
        await js('window.fixture.click("Copy path")');await pause();
        await js('window.fixture.click("Show in file manager")');await pause();
        process.stdout.write('RESULT:'+JSON.stringify({initial,states,final:await js('return window.fixture.snap()')})+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((done, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
      child.stdout.on("data", chunk => stdout += String(chunk)); child.stderr.on("data", chunk => stderr += String(chunk));
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? done(stdout) : reject(Error(stderr)); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    expect(result.initial).toMatchObject({ title: "original", group: "Pinned" });
    for (const state of result.states) {
      for (const snapshot of [state.moved, state.reloaded]) expect(snapshot).toMatchObject({
        title: state.group || "original", group: state.group || "original", cwd: "/worktrees/original-task", tooltip: "/worktrees/original-task",
      });
    }
    expect(result.final.calls).toEqual({ copy: ["/worktrees/original-task"], reveal: ["/worktrees/original-task"] });
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 25000);
