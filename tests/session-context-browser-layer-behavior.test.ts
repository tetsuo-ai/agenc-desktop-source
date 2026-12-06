import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

/** Real native BrowserPane + WebContentsViews and renderer panel. Only IPC is narrowed. */
it("keeps floating Session context above native browser tabs without destroying their state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-context-browser-layer-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  const preloadPath = join(directory, "preload.cjs");
  const browserPath = join(directory, "browser.cjs");
  try {
    await build({ entryPoints: [join(repoRoot, "src/main/browserPane.ts")], bundle: true,
      platform: "node", format: "cjs", external: ["electron"], outfile: browserPath, logLevel: "silent" });
    await build({ stdin: {
      contents: String.raw`
        import React,{StrictMode,useState} from 'react';
        import {createRoot} from 'react-dom/client';
        import {TokenCorePanel} from './src/renderer/src/components/SessionContextPanel.tsx';
        import {useBrowserSuspension} from './src/renderer/src/useBrowserSuspension.ts';
        const usage={inputTokens:1200,outputTokens:80,totalTokens:1280,costUsd:0,costKnown:false,
          contextProvider:'meta',contextModel:'muse-spark-1.3',contextBreakdown:{provider:'meta',model:'muse-spark-1.3',
            estimated:true,windowTokens:65536,messageTokens:1200,systemPromptTokens:0,systemToolTokens:1000,
            systemToolCount:12,mcpToolTokens:0,mcpToolCount:0,deferredToolTokens:0,deferredToolCount:0,memoryFileTokens:0,memoryFileCount:0}};
        window.agenc={browserSuspend:window.nativeBridge.browserSuspend,usage:async()=>usage};
        function Harness(){
          const [open,setOpen]=useState(false),[pinned,setPinned]=useState(false),[other,setOther]=useState(false);
          useBrowserSuspension(other);
          window.setOtherCover=setOther;
          window.handoffToOther=()=>{setOther(true);setOpen(false)};
          window.reopen=()=>{setPinned(false);setOpen(true)};
          return React.createElement('main',{className:'harness'},
            React.createElement('h1',null,'Research session'),
            React.createElement('p',null,'The browser page is a native WebContentsView on the right.'),
            React.createElement('button',{id:'open-context',className:'btn-secondary',onClick:()=>{setPinned(false);setOpen(true)}},'Session context'),
            React.createElement('div',{className:pinned?'session-context-dock':''},open?React.createElement(TokenCorePanel,{
              sessionId:'local-browser-layer-test',connectionGeneration:0,provider:'meta',model:'muse-spark-1.3',
              modelLabel:'Spark 1.3',providerLabel:'Meta',reportedContextTokens:1280,lastUsage:usage,lastTurnModels:['Meta / Spark 1.3'],
              spend:{...usage,turns:1,turnsKnown:true,totalsKnown:true,modelUsage:[],unattributedTokens:1280},
              running:false,liveOutputTokens:0,pinned,onTogglePinned:()=>setPinned(value=>!value),
              onOpenActivity:()=>{},onClose:()=>setOpen(false),onUsageSnapshot:()=>{},
            }):null));
        }
        createRoot(document.getElementById('root')).render(React.createElement(StrictMode,null,React.createElement(Harness)));
        window.qaPoint=selector=>{const node=document.querySelector(selector);if(!node)throw new Error('Missing '+selector);const rect=node.getBoundingClientRect();return{x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)}};
        window.qaModal=()=>{const panel=document.querySelector('.tcore'),done=panel?.querySelector('.tcore-foot .btn-primary');
          const box=node=>{if(!node)return null;const r=node.getBoundingClientRect();return{x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height}};
          return{open:!!panel,modal:panel?.getAttribute('aria-modal'),docked:!!document.querySelector('.tcore-dock'),panel:box(panel),done:box(done),
            doneText:done?.textContent,focused:panel?.contains(document.activeElement),viewport:{width:innerWidth,height:innerHeight},
            rightSideHit:panel?panel.contains(document.elementFromPoint(panel.getBoundingClientRect().right-12,panel.getBoundingClientRect().top+100)):false}};
      `, resolveDir: repoRoot, sourcefile: "context-browser-layer-harness.jsx", loader: "jsx",
    }, bundle: true, platform: "browser", format: "iife", outfile: rendererPath, logLevel: "silent" });
    await writeFile(preloadPath, `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('nativeBridge',{browserSuspend:value=>ipcRenderer.invoke('test:browserSuspend',value)});`);
    await writeFile(htmlPath, `<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}"><style>.harness{height:100vh;padding:60px 32px;background:#141416;color:#ededf0}.harness h1{font-size:18px}.session-context-dock{position:absolute;left:24px;top:140px;width:540px;height:650px}</style></head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const {app,BrowserWindow,ipcMain,session}=require('electron');
      app.setPath('userData',process.env.CONTEXT_BROWSER_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      const {BrowserPane}=require(process.env.CONTEXT_BROWSER_MODULE);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:1160,height:900,show:false,webPreferences:{preload:process.env.CONTEXT_BROWSER_PRELOAD,backgroundThrottling:false,contextIsolation:true,sandbox:true}});
        const pane=new BrowserPane();pane.attach(win,()=>{});pane.setPersistSession(false);
        const suspends=[];ipcMain.handle('test:browserSuspend',(_event,value)=>{suspends.push(value);pane.setSuspended(value)});
        // Pages come from this loopback server: user tabs do not load data: addresses.
        const pageHtml=title=>'<!doctype html><title>'+title+'</title><style>body{margin:0;min-height:100vh;background:#cc3344;color:white;font:24px system-ui;padding:24px;box-sizing:border-box}</style><h1>'+title+'</h1><input id="keep" value="page state"><p>Native browser content</p>';
        const server=require('node:http').createServer((request,response)=>{response.writeHead(200,{'content-type':'text/html; charset=utf-8'});response.end(pageHtml(decodeURIComponent(request.url.slice(1))))});
        await new Promise(listening=>server.listen(0,'127.0.0.1',listening));
        const local='http://127.0.0.1:'+server.address().port+'/';
        const network=[];const guard=s=>s.webRequest.onBeforeRequest((details,callback)=>{const external=/^https?:/.test(details.url)&&!details.url.startsWith(local);if(external)network.push(details.url);callback({cancel:external})});
        guard(win.webContents.session);
        const bounds={x:620,y:80,width:520,height:760};
        const page=title=>local+encodeURIComponent(title);
        const js=code=>win.webContents.executeJavaScript('(()=>{'+code+'})()',true);
        const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const views=()=>win.contentView.children.filter(view=>view.webContents&&view.webContents!==win.webContents);
        const native=()=>({state:pane.state,views:views().map(view=>({id:view.webContents.id,bounds:view.getBounds(),destroyed:view.webContents.isDestroyed()}))});
        const covered=()=>views().every(view=>view.getBounds().width===0&&view.getBounds().height===0);
        const wait=async predicate=>{const end=Date.now()+8000;while(!(await predicate())){if(Date.now()>end)throw new Error('Timed out waiting for browser/panel state');await pause(20)}};
        const click=async selector=>{const point=await js('return window.qaPoint('+JSON.stringify(selector)+')');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await pause(300)};
        const key=async keyCode=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await pause(300)};
        const capture=async name=>{if(!process.env.CONTEXT_BROWSER_CAPTURES)return;const image=await win.webContents.capturePage();if(image.isEmpty())throw new Error('Empty context capture');await require('node:fs/promises').writeFile(require('node:path').join(process.env.CONTEXT_BROWSER_CAPTURES,name+'.png'),image.toPNG())};
        try{
          await win.loadFile(process.env.CONTEXT_BROWSER_HTML);
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await wait(()=>js('return !!document.getElementById("open-context")'));await pause(100);
          pane.setBounds(bounds);pane.setVisible(true);await pause(80);await pane.navigate(page('Retained page'));
          // The pane sets its own listener on its partition once, with its first tab; this one follows it.
          guard(session.fromPartition('agenc-agent-browser-temp'));
          const firstView=views()[0],firstTab=pane.state.activeTabId;
          await firstView.webContents.executeJavaScript('window.retainedCounter=7;document.getElementById("keep").value="unsaved text"');
          const initial=native();await capture('browser-before-context');
          await click('#open-context');await wait(covered);
          await wait(()=>js('return window.qaModal().focused'));
          const floating={native:native(),ui:await js('return window.qaModal()')};await capture('context-over-native-browser');
          await click('.tcore-foot .btn-primary');await wait(()=>!covered());
          const closed={native:native(),ui:await js('return window.qaModal()'),retained:await firstView.webContents.executeJavaScript('({counter:window.retainedCounter,input:document.getElementById("keep").value})')};
          await click('#open-context');await wait(covered);await key('Escape');await wait(()=>!covered());
          const escaped={native:native(),ui:await js('return window.qaModal()')};
          await click('#open-context');await wait(covered);
          await click('.tcore-pin');await wait(()=>!covered());const pinned={native:native(),ui:await js('return window.qaModal()')};
          await click('.tcore-pin');await wait(covered);const unpinned={native:native(),ui:await js('return window.qaModal()')};
          const beforeHandoff=suspends.length;await js('window.handoffToOther()');await pause(120);
          const handedOff={native:native(),ui:await js('return window.qaModal()'),transitions:suspends.slice(beforeHandoff)};
          await js('window.reopen()');await pause(120);await click('.tcore-foot .btn-primary');
          const otherRemains={native:native(),ui:await js('return window.qaModal()')};
          await js('window.setOtherCover(false)');await wait(()=>!covered());const released=native();
          await click('#open-context');await wait(covered);
          const newTab=pane.newTab();await pause(80);pane.setVisible(false);await pane.navigate(page('Agent-created page'),true);
          pane.setBounds(bounds);const agentCovered=native();await capture('context-during-agent-navigation');
          pane.selectTab(firstTab);const firstStillCovered=native();
          await key('Escape');await wait(()=>!covered());
          const restored={native:native(),retained:await firstView.webContents.executeJavaScript('({counter:window.retainedCounter,input:document.getElementById("keep").value})')};
          process.stdout.write('RESULT:'+JSON.stringify({bounds,firstTab,newTab,initial,floating,closed,escaped,pinned,unpinned,handedOff,otherRemains,released,agentCovered,firstStillCovered,restored,suspends,network}));
          pane.destroy();server.close();app.quit();
        }catch(error){pane.destroy();server.close();process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electronPath, [mainPath], { cwd: repoRoot, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", CONTEXT_BROWSER_PROFILE: join(directory, "profile"),
        CONTEXT_BROWSER_PRELOAD: preloadPath, CONTEXT_BROWSER_HTML: htmlPath, CONTEXT_BROWSER_MODULE: browserPath,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Context browser harness timed out\n${stderr}`)); }, 35_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`Context browser harness exited ${code}\n${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    if (marker < 0) throw new Error(`No context browser result\n${output}`);
    const result = JSON.parse(output.slice(marker + 7));
    const hidden = (native: { views: { bounds: object; destroyed: boolean }[] }) => {
      expect(native.views.length).toBeGreaterThan(0);
      for (const view of native.views) expect(view).toMatchObject({ bounds: { x: 0, y: 0, width: 0, height: 0 }, destroyed: false });
    };
    const sameFirstVisible = (native: { views: { id: number; bounds: object }[] }) => {
      expect(native.views[0]).toMatchObject({ id: result.initial.views[0].id, bounds: result.bounds });
    };
    expect(result.initial.state.visible).toBe(true);
    expect(result.initial.views).toHaveLength(1);
    expect(result.initial.views[0].bounds).toEqual(result.bounds);
    for (const state of [result.floating, result.unpinned, result.handedOff, result.otherRemains]) hidden(state.native);
    expect(result.floating.ui).toMatchObject({ open: true, modal: "true", doneText: "Done", focused: true, rightSideHit: true });
    expect(result.floating.ui.panel.right).toBeGreaterThan(result.bounds.x);
    expect(result.floating.ui.done.right).toBeLessThan(result.floating.ui.viewport.width);
    expect(result.floating.ui.done.bottom).toBeLessThan(result.floating.ui.viewport.height);
    expect(result.floating.native.state.tabs).toEqual(result.initial.state.tabs);
    expect(result.floating.native.state.visible).toBe(true);
    for (const state of [result.closed, result.escaped, result.pinned]) sameFirstVisible(state.native);
    expect(result.closed.ui.open).toBe(false);
    expect(result.escaped.ui.open).toBe(false);
    expect(result.closed.retained).toEqual({ counter: 7, input: "unsaved text" });
    expect(result.pinned.ui).toMatchObject({ open: true, docked: true, modal: null });
    expect(result.unpinned.ui).toMatchObject({ open: true, docked: false, modal: "true" });
    expect(result.handedOff.transitions).not.toContain(false);
    expect(result.handedOff.ui.open).toBe(false);
    expect(result.otherRemains.ui.open).toBe(false);
    sameFirstVisible(result.released);
    hidden(result.agentCovered); hidden(result.firstStillCovered);
    expect(result.agentCovered.state).toMatchObject({ visible: true, activeTabId: result.newTab, title: "Agent-created page" });
    expect(result.agentCovered.views).toHaveLength(2);
    sameFirstVisible(result.restored.native);
    expect(result.restored.native.views[1].bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(result.restored.retained).toEqual({ counter: 7, input: "unsaved text" });
    expect(result.network).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 40_000);
