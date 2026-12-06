import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("offers Telegram agents, keep awake and SSH, and no phone or browser pairing, in isolated Electron", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-connections-ui-"));
  const captures = process.env.AGENC_CONNECTIONS_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-connections-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {ConnectionsSettings} from './src/renderer/src/components/connections/ConnectionsSettings.tsx';import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      const project='/Projects/AgenC/long-project-name';
      let calls=[],config={},power={supported:true,keepAwake:false,active:false},generation=0;
      const call=async(name,...args)=>{calls.push([name,...args]);if(config.fail===name)throw Error('Fixture '+name+' failed');};
      window.agenc={platform:'darwin',providerStatus:async()=>[],openaiAuthMode:async()=>'apiKey',
        connectionPower:async()=>{await call('power');return power},
        setConnectionPower:async enabled=>{await call('awake',enabled);return power={...power,keepAwake:enabled}},
        telegramCapabilities:async()=>({available:true,contractVersion:2,multiAgent:true,providerSelection:true,accountLinking:'local-confirmation'}),
        telegramAgentsList:async()=>{await call('telegram-agents-list');return {agents:[]}},openExternal:async url=>call('external',url),
        sshList:async()=>[]};
      const reset=(next={})=>{config=next;calls=[];power={supported:true,keepAwake:false,active:false};window.agenc.platform=next.platform??'darwin';
        flushSync(()=>root.render(<div className="fixture"><ConnectionsSettings key={++generation} projectCwd={project}/></div>));};
      const choose=(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(n=>!text||n.textContent.trim()===text);if(!node)throw Error('Missing '+selector+' '+text);node.click()};
      const snap=()=>({calls:[...calls],text:document.querySelector('.connections-settings')?.textContent,error:document.querySelector('[role=alert]')?.textContent,
        focus:document.activeElement.tagName,tabs:[...document.querySelectorAll('[role=tab]')].map(n=>n.textContent.trim()),
        buttons:[...document.querySelectorAll('.connections-settings button')].map(n=>({text:n.textContent.trim(),label:n.getAttribute('aria-label'),disabled:n.disabled,checked:n.getAttribute('aria-checked')})),
        telegram:{open:!!document.querySelector('dialog[open]'),text:document.querySelector('.connections-telegram')?.textContent},
        overflow:[...document.querySelectorAll('.connections-settings,.connections-card,.connections-row,.connections-tabs')].some(n=>{const r=n.getBoundingClientRect();return r.width&&(r.left<0||r.right>innerWidth+1||n.scrollWidth>n.clientWidth+1)}),nativeSelects:document.querySelectorAll('select').length});
      window.fixture={reset,choose,snap};reset();
    `, resolveDir: repo, loader: "jsx", sourcefile: "connections-fixture.jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.fixture{max-width:740px;padding:20px;margin:auto}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');app.setPath('userData',process.env.CONNECTIONS_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:900,height:900,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}}),network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=s=>win.webContents.executeJavaScript('(()=>{try{'+s+'}catch(error){throw Error(String(error)+" while executing "+'+JSON.stringify(s)+');}})()',true),wait=()=>new Promise(r=>setTimeout(r,65)),snap=()=>js('return window.fixture.snap();');
        const reset=async c=>{await js('window.fixture.reset('+JSON.stringify(c??{})+');');await wait()},click=async(s,t)=>{await js('window.fixture.choose('+JSON.stringify(s)+','+JSON.stringify(t)+');');await wait()};
        try{await win.loadFile(process.env.CONNECTIONS_HTML);await wait();const initial=await snap();
          await click('[aria-label="Keep this computer awake"]');const awake=await snap();await click('[aria-label="Keep this computer awake"]');const asleep=await snap();
          await reset({fail:'awake'});await click('[aria-label="Keep this computer awake"]');const failed=await snap();
          await reset();const telegramClosed=await snap();await click('button','Manage agents');const telegramOpened=await snap();
          await reset();await click('[role=tab]','SSH');const ssh=await snap();
          const appearances=[];for(const platform of ['darwin','linux','win32'])for(const theme of ['theme-light','theme-dark','theme-glass','theme-glass theme-dark'])for(const width of [900,360]){
            win.setContentSize(width,900);await js('document.documentElement.className='+JSON.stringify(theme+' platform-'+(platform==='darwin'?'mac':platform==='win32'?'windows':'linux'))+';');await reset({platform});appearances.push({platform,theme,width,...await snap()});
            if(process.env.CONNECTIONS_CAPTURES&&width===360&&platform==='darwin')await fs.writeFile(path.join(process.env.CONNECTIONS_CAPTURES,theme.replaceAll(' ','-')+'.png'),(await win.webContents.capturePage()).toPNG());
          }
          await reset();await js('[...document.querySelectorAll("button")].find(n=>n.textContent==="Manage agents").focus();');win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'});await wait();
          // Hidden Electron windows retain keyboard focus but not focus-visible modality.
          // Force that pseudo-state only to inspect the actual production focus CSS.
          const keyboardFocus=await js('return document.activeElement.getAttribute("aria-label");');win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('DOM.enable');await win.webContents.debugger.sendCommand('CSS.enable');const doc=await win.webContents.debugger.sendCommand('DOM.getDocument');const target=await win.webContents.debugger.sendCommand('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'[aria-label="Keep this computer awake"]'});await win.webContents.debugger.sendCommand('CSS.forcePseudoState',{nodeId:target.nodeId,forcedPseudoClasses:['focus-visible']});
          const focus=await js('const n=document.activeElement,s=getComputedStyle(n);return {tag:n.tagName,label:n.getAttribute("aria-label"),outline:s.outlineColor,shadow:s.boxShadow,width:s.outlineWidth};');win.webContents.debugger.detach();
          process.stdout.write('CONNECTIONS_RESULT:'+JSON.stringify({initial,awake,asleep,failed,telegramClosed,telegramOpened,ssh,appearances,keyboardFocus,focus,network,errors})+'\n');
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);return}finally{if(!win.isDestroyed())win.destroy()}app.quit();});
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const profile = join(directory, "profile");
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CONNECTIONS_PROFILE: profile, CONNECTIONS_HTML: join(directory, "index.html"), CONNECTIONS_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Connections UI timed out: " + stderr)); }, 35_000);
      child.stdout.on("data", data => { stdout += String(data); }); child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); }); child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Connections UI exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("CONNECTIONS_RESULT:"));
    if (!line) throw Error("Missing Connections result: " + output);
    const r = JSON.parse(line.slice("CONNECTIONS_RESULT:".length));
    const button = (state: typeof r, text: string) => state.buttons.find((b: { text: string; label: string }) => b.text === text || b.label === text);
    // Only the power state is read; nothing pairs, nothing asks Core for a browser connection.
    expect(r.initial.calls).toEqual([["power"]]); expect(r.initial.focus).toBe("BODY");
    expect(r.initial.tabs).toEqual(["Control this computer", "SSH"]);
    expect(button(r.initial, "Allow connections")).toBeUndefined();
    expect(button(r.initial, "Pair a device")).toBeUndefined();
    expect(r.initial.text).not.toMatch(/phone|QR|browser|pair a/i);
    expect(r.initial.text).toContain("Telegram agents");
    expect(button(r.initial, "Keep this computer awake").checked).toBe("false");
    expect(r.awake.calls.at(-1)).toEqual(["awake", true]); expect(button(r.awake, "Keep this computer awake").checked).toBe("true");
    expect(r.asleep.calls.at(-1)).toEqual(["awake", false]); expect(button(r.asleep, "Keep this computer awake").checked).toBe("false");
    expect(r.failed.error).toContain("Fixture awake failed"); expect(button(r.failed, "Keep this computer awake").checked).toBe("false");
    expect(r.telegramClosed.telegram.text).toContain("Telegram agents"); expect(r.telegramClosed.telegram.open).toBe(false);
    expect(r.telegramOpened.telegram.open).toBe(true); expect(r.telegramOpened.calls).toContainEqual(["telegram-agents-list"]);
    expect(r.ssh.text).not.toContain("Telegram agents");
    for (const appearance of r.appearances) { expect(appearance.overflow, JSON.stringify(appearance)).toBe(false); expect(appearance.nativeSelects).toBe(0); }
    expect(r.keyboardFocus).toBe("Keep this computer awake"); expect(r.focus.tag).toBe("BUTTON"); expect(r.focus.shadow).toBe("none"); expect(r.focus.width, JSON.stringify(r.focus)).not.toBe("0px");
    const focusChannels = r.focus.outline.match(/\d+/g).map(Number); expect(Math.max(...focusChannels) - Math.min(...focusChannels), JSON.stringify(r.focus)).toBeLessThan(35);
    expect(r.network).toEqual([]); expect(r.errors).toEqual([]);
    if (captures) console.log("Connections UI captures: " + captures);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 45_000);
