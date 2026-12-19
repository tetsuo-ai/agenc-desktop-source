import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// The real Settings > Appearance in an isolated Chromium profile, with a fake bridge that answers nothing. The fixture
// saves and applies a change the way App does, so the test sees what the person sees.
it("asks once, keeps everything on Cancel, and Reset puts Appearance and Code back at once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-appearance-reset-"));
  try {
    await build({
      stdin: { contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {SettingsView} from './src/renderer/src/components/SettingsView.tsx';
        import {APPEARANCE_DEFAULTS,loadSettings,saveSettings,applyTheme} from './src/renderer/src/settings.ts';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root'));
        const pending=()=>new Promise(()=>{});
        const known={platform:'darwin',timeline:true,whisper:undefined,setMenuShortcuts:async()=>{},setNativeTheme:async()=>{},setZoomFactor:async()=>{}};
        window.agenc=new Proxy(known,{get:(target,name)=>name in target?target[name]:typeof name==='string'&&/^on[A-Z]/.test(name)?()=>()=>{}:()=>pending()});
        const snapshot={appVersion:'0.0.0',sessions:[],providers:[],defaultProvider:'',connected:true};
        saveSettings({...loadSettings(),appTheme:'light',showCostInGoals:true,caretStyle:'block',uiFontSize:16,glassTheme:true,
          palette:'ocean',interfaceColors:'midnight',codeFontSize:15,codeLineNumbers:true,codeWrap:true,
          personName:'Ada',notifications:false,modifiedSend:true,goalMaxHours:3});
        let settings=loadSettings();applyTheme(settings);
        const changes=[];
        const render=()=>flushSync(()=>root.render(<SettingsView initialSection="appearance" snapshot={snapshot} settings={settings}
          avatarChoice={{kind:'default',index:0}}
          onChangeSettings={next=>{settings=next;changes.push(next);saveSettings(next);applyTheme(next);render();}} onChangeAvatar={()=>{}}
          onReconnect={async()=>{}} onReloadDaemon={async()=>{}} projectCwd={null} onOpenPlugins={()=>{}} onBack={()=>{}}
          openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
          onProviderCredentialChanged={()=>{}} onOpenAiAuthRefresh={async()=>{}}/>));
        render();
        const row=()=>document.querySelector('[data-setting="appearance.reset"]');
        const button=text=>[...row().querySelectorAll('button')].find(node=>node.textContent.trim()===text);
        const pick=keys=>Object.fromEntries(keys.map(key=>[key,settings[key]]));
        window.fixture={
          click:text=>{button(text).click();},
          focusAsk:()=>button('Reset to defaults…').focus(),
          snap:()=>{
            const html=document.documentElement,style=getComputedStyle(html);
            const box=row().getBoundingClientRect(),scroll=document.querySelector('.settings-scroll');
            const after=[...document.querySelectorAll('.settings-scroll [data-setting]')].map(node=>node.getAttribute('data-setting'));
            return {
              buttons:[...row().querySelectorAll('button')].map(node=>node.textContent.trim()),
              desc:row().querySelector('.setting-desc')?.textContent??null,
              focus:document.activeElement?.textContent?.trim()??null,
              last:after.at(-1),changes:changes.length,
              appearance:pick(Object.keys(APPEARANCE_DEFAULTS)),defaults:APPEARANCE_DEFAULTS,
              others:pick(['personName','notifications','modifiedSend','goalMaxHours']),
              stored:loadSettings(),
              drawn:{dark:html.classList.contains('theme-dark'),glass:html.classList.contains('theme-glass'),wrap:html.classList.contains('code-wrap'),
                linenos:html.classList.contains('code-linenos'),palette:html.dataset.palette,caret:html.dataset.caretStyle,
                codeFont:style.getPropertyValue('--code-font').trim(),switches:[...document.querySelectorAll('.settings-scroll [role="switch"]')].map(node=>[node.getAttribute('aria-label'),node.getAttribute('aria-checked')])},
              inside:box.right<=scroll.getBoundingClientRect().right+1,
            };
          },
        };
      `, resolveDir: repo, loader: "jsx", sourcefile: "appearance-reset-fixture.jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="platform-mac tl-look"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron');
      app.setPath('userData',process.env.APPEARANCE_RESET_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:900,height:800,show:false,paintWhenInitiallyHidden:true,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const errors=[];win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>cb({cancel:/^(https?|wss?):/i.test(request.url)}));
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const pause=(ms=120)=>new Promise(resolve=>setTimeout(resolve,ms));
        const snap=()=>js('return window.fixture.snap();');
        const click=async text=>{await js('window.fixture.click('+JSON.stringify(text)+');');await pause();};
        const key=async keyCode=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await pause();};
        try{
          await win.loadFile(process.env.APPEARANCE_RESET_HTML);await pause(400);
          const result={};
          result.start=await snap();
          await click('Reset to defaults…');result.asked=await snap();
          await click('Cancel');result.cancelled=await snap();
          await click('Reset to defaults…');await key('Escape');result.escaped=await snap();
          await click('Reset to defaults…');await click('Reset');result.reset=await snap();
          await click('Reset to defaults…');await click('Reset');result.again=await snap();
          process.stdout.write('RESULT:'+JSON.stringify({...result,errors}));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", APPEARANCE_RESET_PROFILE: join(directory, "profile"),
        APPEARANCE_RESET_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Appearance reset timed out: ${stderr}`)); }, 60_000);
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Appearance reset exited ${code}: ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    const changed = { appTheme: "light", showCostInGoals: true, caretStyle: "block", uiFontSize: 16, glassTheme: true,
      palette: "ocean", interfaceColors: "midnight", codeFontSize: 15, codeLineNumbers: true, codeWrap: true };
    const others = { personName: "Ada", notifications: false, modifiedSend: true, goalMaxHours: 3 };

    // The row is the last of Appearance, inside the pane, and starts as one button.
    expect(result.start).toMatchObject({ last: "appearance.reset", buttons: ["Reset to defaults…"], appearance: changed, others, changes: 0, inside: true });
    expect(result.start.drawn).toMatchObject({ dark: false, glass: true, wrap: true, linenos: true, palette: "ocean", caret: "block", codeFont: "15px" });
    // The first press only asks, once, and hands the focus to Cancel.
    expect(result.asked).toMatchObject({ buttons: ["Cancel", "Reset"], focus: "Cancel", changes: 0, appearance: changed });
    expect(result.asked.desc).toContain("Your other settings stay as they are");
    // Cancel and Escape change nothing and give the focus back to the button.
    for (const step of [result.cancelled, result.escaped]) {
      expect(step).toMatchObject({ buttons: ["Reset to defaults…"], focus: "Reset to defaults…", changes: 0, appearance: changed, others });
    }
    // Reset: every Appearance and Code setting at its new-install value, saved, and drawn at once; the rest kept.
    expect(result.reset).toMatchObject({ buttons: ["Reset to defaults…"], changes: 1, appearance: result.reset.defaults, others });
    expect(result.reset.stored).toMatchObject({ ...result.reset.defaults, ...others });
    expect(result.reset.drawn).toMatchObject({ dark: true, glass: false, wrap: false, linenos: false, palette: "forest",
      caret: result.reset.defaults.caretStyle, codeFont: `${result.reset.defaults.codeFontSize}px` });
    expect(Object.fromEntries(result.reset.drawn.switches)).toMatchObject({ "Show cost in Goals": "false", "Glass surfaces": "false",
      "Show line numbers": "false", "Wrap long lines": "false" });
    // Resetting defaults again is harmless.
    expect(result.again).toMatchObject({ changes: 2, appearance: result.reset.defaults, others });
    expect(result.errors).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
