import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// The search at the top of the Settings nav, driven with real key events
// (sendInputEvent) in the real components and stylesheets, on a fixture bridge.
it("finds a setting from the Settings nav by keyboard and opens it on its row", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-settings-search-"));
  const captures = process.env.AGENC_SETTINGS_SEARCH_CAPTURES ?? "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {SettingsView} from './src/renderer/src/components/SettingsView.tsx';
      import {loadSettings} from './src/renderer/src/settings.ts';
      import {settingsCache} from './src/renderer/src/settingsData.ts';
      import './src/renderer/styles.css';
      import './src/renderer/motion.css';
      import './src/renderer/src/look/tokens.css';
      import './src/renderer/src/look/composer.css';
      import './src/renderer/src/look/frame.css';
      import './src/renderer/src/look/keyboard.css';
      const root=createRoot(document.getElementById('root'));
      const snapshot={status:'connected',statusDetail:null,agencHome:'/fixture/agenc',homeDir:'/fixture',socketPath:'/fixture/daemon.sock',
        appVersion:'0.1.0-test',sessions:[],agents:[],providers:[],uptimeMs:1,defaultProvider:'grok',defaultModel:'grok-4.6',
        activeTurns:[],pendingPermissions:[],pendingElicitations:[]};
      const project={root:'/fixture/project',branch:'main',dirtyFiles:0,branches:['main'],remotes:[],identity:{name:'Fixture',email:'fixture@example.test'},
        localIdentity:{name:null,email:null},configured:true,revision:'1',
        preferences:{version:1,workspaceMode:'current',baseRef:'',branchPrefix:'agenc/',commitStyle:'repository',verificationCommands:[],prMode:'draft',mergeMethod:'squash'}};
      const pending=()=>new Promise(()=>{});
      let revision=0,settings,changes=[],projectMode='loaded';
      // No speech engine here, so the nav has no Whisper.
      const known={platform:'darwin',timeline:true,whisper:undefined,setMenuShortcuts:async()=>{},setNativeTheme:async()=>{},
        gitWorkflowGet:async()=>projectMode==='loaded'?project:pending(),gitPanelStatus:async()=>({setup:{script:null}})};
      // Anything else the sections ask for waits forever; subscriptions hand back a no-op.
      window.agenc=new Proxy(known,{get:(target,name)=>name in target?target[name]:typeof name==='string'&&/^on[A-Z]/.test(name)?()=>()=>{}:()=>pending()});
      const render=section=>flushSync(()=>root.render(<SettingsView key={revision} initialSection={section} snapshot={snapshot} settings={settings}
        avatarChoice={{kind:'default',index:0}}
        onChangeSettings={next=>{settings=next;changes.push(next);render(section);}} onChangeAvatar={()=>{}}
        onReconnect={async()=>{}} onReloadDaemon={async()=>{}} projectCwd="/fixture/project" onOpenPlugins={()=>{}} onBack={()=>{}}
        openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
        onProviderCredentialChanged={()=>{}} onOpenAiAuthRefresh={async()=>{}}/>));
      const reset=(section='general',options={})=>{
        revision++;changes=[];settings={...loadSettings(),defaultCwd:'/fixture/project'};
        known.platform=options.platform??'darwin';projectMode=options.project??'loaded';
        Object.assign(settingsCache,{providers:[],providersError:null,storedKeys:[],compatBaseUrl:null,localBaseUrls:{},git:null,gitError:null,github:null,githubError:null,
          grokAccount:null,openaiAccount:null,grokBusy:false,openaiBusy:false});
        render(section);document.activeElement?.blur();getSelection().removeAllRanges();
      };
      const field=()=>document.querySelector('.settings-search input');
      const label=node=>node?.getAttribute('aria-label')??node?.tagName??null;
      const snap=()=>{
        const scroll=document.querySelector('.settings-scroll').getBoundingClientRect();
        const lit=[...document.querySelectorAll('[data-search-hit]')];
        const box=lit[0]?.getBoundingClientRect();
        const after=lit[0]?getComputedStyle(lit[0],'::after'):null;
        return {query:field().value,focus:label(document.activeElement),selection:[field().selectionStart,field().selectionEnd],
          results:[...document.querySelectorAll('.settings-search-result')].map(label),
          empty:document.querySelector('.settings-search-empty')?.textContent??null,
          status:document.querySelector('.settings-nav [role="status"]').textContent,
          nav:[...document.querySelectorAll('.settings-nav .side-item .label')].map(node=>node.textContent),
          heading:document.querySelector('.settings-scroll .settings-heading')?.textContent??null,
          lit:lit.map(node=>node.getAttribute('data-setting')),
          litInView:box?box.top>=scroll.top-1&&box.bottom<=scroll.bottom+1:null,
          hitAnimation:after?.animationName??null,hitOpacity:after?.opacity??null,
          sshTab:document.querySelector('#connections-tab-ssh')?.getAttribute('aria-selected')??null,
          lightMode:settings.defaultLightMode,changes:changes.length,
          folder:document.querySelector('[aria-label="Default project folder"]')?.value??null,
          region:getComputedStyle(document.querySelector('.settings-search')).getPropertyValue('-webkit-app-region')};
      };
      window.fixture={reset,snap,focus:selector=>document.querySelector(selector).focus()};
      reset();
    `, resolveDir: repo, loader: "jsx", sourcefile: "settings-search-fixture.jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac tl-motion tl-look"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.SETTINGS_SEARCH_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1100,height:800,show:false,paintWhenInitiallyHidden:true,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const errors=[];win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>cb({cancel:/^(https?|wss?):/i.test(request.url)}));
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const pause=(ms=90)=>new Promise(resolve=>setTimeout(resolve,ms));
        const snap=()=>js('return window.fixture.snap();');
        const capture=async name=>{if(process.env.SETTINGS_SEARCH_CAPTURES)await fs.writeFile(path.join(process.env.SETTINGS_SEARCH_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG());};
        const CHARS={Return:'\r',Space:' '};
        const key=async(keyCode,modifiers=[])=>{
          win.webContents.focus();
          win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});
          const text=CHARS[keyCode]??(keyCode.length===1?keyCode:null);
          if(text!==null&&!modifiers.includes('meta')&&!modifiers.includes('control'))win.webContents.sendInputEvent({type:'char',keyCode:text,modifiers});
          win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});await pause();
        };
        const type=async text=>{for(const ch of text)await key(ch===' '?'Space':ch);await pause(150);};
        const reset=async(section,options={})=>{await js('window.fixture.reset('+JSON.stringify(section)+','+JSON.stringify(options)+');');await pause(250);};
        try{
          await win.loadFile(process.env.SETTINGS_SEARCH_HTML);await pause(300);
          const result={};
          await reset('general');result.start=await snap();await capture('empty');
          await type('theme');result.typed=await snap();await capture('results');
          await key('Down');result.down=await snap();
          await key('Up');result.up=await snap();
          await key('Return');await pause(250);result.picked=await snap();await capture('picked');
          await key('x');result.retyped=await snap();
          await js('document.activeElement.blur();');await key('F',['meta']);result.find=await snap();
          await key('Escape');result.cleared=await snap();
          await type('zzqx');result.none=await snap();await capture('none');
          await key('Escape');
          await reset('general');await js('window.fixture.focus(\'[role="switch"][aria-label="Light mode"]\');');await key('Space');result.space=await snap();
          await reset('general');await js('window.fixture.focus(\'[aria-label="Default project folder"]\');');await type('ab');result.field=await snap();
          await reset('general');await type('mistral');await key('Return');await pause(400);result.provider=await snap();
          await reset('general');await type('ssh');await key('Return');await pause(400);result.ssh=await snap();
          await reset('general');await type('helius');result.marketTyped=await snap();await capture('market-results');await key('Return');await pause(400);result.market=await snap();await capture('market-picked');
          await reset('general',{project:'pending'});await type('branch prefix');await key('Return');await pause(400);result.underPending=await snap();
          await reset('general',{project:'loaded'});await type('branch prefix');await key('Return');await pause(600);result.underLoaded=await snap();
          await reset('general',{platform:'linux'});await key('F',['meta']);result.linuxMeta=await snap();await key('F',['control']);result.linuxCtrl=await snap();
          const dbg=win.webContents.debugger;dbg.attach('1.3');
          await dbg.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          await reset('general');await type('theme');await key('Return');await pause(250);result.reduced=await snap();
          await pause(2000);result.reducedLater=await snap();
          process.stdout.write('RESULT:'+JSON.stringify({...result,errors}));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", SETTINGS_SEARCH_PROFILE: join(directory, "profile"),
        SETTINGS_SEARCH_HTML: join(directory, "index.html"), SETTINGS_SEARCH_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Settings search timed out: ${stderr}`)); }, 60_000);
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Settings search exited ${code}: ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    const sections = ["Back to app", "General", "Profile", "Providers", "Connections", "Appearance", "Shortcuts", "Git", "Market", "Advanced", "About"];

    // The field sits under Back to app, and takes clicks in the macOS drag strip.
    expect(result.start).toMatchObject({ query: "", nav: sections, status: "", region: "no-drag" });
    // A character typed with nothing focused lands in the search; matches replace the sections.
    expect(result.typed).toMatchObject({ query: "theme", focus: "Search settings", nav: ["Back to app"], status: "3 settings" });
    expect(result.typed.results).toEqual(["App theme, Appearance", "Appearance", "Glass surfaces, Appearance"]);
    expect(result.down.focus).toBe("App theme, Appearance");
    expect(result.up.focus).toBe("Search settings");
    // Enter opens the section on the row, lights it in view and hands its control the focus.
    expect(result.picked).toMatchObject({ heading: "Appearance", lit: ["appearance.theme"], litInView: true, focus: "App theme",
      hitAnimation: "settings-search-hit", query: "theme" });
    // Typing from the row starts a new search.
    expect(result.retyped).toMatchObject({ query: "x", focus: "Search settings" });
    // Cmd+F focuses the search with its words selected; Escape clears it and the sections come back.
    expect(result.find).toMatchObject({ focus: "Search settings", selection: [0, 1] });
    expect(result.cleared).toMatchObject({ query: "", focus: "Search settings", nav: sections });
    expect(result.none).toMatchObject({ query: "zzqx", results: [], empty: "No settings match", status: "No settings match" });
    // Space presses the focused switch; a field keeps its own typing.
    expect(result.space).toMatchObject({ query: "", lightMode: !result.start.lightMode, changes: 1 });
    expect(result.field.query).toBe("");
    expect(result.field.folder).toBe("/fixture/projectab");
    // A provider past the short list, and a row in another tab, are opened and lit.
    expect(result.provider).toMatchObject({ heading: "Providers", lit: ["providers.provider-mistral"], litInView: true });
    expect(result.ssh).toMatchObject({ heading: "Connections", sshTab: "true", lit: ["connections.ssh"] });
    // Market's Solana connection comes first for a word for it, and opens lit.
    expect(result.marketTyped.results[0]).toBe("Solana connection, Market");
    expect(result.market).toMatchObject({ heading: "Market", lit: ["market.connection"], litInView: true });
    // A project row lands on the project's card while the project is not read, and on itself once it is.
    expect(result.underPending).toMatchObject({ heading: "Git", lit: ["git.project"] });
    expect(result.underLoaded).toMatchObject({ heading: "Git", lit: ["git.branchPrefix"], litInView: true });
    // Ctrl+F elsewhere than macOS; Cmd there is not the shortcut.
    expect(result.linuxMeta.focus).not.toBe("Search settings");
    expect(result.linuxCtrl.focus).toBe("Search settings");
    // Reduced motion: a still highlight, gone after the same time.
    expect(result.reduced).toMatchObject({ lit: ["appearance.theme"], hitAnimation: "none", hitOpacity: "1" });
    expect(result.reducedLater.lit).toEqual([]);
    expect(result.errors).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
