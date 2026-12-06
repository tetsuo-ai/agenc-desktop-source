import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("widens only the app sidebar, preserves compact and Settings widths, and restores after collapse", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-sidebar-width-"));
  const captures = process.env.AGENC_SIDEBAR_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-sidebar-captures-")) : "";
  try {
    await build({
      stdin: { contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {Sidebar} from './src/renderer/src/components/Sidebar.tsx';
        import {SettingsView} from './src/renderer/src/components/SettingsView.tsx';
        import {loadSettings} from './src/renderer/src/settings.ts';
        import {settingsCache} from './src/renderer/src/settingsData.ts';
        import {avatarSrc} from './src/renderer/src/avatar.ts';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root')),noop=()=>{};
        window.agenc={platform:'darwin',onGrokOauthProgress:()=>noop,onWindowFullscreen:()=>noop,windowFullscreen:async()=>false,
          providerStatus:async()=>[],providerKeys:async()=>[],configGet:async()=>'',openaiAuthMode:async()=>null,
          setWindowButtonVisibility:async()=>{},setMenuShortcuts:async()=>{},setNativeTheme:async()=>{},setZoomFactor:async()=>{}};
        localStorage.clear();
        const sessions=Array.from({length:3},(_,index)=>({sessionId:'session-'+index,cwd:'/fixture/project',createdAt:new Date(Date.UTC(2026,0,index+1)).toISOString()}));
        const sessionMeta=Object.fromEntries(sessions.map(session=>[session.sessionId,{title:'A deliberately long session title that must truncate neatly without pushing the trailing options control outside the sidebar '+session.sessionId}]));
        const state={status:'connected',statusDetail:null,agencHome:'/fixture/agenc',homeDir:'/fixture',socketPath:'/fixture/daemon.sock',appVersion:'0.1.0-test',
          sessions,agents:[],providers:[],uptimeMs:1000,defaultProvider:'grok',defaultModel:'grok-4.6',activeTurns:[],pendingPermissions:[],pendingElicitations:[]};
        Object.assign(settingsCache,{providers:[],providersError:null,storedKeys:[],compatBaseUrl:null,localBaseUrls:{},grokAccount:null,openaiAccount:null});
        let hidden=false,settings=false;
        const render=()=>flushSync(()=>root.render(settings?<SettingsView initialSection="general" snapshot={state} settings={loadSettings()} appVersion="0.1.0-test"
          avatarChoice={{kind:'default',index:0}} onChangeSettings={noop} onChangeAvatar={noop}
          onReconnect={async()=>{}} onReloadDaemon={async()=>{}} projectCwd="/fixture/project" onOpenPlugins={noop} onBack={noop}
          openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0} onProviderCredentialChanged={noop} onOpenAiAuthRefresh={async()=>{}}/>
          :<div className={'app'+(hidden?' sidebar-hidden':'')}><Sidebar status="connected" activeSessionId="session-0" sessions={sessions} sessionMeta={sessionMeta}
            knownWorkspaces={['/fixture/project']} runningSessions={{}} attentionSessions={{}} avatarImage={avatarSrc({kind:'default',index:0})}
            onSelectSession={noop} onMetaChange={noop} onForkSession={noop} onOpenSettings={noop} onOpenPlugins={noop} pluginsActive={false} onOpenRoutines={noop} routinesActive={true}
            onOpenProfileSettings={noop} onTerminateSession={noop} onNewSession={noop} onNewSessionIn={noop}
            onToggleSidebar={()=>{hidden=true;render()}} searchActive={false} onOpenSearch={noop} onReconnect={noop}/>
            <main className="main"><button data-restore-sidebar onClick={()=>{hidden=false;render()}}>Restore sidebar</button></main></div>));
        const rect=node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right,width:r.width,height:r.height}};
        const settle=async()=>{
          let stable=0,expected=0;const deadline=performance.now()+1500;
          while(performance.now()<deadline){
            await new Promise(resolve=>requestAnimationFrame(resolve));
            expected=settings?(innerWidth<=700?200:292):hidden?0:innerWidth<=1050?286:376;
            const node=document.querySelector('.sidebar');
            stable=node.getBoundingClientRect().width===expected?stable+1:0;
            if(stable>=2)return;
          }
          throw Error('Sidebar did not settle at '+expected+'px; measured '+document.querySelector('.sidebar').getBoundingClientRect().width);
        };
        const snap=()=>{
          const sidebar=document.querySelector('.sidebar'),style=getComputedStyle(sidebar);
          const header=document.querySelector('.side-header'),actions=document.querySelector('.side-header-actions');
          return{sidebar:rect(sidebar),main:rect(document.querySelector('main')),hidden:document.querySelector('.app').classList.contains('sidebar-hidden'),
            opacity:style.opacity,pointerEvents:style.pointerEvents,overflow:document.documentElement.scrollWidth>innerWidth+1,
            headerGap:header&&actions?rect(header).right-rect(actions).right:null,
            primary:[...document.querySelectorAll('.side-primary-item')].map(node=>({box:rect(node),radius:getComputedStyle(node).borderRadius,iconLeft:rect(node.querySelector('svg')).left})),
            rows:[...document.querySelectorAll('.session-item')].map(row=>{
              const label=row.querySelector('.session-item-main .label'),menu=row.querySelector('.session-menu-btn'),s=getComputedStyle(label);
              return{row:rect(row),label:rect(label),menu:rect(menu),whiteSpace:s.whiteSpace,textOverflow:s.textOverflow,
                truncated:label.scrollWidth>label.clientWidth,menuRightGap:rect(row).right-rect(menu).right};
            })};
        };
        window.fixture={settle,snap,app:()=>{settings=false;hidden=false;render()},settings:()=>{settings=true;render()},
          point:selector=>{const node=document.querySelector(selector);if(!node)throw Error('Missing '+selector);const r=node.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}}};
        render();
      `, resolveDir: repo, loader: "jsx", sourcefile: "sidebar-width-fixture.jsx" },
      bundle: true, format: "iife", platform: "browser", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.SIDEBAR_WIDTH_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1440,height:1000,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
        const settle=()=>js('await window.fixture.settle();');
        const click=async selector=>{const point=await js('return window.fixture.point('+JSON.stringify(selector)+');');
          win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await settle();};
        try{
          await win.loadFile(process.env.SIDEBAR_WIDTH_HTML);await js('await document.fonts.ready;');const results=[];
          for(const width of [1440,1100,1050,900,700])for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,1000);await js('document.documentElement.className='+JSON.stringify('platform-mac '+theme)+';window.fixture.app();');await settle();
            const open=await js('return window.fixture.snap();');
            if(process.env.CAPTURES&&width===1440)await fs.writeFile(path.join(process.env.CAPTURES,(theme.replaceAll(' ','-')||'light')+'.png'),(await win.webContents.capturePage()).toPNG());
            await click('[aria-label="Hide the sidebar"]');const hidden=await js('return window.fixture.snap();');
            await click('[data-restore-sidebar]');const restored=await js('return window.fixture.snap();');
            await js('window.fixture.settings();');await settle();const settings=await js('return window.fixture.snap();');
            results.push({width,theme,open,hidden,restored,settings});
          }
          process.stdout.write('RESULT:'+JSON.stringify({results,network,errors}));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: {
        PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        CAPTURES: captures, SIDEBAR_WIDTH_PROFILE: join(directory, "profile"), SIDEBAR_WIDTH_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Sidebar width timed out: ${stderr}`)); }, 35_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Sidebar width exited ${code}: ${stderr}`)); });
    });
    if(captures)console.log("Sidebar screenshots: "+captures);
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    expect(result.results).toHaveLength(20);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    for (const { width, theme, open, hidden, restored, settings } of result.results) {
      const context = JSON.stringify({ width, theme });
      const expected = width > 1050 ? 376 : 286;
      for (const state of [open, restored]) {
        expect(state.sidebar.width, context).toBe(expected);
        expect(state.hidden, context).toBe(false);
        expect(state.rows, context).toHaveLength(3);
        expect(state.primary, context).toHaveLength(3);
        for (const item of state.primary) {
          expect(item.box.left, context).toBeCloseTo(state.sidebar.left, 0);
          expect(item.box.right, context).toBeCloseTo(state.sidebar.right, 0);
          expect(item.radius, context).toBe("0px");
          expect(item.iconLeft - state.sidebar.left, context).toBe(21);
        }
        expect(state.headerGap, context).toBe(4);
        for (const row of state.rows) {
          expect(row.whiteSpace, context).toBe("nowrap");
          expect(row.textOverflow, context).toBe("ellipsis");
          expect(row.truncated, context).toBe(true);
          // The existing hover-only options button overlays the end of the
          // title lane at rest; widening must preserve both inside the row.
          expect(row.label.right, context).toBeLessThanOrEqual(row.row.right);
          expect(row.row.left, context).toBeCloseTo(state.sidebar.left, 0);
          expect(row.row.right, context).toBeCloseTo(state.sidebar.right, 0);
          expect(row.menuRightGap, context).toBe(14);
          expect(row.menu.right, context).toBeLessThanOrEqual(state.sidebar.right);
        }
        expect(new Set(state.rows.map((row: { menu: { right: number } }) => row.menu.right)).size, context).toBe(1);
      }
      expect(hidden.sidebar.width, context).toBe(0);
      expect(hidden.hidden, context).toBe(true);
      expect(hidden.opacity, context).toBe("0");
      expect(hidden.pointerEvents, context).toBe("none");
      expect(hidden.main.width, context).toBeCloseTo(open.main.width + expected, 1);
      expect(settings.sidebar.width, context).toBe(width <= 700 ? 200 : 292);
      for (const state of [open, hidden, restored, settings]) {
        expect(state.overflow, context).toBe(false);
        expect(state.main.left, context).toBeGreaterThanOrEqual(state.sidebar.right);
        expect(state.main.right, context).toBeLessThanOrEqual(width + 1);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);
