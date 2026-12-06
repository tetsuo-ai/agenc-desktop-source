import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("runs compact Advanced settings actions and failures in isolated Electron", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-advanced-settings-"));
  const captures = process.env.AGENC_ADVANCED_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-advanced-captures-")) : "";
  const profile = join(directory, "profile");
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {AdvancedSettings} from './src/renderer/src/components/AdvancedSettings.tsx';
      import {SettingsView} from './src/renderer/src/components/SettingsView.tsx';
      import {PluginsPane} from './src/renderer/src/components/plugins/PluginsPane.tsx';
      import {loadSettings} from './src/renderer/src/settings.ts';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      const base={status:'connected',statusDetail:null,agencHome:'/Users/example/Library/Application Support/AgenC/core',
        homeDir:'/Users/example',socketPath:'/tmp/agenc/daemon.sock',appVersion:'0.1.0',sessions:[],agents:[],providers:[],
        uptimeMs:120000,defaultProvider:'openai',defaultModel:'gpt-6-astra',activeTurns:[],pendingPermissions:[],pendingElicitations:[]};
      const project='/Volumes/Work/actual-project-outside-agenc-home';
      let calls=[],failure=null,failureMessage=null,generation=0,projectCwd=project,snapshot=base,held=null,release=null;
      const call=async(name,...args)=>{calls.push([name,...args]);if(held===name)await new Promise(resolve=>release=resolve);if(failure===name)throw Error(failureMessage??(name==='reload'?'Invalid TOML at line 7':'Could not '+name));};
      // The real sandboxed renderer refuses navigator.clipboard writes; Copy must go through the preload clipboard.
      Object.defineProperty(navigator,'clipboard',{value:{writeText:()=>Promise.reject(new DOMException("Failed to execute 'writeText' on 'Clipboard': Write permission denied.",'NotAllowedError'))},configurable:true});
      window.agenc={clipboardWrite:path=>call('copy',path),openConfigFile:()=>call('config'),openConfigFolder:()=>call('folder'),revealFolder:path=>call('project',path),
        validateConfig:async()=>{await call('validate');return failure==='invalid'?{valid:false,errors:['Invalid TOML at line 12']}:failure==='empty-invalid'?{valid:false,errors:[]}:{valid:true,errors:[]};},
        setDefaultModel:()=>call('unexpected-defaults'),
        setWindowButtonVisibility:()=>{},windowFullscreen:async()=>false,onWindowFullscreen:()=>()=>{},onGrokOauthProgress:()=>()=>{},platform:'darwin'};
      const props=()=>({snapshot,projectCwd,onOpenPlugins:()=>calls.push(['manage']),onReconnect:()=>call('reconnect'),onReloadDaemon:async()=>{await call('reload');render();}});
      const render=()=>flushSync(()=>root.render(<div className="fixture"><AdvancedSettings key={generation} {...props()}/></div>));
      const reset=(config={})=>{calls=[];failure=config.failure??null;failureMessage=config.failureMessage??null;held=config.held??null;release=null;projectCwd=config.noProject?null:project;snapshot={...base,...config.snapshot};generation++;render();};
      const choose=(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(n=>!text||n.textContent.trim()===text);if(!node)throw Error('Missing '+selector+' '+text);node.click();};
      const snap=()=>({feedback:document.querySelector('.advanced-feedback')?.textContent,feedbackTitle:document.querySelector('.advanced-feedback')?.title,
        feedbackHeight:document.querySelector('.advanced-feedback')?.getBoundingClientRect().height,
        feedbackWhiteSpace:document.querySelector('.advanced-feedback')&&getComputedStyle(document.querySelector('.advanced-feedback')).whiteSpace,
        error:document.querySelector('.advanced-feedback')?.classList.contains('is-error'),calls:[...calls],text:document.querySelector('.advanced-settings')?.textContent,
        buttons:[...document.querySelectorAll('.advanced-settings button')].map(n=>({text:n.textContent,disabled:n.disabled,label:n.getAttribute('aria-label'),title:n.title})),
        paths:[...document.querySelectorAll('.advanced-detail')].map(n=>({text:n.textContent,title:n.title,nowrap:getComputedStyle(n).whiteSpace})),
        rawDefaultInputs:document.querySelectorAll('.advanced-settings input').length,
        overflow:[...document.querySelectorAll('.advanced-settings,.advanced-row,.advanced-actions,.advanced-feedback')].some(n=>{const r=n.getBoundingClientRect();return r.width&& (r.x<0||r.right>innerWidth+1||n.scrollWidth>n.clientWidth+1)}),
        heading:document.querySelector('.advanced-settings h1')?.textContent,nav:[...document.querySelectorAll('.settings-nav .label')].map(n=>n.textContent)});
      const settings=(initialSection)=>{calls=[];flushSync(()=>root.render(<SettingsView key={++generation} {...props()} initialSection={initialSection}
        settings={loadSettings()} avatarChoice={{kind:'default',index:0}}
        onChangeSettings={()=>{}} onChangeAvatar={()=>{}} onBack={()=>{}}
        openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
        onProviderCredentialChanged={()=>{}} onOpenAiAuthRefresh={async()=>{}}/>));};
      const manager=()=>{const empty={plugins:[],skills:[],apps:[],mcps:[],marketplaces:[]};flushSync(()=>root.render(<PluginsPane initialSnapshot={empty} initialManagerTab="mcps" actions={{refresh:async()=>empty}}/>));};
      window.fixture={reset,choose,snap,settings,manager,release:()=>release?.()};reset();
    `, resolveDir: repo, sourcefile: "advanced-fixture.jsx", loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.fixture{max-width:740px;padding:20px;margin:auto}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.ADVANCED_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:740,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=()=>new Promise(r=>setTimeout(r,70));
        const reset=async(config={})=>{await js('window.fixture.reset('+JSON.stringify(config)+');');await wait()};
        const choose=async(selector,text)=>{await js('window.fixture.choose('+JSON.stringify(selector)+','+JSON.stringify(text)+');');await wait()};
        const snap=()=>js('return window.fixture.snap();');
        try{
          await win.loadFile(process.env.ADVANCED_HTML);const initial=await snap(),appearances=[];
          for(const width of [900,360])for(const theme of ['theme-dark','theme-light','theme-glass','theme-glass theme-dark']){
            win.setContentSize(width,740);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await reset();
            appearances.push({theme,width,...await snap()});
            if(process.env.ADVANCED_CAPTURES)await fs.writeFile(path.join(process.env.ADVANCED_CAPTURES,theme.replaceAll(' ','-')+'-'+width+'.png'),(await win.webContents.capturePage()).toPNG());
          }
          win.setContentSize(900,740);await reset();
          await choose('button','Open');await choose('button','Validate');const valid=await snap();await choose('button','Reload');const applied=await snap();
          await choose('.advanced-row:nth-child(2) button','Copy');await choose('.advanced-row:nth-child(2) button','Open');
          await choose('.advanced-row:nth-child(4) button','Copy');await choose('.advanced-row:nth-child(4) button','Open');await choose('button','Manage');await choose('button','Reconnect');const actions=await snap();
          await reset({failure:'invalid'});await choose('button','Validate');const invalid=await snap();
          await reset({failure:'reload'});await choose('button','Reload');const reloadError=await snap();
          await reset({failure:'config'});await choose('button','Open');const openError=await snap();
          await reset({failure:'empty-invalid'});await choose('button','Validate');const emptyInvalid=await snap();
          const actionErrors=[];for(const [failure,label] of [['folder','Open data folder'],['project','Open project folder'],['copy','Copy data folder path'],['copy','Copy project folder path'],['reconnect','Reconnect to daemon'],['validate','Validate Core configuration']]){
            await reset({failure});await choose('button[aria-label="'+label+'"]');actionErrors.push({failure,label,...await snap()});
          }
          await reset({held:'reload'});await choose('button','Reload');await choose('button','Reload…');const pending=await snap();await js('window.fixture.release();');await wait();const finished=await snap();
          await reset({held:'validate'});await js('window.fixture.choose("button[aria-label=\\"Validate Core configuration\\"]");window.fixture.choose("button[aria-label=\\"Validate Core configuration\\"]");');await wait();const duplicate=await snap();await js('window.fixture.release();');await wait();const duplicateFinished=await snap();
          await reset({snapshot:{status:'disconnected'},noProject:true});const disconnected=await snap();
          await choose('button','Reload');const disconnectedReload=await snap();
          await reset({snapshot:{status:'connecting'}});await choose('button','Reconnect');const connecting=await snap();
          const longErrors=[];win.setContentSize(360,740);for(const theme of ['theme-dark','theme-light','theme-glass','theme-glass theme-dark']){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');
            await reset({failure:'validate',failureMessage:"Error invoking remote method 'agenc:validateConfig': Error: Configuration validation failed. The selected configuration contains an unsupported field. Open config.toml to correct it, then validate again."});await choose('button','Validate');longErrors.push({theme,...await snap()});
            if(process.env.ADVANCED_CAPTURES)await fs.writeFile(path.join(process.env.ADVANCED_CAPTURES,theme.replaceAll(' ','-')+'-error-360.png'),(await win.webContents.capturePage()).toPNG());
          }win.setContentSize(900,740);
          const aliases=[];for(const section of ['advanced','configuration','daemon']){await js('window.fixture.settings('+JSON.stringify(section)+');');await wait();aliases.push(await snap());}
          await reset();await js('[...document.querySelectorAll("button")].find(n=>n.textContent==="Validate").focus();');win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});await wait();const keyboard=await snap();
          await js('window.fixture.manager();');await wait();const manager=await js('return {selected:document.querySelector(".plugin-manager-tabs [aria-selected=true]")?.textContent,hasMcpManager:!!document.querySelector(".plugin-mcp-manager"),hasCatalog:!!document.querySelector(".plugin-browse-intro")};');
          await new Promise(done=>process.stdout.write('ADVANCED_RESULT:'+JSON.stringify({initial,appearances,valid,applied,actions,invalid,reloadError,openError,emptyInvalid,actionErrors,pending,finished,duplicate,duplicateFinished,disconnected,disconnectedReload,connecting,longErrors,aliases,keyboard,manager,network,errors})+'\n',done));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}finally{if(!win.isDestroyed())win.destroy()}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", ADVANCED_PROFILE: profile, ADVANCED_HTML: join(directory, "index.html"), ADVANCED_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Advanced fixture timed out: " + stderr)); }, 35000);
      child.stdout.on("data", data => { stdout += String(data); });child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Advanced fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("ADVANCED_RESULT:"));
    if (!line) throw Error("Missing fixture result: " + output);
    const result = JSON.parse(line.slice("ADVANCED_RESULT:".length));
    if (captures) console.log("Advanced captures: " + captures);
    expect(result.initial.calls).toEqual([]);
    expect(result.initial.buttons.map((button: { label: string }) => button.label)).toEqual([
      "Open config.toml", "Validate Core configuration", "Reload daemon configuration", "Copy data folder path", "Open data folder",
      "Manage MCPs and plugins", "Copy project folder path", "Open project folder", "Reconnect to daemon",
    ]);
    expect(result.initial.buttons.every((button: { label: string; title: string }) => button.label === button.title)).toBe(true);
    for (const appearance of result.appearances) {
      expect(appearance.overflow, JSON.stringify(appearance)).toBe(false);
      expect(appearance.paths.every((p: { text: string; title: string; nowrap: string }) => p.title === p.text && p.nowrap === "nowrap")).toBe(true);
      expect(appearance.text).not.toContain("workspaces live here");
      expect(appearance.text).not.toContain("Daemon defaults");
      expect(appearance.rawDefaultInputs).toBe(0);
    }
    expect(result.valid.feedback).toBe("Configuration valid");expect(result.applied.feedback).toBe("Applied");
    expect(result.actions.calls).toEqual([["config"],["validate"],["reload"],["copy","/Users/example/Library/Application Support/AgenC/core"],["folder"],["copy","/Volumes/Work/actual-project-outside-agenc-home"],["project","/Volumes/Work/actual-project-outside-agenc-home"],["manage"],["reconnect"]]);
    expect(result.actions.feedback).toBe("Reconnect requested");
    expect(result.invalid.feedback).toBe("Invalid TOML at line 12");expect(result.invalid.error).toBe(true);
    expect(result.reloadError.feedback).toBe("Invalid TOML at line 7");expect(result.reloadError.error).toBe(true);
    expect(result.openError.feedback).toBe("Could not config");expect(result.openError.error).toBe(true);
    expect(result.emptyInvalid.feedback).toBe("Invalid configuration");expect(result.emptyInvalid.error).toBe(true);
    for (const actionError of result.actionErrors) {
      expect(actionError.feedback).toBe(`Could not ${actionError.failure}`);expect(actionError.error).toBe(true);
      expect(actionError.calls).toHaveLength(1);expect(actionError.buttons.every((button: { disabled: boolean })=>!button.disabled)).toBe(true);
    }
    expect(result.pending.calls).toEqual([["reload"]]);expect(result.pending.buttons.every((b: { disabled: boolean })=>b.disabled)).toBe(true);
    expect(result.finished.feedback).toBe("Applied");expect(result.finished.buttons.some((b: { disabled: boolean })=>!b.disabled)).toBe(true);
    expect(result.duplicate.calls).toEqual([["validate"]]);expect(result.duplicate.buttons.every((b: { disabled: boolean })=>b.disabled)).toBe(true);
    expect(result.duplicateFinished.feedback).toBe("Configuration valid");
    expect(result.disconnected.buttons.find((b: { text: string })=>b.text==="Reload").disabled).toBe(true);
    expect(result.disconnected.paths).toHaveLength(2);
    expect(result.disconnectedReload.calls).toEqual([]);
    expect(result.connecting.buttons.find((b: { text: string })=>b.text==="Reconnect").disabled).toBe(true);
    expect(result.connecting.buttons.find((b: { text: string })=>b.text==="Reload").disabled).toBe(true);
    expect(result.connecting.calls).toEqual([]);
    for (const longError of result.longErrors) {
      expect(longError.error).toBe(true);expect(longError.feedback).toMatch(/^Configuration validation failed\./);
      expect(longError.feedback).not.toContain("Error invoking remote method");
      expect(longError.feedbackTitle).toBe(longError.feedback);expect(longError.feedbackWhiteSpace).toBe("pre-wrap");
      expect(longError.feedbackHeight).toBeGreaterThan(20);expect(longError.overflow, JSON.stringify(longError)).toBe(false);
    }
    expect(result.errors).toEqual([]);
    for (const alias of result.aliases) { expect(alias.heading, JSON.stringify(alias)).toBe("Advanced");expect(alias.nav).toContain("Advanced");expect(alias.nav).not.toContain("Daemon");expect(alias.nav).not.toContain("Configuration");expect(alias.calls).toEqual([]); }
    expect(result.keyboard.calls).toEqual([["validate"]]);expect(result.keyboard.feedback).toBe("Configuration valid");
    expect(result.manager).toMatchObject({hasMcpManager:true,hasCatalog:false});expect(result.manager.selected).toContain("MCPs");
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 45000);
