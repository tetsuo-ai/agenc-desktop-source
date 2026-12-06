import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("opens usable plugin management and dismisses row menus without losing clicks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-plugin-menus-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {PluginsPane} from './src/renderer/src/components/plugins/PluginsPane.tsx';
      import './src/renderer/src/components/plugins/plugin-polish.css';import './src/renderer/styles.css';
      const alpha={id:'fixture-alpha',name:'Fixture alpha',description:'Local fixture only.',source:'Fixture',scope:'public',category:'Featured',icon:'agenc',installed:true,enabled:true};
      const beta={...alpha,id:'fixture-beta',name:'Fixture beta'};
      const skill={id:'fixture-skill',pluginId:alpha.id,name:'Fixture skill',description:'Read-only fixture skill.',source:'Personal',scope:'personal',path:'/fixture/skills/fixture/SKILL.md',installed:true,enabled:true};
      const snapshot={plugins:[alpha,beta],skills:[skill],mcps:[],apps:[],marketplaces:[]};
      const calls={outside:0,try:0,updates:[],enabled:[],uninstalls:[],installs:[],skillOpen:[],skillBackground:0};
      const noop=async()=>{};
      const actions={refresh:async()=>snapshot,install:async id=>calls.installs.push(id),uninstall:async id=>calls.uninstalls.push(id),
        update:async id=>calls.updates.push(id),setEnabled:async(id,enabled)=>{calls.enabled.push({id,enabled});alpha.enabled=enabled},
        addMarketplace:noop,removeMarketplace:noop,upgradeMarketplace:noop,setMcpEnabled:noop,saveMcp:noop,removeMcp:noop,authenticateMcp:noop};
      window.agenc={openExternal:noop,skillMarkdown:async()=> '# Fixture skill\n\nRead local fixture evidence.',skillOpen:async path=>calls.skillOpen.push(path)};
      window.addEventListener('agenc:try-plugin',()=>calls.try++);
      const root=createRoot(document.getElementById('root'));let revision=0;
      window.fixture={
        render:manager=>flushSync(()=>root.render(<><button id="fixture-outside" onClick={()=>calls.outside++}>Outside action</button>
          <div className="plugin-workspace-panel"><div className="plugin-workspace-scroll"><PluginsPane key={++revision}
            initialSnapshot={snapshot} initialManagerTab={manager?'plugins':null} actions={actions}/></div></div></>)),
        point:(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(node=>text===undefined||node.textContent.trim()===text);
          if(!node)throw Error('Missing '+selector+' '+text);node.scrollIntoView({block:'nearest'});const r=node.getBoundingClientRect();
          const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2),hit=document.elementFromPoint(x,y);
          if(!node.contains(hit))throw Error('Pointer target obscured: '+selector+' '+text+' by '+hit?.outerHTML.slice(0,160));return{x,y}},
        snap:()=>({menus:document.querySelectorAll('.plugin-row-menu').length,
          expanded:[...document.querySelectorAll('.plugin-row-menu-wrap>button[aria-expanded="true"]')].map(node=>node.getAttribute('aria-label')),
          active:document.activeElement?.getAttribute('aria-label')??document.activeElement?.textContent.trim(),
          managed:document.querySelector('#plugin-manager-tab-plugins')?.getAttribute('aria-selected')==='true',
          detail:!!document.querySelector('.plugin-detail'),query:document.querySelector('.plugin-search input')?.value,
          rows:[...document.querySelectorAll('#plugin-manager-panel-plugins .plugin-row-name')].map(node=>node.textContent),
          toggle:!!document.querySelector('button[aria-label="Disable Fixture alpha"]'),skillDialog:!!document.querySelector('.plugin-skill-dialog'),
          skillFocused:!!document.querySelector('.plugin-skill-dialog')?.contains(document.activeElement),
          calls:JSON.parse(JSON.stringify(calls))}),
        interceptSkillBackground:()=>{const node=document.querySelector('.plugin-skill-dialog-description');
          for(const type of ['pointerdown','mousedown','click'])node.addEventListener(type,event=>{event.stopPropagation();if(type==='click')calls.skillBackground++});},
      };window.fixture.render(false);
    `, resolveDir: repo, sourcefile: "plugin-menu-fixture.jsx", loader: "jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{margin:0;min-height:100%}#root{padding:18px;box-sizing:border-box}#fixture-outside{height:32px;margin-bottom:16px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron');app.setPath('userData',process.env.PLUGIN_MENU_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:800,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=async source=>{const result=await win.webContents.executeJavaScript('(()=>{try{'+source+'}catch(error){return{fixtureError:String(error.stack||error)}}})()',true);
          if(result?.fixtureError)throw Error(source.slice(0,160)+': '+result.fixtureError);return result},wait=()=>new Promise(resolve=>setTimeout(resolve,110));
        const point=(selector,text)=>js('return window.fixture.point('+JSON.stringify(selector)+','+JSON.stringify(text)+')');
        const press=async(p,type)=>{win.webContents.sendInputEvent({type,button:'left',clickCount:1,...p});await wait()};
        const click=async(selector,text)=>{const p=await point(selector,text);win.webContents.sendInputEvent({type:'mouseMove',...p});await press(p,'mouseDown');
          const hit=await js('const node=document.elementFromPoint('+p.x+','+p.y+');return {text:node?.textContent,tag:node?.tagName,role:node?.getAttribute("role"),menu:!!node?.closest(".plugin-row-menu")}');
          await press(p,'mouseUp');return hit};
        const key=async keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await wait()};
        const snap=()=>js('return window.fixture.snap()');const trigger='button[aria-label="More actions for Fixture alpha"]';
        try{
          await win.loadFile(process.env.PLUGIN_MENU_HTML);win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await wait();
          await click(trigger);const manageOpen=await snap();const manageHit=await click('.plugin-row-menu>button','Manage');const managed=await snap();
          if(managed.toggle)await click('button[aria-label="Disable Fixture alpha"]');const configured=await snap();
          const scenarios=[];
          for(const manager of[false,true]){
            await js('window.fixture.render('+manager+')');await wait();
            await click(trigger);const opened=await snap();await click('#fixture-outside');const outside=await snap();
            await js('window.fixture.render('+manager+')');await wait();await click(trigger);
            const background=await point(manager?'.plugin-manager-tabs':'.plugin-catalog-section>h2');
            // A real background pointerdown must dismiss without needing a click.
            if(manager){background.x=2;background.y=760;}
            await press(background,'mouseDown');const backgroundDown=await snap();await press(background,'mouseUp');
            await js('window.fixture.render('+manager+')');await wait();await click(trigger);await key('Tab');await key('Escape');const escaped=await snap();
            await js('window.fixture.render('+manager+')');await wait();await click(trigger);await click(trigger);const toggled=await snap();
            await click('button[aria-label="More actions for Fixture beta"]');await click(trigger);const switched=await snap();
            await js('window.fixture.render('+manager+')');await wait();await click(trigger);
            await click('.plugin-row-menu>button',manager?'Update':'Try now');const inside=await snap();
            // Also cover keyboard/synthetic clicks that have no preceding pointerdown.
            await click(trigger);await js('document.querySelector("#fixture-outside").click()');await wait();const clickOnly=await snap();
            await click(trigger);await js('window.dispatchEvent(new Event("blur"))');await wait();const blurred=await snap();
            scenarios.push({manager,opened,outside,backgroundDown,escaped,toggled,switched,inside,clickOnly,blurred});
          }
          await js('window.fixture.render(false)');await wait();await click('#plugin-browse-tab-skills');await click('.plugin-row-name','Fixture skill');
          await js('window.fixture.interceptSkillBackground()');const skillTrigger='button[aria-label="Skill actions"]';
          await click(skillTrigger);const skillOpened=await snap();await click('.plugin-skill-dialog-description');const skillOutside=await snap();
          await click(skillTrigger);await js('document.querySelector(".plugin-skill-dialog-description").click()');await wait();const skillClickOnly=await snap();
          await click(skillTrigger);await click('#plugin-skill-actions-menu button','Open');const skillInside=await snap();
          await click(skillTrigger);await click(skillTrigger);const skillToggled=await snap();
          await click(skillTrigger);await key('Escape');const skillEscaped=await snap();
          // The existing dialog trap must still wrap Tab from its final control.
          await js('const nodes=document.querySelectorAll(".plugin-skill-dialog button");nodes[nodes.length-1].focus()');await key('Tab');const skillTrapped=await snap();
          await click(skillTrigger);await js('window.dispatchEvent(new Event("blur"))');await wait();const skillBlurred=await snap();
          await click(skillTrigger);await key('Escape');await key('Escape');const skillClosed=await snap();
          process.stdout.write('PLUGIN_MENU_RESULT:'+JSON.stringify({manageOpen,manageHit,managed,configured,scenarios,
            skillOpened,skillOutside,skillClickOnly,skillInside,skillToggled,skillEscaped,skillTrapped,skillBlurred,skillClosed,network,errors})+'\n');app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: {
        PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        PLUGIN_MENU_PROFILE: join(directory, "profile"), PLUGIN_MENU_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Plugin menu fixture timed out: " + stderr)); }, 25000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(`Plugin menu fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(line => line.startsWith("PLUGIN_MENU_RESULT:"));
    if (!line) throw Error("Missing plugin menu fixture result");
    const result = JSON.parse(line.slice("PLUGIN_MENU_RESULT:".length));
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
    expect(result.manageOpen.menus).toBe(1);
    expect(result.manageHit).toMatchObject({ menu: true, text: "Manage", tag: "BUTTON" });
    expect(result.managed, "Manage pointer-down target: " + JSON.stringify(result.manageHit)).toMatchObject({ managed: true, detail: false, menus: 0, query: "Fixture alpha", rows: ["Fixture alpha"], toggle: true });
    expect(result.configured.calls.enabled).toEqual([{ id: "fixture-alpha", enabled: false }]);
    for (const [index, scenario] of result.scenarios.entries()) {
      const context = scenario.manager ? "manager" : "catalog";
      expect(scenario.opened, context).toMatchObject({ menus: 1, expanded: ["More actions for Fixture alpha"] });
      for (const state of ["outside", "backgroundDown", "escaped", "toggled", "inside", "clickOnly", "blurred"]) {
        expect(scenario[state], `${context} ${state}`).toMatchObject({ menus: 0, expanded: [] });
      }
      expect(scenario.outside.calls.outside, context).toBe(index * 2 + 1);
      expect(scenario.clickOnly.calls.outside, context).toBe(index * 2 + 2);
      expect(scenario.escaped.active, context).toBe("More actions for Fixture alpha");
      expect(scenario.switched, context).toMatchObject({ menus: 1, expanded: ["More actions for Fixture alpha"] });
      expect(scenario.inside.calls.try, context).toBe(1);
      expect(scenario.inside.calls.updates, context).toEqual(scenario.manager ? ["fixture-alpha"] : []);
      expect(scenario.inside.calls.uninstalls, context).toEqual([]);
      expect(scenario.inside.calls.installs, context).toEqual([]);
    }
    expect(result.skillOpened).toMatchObject({ skillDialog: true, menus: 1, expanded: ["Skill actions"], active: "Open" });
    for (const state of ["skillOutside", "skillClickOnly", "skillInside", "skillToggled", "skillEscaped", "skillBlurred"]) {
      expect(result[state], state).toMatchObject({ skillDialog: true, menus: 0, expanded: [] });
    }
    expect(result.skillOutside.calls.skillBackground).toBe(1);
    expect(result.skillClickOnly.calls.skillBackground).toBe(2);
    expect(result.skillInside.calls.skillOpen).toEqual(["/fixture/skills/fixture/SKILL.md"]);
    expect(result.skillEscaped.active).toBe("Skill actions");
    expect(result.skillTrapped).toMatchObject({ skillDialog: true, skillFocused: true, menus: 0 });
    expect(result.skillClosed).toMatchObject({ skillDialog: false, menus: 0 });
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30000);
