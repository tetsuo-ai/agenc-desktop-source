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

it("connects, cancels, disconnects and configures OAuth in the real Electron plugin surface", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-mcp-connections-"));
  const profile = join(directory, "profile");
  const captures = process.env.AGENC_MCP_AUTH_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-mcp-auth-captures-")) : "";
  const base = buildPluginStatus({ installed: { plugins: [] }, catalog: { plugins: [] }, mcpCapabilities: { schemaVersion: 1, capabilities: { inventory: true, upsert: true, setEnabled: true, authenticate: true, logout: true, oauth: true } }, mcp: { servers: [
    { name: "plugin:figma:figma", pluginId: "figma", source: "Figma", transport: "http", url: "https://example.invalid/mcp", enabled: false, editable: false, authenticationSupported: true, needsAuthentication: true, oauth: {} },
    { name: "local-tools", transport: "stdio", command: "fixture", enabled: true, editable: true },
  ] } });
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {PluginsSurface} from './src/renderer/src/components/plugins/PluginsSurface.tsx';
      import {settingsCache} from './src/renderer/src/settingsData.ts';import './src/renderer/styles.css';
      const base=__MCP_STATUS__,root=createRoot(document.getElementById('root'));let status,calls=[],generation=0,pending,fail=false,hold=true;
      const updateAuth=authenticated=>{status={...status,mcpServers:status.mcpServers.map(m=>m.authenticationSupported?{...m,authenticated,needsAuthentication:!authenticated}:m)};};
      window.agenc={pluginStatus:async()=>status,reloadDaemon:async()=>{calls.push(['reload']);},
        pluginMcpAuthenticate:async name=>{calls.push(['connect',name]);if(fail)throw Error('Fixture connection rejected');if(hold)await new Promise((resolve,reject)=>pending={resolve,reject});updateAuth(true);},
        pluginMcpCancelAuthentication:async name=>{calls.push(['cancel',name]);pending?.reject(Error('Connection cancelled.'));},
        pluginMcpLogout:async name=>{calls.push(['disconnect',name]);updateAuth(false);},
        pluginMcpSetEnabled:async(name,enabled)=>{calls.push(['enabled',name,enabled]);status={...status,mcpServers:status.mcpServers.map(m=>m.name===name?{...m,enabled}:m)};},
        pluginMcpSave:async config=>{calls.push(['save',config]);}};
      const reset=(legacy=false)=>{calls=[];status=JSON.parse(JSON.stringify(base));if(legacy)delete status.capabilities.mcp;settingsCache.plugins=status;settingsCache.pluginsError=null;flushSync(()=>root.render(<div className="plugin-workspace-panel"><PluginsSurface key={++generation} initialManagerTab="mcps"/></div>));};
      const click=(selector,text)=>{const n=[...document.querySelectorAll(selector)].find(n=>text===undefined||n.textContent.trim()===text);if(!n)throw Error('Missing '+selector+' '+text);n.click();};
      const field=(label,value)=>{const n=[...document.querySelectorAll('label')].find(n=>n.querySelector('span')?.textContent===label)?.querySelector('input');if(!n)throw Error('Missing field '+label);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(n,value);n.dispatchEvent(new Event('input',{bubbles:true}));};
      const snap=()=>({calls:[...calls],text:document.getElementById('root').innerText,error:document.querySelector('.plugin-error-banner span')?.textContent??null,buttons:[...document.querySelectorAll('button')].map(n=>({label:n.getAttribute('aria-label')??n.textContent.trim(),disabled:n.disabled}))});
      const layout=()=>({width:innerWidth,theme:document.documentElement.className,overflow:document.documentElement.scrollWidth>innerWidth,rows:[...document.querySelectorAll('.plugin-server-row')].map(row=>{const r=row.getBoundingClientRect();return{contained:[...row.querySelectorAll('button')].every(button=>{const b=button.getBoundingClientRect();return b.left>=r.left&&b.right<=r.right+1}),height:r.height}})});
      window.fixture={reset,click,field,snap,layout,mode:(h,f)=>{hold=h;fail=f;}};reset();
    `, resolveDir: repo, sourcefile: "mcp-connection-fixture.jsx", loader: "jsx" }, define: { __MCP_STATUS__: JSON.stringify(base) }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.plugin-workspace-panel{padding:18px;box-sizing:border-box;overflow:auto}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');app.setPath('userData',process.env.MCP_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:740,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote});});win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=()=>new Promise(r=>setTimeout(r,130));
        const click=async(selector,text)=>{await js('window.fixture.click('+JSON.stringify(selector)+','+JSON.stringify(text)+');');await wait();};
        const snap=()=>js('return window.fixture.snap();');
        const capture=async name=>{if(process.env.MCP_CAPTURES){const image=await win.webContents.capturePage();if(image.isEmpty())throw Error('Empty capture');await fs.writeFile(path.join(process.env.MCP_CAPTURES,name+'.png'),image.toPNG());}};
        try{
          await win.loadFile(process.env.MCP_HTML);await wait();const initial=await snap(),layouts=[];
          for(const theme of['','theme-dark','theme-glass','theme-dark theme-glass'])for(const width of[900,360]){win.setContentSize(width,740);await js('document.documentElement.className='+JSON.stringify(theme));await wait();layouts.push(await js('return window.fixture.layout();'));await capture('manager-'+(theme||'light').replaceAll(' ','-')+'-'+width);}
          await click('button[aria-label="Connect plugin:figma:figma"]');const pending=await snap();await click('button[aria-label="Cancel connection to plugin:figma:figma"]');const cancelled=await snap();
          await js('window.fixture.mode(false,false)');await click('button[aria-label="Connect plugin:figma:figma"]');const connected=await snap();layouts.push(await js('return window.fixture.layout();'));await capture('connected-360');
          await click('button[aria-label="Enable plugin:figma:figma"]');const enabled=await snap();
          await click('button[aria-label="Disconnect plugin:figma:figma"]');const disconnected=await snap();
          await js('window.fixture.mode(false,true)');await click('button[aria-label="Connect plugin:figma:figma"]');const failed=await snap();
          await js('window.fixture.reset(true)');await wait();const legacy=await snap();
          await js('window.fixture.reset(false)');await wait();await click('button','Add server');
          await js('window.fixture.field("Name","test-remote")');await wait();await click('.plugin-transport-options button','Streamable HTTP');await js('window.fixture.field("Server URL","https://example.invalid/mcp")');await wait();await click('.mcp-editor-auth button','OAuth');
          await click('summary','OAuth options');await js('window.fixture.field("Client ID","public-client")');await wait();await js('window.fixture.field("Scopes","read read profile")');await wait();await capture('oauth-editor-360');
          const editorText=await js('return document.getElementById("root").innerText');await click('.plugin-editor-save button');const saved=await snap();
          await js('window.fixture.reset(false)');await wait();await click('button','Add server');await js('window.fixture.field("Name","test-stdio")');await wait();await click('.plugin-transport-options button','Streamable HTTP');await click('.mcp-editor-auth button','OAuth');await click('.plugin-transport-options button','STDIO');await js('window.fixture.field("Command to launch","fixture-never-executed")');await wait();await click('.plugin-editor-save button');const switched=await snap();
          await js('window.fixture.reset(false);window.fixture.mode(true,false)');await wait();await click('button[aria-label="Connect plugin:figma:figma"]');await js('window.fixture.reset(false)');await wait();const remounted=await snap();
          await new Promise(done=>process.stdout.write('MCP_CONNECTION_RESULT:'+JSON.stringify({initial,layouts,pending,cancelled,connected,enabled,disconnected,failed,legacy,editorText,saved,switched,remounted,network,errors})+'\n',done));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], { cwd: repo, env: { ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, MCP_PROFILE: profile, MCP_HTML: join(directory, "index.html"), MCP_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL");reject(Error("MCP fixture timed out: " + stderr)); }, 25000);
      child.stdout.on("data", data => { stdout += String(data); });child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer);reject(error); });child.on("close", code => { clearTimeout(timer);code === 0 ? resolveOutput(stdout) : reject(Error(`MCP fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("MCP_CONNECTION_RESULT:"));if (!line) throw Error("Missing MCP result");
    const result = JSON.parse(line.slice("MCP_CONNECTION_RESULT:".length));
    expect(result.initial.calls).toEqual([]);expect(result.initial.text).not.toContain("Connected");
    expect(result.pending.text).toContain("Connecting");expect(result.pending.buttons.find((b: {label: string})=>b.label==='Enable plugin:figma:figma')?.disabled).toBe(true);
    expect(result.cancelled.calls).toEqual([["connect","plugin:figma:figma"],["cancel","plugin:figma:figma"]]);expect(result.cancelled.error).toBeNull();
    expect(result.connected.text).toContain("Connected");expect(result.connected.calls.slice(-2)).toEqual([["connect","plugin:figma:figma"],["reload"]]);
    expect(result.enabled.calls.slice(-2)).toEqual([["enabled","plugin:figma:figma",true],["reload"]]);
    expect(result.disconnected.calls.slice(-2)).toEqual([["disconnect","plugin:figma:figma"],["reload"]]);expect(result.disconnected.text).not.toContain("Connected");
    expect(result.failed.calls.at(-1)).toEqual(["connect","plugin:figma:figma"]);expect(result.failed.error).toBe("Fixture connection rejected");
    expect(result.legacy.text).toContain("Update Core");expect(result.legacy.buttons.find((b: {label: string})=>b.label==='Add server')?.disabled).toBe(true);
    expect(result.saved.calls[0]).toEqual(["save",{name:"test-remote",transport:"http",url:"https://example.invalid/mcp",args:[],env:[],envPassthrough:[],oauth:{clientId:"public-client",scopes:["read","profile"]}}]);
    expect(result.editorText).not.toContain("Client secret");
    expect(result.switched.calls[0]).toEqual(["save",{name:"test-stdio",transport:"stdio",command:"fixture-never-executed",args:[],env:[],envPassthrough:[],oauth:null}]);
    expect(result.remounted.calls).toEqual([["cancel","plugin:figma:figma"]]);
    expect(result.remounted.text).not.toContain("Connecting");
    for (const layout of result.layouts) { expect(layout.overflow,JSON.stringify(layout)).toBe(false);expect(layout.rows.every((r: {contained: boolean})=>r.contained),JSON.stringify(layout)).toBe(true); }
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
    if (captures) console.log("MCP connection screenshots: " + captures);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35000);
