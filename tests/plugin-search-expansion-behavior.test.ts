import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

/**
 * Wall-clock budget for the Electron child that measures the manager matrix.
 * Generous on purpose: the work is fixed, the runner speed is not.
 */
const SEARCH_EXPANSION_TIMEOUT_MS = 120_000;

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("expands manager search smoothly leftward without losing queries or crowding tabs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-search-expansion-"));
  const captures = process.env.AGENC_SEARCH_EXPANSION_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-search-expansion-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {PluginsPane} from './src/renderer/src/components/plugins/PluginsPane.tsx';
      import './src/renderer/src/components/plugins/plugin-polish.css';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      const plugin={id:'fixture',name:'Research toolkit',description:'Read-only research tools.',source:'Fixture',scope:'public',category:'Featured',icon:'agenc',installed:true,enabled:true};
      const snapshot={plugins:Array.from({length:12},(_,i)=>({...plugin,id:'plugin-'+i})),
        skills:Array.from({length:120},(_,i)=>({id:'skill-'+i,name:'Research skill '+i,description:'Read-only evidence checks.',source:'Personal',scope:'personal',installed:true,enabled:true})),
        apps:[{id:'fixture-app',name:'Fixture app',description:'Local fixture.',plugin:'fixture',icon:'agenc',enabled:true}],
        mcps:[{name:'fixture-mcp',description:'Fixture server.',transport:'stdio',target:'node',args:[],env:[],envPassthrough:[],enabled:true,editable:true}],
        marketplaces:[{name:'fixture-marketplace',source:'Fixture',pluginCount:12}]};
      const mutations=[],deny=async()=>{mutations.push('unexpected mutation');throw Error('Fixture mutations are not allowed')};
      const actions={refresh:async()=>snapshot,install:deny,uninstall:deny,update:deny,setEnabled:deny,addMarketplace:deny,removeMarketplace:deny,
        upgradeMarketplace:deny,setMcpEnabled:deny,saveMcp:deny,removeMcp:deny,authenticateMcp:deny};
      let revision=0;
      const render=(view='skills',width=1120)=>flushSync(()=>root.render(<div id="fixture-shell" style={{width:width+'px',maxWidth:'100%',margin:'0 auto'}}>
        <PluginsPane key={++revision} initialSnapshot={snapshot} initialManagerTab={view==='browse'?null:view} actions={actions}/></div>));
      const rect=node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
      const shape=node=>{const r=rect(node),s=getComputedStyle(node);return{left:r.left,right:r.right,width:r.width,
        border:[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth],radius:s.borderRadius,
        padding:[s.paddingTop,s.paddingRight,s.paddingBottom,s.paddingLeft],marginTop:s.marginTop}};
      const snap=()=>{
        const search=document.querySelector('.plugin-search'),input=search.querySelector('input'),clear=search.querySelector('button'),s=getComputedStyle(search);
        const header=document.querySelector('.plugin-manager-header'),tabs=document.querySelector('.plugin-manager-tabs');
        return{search:rect(search),value:input.value,focused:document.activeElement===input?'input':document.activeElement===clear?'clear':'outside',
          focusWithin:search.matches(':focus-within'),transition:s.transitionProperty,duration:s.transitionDuration,
          animations:search.getAnimations().filter(a=>a.playState==='running'||a.pending).length,
          header:header?{...rect(header),container:getComputedStyle(header).containerName}:null,
          layout:header?{pane:shape(document.querySelector('.plugins-pane-manager')),header:shape(header),body:shape(document.querySelector('.plugin-manager-body')),
            search:{...shape(search),height:rect(search).height},tabs:shape(tabs),
            tabStyles:[...tabs.querySelectorAll('button')].map(node=>{const style=getComputedStyle(node);return{fontSize:style.fontSize,fontFamily:style.fontFamily,padding:style.padding}})}:null,
          activeTab:tabs?.querySelector('[aria-selected="true"]')?.id,
          tabs:tabs?{...rect(tabs),scrollWidth:tabs.scrollWidth,clientWidth:tabs.clientWidth,
            buttons:[...tabs.querySelectorAll('button')].map(node=>({...rect(node),text:node.textContent.trim()}))}:null,
          overflow:document.documentElement.scrollWidth>innerWidth+1,mutations:[...mutations]};
      };
      const frames=async selector=>{
        document.querySelector(selector).focus();const samples=[snap()],start=performance.now();
        do{await new Promise(resolve=>requestAnimationFrame(resolve));samples.push(snap());}while(performance.now()-start<330);
        return samples;
      };
      window.fixture={render,snap,frames};render();
    `, resolveDir: repo, loader: "jsx", sourcefile: "plugin-search-expansion.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{margin:0;width:100%;min-height:100%}#root{padding:18px;box-sizing:border-box}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.SEARCH_EXPANSION_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:1440,height:850,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/.test(request.url);if(remote)network.push(request.url);cb({cancel:remote})});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true),wait=()=>new Promise(resolve=>setTimeout(resolve,75));
        const key=async keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await wait()};
        const media=reduce=>win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduce?'reduce':'no-preference'}]});
        const reset=async(theme,width=1440,view='skills',container=1120)=>{
          win.setContentSize(width,850);
          // A compositor stall must not also prevent the resize guard from timing out.
          const deadline=Date.now()+1500;
          while(!(await js('return innerWidth==='+width))){if(Date.now()>deadline)throw Error('Viewport resize did not settle');await wait();}
          await js('document.documentElement.className='+JSON.stringify(theme)+';window.fixture.render('+JSON.stringify(view)+','+container+');');await wait();
        };
        const clickTab=async tab=>{
          const point=await js('const node=document.getElementById('+JSON.stringify('plugin-manager-tab-')+'+'+JSON.stringify(tab)+');node.scrollIntoView({block:"nearest",inline:"nearest"});const r=node.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};');
          win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait();
        };
        const capture=async(name,selector='.plugin-manager-header')=>{if(!process.env.SEARCH_EXPANSION_CAPTURES)return;
          const area=await js('const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return{x:Math.floor(r.x)-5,y:Math.floor(r.y)-5,width:Math.ceil(r.width)+10,height:Math.ceil(r.height)+10};');
          await fs.writeFile(path.join(process.env.SEARCH_EXPANSION_CAPTURES,name+'.png'),(await win.webContents.capturePage(area)).toPNG());
        };
        try{
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await media(false);
          await win.loadFile(process.env.SEARCH_EXPANSION_HTML);await js('await document.fonts.ready;');
          const motion=[],unchanged=[],reduced=[],tabLayouts=[];
          for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            await media(false);
            for(const view of ['skills','mcps']){
            await reset(theme,1440,view);const resting=await js('return window.fixture.snap();');
            await capture((theme||'light').replaceAll(' ','-')+'-'+view+'-resting');
            const grow=await js('return await window.fixture.frames(".plugin-search input");');
            await win.webContents.insertText('research');await wait();await key('Tab');const clear=await js('return window.fixture.snap();');
            await capture((theme||'light').replaceAll(' ','-')+'-'+view+'-expanded');
            const shrink=await js('return await window.fixture.frames(".plugin-manager-back");');
            motion.push({theme,view,resting,grow,clear,shrink});
            }
            for(const [name,width,view,container]of[
              ['limited-container',1440,'skills',819],['narrow-boundary',1220,'skills',1120],['narrow',900,'skills',1120],
              ['browse',1440,'browse',1120]]){
              await reset(theme,width,view,container);const before=await js('return window.fixture.snap();');
              const focused=await js('const states=await window.fixture.frames(".plugin-search input");return states.at(-1);');
              unchanged.push({theme,name,width,before,focused});
            }
            await media(true);await reset(theme);const before=await js('return window.fixture.snap();');
            const states=await js('return await window.fixture.frames(".plugin-search input");');
            const closed=await js('document.querySelector(".plugin-manager-back").focus();return window.fixture.snap();');
            reduced.push({theme,before,states,closed});
            // Keep unrelated panel entry animation out of width comparisons.
            for(const width of [1440,900,360]){
              await reset(theme,width);
              const tabs=[];
              for(const tab of ['plugins','apps','mcps','skills','marketplace']){
                await clickTab(tab);tabs.push({tab,state:await js('return window.fixture.snap();')});
                if(tab==='mcps'&&(theme===''||theme==='theme-dark'))await capture((theme||'light')+'-mcps-layout-'+width,'.plugins-pane-manager');
              }
              tabLayouts.push({theme,width,tabs});
            }
          }
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify({motion,unchanged,reduced,tabLayouts,network,errors}),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: {
        PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        SEARCH_EXPANSION_PROFILE: join(directory, "profile"), SEARCH_EXPANSION_HTML: join(directory, "index.html"), SEARCH_EXPANSION_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      // This child drives the whole manager matrix in one Electron run: four
      // themes of motion sampling, then four themes x three widths x five tabs
      // of layout, plus screenshot captures. On a loaded shared macOS runner
      // that does not fit in 35s -- it was killed mid-run in CI while working,
      // with only benign XPC noise on stderr. Budget for the slow runner, and
      // report how far the child got so a real hang is distinguishable from a
      // slow one.
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        const progress = stdout.includes("RESULT:") ? "child had produced its RESULT" : `child produced ${stdout.length} byte(s) of stdout`;
        reject(Error(`Search expansion timed out after ${SEARCH_EXPANSION_TIMEOUT_MS}ms (${progress}): ` + stderr));
      }, SEARCH_EXPANSION_TIMEOUT_MS);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(`Search expansion exited ${code}: ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    if (captures) console.log("Search expansion captures: " + captures);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.motion).toHaveLength(8);
    expect(result.unchanged).toHaveLength(16);
    expect(result.reduced).toHaveLength(4);
    expect(result.tabLayouts).toHaveLength(12);
    for (const { theme: appearance, view, resting, grow, clear, shrink } of result.motion) {
      const theme = `${appearance} ${view}`;
      expect(resting.search.width, theme).toBe(190);
      expect(resting.header.container, theme).toBe("plugin-manager-header");
      expect(resting.transition, theme).toContain("width");
      expect(resting.duration.split(",")[0].trim(), theme).toBe("0.24s");
      expect(grow.at(-1).search.width, theme).toBe(280);
      expect(grow.some((state: { search: { width: number } }) => state.search.width > 190.5 && state.search.width < 279.5), theme).toBe(true);
      expect(shrink.some((state: { search: { width: number } }) => state.search.width > 190.5 && state.search.width < 279.5), theme).toBe(true);
      expect(clear, theme).toMatchObject({ value: "research", focused: "clear", focusWithin: true, search: { width: 280 } });
      expect(shrink.at(-1), theme).toMatchObject({ value: "research", focused: "outside", focusWithin: false, search: { width: 190 } });
      for (const state of [resting, ...grow, clear, ...shrink]) {
        expect(state.search.right, theme).toBeCloseTo(resting.search.right, 2);
        expect(state.search.height, theme).toBe(resting.search.height);
        expect(state.tabs.buttons, theme).toHaveLength(5);
        expect(state.tabs.buttons.at(-1).text, theme).toContain("Marketplace");
        expect(state.tabs.scrollWidth, theme).toBeLessThanOrEqual(state.tabs.clientWidth + 1);
        expect(state.tabs.buttons.at(-1).right, theme).toBeLessThanOrEqual(state.search.left);
        expect(state.overflow, theme).toBe(false);
        expect(state.mutations, theme).toEqual([]);
      }
    }
    for (const { theme, name, before, focused } of result.unchanged) {
      const context = `${theme} ${name}`;
      expect(focused.search.width, context).toBe(before.search.width);
      expect(focused.search.right, context).toBe(before.search.right);
      expect(focused.focusWithin, context).toBe(true);
      expect(focused.overflow, context).toBe(false);
      expect(focused.mutations, context).toEqual([]);
      if (name === "limited-container") {
        expect(before.header.width, context).toBe(819);
        expect(before.search.width, context).toBe(190);
      }
      if (name.startsWith("narrow")) expect(before.search.width, context).toBe(before.header.width);
    }
    for (const { theme, before, states, closed } of result.reduced) {
      expect(before.search.width, theme).toBe(190);
      expect(states.every((state: { search: { width: number }; animations: number }) => state.search.width === 280 && state.animations === 0), theme).toBe(true);
      expect(closed.search.width, theme).toBe(190);
      expect(closed.animations, theme).toBe(0);
    }
    for (const { theme, width, tabs } of result.tabLayouts) {
      expect(tabs.map((entry: { tab: string }) => entry.tab)).toEqual(["plugins", "apps", "mcps", "skills", "marketplace"]);
      const reference = tabs.find((entry: { tab: string }) => entry.tab === "skills").state;
      for (const { tab, state } of tabs) {
        const context = `${theme} ${width}px ${tab}`;
        expect(state.activeTab, context).toBe(`plugin-manager-tab-${tab}`);
        expect(state.layout, context).toEqual(reference.layout);
        expect(state.search.width, context).toBe(width === 1440 ? 190 : state.header.width);
        expect(state.layout.search, context).toMatchObject({ height: 34, radius: "6px", border: ["0px", "0px", "0px", "0px"] });
        expect(state.layout.body.marginTop, context).toBe("18px");
        if (width === 1440) {
          expect(state.layout.pane.width, context).toBe(1120);
          expect(state.layout.body.width, context).toBe(960);
        }
        expect(state.overflow, context).toBe(false);
        expect(state.mutations, context).toEqual([]);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, SEARCH_EXPANSION_TIMEOUT_MS + 30_000);
