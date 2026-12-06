import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { buildPluginStatus } from "../src/main/pluginInventory.js";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("uses installed identity for mutations and catalog identity for installation in Electron", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-plugin-installation-"));
  const profile = join(directory, "profile");
  const status = buildPluginStatus({
    installed: {
      plugins: [{ id: "iot-builder", name: "iot-builder", source: "iot-builder", enabled: true, version: "0.2.1" }],
      errors: ["AgenC accounts no longer provide models. Use your own provider credentials or a local server."],
    },
    catalog: { plugins: [{ id: "iot-builder@agenc-plugins", name: "iot-builder", marketplace: "agenc-plugins", interface: { displayName: "IoT Builder", shortDescription: "Build embedded projects.", developerName: "tetsuo-ai" } }] },
  });
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {PluginsSurface} from './src/renderer/src/components/plugins/PluginsSurface.tsx';
      import {settingsCache} from './src/renderer/src/settingsData.ts';
      import './src/renderer/styles.css';
      const base=__PLUGIN_STATUS__,root=createRoot(document.getElementById('root'));
      let status=base,calls=[],generation=0,failure=false;
      const record=async(name,...args)=>{calls.push([name,...args]);if(failure&&name==='update')throw Error("Error invoking remote method 'agenc:pluginUpdate': Error: agenc: Plugin update failed");};
      window.agenc={pluginStatus:async()=>status,pluginUpdate:async(id,scope)=>{
          await record('update',id,scope??null);if(id!=='iot-builder')throw Error('Wrong installed identity: '+id);
        },pluginUninstall:async(id,scope)=>{await record('uninstall',id,scope??null);if(id!=='iot-builder')throw Error('Wrong installed identity');status={...status,plugins:[],catalog:status.catalog.map(p=>({...p,installed:false,enabled:false}))};},
        pluginInstall:async id=>{await record('install',id);if(id!=='iot-builder@agenc-plugins')throw Error('Wrong catalog identity');status=JSON.parse(JSON.stringify(base));},
        pluginSetEnabled:async(id,enabled)=>{await record('enabled',id,enabled);if(id!=='iot-builder')throw Error('Wrong installed identity');status={...status,plugins:status.plugins.map(p=>({...p,enabled})),catalog:status.catalog.map(p=>({...p,enabled}))};},
        reloadDaemon:()=>record('reload')};
      const reset=(options={})=>{generation++;calls=[];failure=!!options.failure;status=JSON.parse(JSON.stringify(base));if(options.scope){status.plugins=status.plugins.map(p=>({...p,scope:options.scope}));status.catalog=status.catalog.map(p=>({...p,scope:options.scope}));}settingsCache.plugins=status;settingsCache.pluginsError=null;flushSync(()=>root.render(<div className="plugin-workspace-panel"><PluginsSurface key={generation} initialManagerTab="plugins"/></div>));};
      const choose=(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(n=>!text||n.textContent.trim()===text);if(!node)throw Error('Missing '+selector+' '+text);node.click();};
      const snap=()=>({calls:[...calls],error:document.querySelector('.plugin-error-banner span')?.textContent??null,checked:document.querySelector('[role=switch]')?.getAttribute('aria-checked'),buttons:[...document.querySelectorAll('button')].map(n=>n.textContent.trim())});
      reset();
      window.fixture={reset,choose,snap,cachedError:snap().error};
    `, resolveDir: repo, sourcefile: "plugin-installation-fixture.jsx", loader: "jsx" }, define: { __PLUGIN_STATUS__: JSON.stringify(status) }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.plugin-workspace-panel{padding:30px;}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');app.setPath('userData',process.env.PLUGIN_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:980,height:740,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote});});win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=()=>new Promise(r=>setTimeout(r,130));
        const choose=async(selector,text)=>{await js('window.fixture.choose('+JSON.stringify(selector)+','+JSON.stringify(text)+');');await wait();};
        const reset=async(options={})=>{await js('window.fixture.reset('+JSON.stringify(options)+');');await wait();};
        const snap=()=>js('return window.fixture.snap();');
        const more=()=>choose('button[aria-label="More actions for IoT Builder"]');
        try{
          await win.loadFile(process.env.PLUGIN_HTML);await wait();
          const initial=await js('return {...window.fixture.snap(), cachedError:window.fixture.cachedError};');
          await more();await choose('.plugin-row-menu button','Update');const updated=await snap();
          await choose('[role=switch]');const disabled=await snap();
          await more();await choose('.plugin-row-menu button','Uninstall');const uninstalled=await snap();
          await choose('button','Install');const installed=await snap();
          await reset({scope:'project'});await more();await choose('.plugin-row-menu button','Update');const scoped=await snap();
          await reset({failure:true});await more();await choose('.plugin-row-menu button','Update');const failed=await snap();await choose('.plugin-error-banner button','Refresh');const refreshed=await snap();
          await reset();await choose('button[aria-label="Back to plugin catalog"]');await js('document.querySelector(".plugin-capability-row").click();');await wait();await more();await choose('.plugin-detail-menu button','Uninstall');const detail=await snap();
          await new Promise(done=>process.stdout.write('PLUGIN_ACTION_RESULT:'+JSON.stringify({initial,updated,disabled,uninstalled,installed,scoped,failed,refreshed,detail,network,errors})+'\n',done));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PLUGIN_PROFILE: profile, PLUGIN_HTML: join(directory, "index.html") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL");reject(Error("Plugin actions fixture timed out: " + stderr)); }, 25000);
      child.stdout.on("data", data => { stdout += String(data); });child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer);reject(error); });
      child.on("close", code => { clearTimeout(timer);code === 0 ? resolveOutput(stdout) : reject(Error(`Plugin fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("PLUGIN_ACTION_RESULT:"));
    if (!line) throw Error("Missing fixture result");
    const result = JSON.parse(line.slice("PLUGIN_ACTION_RESULT:".length));
    expect(result.initial.calls).toEqual([]);
    expect(result.initial.cachedError).toBeNull();
    expect(result.initial.error).toBeNull();
    expect(result.updated.calls).toEqual([["update","iot-builder",null],["reload"]]);expect(result.updated.error).toBeNull();
    expect(result.disabled.calls.slice(-2)).toEqual([["enabled","iot-builder",false],["reload"]]);expect(result.disabled.checked).toBe("false");
    expect(result.uninstalled.calls.slice(-2)).toEqual([["uninstall","iot-builder",null],["reload"]]);expect(result.uninstalled.buttons).toContain("Install");
    expect(result.installed.calls.slice(-2)).toEqual([["install","iot-builder@agenc-plugins"],["reload"]]);
    expect(result.scoped.calls).toEqual([["update","iot-builder","project"],["reload"]]);
    expect(result.failed.calls).toEqual([["update","iot-builder",null]]);expect(result.failed.error).toBe("Plugin update failed");
    expect(result.refreshed.calls).toEqual(result.failed.calls);expect(result.refreshed.error).toBeNull();
    expect(result.detail.calls).toEqual([["uninstall","iot-builder",null],["reload"]]);
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35000);
