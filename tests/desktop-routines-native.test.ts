import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const coreSource = process.env.AGENC_CORE_SOURCE;
const electron = createRequire(import.meta.url)("electron") as string;

async function stopFixture(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.stdin?.write("close\n");
  await new Promise<void>(accept => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); }, 5_000);
    child.once("exit", () => { clearTimeout(timer); accept(); });
  });
}

// The existing Core fixture uses the actual Unix dispatcher and durable routine
// service, with a deterministic executor instead of any model/account subsystem.
it.skipIf(!coreSource)("shares real Core routines between private Desktop MCP and the visible App without a provider", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agr-native-"));
  const source = resolve(coreSource!);
  const captures = process.env.AGENC_DESKTOP_ROUTINE_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-desktop-routine-captures-")) : "";
  let core: ChildProcess | undefined;
  let coreStderr = "";
  try {
    await Promise.all(["home", "workspace", "unlisted"].map(name => mkdir(join(directory, name), { mode: 0o700 })));
    await writeFile(join(directory, "cookie"), randomUUID(), { mode: 0o600 });
    await symlink(join(repo, "node_modules"), join(directory, "node_modules"), "dir");
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';
      localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({'mock-session-1':{title:'Routine owner'}}));
      localStorage.setItem('agenc-desktop:notifications','0');
      installDevMock();
      const getState=window.agenc.getState;
      window.agenc.getState=async()=>{const state=await getState();return{...state,
        sessions:state.sessions.map(session=>({...session,cwd:window.nativeRoutines.cwd})),
        defaultCwd:window.nativeRoutines.cwd}};
      Object.assign(window.agenc,window.nativeRoutines);window.agenc.platform='darwin';
      window.agenc.workspaceTrusted=async()=>true;
      window.nativeRoutines.onRoutineEvent(event=>window.__mockEmit(event));
      window.fixtureErrors=[];window.fixturePrompts=0;window.fixtureMicStarts=0;
      window.agenc.prompt=async()=>{window.fixturePrompts++;throw Error('Routine controls must not submit chat prompts')};
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{
        window.fixtureMicStarts++;throw Error('Routine controls must not open a microphone');
      }});
      window.fetch=async()=>{throw Error('Network calls are forbidden in the routine UI fixture')};
      addEventListener('error',event=>window.fixtureErrors.push(String(event.error?.stack||event.message)));
      addEventListener('unhandledrejection',event=>window.fixtureErrors.push(String(event.reason)));
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: repo, loader: "jsx", sourcefile: "desktop-routines-fixture.jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent", define: { "import.meta.env.DEV": "true" },
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      plugins: [{ name: "unused-capture-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }] });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="platform-mac theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "preload.cjs"), String.raw`
      const{contextBridge,ipcRenderer}=require('electron');
      const listen=channel=>callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on(channel,listener);return()=>ipcRenderer.removeListener(channel,listener)};
      const api={cwd:ipcRenderer.sendSync('fixture:cwd'),onRoutineEvent:listen('fixture:routineEvent'),
        onDesktopControl:listen('agenc:desktopControl'),desktopControlResponse:response=>ipcRenderer.invoke('agenc:desktopControlResponse',response)};
      for(const method of ['Capabilities','List','Get','Create','Update','Delete','Run','Runs','Cancel'])
        api['routine'+method]=input=>ipcRenderer.invoke('fixture:routine'+method,input);
      contextBridge.exposeInMainWorld('nativeRoutines',api);
    `);
    await build({ stdin: { contents: String.raw`
      import{app,BrowserWindow,ipcMain,Menu}from'electron';import{readFile,realpath,writeFile}from'node:fs/promises';import{join}from'node:path';
      import{Client}from'@modelcontextprotocol/sdk/client/index.js';import{StreamableHTTPClientTransport}from'@modelcontextprotocol/sdk/client/streamableHttp.js';
      import{createUnixMcpFetch}from'./tests/helpers/unix-mcp-fetch.ts';
      import{connect as connectCore}from'./src/vendor/agenc-sdk/socket.ts';
      import{RoutineBridge,parseRoutineNotification}from'./src/main/daemon/routines.ts';
      import{BrowserPane}from'./src/main/browserPane.ts';import{TerminalHost}from'./src/main/terminal.ts';
      import{BrowserMcpServer}from'./src/main/browserMcp.ts';import{DesktopControl}from'./src/main/desktopControl.ts';
      const root=process.env.ROUTINE_TEST_ROOT,cwd=join(root,'workspace');
      if(process.env.AGENC_HOME!==join(root,'home')||process.env.HOME!==root)throw Error('An isolated home is required');
      app.setPath('userData',join(root,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);let win,bridge,routines,observer,control,terminal;const clients=[];
        const checks=[],events=[],mutations=[];
        const check=(condition,label)=>{if(!condition)throw Error(label);checks.push(label)};
        const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
        const until=async(predicate,label)=>{const deadline=Date.now()+6000;while(!await predicate()){
          if(Date.now()>deadline)throw Error('Timed out: '+label);await pause();}};
        const cleanup=async()=>{
          control?.dispose();for(const client of clients)await client.close().catch(()=>{});
          await bridge?.stop().catch(()=>{});terminal?.killAll();await routines?.disconnect();await observer?.close();
          win?.destroy();
        };
        try{
          const options={socketPath:join(root,'daemon.sock'),cookiePath:join(root,'cookie'),autostart:false,requestTimeoutMs:5000};
          routines=new RoutineBridge(()=>connectCore({...options,clientName:'native-desktop-routines'}));
          observer=await connectCore({...options,clientName:'native-desktop-routine-events',capabilities:{'routine.updated.v1':true}});
          const port={};
          for(const suffix of ['Capabilities','List','Get','Create','Update','Delete','Run','Runs','Cancel']){
            const method=suffix[0].toLowerCase()+suffix.slice(1);
            port['routine'+suffix]=(...args)=>{
              const input=args[0];
              if(['create','update','delete','run','cancel'].includes(method))mutations.push({method,input});
              return routines[method](...args);
            };
            ipcMain.handle('fixture:routine'+suffix,(_event,input)=>port['routine'+suffix](input));
          }
          ipcMain.on('fixture:cwd',event=>{event.returnValue=cwd});
          win=new BrowserWindow({width:1100,height:800,minWidth:620,minHeight:440,show:true,
            webPreferences:{preload:join(root,'preload.cjs'),sandbox:true,contextIsolation:true}});
          win.webContents.session.setPermissionRequestHandler((_owner,_permission,done)=>done(false));
          win.webContents.session.setPermissionCheckHandler(()=>false);
          win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_details,done)=>done({cancel:true}));
          observer.onNotification(message=>{const event=parseRoutineNotification(message);if(event){
            events.push(event);if(!win.isDestroyed())win.webContents.send('fixture:routineEvent',{kind:'routine-updated',...event});
          }});
          const pane=new BrowserPane();pane.attach(win,()=>{});terminal=new TerminalHost();
          control=new DesktopControl(()=>null,port);control.register();
          bridge=new BrowserMcpServer(pane,terminal,async()=>{throw Error('Global MCP must not be changed')},control);
          await bridge.start();await bridge.registerWithDaemon();check(!!bridge.socketPath,'private Unix socket transport');
          const connect=async owner=>{const config=bridge.sessionConfig(owner),client=new Client({name:'native-routine-fixture',version:'1'});
            await client.connect(new StreamableHTTPClientTransport(new URL(config.endpoint),{requestInit:{headers:config.headers},fetch:createUnixMcpFetch(bridge.socketPath)}));
            clients.push(client);return client};
          const owner={sessionId:'mock-session-1',windowId:win.id,cwd};
          const client=await connect(owner),foreign=await connect({...owner,sessionId:'not-in-this-desktop'});
          await win.loadFile(join(root,'index.html'));
          const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
          await until(()=>js('return !!document.querySelector(".side-primary-new-session")'),'App ready');
          const call=async(name,args={})=>{const result=await client.callTool({name,arguments:args});
            if(result.isError)throw Error(name+': '+JSON.stringify(result));return JSON.parse(result.content[0].text)};
          const denied=async(name,args,label,caller=client)=>{
            const count=mutations.length;const response=await caller.callTool({name,arguments:args});
            check(response.isError===true,label);check(mutations.length===count,label+' has no mutation dispatch');
          };
          const catalog=(await client.listTools()).tools;
          const names=['desktop_routine_list','desktop_routine_get','desktop_routine_create','desktop_routine_update',
            'desktop_routine_delete','desktop_routine_run','desktop_routine_runs','desktop_routine_cancel','desktop_routines_open'];
          check(names.every(name=>catalog.some(tool=>tool.name===name)),'all nine routine tools are discoverable');
          check(names.every(name=>!JSON.stringify(catalog.find(tool=>tool.name===name).inputSchema).includes('callerSessionId')),'caller identity is not a tool argument');
          check(['list','get','runs'].every(action=>catalog.find(tool=>tool.name==='desktop_routine_'+action).annotations?.readOnlyHint===true),'inspection tools are annotated read-only');
          check((await call('desktop_routine_list')).routines.length===0,'isolated Core starts without routines');
          await call('desktop_routines_open');await until(()=>js('return !!document.querySelector(".routines-workspace-panel")'),'Routines workspace opens');
          const create={name:'Native MCP review',instructions:'Only the deterministic fixture executor runs.',schedule:{kind:'manual'},enabled:true,notifyOnCompletion:false};
          await denied('desktop_routine_create',{...create,permissionMode:'bypassPermissions'},'privilege escalation denied');
          await denied('desktop_routine_create',{...create,cwd:join(root,'unlisted')},'unlisted project denied');
          await denied('desktop_routine_create',{...create,schedule:{kind:'cron',expression:'* * * * *',shell:'forbidden'}},'unknown schedule field denied');
          await denied('desktop_routine_create',create,'foreign caller denied',foreign);
          let routine=(await call('desktop_routine_create',create)).routine;
          check(routine.permissionMode==='default'&&routine.schedule.kind==='manual'&&routine.nextRunAt===null,'manual routine uses current default permissions');
          check(routine.cwd===await realpath(cwd),'routine uses authenticated owner workspace');
          const listed=await call('desktop_routine_list');
          check(listed.routines.some(value=>value.id===routine.id)&&!JSON.stringify(listed).includes(create.instructions),'list returns summaries without saved instructions');
          await until(()=>js('return document.querySelector(".routine-card h2")?.textContent==="Native MCP review"'),'MCP create appears in UI');
          const created=JSON.parse(await readFile(join(root,'home/routines/routines-v1.json'),'utf8'));
          check(created.entries.some(entry=>entry.routine.id===routine.id),'same routine is durably stored in isolated Core');
          const originalRevision=routine.updatedAt;
          routine=(await call('desktop_routine_update',{id:routine.id,expectedUpdatedAt:routine.updatedAt,
            patch:{name:'Native MCP updated',description:'Edited through private MCP',enabled:false}})).routine;
          await until(()=>js('return document.querySelector(".routine-card")?.textContent.includes("Native MCP updated")&&document.querySelector(".routine-card")?.textContent.includes("Paused")'),'MCP update appears paused in UI');
          check((await call('desktop_routine_get',{id:routine.id})).routine.updatedAt===routine.updatedAt,'get returns the current revision');
          await denied('desktop_routine_update',{id:routine.id,patch:{enabled:true}},'missing compare-and-swap revision denied');
          // A stale revision can reach Core for authoritative CAS, but cannot change storage.
          const stale=await client.callTool({name:'desktop_routine_update',arguments:{id:routine.id,expectedUpdatedAt:originalRevision,patch:{enabled:true}}});
          check(stale.isError===true,'stale compare-and-swap revision denied');
          check((await call('desktop_routine_get',{id:routine.id})).routine.enabled===false,'stale update leaves routine unchanged');
          await js('document.querySelector(".routine-row-menu-btn").click()');
          await until(()=>js('return !!document.querySelector(".routine-row-menu")'),'routine action menu');
          await js('const button=[...document.querySelectorAll(".routine-row-menu button")].find(node=>node.textContent.trim()==="Resume");if(!button)throw Error("Missing Resume");button.click()');
          await until(async()=>(await call('desktop_routine_get',{id:routine.id})).routine.enabled===true,'UI mutation is visible through MCP');
          await until(()=>js('return document.querySelector(".routine-card")?.textContent.includes("Runs manually")'),'UI confirms resumed manual schedule');
          routine=(await call('desktop_routine_get',{id:routine.id})).routine;
          if(process.env.ROUTINE_CAPTURES)await writeFile(join(process.env.ROUTINE_CAPTURES,'routine-card.png'),(await win.webContents.capturePage()).toPNG());
          const first=(await call('desktop_routine_run',{id:routine.id})).run;
          await until(async()=>(await call('desktop_routine_runs',{id:routine.id})).runs.some(run=>run.id===first.id&&run.status==='running'),'deterministic run is active');
          process.stdout.write('ROUTINES_FIXTURE_FINISH\n');
          await until(async()=>(await call('desktop_routine_runs',{id:routine.id})).runs.some(run=>run.id===first.id&&run.status==='completed'),'deterministic run completes');
          const second=(await call('desktop_routine_run',{id:routine.id})).run;
          const cancelled=(await call('desktop_routine_cancel',{id:routine.id,runId:second.id})).run;
          check(cancelled.status==='cancelled','explicit MCP cancellation reaches real executor');
          const runs=(await call('desktop_routine_runs',{id:routine.id,limit:10})).runs;
          check(runs.length===2&&runs[0].status==='cancelled'&&runs[1].status==='completed','MCP history preserves both run outcomes');
          await js('document.querySelector(".routine-title-button").click()');
          await until(()=>js('return document.querySelectorAll(".routine-run").length===2'),'both runs appear in real UI history');
          check(await js('return !!document.querySelector(".routine-status-completed")&&!!document.querySelector(".routine-status-cancelled")'),'UI history shows completion and cancellation');
          if(process.env.ROUTINE_CAPTURES)await writeFile(join(process.env.ROUTINE_CAPTURES,'routine-history.png'),(await win.webContents.capturePage()).toPNG());
          await js('const button=[...document.querySelectorAll(".routines-heading button")].find(node=>node.textContent==="Routines");button.click()');
          routine=(await call('desktop_routine_get',{id:routine.id})).routine;
          await call('desktop_routine_delete',{id:routine.id,expectedUpdatedAt:routine.updatedAt});
          await until(()=>js('return document.querySelectorAll(".routine-card").length===0'),'MCP delete removes UI card');
          check((await call('desktop_routine_list')).routines.length===0,'MCP delete removes durable routine');
          const ui=await js('return {errors:window.fixtureErrors,prompts:window.fixturePrompts,micStarts:window.fixtureMicStarts}');
          check(ui.prompts===0&&ui.micStarts===0,'routine control never submits chat or starts microphone');
          check(events.some(event=>event.reason==='created')&&events.some(event=>event.reason==='updated')&&events.some(event=>event.reason==='run')&&events.some(event=>event.reason==='deleted'),'real Core notifications cover all mutations');
          check(!JSON.stringify(events).includes(create.instructions),'routine notifications do not disclose instructions');
          await cleanup();process.stdout.write('RESULT:'+JSON.stringify({checks,tools:names,ui,runs:runs.map(run=>run.status),events,mutations:mutations.map(value=>value.method)}));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');await cleanup();app.exit(1)}
      });
    `, resolveDir: repo, loader: "ts", sourcefile: "desktop-routines-native-main.ts" }, bundle: true, platform: "node", format: "cjs",
      outfile: join(directory, "main.cjs"), logLevel: "silent", external: ["electron", "node-pty"] });

    const isolatedEnv = { PATH: process.env.PATH, HOME: directory, AGENC_HOME: join(directory, "home") };
    core = spawn(process.execPath, ["--import", join(source, "node_modules/tsx/dist/loader.mjs"), join(repo, "tests/fixtures/routines-core-daemon.mjs")], {
      cwd: join(directory, "workspace"), env: { ...isolatedEnv, AGENC_CORE_SOURCE: source, AGENC_ROUTINES_TEST_ROOT: directory,
        TSX_TSCONFIG_PATH: join(source, "runtime/tsconfig.json") }, stdio: ["pipe", "pipe", "pipe"],
    });
    core.stderr!.on("data", chunk => { coreStderr += String(chunk); });
    await new Promise<void>((accept, reject) => {
      let stdout = "";
      const timer = setTimeout(() => reject(new Error(`Core fixture startup timed out: ${coreStderr}`)), 25_000);
      core!.once("error", error => { clearTimeout(timer); reject(error); });
      core!.once("exit", code => { clearTimeout(timer); reject(new Error(`Core fixture exited ${code}: ${coreStderr}`)); });
      core!.stdout!.on("data", chunk => { stdout += String(chunk); if (stdout.includes("ROUTINES_FIXTURE_READY")) { clearTimeout(timer); accept(); } });
    });
    const output = await new Promise<string>((accept, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory,
        env: { ...isolatedEnv, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
          ELECTRON_RUN_AS_NODE: "", NODE_PATH: join(repo, "node_modules"), ROUTINE_TEST_ROOT: directory, ROUTINE_CAPTURES: captures },
        stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "", finished = false;
      const timer = setTimeout(() => child.kill("SIGKILL"), 55_000);
      child.stdout.on("data", chunk => {
        stdout += String(chunk);
        if (!finished && stdout.includes("ROUTINES_FIXTURE_FINISH")) { finished = true; core!.stdin!.write("finish\n"); }
      });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", code => { clearTimeout(timer); code === 0 ? accept(stdout) : reject(new Error(`Native routine fixture exited ${code}: ${stderr}\n${stdout}\nCore: ${coreStderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    expect(result.checks.length).toBeGreaterThanOrEqual(20);
    expect(result.tools).toHaveLength(9);
    expect(result.runs).toEqual(["cancelled", "completed"]);
    expect(result.ui).toEqual({ errors: [], prompts: 0, micStarts: 0 });
    const disk = JSON.parse(await readFile(join(directory, "home/routines/routines-v1.json"), "utf8"));
    expect(disk.entries).toEqual([]);
    if (captures) { await writeFile(join(captures, "results.json"), JSON.stringify(result, null, 2)); console.log(`Routine control screenshots: ${captures}`); }
  } finally {
    await stopFixture(core);
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}, 90_000);
