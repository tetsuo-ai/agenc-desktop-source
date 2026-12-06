import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { CODE_COLORS, INTERFACE_COLORS } from "../src/renderer/src/interfaceColors.js";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("applies complete palettes through Appearance in the real app, restores them, and follows the system theme", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-interface-colors-"));
  const captures = process.env.AGENC_COLOR_CAPTURES ?? "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';
      import{installDevMock}from'./src/renderer/src/devMock.ts';
      import{applyTheme,loadSettings}from'./src/renderer/src/settings.ts';
      const errors=[];addEventListener('error',event=>errors.push(String(event.error||event.message)));
      addEventListener('unhandledrejection',event=>errors.push(String(event.reason)));
      if(!localStorage.getItem('color-fixture')){
        localStorage.clear();localStorage.setItem('color-fixture','1');
        localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({
          'mock-session-1':{title:'Desktop architecture',pinned:true,provider:'anthropic',model:'claude-sonnet-5'}
        }));
        localStorage.setItem('agenc-desktop:last-cwd','/home/demo/projects/agenc-desktop');
      }
      localStorage.setItem('agenc-dev:mock-colors','1');
      installDevMock();window.agenc.platform='darwin';window.agenc.setZoomFactor=async()=>{};
      window.agenc.workspaceTrusted=async()=>true;
      applyTheme(loadSettings());document.documentElement.classList.add('platform-mac');
      createRoot(document.getElementById('root')).render(<App/>);
      const ctx=document.createElement('canvas').getContext('2d');
      const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];};
      const measure=selector=>{const node=document.querySelector(selector);if(!node)return null;
        const s=getComputedStyle(node);return{background:rgba(s.backgroundColor),color:rgba(s.color),text:node.textContent,blur:s.backdropFilter}};
      window.fixture={
        click:(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(n=>text===undefined||(n.querySelector(".select-option-label")??n).textContent.trim()===text);if(!node)throw Error('Missing '+selector+'/'+text);node.click()},
        snap:()=>({id:document.documentElement.dataset.interfaceColors,dark:document.documentElement.classList.contains('theme-dark'),
          glass:document.documentElement.classList.contains('theme-glass'),stored:loadSettings().interfaceColors,
          sidebar:measure('.sidebar'),panel:measure('.panel'),composer:measure('.composer-inner'),primary:measure('.side-primary-new-session'),secondary:measure('.side-primary-item:not(.side-primary-new-session)'),
          selectedSession:measure('.session-item.active'),pill:measure('.mep-pill'),menu:measure('.mep-menu'),selectorMenu:measure('.select-menu'),link:measure('.md a'),code:measure('.md code.inline'),block:measure('.md pre'),codeHeader:measure('.md .code-header'),
          syntax:Object.fromEntries(['comment','keyword','string','number','title','type','attr'].map(role=>[role,measure('.md pre .hljs-'+role+(role==='title'?':not(.class_)':''))])),
          codeLines:[...document.querySelectorAll('.md pre')].map(node=>node.textContent.trimEnd().split('\n').length),
          tileSidebar:measure('.interface-colors-option input:checked + .interface-colors-tile .interface-colors-preview-sidebar'),tileChat:measure('.interface-colors-option input:checked + .interface-colors-tile .interface-colors-preview-chat'),
          selected:document.querySelector('.interface-colors-option input:checked')?.value,
          optionCount:document.querySelectorAll('.interface-colors-option').length,
          overflow:document.documentElement.scrollWidth>innerWidth+1||!![...document.querySelectorAll('.settings-scroll')].find(n=>n.scrollWidth>n.clientWidth+1),errors}),
      };
    `, resolveDir: repo, loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><link rel="stylesheet" href="${pathToFileURL(join(repo, "src/renderer/styles.css")).href}"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>`);
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1180,height:1350,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^(https?|wss?|agenc-media):/.test(r.url)}));
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true),pause=()=>new Promise(r=>setTimeout(r,100));
        const wait=async selector=>{for(let i=0;i<60;i++){if(await js('return !!document.querySelector('+JSON.stringify(selector)+')'))return;await pause()}throw Error('Timed out waiting for '+selector)};
        const click=async(selector,text)=>{await js('window.fixture.click('+JSON.stringify(selector)+','+JSON.stringify(text)+')');await pause()};
        const capture=async name=>{if(process.env.CAPTURES)await fs.writeFile(path.join(process.env.CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG())};
        const settings=async()=>{await click('.profile-trigger');await click('.profile-menu-item','Settings');await click('.settings-nav button','Appearance');await wait('.interface-colors-picker')};
        const theme=async name=>{await click('[aria-label="App theme"]');await click('[role="option"]',name)};
        const snap=()=>js('return window.fixture.snap()');
        const load=async()=>{await win.loadFile(path.join(__dirname,'index.html'));await wait('.profile-trigger');await pause()};
        await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
        await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
        await load();const initial=await snap();
        await click('.session-item[data-session-id="mock-session-1"] .session-item-main');await wait('.session-meta');
        await settings();const results=[];
        for(const mode of ['Dark','Light']){
          await theme(mode);
          for(const glass of [false,true]){
            if((await snap()).glass!==glass)await click('[aria-label="Glass surfaces"]');
            for(const id of ['original','midnight','violet','moss','mocha']){
              await click('.interface-colors-option input[value="'+id+'"]');const appearance=await snap();
              await click('[aria-label="App theme"]');const selectorMenu=(await snap()).selectorMenu;await click('[aria-label="App theme"]');
              await click('.settings-nav button','Back to app');await wait('.composer-inner');await pause();await pause();const chat=await snap();
              let openMenu=null;
              if(!glass){await capture(id+'-'+mode.toLowerCase());if(mode==='Dark'){
                await click('.mep-pill');await wait('.mep-menu');openMenu=await snap();
                await click('.mep-pill');
              }}
              results.push({mode,glass,id,appearance,selectorMenu,chat,openMenu});await settings();
            }
          }
        }
        await click('.interface-colors-option input[value="violet"]');await load();const reloaded=await snap();await settings();
        win.setContentSize(700,900);await pause();await js('document.querySelector(".interface-colors-picker").scrollIntoView({block:"center"})');await pause();
        const narrow=await snap();
        await js('document.querySelector(".interface-colors-option input[value=violet]").focus()');
        win.webContents.sendInputEvent({type:'keyDown',keyCode:'Right'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Right'});await pause();const keyboard=await snap();
        await theme('System');
        const system=[];for(const value of ['dark','light']){
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value}]});await pause();
          await click('.settings-nav button','Back to app');system.push(await snap());await settings();
        }
        await click('.interface-colors-option input[value="original"]');const restored=await snap();
        // Flushed before the app quits: a pipe write is asynchronous on macOS, and the result is over 128 KiB.
        await new Promise(done=>process.stdout.write('RESULT:'+JSON.stringify({initial,results,reloaded,narrow,keyboard,system,restored})+'\n',done));
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{
        // Unload the emulated page while its window is alive. Let Electron
        // close the last window as part of a single app shutdown.
        if(win && !win.isDestroyed()){
          if(win.webContents.debugger.isAttached())win.webContents.debugger.detach();
          await win.loadURL('about:blank');
        }
        app.quit()}});
    `);
    const output = await new Promise<string>((done, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "", CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 55000);
      child.stdout.on("data", chunk => stdout += String(chunk)); child.stderr.on("data", chunk => stderr += String(chunk));
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timer); code === 0 && stdout.includes("RESULT:") ? done(stdout)
        : reject(Error(`Electron ended with ${code ?? signal}.\n${stderr}\n${stdout}`)); });
    });
    if (captures) console.log("Color screenshots: " + captures);
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    const rgb = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
    expect(result.initial).toMatchObject({ id: "original", dark: true, glass: false });
    expect(result.results).toHaveLength(20);
    for (const run of result.results) {
      const context = `${run.id}/${run.mode}/${run.glass}`;
      const colors = INTERFACE_COLORS.find(preset => preset.id === run.id)![run.mode === "Dark" ? "dark" : "light"];
      expect(run.appearance, context).toMatchObject({ id: run.id, selected: run.id, stored: run.id, optionCount: 5, overflow: false, errors: [] });
      expect(run.appearance.tileSidebar.background, context).toEqual([...rgb(colors.sidebar), 255]);
      expect(run.appearance.tileChat.background, context).toEqual([...rgb(colors.chat), 255]);
      expect(run.selectorMenu.background, context).toEqual([...rgb(colors.menu), 255]);
      expect(run.chat, context).toMatchObject({ id: run.id, glass: run.glass, dark: run.mode === "Dark", overflow: false, errors: [] });
      expect(run.chat.panel.background, context).toEqual([...rgb(colors.chat), 255]);
      expect(run.chat.codeLines, context).toEqual([1, 16, 16]);
      expect(run.chat.composer.background, context).toEqual([...rgb(colors.sidebar), 255]);
      if (!run.glass) expect(run.chat.sidebar.background, context).toEqual([...rgb(colors.sidebar), 255]);
      else if (run.id !== "original") {
        run.chat.sidebar.background.slice(0, 3).forEach((channel: number, index: number) => expect(Math.abs(channel - rgb(colors.sidebar)[index]!), context).toBeLessThanOrEqual(1));
        expect(run.chat.sidebar.background[3], context).toBe(240);
        expect(run.chat.sidebar.blur, context).not.toBe("none");
      }
      if (run.id !== "original" || run.mode === "Dark") expect(run.chat.primary.color, context).toEqual([...rgb(colors.text), 255]);
      expect(run.chat.secondary.color, context).toEqual([...rgb(colors.muted), 255]);
      if (run.id !== "original") {
        const code = CODE_COLORS[run.id as keyof typeof CODE_COLORS][run.mode === "Dark" ? "dark" : "light"];
        expect(run.chat.link.color, context).toEqual([...rgb(colors.link), 255]);
        expect(run.chat.code.color, context).toEqual([...rgb(colors.code), 255]);
        expect(run.chat.block.background, context).toEqual([...rgb(code.bg), 255]);
        expect(run.chat.block.color, context).toEqual([...rgb(code.fg), 255]);
        expect(run.chat.codeHeader.background, context).toEqual([...rgb(code.headerBg), 255]);
        for (const role of ["comment", "keyword", "string", "number", "title", "type", "attr"] as const) {
          if (run.chat.syntax[role]) expect(run.chat.syntax[role].color, `${context}/${role}`).toEqual([...rgb(code[role]), 255]);
        }
        expect(run.chat.selectedSession.background, context).toEqual([...rgb(colors.raised), 255]);
      }
      else {
        expect(run.chat.link.color, context).toEqual([...rgb(colors.link), 255]);
        expect(run.chat.code.color, context).toEqual([...rgb(colors.code), 255]);
        expect(run.chat.block.background, context).toEqual([0, 0, 0, 255]);
        expect(run.chat.block.color, context).toEqual([230, 232, 240, 255]);
        expect(run.chat.codeHeader.background, context).toEqual(run.mode === "Dark" ? [20, 20, 22, 255] : [0, 0, 0, 255]);
        const originalSyntax = { comment: "#737b8c", keyword: "#c4b5fd", string: "#86efac", number: "#fcd34d", title: "#93c5fd", type: "#5eead4", attr: "#fbbf24" };
        for (const role of Object.keys(originalSyntax) as (keyof typeof originalSyntax)[]) {
          if (run.chat.syntax[role]) expect(run.chat.syntax[role].color, `${context}/${role}`).toEqual([...rgb(originalSyntax[role]), 255]);
        }
      }
      if (run.openMenu) expect(run.openMenu.menu.background, context).toEqual([...rgb(colors.menu), 255]);
    }
    expect(result.reloaded).toMatchObject({ id: "violet", stored: "violet", dark: false, glass: true, errors: [] });
    expect(result.narrow).toMatchObject({ selected: "violet", optionCount: 5, overflow: false });
    expect(result.keyboard).toMatchObject({ selected: "moss", id: "moss", stored: "moss" });
    for (const [index, mode] of (["dark", "light"] as const).entries()) {
      expect(result.system[index]).toMatchObject({ id: "moss", dark: mode === "dark", errors: [] });
      expect(result.system[index].panel.background).toEqual([...rgb(INTERFACE_COLORS.find(preset => preset.id === "moss")![mode].chat), 255]);
    }
    expect(result.restored).toMatchObject({ id: "original", selected: "original" });
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60000);
