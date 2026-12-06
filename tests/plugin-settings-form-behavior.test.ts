import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("renders plugin settings at 360 and 760 px in light and dark, with save and reset", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-plugin-settings-form-"));
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {PluginDetailView} from './src/renderer/src/components/plugins/PluginDetailView.tsx';
        import './src/renderer/styles.css';
        import './src/renderer/src/components/plugins/plugin-polish.css';
        const plugin={id:'stonks',name:'Stonks Copilot',description:'Analyze SEC filings.',source:'Local',scope:'public',category:'Productivity',icon:'agenc',installed:true,enabled:true,needsSetup:['edgarContact']};
        let settings={pluginId:'stonks',schema:{edgarContact:{type:'string',title:'EDGAR contact',description:'Requester contact',required:true},count:{type:'number',title:'Count',description:'Count',min:1},active:{type:'boolean',title:'Active',description:'Active'},token:{type:'string',title:'Token',description:'Secret',sensitive:true}},values:{count:2,active:false},sensitiveSet:{token:false},needsSetup:['edgarContact']};
        const calls={save:0,reset:0,secretSent:false};
        window.confirm=()=>true;
        const root=createRoot(document.getElementById('root'));
        root.render(React.createElement(PluginDetailView,{plugin,busy:false,settingsSupported:true,onBack:()=>{},onInstall:()=>{},onTry:()=>{},onUninstall:()=>{},onSettingsGet:async()=>settings,onSettingsSet:async values=>{calls.save++;calls.secretSent=values.token==='private-phrase';settings={...settings,values:{...settings.values,...Object.fromEntries(Object.entries(values).filter(([key])=>key!=='token'))},sensitiveSet:{token:values.token!==undefined},needsSetup:[]};return settings;},onSettingsReset:async()=>{calls.reset++;settings={...settings,values:{count:2,active:false},sensitiveSet:{token:false},needsSetup:['edgarContact']};return settings;}}));
        window.fixture={calls,set:(selector,value)=>{const input=document.querySelector(selector);if(!input)throw Error('Missing '+selector);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));},snapshot:()=>{const section=document.querySelector('#plugin-settings'),secret=document.querySelector('#plugin-setting-token'),bounds=section?.getBoundingClientRect();return {width:innerWidth,dark:document.documentElement.classList.contains('theme-dark'),fields:section?.querySelectorAll('input').length,hasBadge:!!document.querySelector('.plugin-needs-setup-link'),hasTitle:section?.textContent.includes('EDGAR contact'),secretType:secret?.type,secretValue:secret?.value,secretPlaceholder:secret?.placeholder,secretIndicator:section?.querySelector('.plugin-settings-set')?.textContent,secretInMarkup:document.documentElement.outerHTML.includes('private-phrase'),overflow:document.documentElement.scrollWidth>innerWidth+1,inside:!!bounds&&bounds.left>=-1&&bounds.right<=innerWidth+1,calls:{...calls}};}};
      `,
      resolveDir: repo, loader: "jsx", sourcefile: "plugin-settings-form-fixture.jsx",
    }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{margin:0;width:100%;min-height:100%}</style></head><body><div id="root" class="plugin-polished plugins-pane"></div><script src="renderer.js"></script></body></html>');
    await build({ entryPoints: [join(repo, "src/main/trustedSender.ts")], platform: "node", format: "cjs",
      bundle: true, outfile: join(directory, "sender.cjs") });
    await writeFile(join(directory, "preload.cjs"), `
      const {contextBridge, ipcRenderer}=require("electron");
      contextBridge.exposeInMainWorld("probeShell", () => ipcRenderer.invoke("probe-shell"));
    `);
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.PLUGIN_SETTINGS_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:760,height:740,show:false,webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=()=>new Promise(resolve=>setTimeout(resolve,100));
        try{
          await win.loadFile(process.env.PLUGIN_SETTINGS_HTML);
          await wait();
          const shellUrl=win.webContents.mainFrame.url;
          const trusted=require('./sender.cjs').trustedShellSender(()=>win,shellUrl);
          ipcMain.handle('probe-shell',event=>trusted(event));
          await js('document.querySelector(".plugin-needs-setup-link").click()');
          await wait();
          const navigation={sameDocument:win.webContents.mainFrame.url===shellUrl,
            ipcAccepted:await js('return window.probeShell()'), focused:await js('return document.activeElement?.id'), visible:await js('const box=document.activeElement.getBoundingClientRect();return box.top>=0 && box.top<innerHeight')};
          const layouts=[];
          for(const width of [360,760])for(const theme of ['', 'theme-dark']){
            win.setContentSize(width,740);
            await js('document.documentElement.className='+JSON.stringify(theme));
            await wait();
            const snapshot=await js('return window.fixture.snapshot()');
            const image=await win.webContents.capturePage();
            if(image.isEmpty())throw Error('Empty '+theme+' '+width+' screenshot');
            if(process.env.PLUGIN_SETTINGS_CAPTURES){await fs.mkdir(process.env.PLUGIN_SETTINGS_CAPTURES,{recursive:true});await fs.writeFile(path.join(process.env.PLUGIN_SETTINGS_CAPTURES,(theme||'light')+'-'+width+'.png'),image.toPNG())}
            layouts.push(snapshot);
          }
          await js('window.fixture.set("#plugin-setting-edgarContact","owner@example.test");window.fixture.set("#plugin-setting-token","private-phrase");document.querySelector(".plugin-settings-actions button[type=submit]").click()');
          await wait();
          const saved=await js('return window.fixture.snapshot()');
          await js('document.querySelector(".plugin-settings-actions button[type=button]").click()');
          await wait();
          const reset=await js('return window.fixture.snapshot()');
          process.stdout.write('PLUGIN_SETTINGS_RESULT:'+JSON.stringify({layouts,saved,reset,navigation})+'\n');
          app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: { ...process.env, PLUGIN_SETTINGS_PROFILE: join(directory, "profile"), PLUGIN_SETTINGS_HTML: join(directory, "index.html") } });
      let stdout = ""; let stderr = "";
      child.stdout.on("data", chunk => { stdout += chunk; });
      child.stderr.on("data", chunk => { stderr += chunk; });
      child.on("exit", (code, signal) => code === 0 ? resolveRun(stdout) : reject(new Error(stderr || `Electron exited ${code ?? signal}`)));
      child.on("error", reject);
    });
    const marker = output.split("PLUGIN_SETTINGS_RESULT:")[1];
    expect(marker).toBeDefined();
    const result = JSON.parse(marker!) as { layouts: { width: number; dark: boolean; fields: number; hasBadge: boolean; hasTitle: boolean; overflow: boolean; inside: boolean }[]; saved: { secretType: string; secretValue: string; secretPlaceholder: string; secretIndicator: string; secretInMarkup: boolean; calls: { save: number; secretSent: boolean } }; reset: { calls: { reset: number }; secretValue: string; secretPlaceholder: string; secretIndicator: string } };
    expect(result).toMatchObject({ navigation: { sameDocument: true, ipcAccepted: true, focused: "plugin-settings", visible: true } });
    expect(result.layouts).toHaveLength(4);
    for (const layout of result.layouts) {
      expect(layout.fields).toBe(4);
      expect(layout.hasBadge && layout.hasTitle && layout.inside && !layout.overflow).toBe(true);
    }
    expect(result.saved).toMatchObject({ secretType: "password", secretValue: "", secretPlaceholder: "Enter replacement", secretInMarkup: false, calls: { save: 1, secretSent: true } });
    expect(result.saved.secretIndicator).toMatch(/^Set\./u);
    expect(result.reset.calls.reset).toBe(1);
    expect(result.reset).toMatchObject({ secretValue: "", secretPlaceholder: "Enter replacement" });
    expect(result.reset.secretIndicator).toMatch(/^Not set\./u);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 90_000);
