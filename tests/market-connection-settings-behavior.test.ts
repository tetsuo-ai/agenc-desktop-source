import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
/** A made-up key of a Helius key's shape: never a real one. */
const KEY = "0c7f3a52-9d41-4e8b-a6f0-1b2c3d4e5f60";
const AGENC_LINE = "Included with AgenC, with daily limits.";
const LIMIT_LINE = "AgenC's connection reached today's limit. Add your own key in Settings, or try again after 00:00 UTC.";

/** Runs a fixture page in an isolated, offscreen Electron and returns what it reports. */
async function runFixture(name: string, page: string, drive: string, captures: string): Promise<Record<string, any>> {
  const directory = await mkdtemp(join(tmpdir(), `agenc-${name}-`));
  const profile = join(directory, "profile");
  try {
    await build({ stdin: { contents: page, resolveDir: repo, sourcefile: `${name}-fixture.jsx`, loader: "jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="platform-mac tl-look tl-motion"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.FIXTURE_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:1000,height:720,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=(ms=90)=>new Promise(done=>setTimeout(done,ms));
        const call=async(name,...args)=>{await js('return window.fixture.'+name+'('+args.map(arg=>JSON.stringify(arg)).join(',')+');');await wait();};
        const snap=()=>js('return window.fixture.snap();');
        const theme=async name=>{await js('document.documentElement.className='+JSON.stringify(name+' platform-mac tl-look tl-motion')+';');await wait();};
        const shot=async name=>{if(process.env.FIXTURE_CAPTURES)await fs.writeFile(path.join(process.env.FIXTURE_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG());};
        try{
          await win.loadFile(process.env.FIXTURE_HTML);await wait(200);
          const result={};
          ${drive}
          await new Promise(done=>process.stdout.write('FIXTURE_RESULT:'+JSON.stringify({...result,network,errors})+'\n',done));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}finally{if(!win.isDestroyed())win.destroy()}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], {
        cwd: repo,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", FIXTURE_PROFILE: profile, FIXTURE_HTML: join(directory, "index.html"), FIXTURE_CAPTURES: captures },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error(`${name} fixture timed out: ` + stderr)); }, 80_000);
      child.stdout.on("data", (data) => { stdout += String(data); });
      child.stderr.on("data", (data) => { stderr += String(data); });
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`${name} fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find((row) => row.startsWith("FIXTURE_RESULT:"));
    if (!line) throw Error("Missing fixture result: " + output);
    return JSON.parse(line.slice("FIXTURE_RESULT:".length));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** WCAG contrast of an element's text against what is really behind it (opaque surfaces only). */
const CONTRAST = String.raw`
  const rgba=text=>{let match=/^rgba?\(([^)]+)\)$/.exec(text);if(match){const p=match[1].split(/[\s,\/]+/).filter(Boolean).map(Number);return [p[0],p[1],p[2],p.length>3?p[3]:1];}
    match=/^color\(srgb ([^)]+)\)$/.exec(text);if(match){const p=match[1].split(/[\s\/]+/).filter(Boolean).map(Number);return [p[0]*255,p[1]*255,p[2]*255,p.length>3?p[3]:1];}return null;};
  const behind=node=>{const layers=[];for(let at=node;at;at=at.parentElement){const color=rgba(getComputedStyle(at).backgroundColor);if(color&&color[3]>0)layers.push(color);if(color&&color[3]>=1)break;}
    let base=[255,255,255];for(const color of layers.reverse())base=[0,1,2].map(i=>color[i]*color[3]+base[i]*(1-color[3]));return base;};
  const luminance=rgb=>{const f=v=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;};return 0.2126*f(rgb[0])+0.7152*f(rgb[1])+0.0722*f(rgb[2]);};
  const contrast=(node,color)=>{if(!node)return null;const fg=rgba(color??getComputedStyle(node).color);const bg=behind(node);if(!fg)return null;
    const ink=[0,1,2].map(i=>fg[i]*fg[3]+bg[i]*(1-fg[3]));const a=luminance(ink),b=luminance(bg);return Math.round(((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05))*100)/100;};
`;

it("chooses AgenC's connection or the person's own key in Settings > Market, refuses, keeps and forgets a key, readable in every theme", async () => {
  // AGENC_MARKET_SETTINGS_CAPTURES=<folder> keeps the screenshots.
  const captures = process.env.AGENC_MARKET_SETTINGS_CAPTURES ?? "";
  if (captures) await mkdir(captures, { recursive: true });
  const result = await runFixture("market-connection-settings", String.raw`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {SettingsView} from './src/renderer/src/components/SettingsView.tsx';
    import {loadSettings} from './src/renderer/src/settings.ts';
    import './src/renderer/styles.css';
    import './src/renderer/modal-layout.css';
    import './src/renderer/motion.css';
    import './src/renderer/src/look/tokens.css';
    import './src/renderer/src/look/icons.css';
    import './src/renderer/src/look/frame.css';
    import './src/renderer/src/look/lead.css';
    ${CONTRAST}
    const root=createRoot(document.getElementById('root'));
    const snapshot={status:'connected',statusDetail:null,agencHome:'/fixture/agenc',homeDir:'/fixture',socketPath:'/fixture/daemon.sock',
      appVersion:'0.1.14-test',sessions:[],agents:[],providers:[],uptimeMs:1000,defaultProvider:'grok',defaultModel:'grok-4.6',
      activeTurns:[],pendingPermissions:[],pendingElicitations:[]};
    let connection={saved:null,environment:null},calls=[],held=null,release=null,revision=0,failRead=false;
    window.agenc={platform:'darwin',onGrokOauthProgress:()=>()=>{},onWindowFullscreen:()=>()=>{},windowFullscreen:async()=>false,
      setWindowButtonVisibility:async()=>{},setMenuShortcuts:async()=>{},
      marketConnection:async()=>{calls.push(['get']);if(failRead)throw Error('fixture: no main process');return connection;},
      marketEarning:async()=>({takeJobs:false,environment:null,effective:'off',room:{available:true}}),
      marketSetTakeJobs:async on=>({ok:true,state:{takeJobs:on,environment:null,effective:on?'open':'off',room:{available:true}}}),
      marketSetConnection:async input=>{calls.push(['set',input]);if(held==='set')await new Promise(done=>release=done);
        if(/devnet/.test(input))return {ok:false,message:"This connection is not Solana's main network."};
        if(/offline/.test(input))return {ok:false,message:'This connection did not answer.'};
        connection={...connection,saved:'mainnet.helius-rpc.com'};return {ok:true,state:connection};},
      marketRemoveConnection:async()=>{calls.push(['remove']);if(held==='remove')await new Promise(done=>release=done);
        connection={...connection,saved:null};return {ok:true,state:connection};}};
    const render=()=>flushSync(()=>root.render(<SettingsView key={revision} initialSection="market" snapshot={snapshot} settings={loadSettings()}
      avatarChoice={{kind:'default',index:0}} onChangeSettings={()=>{}} onChangeAvatar={()=>{}}
      onReconnect={async()=>{}} onReloadDaemon={async()=>{}} projectCwd={null} onOpenPlugins={()=>{}}
      onBack={()=>{}} openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
      onProviderCredentialChanged={()=>{}} onOpenAiAuthRefresh={async()=>{}}/>));
    const reset=(config={})=>{connection={saved:null,environment:null,...config.connection};calls=[];held=config.held??null;release=null;failRead=config.failRead===true;revision++;render();};
    const button=text=>[...document.querySelectorAll('.market-settings button')].find(node=>node.textContent.trim()===text);
    const press=text=>{const node=button(text);if(!node)throw Error('No button '+text);node.click();};
    const open=()=>{const trigger=document.querySelector('.market-settings .select-trigger');if(!trigger)throw Error('No choice');trigger.click();};
    const pick=label=>{const option=[...document.querySelectorAll('.market-settings [role=option]')].find(node=>node.textContent.trim().startsWith(label));if(!option)throw Error('No option '+label);option.click();};
    const type=value=>{const input=document.querySelector('.market-connection-form input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));};
    const key=name=>document.querySelector('.market-connection-form input').dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true}));
    const snap=()=>{const section=document.querySelector('.market-settings');const input=document.querySelector('.market-connection-form input');
      const navMarket=[...document.querySelectorAll('.settings-nav .side-item')].find(node=>node.textContent.trim()==='Market');
      const trigger=section?.querySelector('.select-trigger');
      return {calls:[...calls],heading:section?.querySelector('h1')?.textContent,group:[...(section?.querySelectorAll('.settings-group-label')??[])].map(node=>node.textContent),
        title:section?.querySelector('.market-connection .setting-title')?.textContent,line:section?.querySelector('.market-connection-line')?.textContent,
        note:section?.querySelector('.market-connection-note')?.textContent,error:section?.querySelector('.market-connection-error')?.textContent??null,
        errorRole:section?.querySelector('.market-connection-error')?.getAttribute('role')??null,
        choice:trigger?{label:trigger.querySelector('.select-label')?.textContent,name:trigger.getAttribute('aria-label'),disabled:trigger.disabled}:null,
        options:[...(section?.querySelectorAll('[role=option]')??[])].map(node=>({label:node.querySelector('.select-option-label')?.textContent,selected:node.getAttribute('aria-selected')})),
        buttons:[...(section?.querySelectorAll('button:not(.select-trigger):not([role=option]):not([role=switch])')??[])].map(node=>({text:node.textContent.trim(),disabled:node.disabled})),
        input:input?{type:input.type,value:input.value,placeholder:input.placeholder,label:input.getAttribute('aria-label'),focused:document.activeElement===input,autocomplete:input.autocomplete}:null,
        focused:document.activeElement?.classList.contains('select-trigger')?'choice':document.activeElement?.textContent?.trim()??null,
        nav:[...document.querySelectorAll('.settings-nav .label')].map(node=>node.textContent),navIcon:!!navMarket?.querySelector('svg'),navCurrent:navMarket?.getAttribute('aria-current')??null,
        text:section?.textContent??'',markup:document.documentElement.outerHTML,
        overflow:[...document.querySelectorAll('.market-settings,.market-settings .setting-row,.market-connection-form,.market-connection-note')].some(node=>{const box=node.getBoundingClientRect();return box.width>0&&(box.left<0||box.right>innerWidth+1||node.scrollWidth>node.clientWidth+1);}),
        contrast:{title:contrast(section?.querySelector('.market-connection .setting-title')),line:contrast(section?.querySelector('.market-connection-line')),
          note:contrast(section?.querySelector('.market-connection-note')),error:contrast(section?.querySelector('.market-connection-error')),
          input:contrast(input),placeholder:input?contrast(input,getComputedStyle(input,'::placeholder').color):null,
          choice:contrast(trigger?.querySelector('.select-label')),
          buttons:[...(section?.querySelectorAll('button:not(:disabled):not(.select-trigger):not([role=option]):not([role=switch])')??[])].map(node=>({text:node.textContent.trim(),ratio:contrast(node)}))}};};
    window.fixture={reset,press,open,pick,type,key,snap,release:()=>release?.()};reset();
  `, String.raw`
    const choose=async label=>{await call('open');await call('pick',label);};
    result.empty=await snap();
    await call('open');result.menu=await snap();await call('pick','Your own key');result.adding=await snap();
    await call('press','Cancel');result.cancelled=await snap();
    await choose('Your own key');await call('key','Escape');result.escaped=await snap();
    await choose('Your own key');await call('type','https://api.devnet.solana.com');await call('press','Save');result.refused=await snap();
    await call('type','https://offline.example.com/?api-key=x');await call('press','Save');result.silent=await snap();
    await call('reset',{held:'set'});await choose('Your own key');await call('type',${JSON.stringify(KEY)});await call('press','Save');result.checking=await snap();
    await call('release');await wait(150);result.saved=await snap();
    await call('reset',{held:'remove',connection:{saved:'mainnet.helius-rpc.com'}});await call('press','Remove');result.removing=await snap();
    await call('release');await wait(150);result.removed=await snap();
    await call('reset',{connection:{saved:'mainnet.helius-rpc.com'}});await choose('AgenC connection');await wait(150);result.switched=await snap();
    await call('reset',{connection:{saved:'mainnet.helius-rpc.com',environment:'rpc.example.com'}});result.both=await snap();
    await call('reset',{connection:{environment:'rpc.example.com'}});result.environment=await snap();
    await call('reset',{failRead:true});result.unreadable=await snap();
    result.themes=[];
    for(const width of [1000,380])for(const name of ['theme-light','theme-dark','theme-glass','theme-glass theme-dark']){
      win.setContentSize(width,720);await theme(name);const tag=name.replace(/^theme-/,'').replaceAll(' theme-','-')+'-'+width;
      await call('reset');const row={theme:name,width,empty:await snap()};await shot('empty-'+tag);
      await choose('Your own key');await call('type','https://api.devnet.solana.com');await call('press','Save');row.refused=await snap();await shot('refused-'+tag);
      await call('type',${JSON.stringify(KEY)});row.typed=await snap();
      await call('press','Save');await wait(120);row.saved=await snap();await shot('saved-'+tag);
      result.themes.push(row);
    }
  `, captures);

  // Settings has a Market place, with the sidebar's own icon: paid jobs first, then its one advanced row.
  expect(result.empty.nav.indexOf("Market")).toBe(result.empty.nav.indexOf("Advanced") - 1);
  expect(result.empty).toMatchObject({ navIcon: true, navCurrent: "page", heading: "Market", group: ["Paid jobs", "Deliveries", "Advanced"], title: "Solana connection",
    line: AGENC_LINE, note: "Used only for Market. Helius or any Solana RPC provider.", input: null, error: null,
    choice: { label: "AgenC connection", name: "Solana connection", disabled: false } });
  expect(result.empty.buttons).toEqual([]);
  expect(result.empty.calls).toEqual([["get"]]);
  // The choice is AgenC's connection, the default, or the person's own key.
  expect(result.menu.options).toEqual([{ label: "AgenC connection", selected: "true" }, { label: "Your own key", selected: "false" }]);

  // Your own key opens a masked field in the row, focused, that takes a key or an address.
  expect(result.adding).toMatchObject({ line: "Paste a Helius key, or the https address of any Solana RPC provider.", choice: { label: "Your own key" } });
  expect(result.adding.input).toEqual({ type: "password", value: "", placeholder: "Paste a Helius key or an https:// address",
    label: "Helius key or https address", focused: true, autocomplete: "off" });
  expect(result.adding.buttons).toEqual([{ text: "Cancel", disabled: false }, { text: "Save", disabled: true }]);
  // Cancel and Escape close it, back on AgenC's connection, with the keyboard on the choice.
  for (const closed of [result.cancelled, result.escaped]) {
    expect(closed).toMatchObject({ input: null, line: AGENC_LINE, choice: { label: "AgenC connection" }, focused: "choice" });
    expect(closed.calls).toEqual([["get"]]);
  }

  // The main process's refusal is said in the row, and what was pasted stays to fix.
  expect(result.refused).toMatchObject({ error: "This connection is not Solana's main network.", errorRole: "alert", choice: { label: "Your own key" } });
  expect(result.refused.input.value).toBe("https://api.devnet.solana.com");
  expect(result.silent.error).toBe("This connection did not answer.");

  // While it is checked, nothing can be pressed twice.
  expect(result.checking.buttons).toEqual([{ text: "Cancel", disabled: true }, { text: "Checking…", disabled: true }]);
  expect(result.checking.choice.disabled).toBe(true);
  expect(result.checking.input.value).toBe(KEY);
  // Saved: only that it is set and its host. The key is gone from the page.
  expect(result.saved).toMatchObject({ line: "Set. Market connects through mainnet.helius-rpc.com.", input: null, error: null, focused: "Remove",
    choice: { label: "Your own key" } });
  expect(result.saved.buttons).toEqual([{ text: "Remove", disabled: false }]);
  expect(result.saved.markup).not.toContain(KEY);
  expect(result.saved.calls).toEqual([["get"], ["set", KEY]]);

  // Remove, or choosing AgenC's connection again, forgets the key.
  expect(result.removing.buttons).toEqual([{ text: "Removing…", disabled: true }]);
  for (const back of [result.removed, result.switched]) {
    expect(back).toMatchObject({ line: AGENC_LINE, choice: { label: "AgenC connection" }, focused: "choice", buttons: [] });
    expect(back.calls).toEqual([["get"], ["remove"]]);
  }

  // AGENC_MARKET_RPC_URL comes first, and the row says so.
  expect(result.both.line).toBe("Saved: mainnet.helius-rpc.com. While AGENC_MARKET_RPC_URL is set, Market connects through rpc.example.com instead.");
  expect(result.environment.line).toBe("Set by AGENC_MARKET_RPC_URL. Market connects through rpc.example.com.");
  // A view that cannot reach the main process offers nothing it cannot do.
  expect(result.unreadable).toMatchObject({ line: "This could not be read. Try again later.", buttons: [], choice: null });

  // Plain words: no long dashes anywhere in the place.
  for (const state of [result.empty, result.adding, result.refused, result.saved, result.both, result.environment]) {
    expect(state.text).not.toMatch(/[–—]/);
  }

  // Every theme, wide and narrow: readable text (WCAG AA), nothing spilling out of the window.
  expect(result.themes).toHaveLength(8);
  for (const row of result.themes) {
    for (const [name, state] of [["empty", row.empty], ["refused", row.refused], ["typed", row.typed], ["saved", row.saved]] as const) {
      const where = `${row.theme} ${row.width} ${name}`;
      expect(state.overflow, where).toBe(false);
      // Measured over the settings panel and card, which are opaque in every theme (the sidebar's glass is not, so it is left out).
      for (const part of ["title", "line", "note", "choice"] as const) expect(state.contrast[part], `${where} ${part}`).toBeGreaterThanOrEqual(4.5);
      for (const button of state.contrast.buttons) expect(button.ratio, `${where} ${button.text}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(row.refused.contrast.error, `${row.theme} ${row.width} error`).toBeGreaterThanOrEqual(4.5);
    expect(row.refused.contrast.placeholder ?? 0, `${row.theme} ${row.width} placeholder`).toBeGreaterThanOrEqual(4.5);
    expect(row.typed.contrast.input, `${row.theme} ${row.width} input`).toBeGreaterThanOrEqual(4.5);
    expect(row.saved.line).toBe("Set. Market connects through mainnet.helius-rpc.com.");
  }
  expect(result.network).toEqual([]);
  expect(result.errors).toEqual([]);
}, 120_000);

it("says in one plain line, in place of Market's subtitle, that AgenC's connection reached today's limit", async () => {
  const captures = process.env.AGENC_MARKET_SETTINGS_CAPTURES ?? "";
  const result = await runFixture("market-agenc-limit", String.raw`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {MarketPane} from './src/renderer/src/components/market/MarketPane.tsx';
    import {createMockMarket} from './src/renderer/src/devMockMarket.ts';
    import './src/renderer/styles.css';
    import './src/renderer/src/look/tokens.css';
    import './src/renderer/src/look/frame.css';
    window.agenc={platform:'darwin',...createMockMarket()};
    createRoot(document.getElementById('root')).render(<div className="app"><MarketPane/></div>);
    window.fixture={
      money:network=>window.agenc.marketSetNetwork(network),
      limit:on=>window.__mockMarketAgencLimit(on),
      keep:()=>window.agenc.marketSetConnection(${JSON.stringify(KEY)}),
      snap:()=>({subtitle:document.querySelector('.market-subtitle')?.textContent??null,limit:document.querySelector('.market-subtitle-limit')?.textContent??null,
        role:document.querySelector('.market-subtitle-limit')?.getAttribute('role')??null,text:document.querySelector('.market-workspace')?.textContent??''}),
    };
  `, String.raw`
    await wait(400);
    await call('money','mainnet');await wait(300);result.before=await snap();
    await call('limit',true);await wait(150);result.limited=await snap();await shot('market-agenc-limit');
    await call('money','sandbox');await wait(300);result.practice=await snap();
    await call('money','mainnet');await wait(300);result.back=await snap();
    await call('keep');await wait(600);result.ownKey=await snap();
    await call('limit',false);await wait(150);result.cleared=await snap();
  `, captures);
  expect(result.before.limit).toBeNull();
  expect(result.limited).toMatchObject({ limit: LIMIT_LINE, subtitle: LIMIT_LINE, role: "status" });
  expect(result.limited.text).not.toMatch(/[–—]/);
  // Practice money has no Solana connection to limit; real money says it again.
  expect(result.practice.limit).toBeNull();
  expect(result.back.limit).toBe(LIMIT_LINE);
  // With the person's own key, the line is not about the connection in use.
  expect(result.ownKey.limit).toBeNull();
  expect(result.cleared.limit).toBeNull();
  expect(result.network).toEqual([]);
  expect(result.errors).toEqual([]);
}, 120_000);

it("clears a paid login when the seller changes provider or agent", async () => {
  const page = `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {flushSync} from "react-dom";
    import {PaidAgentRow} from "./src/renderer/src/components/market/PaidAgentRow";
    const root = createRoot(document.querySelector("#root"));
    const saves = [];
    window.agenc = {marketSetPaidAgent: async (choice, value) => {
      saves.push([choice, value === "new-fixture-token"]);
      return {ok:true,state:{}};
    }};
    const render = choice => flushSync(() => root.render(<PaidAgentRow state={{
      choice, available:true, codexAvailable:true, chatgptConfigured:true, profiles:[{id:"grok",saved:false}]
    }} onSaved={() => {}}/>));
    render("core");
    window.fixture = {
      render,
      select(value) {
        const node = document.querySelector("select");
        node.value = value;
        node.dispatchEvent(new Event("change",{bubbles:true}));
      },
      type(value) { document.querySelector("input").value = value; },
      save() { document.querySelector("form").requestSubmit(); },
      snap() { return {empty:document.querySelector("input")?.value === "", saves:[...saves]}; }
    };
  `;
  const result = await runFixture("paid-login-change", page, `
    await call("select","codex-api"); await call("type","old-fixture-key");
    await call("select","grok"); result.claude = await snap(); await call("save");
    await call("select","codex-api"); await call("type","old-fixture-key");
    await call("render","grok"); result.changed = await snap(); await call("save");
    await call("select","grok"); await call("type","new-fixture-token"); await call("save");
    result.final = await snap();
  `, "");
  expect(result.claude).toEqual({empty:true, saves:[]});
  expect(result.changed).toEqual({empty:true, saves:[]});
  expect(result.final.saves).toEqual([["grok",true]]);
  expect(result.network).toEqual([]);
}, 90_000);

it("keeps the paid agent until Use saves the checked Claude login", async () => {
  const result = await runFixture("paid-login-refused", `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {flushSync} from "react-dom";
    import {PaidAgentRow} from "./src/renderer/src/components/market/PaidAgentRow";
    const calls = [];
    let signedIn = false, paidChoice = "claude-code", checks = 0;
    const root = createRoot(document.querySelector("#root"));
    const render = refused => flushSync(() => root.render(<PaidAgentRow
      state={{choice:paidChoice, refused, available:true, codexAvailable:true, chatgptConfigured:true, profiles:[{id:"antigravity-business",saved:false}]}}
      onSaved={() => render(false)} />));
    window.agenc = {
      marketCheckPaidLogin: async choice => {
        calls.push(["check", choice]);
        if (!signedIn) return {ok:false, message:"Sign in to Claude Code again."};
        return {ok:true, receipt:"fixture-check-" + ++checks};
      },
      marketSetPaidAgent: async (choice, token, receipt) => {
        calls.push(["set", choice, token ?? null, receipt ?? null]);
        if (choice === "antigravity-business") return {ok:false, message:"Sign in to Antigravity again.", loginRefused:{signIn:true}};
        paidChoice = choice;
        return {ok:true, state:{paidAgent:{choice}}};
      }
    };
    render(true);
    window.fixture = {
      signIn: () => { signedIn = true; },
      focus: () => window.dispatchEvent(new Event("focus")),
      press: label => [...document.querySelectorAll("button")].find(button => button.textContent.trim() === label).click(),
      choose(choice) {
        const select = document.querySelector("select");
        select.value = choice;
        select.dispatchEvent(new Event("change", {bubbles:true}));
      },
      snap: () => ({paidChoice, choice:document.querySelector("select").value,
        buttons:[...document.querySelectorAll("button")].map(button => button.textContent.trim()), text:document.body.textContent, calls}),
    };
  `, `
    await call("focus"); result.refused = await snap();
    await call("choose", "core"); await call("choose", "claude-code"); result.unsaved = await snap();
    await call("signIn"); await call("press", "Check again"); result.checked = await snap();
    await call("press", "Cancel"); result.cancelled = await snap();
    await call("choose", "claude-code"); await call("press", "Check again"); result.rechecked = await snap();
    await call("press", "Use"); result.saved = await snap();
    await call("choose", "antigravity-business"); await call("press", "Use"); result.business = await snap();
  `, "");
  const core = ["set", "core", null, null];
  const check = ["check", "claude-code"];
  expect(result.refused).toMatchObject({paidChoice:"claude-code", buttons:[], calls:[]});
  expect(result.refused.text).toContain("Paid jobs could not use your saved Claude Code login. Open Claude Code and sign in. If Claude Code is not installed, install it first. Then pick another agent here, then Claude Code again.");
  expect(result.unsaved).toMatchObject({paidChoice:"core", choice:"claude-code", buttons:["Check again", "Cancel"], calls:[core, check]});
  expect(result.unsaved.text).toContain("Sign in to Claude Code again.");
  expect(result.checked).toMatchObject({paidChoice:"core", choice:"claude-code", buttons:["Check again", "Use", "Cancel"], calls:[core, check, check]});
  expect(result.cancelled).toMatchObject({paidChoice:"core", choice:"core", calls:[core, check, check]});
  expect(result.rechecked).toMatchObject({paidChoice:"core", choice:"claude-code", calls:[core, check, check, check, check]});
  expect(result.saved).toMatchObject({paidChoice:"claude-code", choice:"claude-code", buttons:[],
    calls:[core, check, check, check, check, ["set", "claude-code", null, "fixture-check-3"]]});
  expect(result.saved.text).toContain("Uses your Claude Code login on this computer.");
  expect(result.business.paidChoice).toBe("claude-code");
  expect(result.business.text).toContain("Sign in to Antigravity again.");
  expect(result.network).toEqual([]);
  expect(result.errors).toEqual([]);
}, 90_000);

it("clears the credential when the seller switches room agents", async () => {
  const page = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {PaidAgentRow} from './src/renderer/src/components/market/PaidAgentRow.tsx';
    const profiles=['grok','hermes','opencode','opencode-go'].map(id=>({id,saved:false}));
    const saved=[];
    window.agenc={marketSetPaidAgent:async(choice,token)=>{saved.push(choice);return {ok:false,message:"Test"};}};
    createRoot(document.getElementById('root')).render(<PaidAgentRow state={{choice:'core',available:true,profiles}} onSaved={()=>{}}/>);
    window.fixture={
      choose(id){const select=document.querySelector('select');select.value=id;select.dispatchEvent(new Event('change',{bubbles:true}));},
      enter(){document.querySelector('input').value='fake-switch-test-only';},
      snap(){const input=document.querySelector('input');return {empty:input.value==='',canSave:input.checkValidity(),saved};}
    };
  `;
  const actions = `
    await call('choose','grok');await call('enter');await call('choose','hermes');result.cross=await snap();
    await call('choose','opencode');await call('enter');await call('choose','opencode-go');result.plan=await snap();
  `;
  const result = await runFixture("paid-agent-switch",page,actions,"");
  for (const view of [result.cross,result.plan]) expect(view).toEqual({empty:true,canSave:false,saved:[]});
  expect(result.network).toEqual([]);
}, 90000);
