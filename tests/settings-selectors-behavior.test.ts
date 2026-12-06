import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// Actual settings components, isolated Chromium profile, status-only fake IPC.
// Opening a settings selector must not apply a default or start voice capture.
it("uses the Providers selector design throughout Settings without changing selection behavior", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-settings-selectors-"));
  const captures = process.env.AGENC_SETTINGS_SELECTORS_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-settings-selectors-captures-")) : "";
  try {
    await build({
      stdin: { contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {SettingsView} from './src/renderer/src/components/SettingsView.tsx';
        import {Select} from './src/renderer/src/components/Select.tsx';
        import {loadSettings,saveSettings,applyTheme} from './src/renderer/src/settings.ts';
        import {settingsCache} from './src/renderer/src/settingsData.ts';
        import {initialProviderBalance} from './src/shared/providerBalance.ts';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root'));
        const providers=[{provider:'cerebras',usable:true,keyEnvVar:'CEREBRAS_API_KEY',keyStatus:'api-key'}];
        const snapshot={status:'connected',statusDetail:null,agencHome:'/fixture/agenc',homeDir:'/fixture',socketPath:'/fixture/daemon.sock',
          appVersion:'0.1.0-test',sessions:[],agents:[],providers,uptimeMs:123000,defaultProvider:'cerebras',defaultModel:'qwen-3.8-27b',
          activeTurns:[],pendingPermissions:[],pendingElicitations:[]};
        const mutations=[],changes=[],errors=[];
        let microphone=0,audioContexts=0,statusReads=0,restarts=0;
        const blocked=name=>async()=>{mutations.push(name);throw Error('Unexpected fixture mutation: '+name)};
        addEventListener('error',event=>errors.push(String(event.error?.stack||event.message)));
        addEventListener('unhandledrejection',event=>errors.push(String(event.reason?.stack||event.reason)));
        window.agenc={platform:'darwin',onGrokOauthProgress:()=>()=>{},onWindowFullscreen:()=>()=>{},windowFullscreen:async()=>false,
          setWindowButtonVisibility:async()=>{},setNativeTheme:async()=>{},setZoomFactor:async()=>{},setMenuShortcuts:async()=>{},
          restartDaemon:async()=>{restarts++;},providerStatus:async()=>providers,providerKeys:async()=>['CEREBRAS_API_KEY'],configGet:async()=>'',openaiAuthMode:async()=>null,
          providerAuthState:async provider=>({provider,preference:'auto',effectiveMode:null,available:{oauth:false,apiKey:false},appliesTo:'new-sessions'}),
          providerBalance:async provider=>initialProviderBalance(provider),
          probeLocalModels:async()=>({ok:true,models:['qwen-3.8-27b','gpt-oss-120b']}),
          whisper:{status:async()=>{statusReads++;return{available:true,engine:'whisper.cpp',optionsVersion:1,
            models:[{id:'base',installed:true},{id:'small',installed:true}]};},
            install:blocked('install'),transcribe:blocked('transcribe'),cancel:blocked('cancel')},
          connectionPower:async()=>({supported:true,keepAwake:false,active:false}),
          telegramCapabilities:async()=>({available:true,contractVersion:2,multiAgent:true,accountLinking:'local-confirmation'}),
          pickDirectory:blocked('pickDirectory'),openExternal:blocked('openExternal')};
        Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{microphone++;throw Error('No microphone in selector fixture')}});
        window.AudioContext=class{constructor(){audioContexts++;throw Error('No audio context in selector fixture')}};
        let revision=0,settings;
        const render=()=>flushSync(()=>root.render(<SettingsView key={revision} initialSection="general" snapshot={snapshot} settings={settings}
          avatarChoice={{kind:'default',index:0}}
          onChangeSettings={next=>{changes.push(next);settings=next;saveSettings(next);applyTheme(next);render();}}
          onChangeAvatar={blocked('avatar')}
          onReconnect={blocked('reconnect')} onReloadDaemon={blocked('reload')} projectCwd="/fixture/project" onOpenPlugins={blocked('plugins')} onBack={blocked('back')}
          openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
          onProviderCredentialChanged={blocked('credential')} onOpenAiAuthRefresh={async()=>{}}/>));
        const reset=()=>{
          settings={...loadSettings(),defaultCwd:'/fixture/project',defaultProjectMode:'project',defaultPermissionMode:'acceptEdits',
            defaultProvider:'cerebras',defaultModel:'fixture-provider/an-extremely-long-model-name-that-must-not-stretch-the-settings-card'};
          Object.assign(settingsCache,{providers,providersError:null,storedKeys:['CEREBRAS_API_KEY'],compatBaseUrl:null,localBaseUrls:{},
            grokAccount:null,openaiAccount:null,grokBusy:false,openaiBusy:false});
          revision++;render();
        };
        // Exercise the SSH picker wrapper and production Select without a host,
        // connection, remote task switch, or daemon transport.
        const showSsh=()=>flushSync(()=>root.render(<div className="settings-app" style={{display:'block',height:'100%'}}>
          <div className="settings-scroll" style={{padding:24}}><h1 className="settings-heading">SSH picker fixture</h1>
            <fieldset className="ssh-session-picker"><legend>Remote task</legend>
              <Select ariaLabel="Remote SSH task" value="long" options={[
                {value:'long',label:'An exceptionally long task title that must stay bounded · remote-workspace-with-a-long-name'},
                {value:'short',label:'Second task · workspace'},
              ]} onChange={blocked('remoteTaskSwitch')}/>
            </fieldset>
          </div></div>));
        const rect=node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
        const trigger=node=>{
          const style=getComputedStyle(node),icon=[...node.querySelectorAll('svg,.ui-icon')].find(icon=>icon.getBoundingClientRect().width>0);
          return{label:node.getAttribute('aria-label')||node.textContent.trim(),ariaLabel:node.getAttribute('aria-label'),kind:node.classList.contains('select-trigger')?'select':'other',bounds:rect(node),
            style:{background:style.backgroundColor,color:style.color,borderColor:style.borderTopColor,borderWidth:style.borderTopWidth,
              borderStyle:style.borderTopStyle,radius:style.borderRadius,padding:style.padding,fontSize:style.fontSize,
              fontFamily:style.fontFamily,lineHeight:style.lineHeight,fontWeight:style.fontWeight},
            icon:icon?rect(icon):null};
        };
        const state=()=>({triggers:[...document.querySelectorAll('.settings-scroll .select-trigger,.settings-scroll .mp-trigger,.settings-scroll .tka-select')].map(trigger),
          overflow:document.documentElement.scrollWidth>innerWidth+1||document.querySelector('.settings-scroll').scrollWidth>document.querySelector('.settings-scroll').clientWidth+1,
          changes:changes.length,restarts,mutations:[...mutations],microphone,audioContexts,statusReads,errors:[...errors],
          whisperStorage:localStorage.getItem('agenc-desktop:whisper-config:v1')});
        const point=(selector,text)=>{
          const node=[...document.querySelectorAll(selector)].find(node=>text===undefined||node.textContent.trim()===text);
          if(!node)throw Error('Missing '+selector+' / '+text);
          node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
        };
        const menu=()=>{
          const node=document.querySelector('.select-menu');if(!node)return null;
          const selected=node.querySelector('[aria-selected="true"]'),focused=document.activeElement;
          return{bounds:rect(node),scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,scrollTop:node.scrollTop,
            optionCount:node.querySelectorAll('[role="option"]').length,selected:selected?.textContent.trim(),
            focused:(focused?.querySelector('.select-option-label')??focused)?.textContent.trim(),focusedBounds:focused&&node.contains(focused)?rect(focused):null,
            options:[...node.querySelectorAll('[role="option"]')].map(option=>({text:option.textContent.trim(),bounds:rect(option)}))};
        };
        window.fixture={reset,showSsh,state,point,menu};reset();
      `, resolveDir: repo, loader: "jsx", sourcefile: "settings-selectors-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.SETTINGS_SELECTORS_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1100,height:1000,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];let permissions=0;
        win.webContents.session.setPermissionRequestHandler((_owner,_permission,respond)=>{permissions++;respond(false)});
        win.webContents.session.setPermissionCheckHandler(()=>false);
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true).catch(error=>{throw Error(String(error)+' while evaluating '+source)});
        const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms??55));
        const click=async(selector,text)=>{const point=await js('return window.fixture.point('+JSON.stringify(selector)+','+JSON.stringify(text)+');');
          win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await pause();};
        const press=async key=>{win.webContents.sendInputEvent({type:'keyDown',keyCode:key});
          if(key==='Return')win.webContents.sendInputEvent({type:'char',keyCode:'\r'});
          win.webContents.sendInputEvent({type:'keyUp',keyCode:key});await pause();};
        const settledMenu=async()=>{await js('return Promise.all(document.querySelector(".select-menu")?.getAnimations({subtree:true}).filter(animation=>animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))??[]);');return js('return window.fixture.menu();');};
        const capture=async name=>{if(process.env.SETTINGS_SELECTORS_CAPTURES)await fs.writeFile(path.join(process.env.SETTINGS_SELECTORS_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG());};
        try{
          await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.loadFile(process.env.SETTINGS_SELECTORS_HTML);await pause(120);
          const appearances=[],menus=[];
          for(const width of [1100,700])for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,1000);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';window.fixture.reset();');await pause();
            await click('.settings-nav button','Providers');
            const reference=await js('return window.fixture.state();');
            for(const section of ['General','Appearance','Profile','Connections','Whisper']){
              await click('.settings-nav button',section);await pause();
              const state=await js('return window.fixture.state();');appearances.push({width,theme,section,reference,state});
              if(process.env.SETTINGS_SELECTORS_CAPTURES&&(theme===''||theme==='theme-dark'))await capture(section.toLowerCase()+'-'+(theme||'light')+'-'+width);
              for(const trigger of state.triggers.filter(trigger=>trigger.kind==='select')){
                await click(trigger.ariaLabel?'.select-trigger[aria-label='+JSON.stringify(trigger.ariaLabel)+']':'.select-trigger');
                const menu=await settledMenu();
                await press('Escape');
                menus.push({width,theme,label:trigger.label,menu,closed:await js('return !document.querySelector(".select-menu");'),
                  restored:await js('return document.activeElement?.getAttribute("aria-label")||document.activeElement?.textContent.trim();'),state:await js('return window.fixture.state();')});
              }
            }
            await js('window.fixture.showSsh();');await pause();
            appearances.push({width,theme,section:'SSH',reference,state:await js('return window.fixture.state();')});
            await click('.select-trigger');const menu=await settledMenu();await press('Escape');
            menus.push({width,theme,label:'Remote SSH task',menu,closed:await js('return !document.querySelector(".select-menu");'),
              restored:await js('return document.activeElement?.getAttribute("aria-label");'),state:await js('return window.fixture.state();')});
          }
          const outsideCaret=await js('document.querySelector(".settings-app").classList.remove("settings-app");const trigger=document.querySelector(".select-trigger");return{originalVisible:trigger.querySelector(".chevron").getBoundingClientRect().width>0,settingsHidden:getComputedStyle(trigger.querySelector(".select-settings-chevron")).display==="none"};');
          // The production language list is long enough to exercise capped scrolling.
          await js('window.fixture.reset();');await pause();await click('.settings-nav button','Whisper');await pause();
          await click('.select-trigger[aria-label="Whisper language"]');
          await press('End');const lastLanguage=await js('return window.fixture.menu();');
          await press('Home');const firstLanguage=await js('return window.fixture.menu();');
          await press('Down');const nextLanguage=await js('return window.fixture.menu();');
          await press('Up');const previousLanguage=await js('return window.fixture.menu();');
          await click('.settings-heading');const outsideClosed=await js('return !document.querySelector(".select-menu");');
          await click('.settings-nav button','General');await click('.select-trigger[aria-label="New sessions"]');
          await press('End');await press('Return');
          const selected=await js('return {state:window.fixture.state(),text:document.querySelector(".select-trigger .select-label").textContent,focused:document.activeElement?.getAttribute("aria-label"),closed:!document.querySelector(".select-menu")};');
          await click('.settings-nav button','Appearance');
          const cursorStyles=[];
          for(const label of ['Soft pill','Fluid beam','Glass block','Soft I-beam','Gliding underline']){
            await click('.select-trigger[aria-label="Writing cursor"]');
            await click('.select-menu [role="option"]',label);
            cursorStyles.push(await js('return {label:[...document.querySelectorAll(".select-trigger")].find(node=>node.getAttribute("aria-label")==="Writing cursor").textContent.trim(),saved:localStorage.getItem("agenc-desktop:caret-style"),applied:document.documentElement.dataset.caretStyle};'));
          }
          const goalCosts=[];
          for(const theme of ['theme-dark','theme-dark theme-glass']){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');
            const readGoalCost=()=>js('return {checked:document.querySelector(\'[role="switch"][aria-label="Show cost in Goals"]\').getAttribute("aria-checked"),saved:localStorage.getItem("agenc-desktop:show-cost-in-goals")};');
            const initial=await readGoalCost();
            await click('[role="switch"][aria-label="Show cost in Goals"]');
            const enabled=await readGoalCost();
            await js('window.fixture.reset();');await click('.settings-nav button','Appearance');
            const reloadedOn=await readGoalCost();
            await click('[role="switch"][aria-label="Show cost in Goals"]');
            await js('window.fixture.reset();');await click('.settings-nav button','Appearance');
            goalCosts.push({theme,initial,enabled,reloadedOn,reloadedOff:await readGoalCost()});
          }
          // Restart must remain reachable without a key-removal or server-change banner.
          await click('.settings-nav button','Providers');
          const beforeRestart=await js('return window.fixture.state().restarts;');
          await click('button','Restart daemon');await pause(100);
          const afterRestart=await js('return window.fixture.state().restarts;');
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify({appearances,menus,outsideCaret,lastLanguage,firstLanguage,nextLanguage,previousLanguage,outsideClosed,selected,cursorStyles,goalCosts,beforeRestart,afterRestart,network,errors,permissions}),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", SETTINGS_SELECTORS_PROFILE: join(directory, "profile"),
        SETTINGS_SELECTORS_HTML: join(directory, "index.html"), SETTINGS_SELECTORS_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); }, 55_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Settings selectors exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    if (captures) {
      await writeFile(join(captures, "results.json"), JSON.stringify(result, null, 2));
      console.log(`Settings selector screenshots: ${captures}`);
    }
    expect(result.appearances).toHaveLength(48);
    expect(result.menus).toHaveLength(96);
    expect(result.cursorStyles).toEqual([
      {label:'Soft pill',saved:'pill',applied:'pill'},
      {label:'Fluid beam',saved:'liquid',applied:'liquid'},
      {label:'Glass block',saved:'block',applied:'block'},
      {label:'Soft I-beam',saved:'ibeam',applied:'ibeam'},
      {label:'Gliding underline',saved:'underline',applied:'underline'},
    ]);
    expect(result.goalCosts).toHaveLength(2);
    for (const state of result.goalCosts) {
      expect(state.initial).toEqual({ checked: "false", saved: "0" });
      expect(state.enabled).toEqual({ checked: "true", saved: "1" });
      expect(state.reloadedOn).toEqual(state.enabled);
      expect(state.reloadedOff).toEqual(state.initial);
    }
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.permissions).toBe(0);
    expect(result.beforeRestart).toBe(0);
    expect(result.afterRestart).toBe(1);
    expect(result.outsideCaret).toEqual({ originalVisible: true, settingsHidden: true });
    const noEffects = (state: { changes: number; mutations: unknown[]; microphone: number; audioContexts: number; errors: unknown[]; whisperStorage: unknown }): void => {
      expect(state.mutations).toEqual([]);
      expect(state.microphone).toBe(0);
      expect(state.audioContexts).toBe(0);
      expect(state.errors).toEqual([]);
      expect(state.whisperStorage).toBeNull();
    };
    for (const { width, theme, section, reference, state } of result.appearances) {
      const context = JSON.stringify({ width, theme, section });
      expect(state.triggers, context).toHaveLength(section === "Whisper" ? 7 : ["General", "Profile", "Appearance"].includes(section) ? 2 : section === "Connections" ? 0 : 1);
      expect(state.overflow, context).toBe(false);
      expect(reference.overflow, context).toBe(false);
      expect(state.changes, context).toBe(0);
      noEffects(state);
      const provider = reference.triggers[0];
      expect(provider.style.fontSize, context).toBe("12.5px");
      expect(provider.style.radius, context).toBe("6px");
      expect(provider.style.padding, context).toBe("7px 11px");
      expect(provider.style.borderWidth, context).toBe("1px");
      // Sizes are compared to half a pixel: zoomed offscreen layout rounds to
      // 1/64 px and lands 0.05 px either side from run to run, while a real
      // design change moves a control by a pixel or more.
      for (const trigger of [...state.triggers, ...reference.triggers]) {
        const label = `${context} ${trigger.label}`;
        expect(trigger.style, label).toEqual(provider.style);
        expect(trigger.bounds.height, label).toBeCloseTo(provider.bounds.height, 0);
        expect(trigger.bounds.width, label).toBeLessThanOrEqual(260.5);
        expect(trigger.bounds.left, label).toBeGreaterThanOrEqual(0);
        expect(trigger.bounds.right, label).toBeLessThanOrEqual(width + 1);
        expect(trigger.icon?.width, label).toBeCloseTo(11, 0);
        expect(trigger.icon?.height, label).toBeCloseTo(11, 0);
      }
    }
    for (const { width, theme, label, menu, closed, restored, state } of result.menus) {
      const context = JSON.stringify({ width, theme, label });
      expect(menu, context).not.toBeNull();
      expect(menu.bounds.left, context).toBeGreaterThanOrEqual(0);
      expect(menu.bounds.right, context).toBeLessThanOrEqual(width + 1);
      expect(menu.bounds.top, context).toBeGreaterThanOrEqual(0);
      expect(menu.bounds.bottom, context).toBeLessThanOrEqual(1001);
      expect(menu.optionCount, context).toBeGreaterThanOrEqual(2);
      expect(closed, context).toBe(true);
      expect(restored, context).toBe(label);
      expect(state.changes, context).toBe(0);
      noEffects(state);
    }
    expect(result.lastLanguage.scrollHeight).toBeGreaterThan(result.lastLanguage.clientHeight);
    expect(result.lastLanguage.scrollTop).toBeGreaterThan(0);
    expect(result.lastLanguage.focused).toBe("Turkish");
    expect(result.lastLanguage.focusedBounds.bottom).toBeLessThanOrEqual(result.lastLanguage.bounds.bottom + 1);
    expect(result.firstLanguage.focused).toContain("Auto");
    expect(result.firstLanguage.scrollTop).toBe(0);
    expect(result.nextLanguage.focused).toBe("English");
    expect(result.previousLanguage.focused).toBe(result.firstLanguage.focused);
    expect(result.outsideClosed).toBe(true);
    expect(result.selected.text).toBe("No project");
    expect(result.selected.focused).toBe("New sessions");
    expect(result.selected.closed).toBe(true);
    expect(result.selected.state.changes).toBe(1);
    expect(result.selected.state.statusReads).toBeGreaterThan(0);
    noEffects(result.selected.state);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 65_000);
