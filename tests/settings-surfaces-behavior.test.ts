import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps all Settings cards rectangular without clipping menus or changing round controls", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-settings-surfaces-"));
  const captures = process.env.AGENC_SETTINGS_SURFACES_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-settings-surfaces-captures-")) : "";
  try {
    await build({
      stdin: { contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {SettingsView} from './src/renderer/src/components/SettingsView.tsx';
        import {loadSettings} from './src/renderer/src/settings.ts';
        import {settingsCache} from './src/renderer/src/settingsData.ts';
        import {initialProviderBalance} from './src/shared/providerBalance.ts';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root'));
        const providers=[{provider:'cerebras',usable:true,keyEnvVar:'CEREBRAS_API_KEY',keyStatus:'api-key'}];
        const snapshot={status:'connected',statusDetail:null,agencHome:'/fixture/agenc',homeDir:'/fixture',socketPath:'/fixture/daemon.sock',
          appVersion:'0.1.0-test',sessions:[],agents:[],providers,uptimeMs:123000,defaultProvider:'cerebras',defaultModel:'qwen-3.8-27b',
          activeTurns:[],pendingPermissions:[],pendingElicitations:[]};
        const update={revision:1,status:'available',currentVersion:'0.1.0-test',availableVersion:'0.1.1',releaseNotes:'Fixture release notes. No download is performed.',
          releaseDate:'2026-09-06T10:00:00.000Z',checkedAt:null,progress:null,message:null,canCheck:true,canDownload:true,canInstall:false};
        const mutations=[];
        const blocked=name=>async()=>{mutations.push(name);throw Error('Unexpected fixture mutation: '+name)};
        window.agenc={platform:'darwin',onGrokOauthProgress:()=>()=>{},onWindowFullscreen:()=>()=>{},windowFullscreen:async()=>false,
          setWindowButtonVisibility:async()=>{},setNativeTheme:async()=>{},setZoomFactor:async()=>{},setMenuShortcuts:async()=>{},
          providerStatus:async()=>providers,providerKeys:async()=>['CEREBRAS_API_KEY'],configGet:async()=>'',openaiAuthMode:async()=>null,
          providerAuthState:async provider=>({provider,preference:'auto',effectiveMode:null,available:{oauth:false,apiKey:false},appliesTo:'new-sessions'}),
          providerBalance:async provider=>initialProviderBalance(provider),
          probeLocalModels:async provider=>provider==='cerebras'?{ok:true,models:['qwen-3.8-27b','gpt-oss-120b']}
            :{ok:false,models:[],error:'Fixture has no local server'},
          gitConfig:async()=>({name:'Fixture',email:'fixture@example.test'}),githubStatus:async()=>({installed:true,account:'fixture'}),
          pickDirectory:blocked('pickDirectory'),pickImage:blocked('pickImage'),openExternal:blocked('openExternal'),
          openConfigFile:blocked('openConfigFile'),openConfigFolder:blocked('openConfigFolder'),revealFolder:blocked('revealFolder'),validateConfig:blocked('validateConfig'),
          marketConnection:async()=>({saved:null,environment:null}),marketSetConnection:blocked('marketSetConnection'),marketRemoveConnection:blocked('marketRemoveConnection')};
        let revision=0,settings;
        const reset=()=>{
          settings={...loadSettings(),defaultCwd:'/fixture/project'};
          Object.assign(settingsCache,{providers,providersError:null,storedKeys:['CEREBRAS_API_KEY'],compatBaseUrl:null,localBaseUrls:{},git:null,gitError:null,github:null,githubError:null,
            grokAccount:null,openaiAccount:null,grokBusy:false,openaiBusy:false});
          flushSync(()=>root.render(<SettingsView key={++revision} initialSection="general" snapshot={snapshot} settings={settings}
            appVersion="0.1.0-test" appUpdate={update} appUpdateBusy={null} appUpdateError={null}
            onCheckAppUpdate={blocked('checkUpdate')} onDownloadAppUpdate={blocked('downloadUpdate')} onInstallAppUpdate={blocked('installUpdate')}
            avatarChoice={{kind:'default',index:0}}
            onChangeSettings={blocked('settings')} onChangeAvatar={blocked('avatar')}
            onReconnect={blocked('reconnect')} onReloadDaemon={blocked('reload')} projectCwd="/fixture/project" onOpenPlugins={blocked('plugins')} onBack={blocked('back')}
            openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
            onProviderCredentialChanged={blocked('credential')} onOpenAiAuthRefresh={async()=>{}}/>));
        };
        const cardsSelector='.settings-group,.advanced-card,.app-updates-body,.app-updates-release,.tka-card,.prov-card';
        const rect=node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
        const shown=node=>{const style=getComputedStyle(node);return !node.closest('[inert]')&&style.display!=='none'&&style.visibility!=='hidden'&&node.getBoundingClientRect().width>0};
        const snap=()=>{
          const scroll=document.querySelector('.settings-scroll');
          const cards=[...scroll.querySelectorAll(cardsSelector)].map(node=>{
            const style=getComputedStyle(node);
            return {classes:node.className,...rect(node),radius:[style.borderTopLeftRadius,style.borderTopRightRadius,style.borderBottomRightRadius,style.borderBottomLeftRadius],
              borders:[style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth],borderStyle:style.borderTopStyle,borderColor:style.borderTopColor,
              background:style.backgroundColor,shadow:style.boxShadow,overflow:[style.overflowX,style.overflowY]};
          });
          const circles=[...scroll.querySelectorAll('.switch,.switch .knob,.status-dot,.prov-dot')].filter(shown).map(node=>({classes:node.className,...rect(node),radius:getComputedStyle(node).borderRadius}));
          const controls=[...scroll.querySelectorAll('button,input')].filter(shown);
          const goalFields=[...scroll.querySelectorAll('.setting-number')].filter(shown).map(node=>{
            const input=node.querySelector('input'),unit=node.querySelector('span');
            return {input:{...rect(input),textAlign:getComputedStyle(input).textAlign},unit:rect(unit)};
          });
          const nav=document.querySelector('.settings-nav'),active=nav.querySelector('[aria-current="page"]'),activeStyle=getComputedStyle(active);
          return {navigation:{bounds:rect(nav),active:rect(active),radius:activeStyle.borderRadius,shadow:activeStyle.boxShadow,filter:activeStyle.filter},heading:document.querySelector('.settings-heading')?.textContent,cards,circles,goalFields,
            overflow:document.documentElement.scrollWidth>innerWidth+1||scroll.scrollWidth>scroll.clientWidth+1,
            offscreen:controls.filter(node=>{const r=rect(node);return r.left<-.5||r.right>innerWidth+.5}).map(node=>node.getAttribute('aria-label')??node.textContent.trim()),
            hosted:!!document.querySelector('.tka-card .tka-credits'),
            provider:document.querySelector('[data-provider="cerebras"]')?.className,
            disclosure:document.querySelector('[data-provider="cerebras"] .prov-card-disclosure')?{...rect(document.querySelector('[data-provider="cerebras"] .prov-card-disclosure')),
              overflow:getComputedStyle(document.querySelector('[data-provider="cerebras"] .prov-card-disclosure')).overflow,
              transition:getComputedStyle(document.querySelector('[data-provider="cerebras"] .prov-card-disclosure')).transitionProperty}:null,
            mutations:[...mutations]};
        };
        const point=(selector,text)=>{
          const node=[...document.querySelectorAll(selector)].find(node=>text===undefined||node.textContent.trim()===text);
          if(!node)throw Error('Missing '+selector+' / '+text);
          node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
        };
        const menu=()=>{
          const node=document.querySelector('[role="listbox"]');if(!node)return null;
          return {bounds:rect(node),options:[...node.querySelectorAll('[role="option"]')].map(option=>{
            const r=rect(option),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
            return{text:option.textContent.trim(),hit:hit===option||option.contains(hit)};
          })};
        };
        window.fixture={reset,snap,point,menu};reset();
      `, resolveDir: repo, loader: "jsx", sourcefile: "settings-surfaces-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.SETTINGS_SURFACES_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1100,height:1000,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms??85));
        const click=async(selector,text)=>{const point=await js('return window.fixture.point('+JSON.stringify(selector)+','+JSON.stringify(text)+');');
          win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await pause();};
        const capture=async name=>{if(process.env.SETTINGS_SURFACES_CAPTURES)await fs.writeFile(path.join(process.env.SETTINGS_SURFACES_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG());};
        try{
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await win.loadFile(process.env.SETTINGS_SURFACES_HTML);await pause();const appearances=[],menus=[];
          for(const width of [1100,700])for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,1000);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';window.fixture.reset();');await pause();
            for(const section of ['General','Profile','Providers','Appearance','Shortcuts','Git','Market','Advanced','About']){
              await click('.settings-nav button',section);
              const state=await js('return window.fixture.snap();');appearances.push({width,theme,section,state});
              const name=section.toLowerCase()+'-'+(theme||'light').replaceAll(' ','-')+'-'+width;
              if(width===1100&&(section==='General'||theme===''||theme==='theme-dark'))await capture(name);
              if(section==='General'){
                await click('[aria-label="New sessions"]');menus.push({width,theme,...await js('return window.fixture.menu();')});
                win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await pause();
              }
              if(section==='Providers'){
                await click('[data-provider="cerebras"] .prov-row');await pause(340);
                const expanded=await js('return window.fixture.snap();');appearances.push({width,theme,section:'Providers expanded',state:expanded});
                if(theme===''||theme==='theme-dark')await capture(name+'-expanded');
                await click('[data-provider="cerebras"] .prov-row');await pause(340);
                appearances.push({width,theme,section:'Providers collapsed',state:await js('return window.fixture.snap();')});
              }
            }
          }
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify({appearances,menus,network,errors}),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", SETTINGS_SURFACES_PROFILE: join(directory, "profile"),
        SETTINGS_SURFACES_HTML: join(directory, "index.html"), SETTINGS_SURFACES_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Settings surfaces timed out: ${stderr}`)); }, 55_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Settings surfaces exited ${code}: ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    if (captures) console.log(`Settings surfaces screenshots: ${captures}`);
    expect(result.appearances).toHaveLength(88);
    expect(result.menus).toHaveLength(8);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    for (const { width, theme, section, state } of result.appearances) {
      const context = JSON.stringify({ width, theme, section });
      expect(state.navigation.active.left, context).toBeCloseTo(state.navigation.bounds.left, 0);
      expect(state.navigation.active.right, context).toBeCloseTo(state.navigation.bounds.right, 0);
      expect(state.navigation, context).toMatchObject({ radius: "0px", shadow: "none", filter: "none" });
      expect(state.cards.length, context).toBeGreaterThan(0);
      expect(state.overflow, context).toBe(false);
      expect(state.offscreen, context).toEqual([]);
      expect(state.mutations, context).toEqual([]);
      for (const card of state.cards) {
        const description = `${context} ${card.classes}`;
        expect(card.radius, description).toEqual(["4px", "4px", "4px", "4px"]);
        expect(card.borders, description).toEqual(["1px", "1px", "1px", "1px"]);
        expect(card.borderStyle, description).toBe("solid");
        expect(card.borderColor, description).toBe("rgba(0, 0, 0, 0)");
        expect(card.background, description).not.toBe("rgba(0, 0, 0, 0)");
        expect(card.shadow, description).toBe("none");
        expect(card.overflow, description).toEqual(["visible", "visible"]);
        expect(card.left, description).toBeGreaterThanOrEqual(0);
        expect(card.right, description).toBeLessThanOrEqual(width + 1);
      }
      for (const circle of state.circles) {
        expect(parseFloat(circle.radius), `${context} ${circle.classes}`).toBeGreaterThanOrEqual(Math.min(circle.width, circle.height) / 2);
      }
      if (section === "General") {
        expect(state.cards.some((card: { classes: string }) => card.classes.includes("app-updates-body")), context).toBe(true);
        expect(state.cards.some((card: { classes: string }) => card.classes.includes("app-updates-release")), context).toBe(true);
        expect(state.circles.some((node: { classes: string }) => node.classes.includes("knob")), context).toBe(true);
        expect(state.goalFields, context).toHaveLength(2);
        const [spend, time] = state.goalFields;
        for (const edge of ["left", "right", "width"]) {
          expect(spend.input[edge], `${context} goal input ${edge}`).toBeCloseTo(time.input[edge], 1);
        }
        expect(spend.unit.left, `${context} goal unit alignment`).toBeCloseTo(time.unit.left, 1);
        for (const { input, unit } of state.goalFields) {
          expect(input.textAlign, `${context} centered goal value`).toBe("center");
          // Zoomed layout rounds to 1/64 px, so an 80 px box can measure 79.95.
          expect(input.width, `${context} compact goal input`).toBeCloseTo(80, 0);
          expect(input.height, `${context} goal input height`).toBeCloseTo(34, 1);
          expect(input.top + input.height / 2, `${context} goal unit vertical alignment`).toBeCloseTo(unit.top + unit.height / 2, 1);
        }
      }
      if (section === "Profile") {
        // No AgenC account: the token activity card shows this device's usage and no hosted credits.
        expect(state.hosted, context).toBe(false);
        expect(state.cards.some((card: { classes: string }) => card.classes.includes("tka-card")), context).toBe(true);
      }
      if (section === "Providers expanded") {
        expect(state.provider, context).toContain("open");
        expect(state.disclosure.height, context).toBeGreaterThan(100);
        expect(state.disclosure.overflow, context).toBe("clip");
        expect(state.disclosure.transition, context).toContain("height");
      }
      if (section === "Providers collapsed") {
        expect(state.provider, context).not.toContain("open");
        expect(state.disclosure.height, context).toBe(0);
      }
    }
    for (const menu of result.menus) {
      expect(menu.options).toHaveLength(2);
      expect(menu.options.every((option: { hit: boolean }) => option.hit), JSON.stringify(menu)).toBe(true);
      expect(menu.bounds.left).toBeGreaterThanOrEqual(0);
      expect(menu.bounds.right).toBeLessThanOrEqual(menu.width);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 65_000);
