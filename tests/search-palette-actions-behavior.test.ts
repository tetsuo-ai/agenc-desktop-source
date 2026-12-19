/**
 * Cmd+K actions: the real SearchPalette, rendered with the app's real action list, driven by real key
 * events. It proves recent chats come first and the Actions group follows, typed words filter actions the
 * way they filter chats, every action runs from the keyboard alone, chat and model search are unchanged,
 * and each row tells a screen reader its name and whether it is a chat, a model or an action.
 * AGENC_PALETTE_CAPTURES=<dir> also writes the two screenshots result.md uses.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const ACTIONS = [
  "New chat", "Open Market", "Open Market jobs", "Post a request", "Open Settings",
  "Open Shortcuts", "Open Plugins", "Switch light and dark", "Report a problem",
];
const IDS = [
  "new-chat", "open-market", "open-market-jobs", "post-request", "open-settings",
  "open-shortcuts", "open-plugins", "toggle-theme", "report-problem",
];

it("lists chats then actions, filters both by typed words, and runs every action from the keyboard", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-palette-actions-"));
  const captures = process.env.AGENC_PALETTE_CAPTURES ?? "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {SearchPalette} from './src/renderer/src/components/SearchPalette.tsx';
      import {paletteActions} from './src/renderer/src/paletteActions.ts';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root')),calls={ran:[],picked:[],models:[],closed:0};let revision=0;
      const ids=${JSON.stringify(IDS)};
      const actions=paletteActions(Object.fromEntries(ids.map(id=>[id,()=>calls.ran.push(id)])),{newSession:'CommandOrControl+N'});
      const sessions=[{sessionId:'a',cwd:'/work/rocket'},{sessionId:'b',cwd:'/work/comet'},{sessionId:'c',cwd:'/work/dust'}];
      const sessionMeta={a:{title:'Alpha rocket launch'},b:{title:'Beta market notes'},c:{title:'Gamma settings cleanup',archived:true}};
      const models=[{id:'gpt-5.5',label:'GPT-5.5'},{id:'alpha-1',label:'Alpha One'}];
      window.fixture={
        render:(withActions,withModels)=>{document.documentElement.className='theme-dark';flushSync(()=>root.render(<SearchPalette key={++revision}
          sessions={sessions} sessionMeta={sessionMeta} {...(withActions?{actions}:{})} {...(withModels?{models,onPickModel:id=>calls.models.push(id)}:{})}
          onPick={s=>calls.picked.push(s.sessionId)} onClose={()=>{calls.closed++;root.render(null)}}/>))},
        reset:()=>{calls.ran=[];calls.picked=[];calls.models=[];calls.closed=0},
        snap:()=>{const box=document.querySelector('.search-box'),input=box?.querySelector('input');
          const rows=[...document.querySelectorAll('.search-row')];
          const hot=document.querySelector('.search-row.hot');
          const active=input?.getAttribute('aria-activedescendant');
          return{open:!!box,focused:document.activeElement===input,
            role:input?.getAttribute('role')??null,controls:input?.getAttribute('aria-controls')??null,
            listRole:box?document.getElementById(input.getAttribute('aria-controls')??'')?.getAttribute('role')??null:null,
            chats:[...document.querySelectorAll('.search-title')].map(n=>n.textContent),
            actions:[...document.querySelectorAll('.search-action-name')].map(n=>n.textContent),
            group:document.querySelector('.search-group')?.getAttribute('role')??null,
            groupLabel:document.querySelector('.search-group-label')?.textContent??null,
            kinds:rows.map(r=>r.getAttribute('aria-label')),roles:rows.map(r=>r.getAttribute('role')),
            keys:[...document.querySelectorAll('.search-keys')].map(n=>[...n.querySelectorAll('kbd')].map(k=>k.textContent)),
            hot:hot?.getAttribute('aria-label')??null,activeIsHot:!!hot&&active===hot.id,
            selected:rows.filter(r=>r.getAttribute('aria-selected')==='true').map(r=>r.getAttribute('aria-label')),
            empty:document.querySelector('.search-empty')?.textContent??null,
            calls:JSON.parse(JSON.stringify(calls))}}};
    `, resolveDir: repo, sourcefile: "palette-actions-fixture.jsx", loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"),
      logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');app.setPath('userData',process.env.PALETTE_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:900,height:760,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=(ms=90)=>new Promise(resolve=>setTimeout(resolve,ms));
        const key=async keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await wait()},snap=()=>js('return window.fixture.snap()');
        const type=async text=>{await win.webContents.insertText(text);await wait()};
        const capture=async name=>{if(!process.env.PALETTE_CAPTURES)return;await wait(250);const image=await win.webContents.capturePage();await fs.writeFile(path.join(process.env.PALETTE_CAPTURES,name),image.toPNG())};
        const open=async(actions=true,models=false)=>{await js('window.fixture.reset();window.fixture.render('+actions+','+models+')');await wait()};
        try{await win.loadFile(process.env.PALETTE_HTML);win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});await wait();
          await open();const empty=await snap();await capture('palette-empty.png');
          await type('set');const typed=await snap();await capture('palette-typed.png');
          // Every action from the keyboard alone: open, Down past the chats to the action, Enter.
          const runs=[];for(let index=0;index<9;index++){await open();for(let step=0;step<3+index;step++)await key('Down');const before=await snap();await key('Return');runs.push({hot:before.hot,activeIsHot:before.activeIsHot,after:await snap()})}
          // Typed words reach an action straight away: the first match is highlighted, Enter runs it.
          await open();await type('plugins');const plugins=await snap();await key('Return');const pluginsRan=await snap();
          // Arrows stop at the ends; Esc closes without running anything.
          await open();for(let i=0;i<20;i++)await key('Down');const bottom=await snap();for(let i=0;i<20;i++)await key('Up');const top=await snap();await key('Escape');const escaped=await snap();
          // Chats and models are searched and picked exactly as before, with or without actions.
          await open(true,true);await type('alpha');const mixed=await snap();await key('Down');await key('Return');const modelPicked=await snap();
          await open(false,true);await type('alpha');const before=await snap();
          await open(true,false);await type('beta');await key('Return');const chatPicked=await snap();
          await open(true,false);await type('zzz');const none=await snap();
          await new Promise(resolve=>process.stdout.write('PALETTE_RESULT:'+JSON.stringify({empty,typed,runs,plugins,pluginsRan,bottom,top,escaped,mixed,modelPicked,before,chatPicked,none,network,errors})+'\n',resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        PALETTE_PROFILE: join(directory, "profile"), PALETTE_HTML: join(directory, "index.html"), PALETTE_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Palette fixture timeout: " + stderr)); }, 40000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(`Palette fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("PALETTE_RESULT:"));if (!line) throw Error("Missing palette result");
    const r = JSON.parse(line.slice("PALETTE_RESULT:".length));
    expect(r.network).toEqual([]);expect(r.errors).toEqual([]);

    // Nothing typed: recent chats first (active before archived, as before), then the Actions group.
    expect(r.empty).toMatchObject({ open: true, focused: true, role: "combobox", listRole: "listbox", group: "group", groupLabel: "Actions" });
    expect(r.empty.chats).toEqual(["Alpha rocket launch", "Beta market notes", "Gamma settings cleanup"]);
    expect(r.empty.actions).toEqual(ACTIONS);
    expect(r.empty.kinds).toEqual([
      "Alpha rocket launch, chat", "Beta market notes, chat", "Gamma settings cleanup, chat, archived",
      "New chat, action, Ctrl/Cmd+N", ...ACTIONS.slice(1).map(label => `${label}, action`),
    ]);
    expect(new Set(r.empty.roles)).toEqual(new Set(["option"]));
    expect(r.empty.keys).toEqual([["Ctrl/Cmd", "N"]]);
    expect(r.empty).toMatchObject({ hot: "Alpha rocket launch, chat", activeIsHot: true, selected: ["Alpha rocket launch, chat"] });

    // Typed words filter chats and actions alike.
    expect(r.typed.chats).toEqual(["Gamma settings cleanup"]);
    expect(r.typed.actions).toEqual(["Open Settings"]);

    // Every action runs from the keyboard alone, once, and closes the palette.
    r.runs.forEach((run: { hot: string; activeIsHot: boolean; after: { open: boolean; calls: { ran: string[]; picked: string[]; closed: number } } }, index: number) => {
      expect(run.hot, IDS[index]).toBe(r.empty.kinds[3 + index]);
      expect(run.activeIsHot, IDS[index]).toBe(true);
      expect(run.after, IDS[index]).toMatchObject({ open: false, calls: { ran: [IDS[index]], picked: [], closed: 1 } });
    });
    expect(r.plugins).toMatchObject({ chats: [], actions: ["Open Plugins"], hot: "Open Plugins, action" });
    expect(r.pluginsRan).toMatchObject({ open: false, calls: { ran: ["open-plugins"], closed: 1 } });

    // Arrows stop at the last and first rows; Esc closes and runs nothing.
    expect(r.bottom.hot).toBe("Report a problem, action");
    expect(r.top.hot).toBe("Alpha rocket launch, chat");
    expect(r.escaped).toMatchObject({ open: false, calls: { ran: [], picked: [], closed: 1 } });

    // Chat and model search as before: chats, then models, then any matching action.
    expect(r.mixed.chats).toEqual(["Alpha rocket launch", "Alpha One"]);
    expect(r.mixed.kinds).toEqual(["Alpha rocket launch, chat", "Alpha One, model"]);
    expect(r.modelPicked).toMatchObject({ open: false, calls: { models: ["alpha-1"], ran: [], closed: 1 } });
    expect(r.before.chats).toEqual(r.mixed.chats);
    expect(r.before.actions).toEqual([]);
    expect(r.chatPicked).toMatchObject({ open: false, calls: { picked: ["b"], ran: [], closed: 1 } });
    expect(r.none).toMatchObject({ chats: [], actions: [], empty: "No matches" });
    if (captures) console.info("Palette captures: " + captures);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60000);
