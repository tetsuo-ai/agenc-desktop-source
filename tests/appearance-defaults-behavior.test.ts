import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// A dedicated preload exposes only appearance operations. No production
// preload, Core connection, user profile, or device permission is involved.
it("applies fresh appearance defaults and restores saved choices with native Electron zoom", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-appearance-defaults-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import {loadSettings,saveSettings,applyTheme} from './src/renderer/src/settings.ts';
          import './src/renderer/styles.css';
          let settings=loadSettings();
          const apply=()=>{applyTheme(settings);return window.appearanceTest.flush();};
          const keys=['app-theme','theme-glass','palette','ui-font-size'];
          window.fixture={
            save:async patch=>{settings={...settings,...patch};saveSettings(settings);await apply();},
            snap:()=>{
              const root=document.documentElement,style=getComputedStyle(root);
              return {
                settings:{appTheme:settings.appTheme,glassTheme:settings.glassTheme,palette:settings.palette,uiFontSize:settings.uiFontSize},
                stored:keys.map(key=>localStorage.getItem('agenc-desktop:'+key)),
                dark:root.classList.contains('theme-dark'),glass:root.classList.contains('theme-glass'),palette:root.dataset.palette,
                systemDark:matchMedia('(prefers-color-scheme: dark)').matches,colorScheme:style.colorScheme,
                aurora:style.getPropertyValue('--aur1').trim(),
                backdrop:getComputedStyle(document.querySelector('.app-sidebar')).backdropFilter,
                bodyFontSize:parseFloat(getComputedStyle(document.body).fontSize),
                chromeHeight:parseFloat(style.getPropertyValue('--window-chrome-height')),
                chromePadding:parseFloat(style.getPropertyValue('--window-chrome-padding-top')),
              };
            },
          };
          window.fixtureReady=apply();
        `,
        resolveDir: repo,
        loader: "js",
        sourcefile: "appearance-defaults-fixture.js",
      },
      bundle: true,
      platform: "browser",
      format: "iife",
      outfile: join(directory, "renderer.js"),
      logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"><main class="app"><aside class="sidebar app-sidebar">Appearance fixture</aside></main></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "preload.cjs"), String.raw`
      const {contextBridge,ipcRenderer,webFrame}=require('electron');
      contextBridge.exposeInMainWorld('agenc',{
        setNativeTheme:source=>ipcRenderer.invoke('appearance:setNativeTheme',source),
        setZoomFactor:factor=>{
          webFrame.setZoomFactor(Math.min(1.4,Math.max(0.8,factor)));
          return Promise.resolve();
        },
      });
      contextBridge.exposeInMainWorld('appearanceTest',{flush:()=>ipcRenderer.invoke('appearance:flush')});
    `);
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu,ipcMain,nativeTheme,session}=require('electron');
      app.setPath('userData',process.env.APPEARANCE_DEFAULTS_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      const path=require('node:path');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const network=[],errors=[],nativeRequests=[];
        let permissions=0;
        const isolatedSession=session.defaultSession;
        isolatedSession.setPermissionRequestHandler((_contents,_permission,callback)=>{permissions++;callback(false);});
        isolatedSession.setPermissionCheckHandler(()=>false);
        isolatedSession.webRequest.onBeforeRequest((request,callback)=>{
          const remote=/^(https?|wss?|ftp):/i.test(request.url);
          if(remote)network.push(request.url);
          callback({cancel:remote});
        });
        const win=new BrowserWindow({width:1000,height:700,show:false,webPreferences:{
          sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false,
          preload:path.join(__dirname,'preload.cjs'),session:isolatedSession,
        }});
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        ipcMain.handle('appearance:setNativeTheme',(_event,source)=>{
          if(!['light','dark','system'].includes(source))throw Error('Unexpected theme '+source);
          nativeRequests.push(source);nativeTheme.themeSource=source;
        });
        ipcMain.handle('appearance:flush',()=>null);
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
        const media=scheme=>win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{
          features:[{name:'prefers-color-scheme',value:scheme}],
        });
        const load=async()=>{
          // Reset zoom before navigation so a previously applied value cannot
          // conceal a missing startup application on the reloaded page.
          win.webContents.setZoomFactor(1);
          await win.loadFile(path.join(__dirname,'index.html'));
          await js('await window.fixtureReady;');
        };
        const snap=async name=>({name,...await js('return window.fixture.snap();'),
          nativeTheme:nativeTheme.themeSource,nativeZoom:win.webContents.getZoomFactor()});
        try{
          nativeTheme.themeSource='light';
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');
          await media('light');
          await load();
          const states=[await snap('fresh')];
          await load();states.push(await snap('fresh-reloaded'));
          await js('await window.fixture.save({});');
          await load();states.push(await snap('defaults-saved-reloaded'));
          await js('await window.fixture.save({appTheme:"light",glassTheme:false,palette:"ocean",uiFontSize:16});');
          await media('dark');
          await load();states.push(await snap('light-saved-reloaded'));
          await js('await window.fixture.save({appTheme:"system"});');
          await media('light');
          await load();states.push(await snap('system-light-reloaded'));
          await media('dark');
          await load();states.push(await snap('system-dark-reloaded'));
          await js('await window.fixture.save({glassTheme:true});');
          await load();states.push(await snap('glass-saved-reloaded'));
          await new Promise(resolve=>process.stdout.write('APPEARANCE_DEFAULTS_RESULT:'+JSON.stringify({states,nativeRequests,network,errors,permissions})+'\n',resolve));
          win.destroy();app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);}
      }).catch(error=>{process.stderr.write(String(error.stack||error));app.exit(1);});
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], {
        cwd: directory,
        env: {
          PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
          TMPDIR: directory,
          ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
          APPEARANCE_DEFAULTS_PROFILE: join(directory, "profile"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "", timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 10_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => {
        clearTimeout(timeout);
        if (code === 0 && !timedOut) resolveOutput(stdout);
        else reject(new Error(`Appearance defaults ${timedOut ? "timed out" : `exited ${String(code)} (${String(signal)})`}: ${stderr}`));
      });
    });
    const marker = "APPEARANCE_DEFAULTS_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`Appearance defaults returned no result: ${output}`);
    const result = JSON.parse(line.slice(marker.length));
    expect(result.states.map((state: { name: string }) => state.name)).toEqual([
      "fresh", "fresh-reloaded", "defaults-saved-reloaded", "light-saved-reloaded", "system-light-reloaded", "system-dark-reloaded", "glass-saved-reloaded",
    ]);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.permissions).toBe(0);
    expect(result.nativeRequests).toEqual(["dark", "dark", "dark", "dark", "light", "light", "system", "system", "system", "system", "system"]);
    for (const [index, state] of result.states.entries()) {
      const defaults = index < 3;
      const theme = defaults ? "dark" : index === 3 ? "light" : "system";
      const dark = defaults || index >= 5;
      const glass = index === 6;
      const fontSize = defaults ? 13 : 16;
      const context = state.name;
      expect(state.settings, context).toEqual({ appTheme: theme, glassTheme: glass, palette: defaults ? "forest" : "ocean", uiFontSize: fontSize });
      expect(state.stored, context).toEqual(index < 2 ? [null, null, null, null] : [theme, glass ? "1" : "0", defaults ? "forest" : "ocean", String(fontSize)]);
      expect(state.dark, context).toBe(dark);
      expect(state.glass, context).toBe(glass);
      expect(state.palette, context).toBe(defaults ? "forest" : "ocean");
      expect(state.systemDark, context).toBe(index === 3 || index >= 5);
      expect(state.nativeTheme, context).toBe(theme);
      expect(state.nativeZoom, context).toBeCloseTo(fontSize / 14, 8);
      expect(state.bodyFontSize * state.nativeZoom, context).toBeCloseTo(fontSize, 6);
      expect(state.chromeHeight * state.nativeZoom, context).toBeCloseTo(44, 5);
      expect(state.chromePadding * state.nativeZoom, context).toBeCloseTo(8, 5);
      expect(state.colorScheme, context).toBe(dark ? "dark" : "normal");
      expect(state.aurora, context).toBe(defaults ? "rgba(66, 150, 96, 0.26)" : dark ? "rgba(62, 116, 196, 0.3)" : "rgba(160, 205, 255, 0.6)");
      if (glass) expect(state.backdrop, context).toContain("blur(");
      else expect(state.backdrop, context).toBe("none");
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 15_000);
