/**
 * rt5-c bug 5: send a new chat's first message, then open another chat before
 * Core has made the new one. When Core answers, the new chat must not take the
 * view back; it waits in the sidebar. With no click, the new chat still opens.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps the chat the person opened while a new chat was being made, and opens the new chat otherwise", async () => {
  const dir = await mkdtemp(join(tmpdir(), "new-chat-nav-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';
      localStorage.clear();localStorage.setItem('agenc-desktop:model-choice-seen','1');localStorage.setItem('agenc-desktop:last-cwd','/home/demo/agenc-desktop');localStorage.setItem('agenc-desktop:default-project-mode','project');
      installDevMock();window.agenc.platform='linux';
      window.agenc.providerStatus=async()=>[{provider:'anthropic',usable:true,status:'usable',model:'claude-sonnet-5'}];
      const create=window.agenc.createSession;window.creates=[];
      window.agenc.createSession=options=>new Promise(done=>window.creates.push(()=>done(create(options))));
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:true,width:1200,height:900,webPreferences:{backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^https?:/.test(r.url)}));
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const delay=ms=>new Promise(r=>setTimeout(r,ms));
        const wait=async s=>{for(let i=0;i<300;i++){if(await js('return '+s))return;await delay(20)}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-800)'))};
        const active='document.querySelector(".session-item.active")?.getAttribute("data-session-id")??null';
        const send=async text=>{
          await js('document.querySelector(".side-primary-new-session")?.click()');
          await wait('document.querySelector(".composer textarea")');
          await js('document.querySelector(".composer textarea").focus()');
          await win.webContents.insertText(text);await delay(100);
          win.webContents.sendInputEvent({type:'keyDown',keyCode:'Return'});win.webContents.sendInputEvent({type:'char',keyCode:'\\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Return'});
          await wait('window.creates.length>0');
        };
        await win.loadFile(path.join(__dirname,'index.html'));
        await wait('document.querySelector(\'[data-session-id="mock-session-1"] .session-item-main\')');
        // 1. Send, click another chat, then Core answers.
        await send('First chat, then I look elsewhere.');
        await js('document.querySelector(\'[data-session-id="mock-session-1"] .session-item-main\').click()');
        await wait(active+'==="mock-session-1"');
        await js('window.creates.shift()()');await delay(600);
        const afterClick=await js('return '+active);
        const listed=await js('return [...document.querySelectorAll(".session-item")].map(e=>e.getAttribute("data-session-id")).filter(id=>/^mock-\\d/.test(id||""))');
        // 2. Send and wait: the new chat opens.
        await send('Second chat, I stay here.');
        await js('window.creates.shift()()');await delay(600);
        const afterWait=await js('return '+active);
        process.stdout.write('RESULT:'+JSON.stringify({afterClick,listed,afterWait})+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, ["--no-sandbox", join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "", AGENC_HOME: join(dir, "home") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 45000);
      child.stdout.on("data", c => stdout += String(c)); child.stderr.on("data", c => stderr += String(c));
      child.on("error", fail); child.on("close", (code, signal) => { if (code === null) stderr += " signal " + signal; clearTimeout(timer); code === 0 && stdout.includes("RESULT:") ? done(stdout) : fail(Error(stdout + stderr.split("\n").filter(line => !line.includes("DBus")).join("\n") || "Electron exited without a result, code " + code)); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7));
    expect(result.afterClick).toBe("mock-session-1");
    expect(result.listed.length).toBeGreaterThan(0);
    expect(result.afterWait).toMatch(/^mock-\d+$/);
  } finally {
    if (!process.env.KEEP_TEST_DIR) await rm(dir, { recursive: true, force: true });
  }
}, 60000);
