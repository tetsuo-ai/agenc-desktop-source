import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// The profile popup holds updates, Telegram agents, Feedback and Settings, never the
// name again, and Telegram agents opens the same dialog Settings opens.
it("lists Telegram agents, Feedback and Settings and opens the Telegram agents dialog from the profile menu", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-profile-telegram-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';
      import{SidebarProfileMenu}from'./src/renderer/src/components/SidebarProfileMenu.tsx';import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';
      const calls=[];
      window.agenc={openaiAuthMode:async()=>"apiKey",providerStatus:async()=>[],browserSuspend:async()=>{},
        telegramCapabilities:async()=>({available:true,contractVersion:2,multiAgent:true,providerSelection:true,accountLinking:'local-confirmation'}),
        telegramAgentsList:async()=>{calls.push('list');return{agents:[]}},pickDirectory:async()=>null};
      const avatar='data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/%3E';
      const root=createRoot(document.getElementById('root'));
      flushSync(()=>root.render(<div className="app-sidebar"><SidebarProfileMenu personName="Elon Mua" avatarImage={avatar} projectCwd="/Projects/chosen-project"
        onOpenSettings={()=>calls.push('settings')}/></div>));
      const text=n=>(n?.textContent??'').replace(/\s+/g,' ').trim();
      const trigger=()=>document.querySelector('.profile-trigger');
      window.fixture={
        open:()=>trigger().click(),
        choose:label=>{const i=[...document.querySelectorAll('[role=menuitem]')].find(n=>text(n)===label);if(!i)throw Error('Missing '+label);i.click()},
        snap:()=>{const d=document.querySelector('dialog');return{
          menu:!!document.querySelector('[role=menu]'),menuLabel:document.querySelector('[role=menu]')?.getAttribute('aria-label')??null,
          items:[...document.querySelectorAll('[role=menu] > *')].map(n=>({role:n.getAttribute('role'),text:text(n)})),
          telegramMark:!!document.querySelector('[role=menuitem] img.telegram-mark'),
          nameInMenu:text(document.querySelector('[role=menu]')).includes('Elon Mua'),
          triggerName:text(document.querySelector('.profile-trigger-name')),triggerExpanded:trigger().getAttribute('aria-expanded'),
          focusText:text(document.activeElement),focusOnTrigger:document.activeElement===trigger(),
          dialogOpen:!!d?.open,modal:!!d?.matches(':modal'),focusInDialog:!!d?.contains(document.activeElement),dialogTitle:text(d?.querySelector('h2')),
          folder:d?.querySelector('button[title="/Projects/chosen-project"]')?text(d.querySelector('button[title="/Projects/chosen-project"]')):null,
          calls:[...calls]}}};
    `, resolveDir: repo, loader: "jsx", sourcefile: "profile-telegram-fixture.jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-linux"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron');app.setPath('userData',process.env.PROFILE_TG_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:1000,height:800,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^(https?|wss?):/i.test(r.url)}));
        const js=s=>win.webContents.executeJavaScript('(()=>{'+s+'})()',true),wait=(ms=150)=>new Promise(r=>setTimeout(r,ms)),snap=()=>js('return window.fixture.snap()');
        const key=async(code)=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:code});win.webContents.sendInputEvent({type:'keyUp',keyCode:code});await wait()};
        try{
          await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.loadFile(process.env.PROFILE_TG_HTML);await wait();
          const closed=await snap();
          await js('window.fixture.open()');await wait();const opened=await snap();
          await key('Escape');const escaped=await snap();
          await js('window.fixture.open()');await wait();await js('window.fixture.choose("Telegram agents")');await wait(400);const dialog=await snap();
          await key('Escape');await wait(200);const dialogClosed=await snap();
          process.stdout.write('PROFILE_TG_RESULT:'+JSON.stringify({closed,opened,escaped,dialog,dialogClosed})+'\n');
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return}finally{if(!win.isDestroyed())win.destroy()}app.quit();});
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const profile = join(directory, "profile");
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PROFILE_TG_PROFILE: profile, PROFILE_TG_HTML: join(directory, "index.html") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = ""; const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Profile menu UI timed out: " + stderr)); }, 30000);
      child.stdout.on("data", data => { stdout += String(data); }); child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); }); child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Profile menu UI exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("PROFILE_TG_RESULT:"));
    if (!line) throw Error("Missing profile menu output: " + output);
    const r = JSON.parse(line.slice("PROFILE_TG_RESULT:".length));

    expect(r.closed).toMatchObject({ menu: false, triggerName: "Elon Mua", triggerExpanded: "false" });
    // Exactly four items, no name row and no divider.
    expect(r.opened.items).toEqual([
      { role: "menuitem", text: "Check for updates" },
      { role: "menuitem", text: "Telegram agents" },
      { role: "menuitem", text: "Feedback" },
      { role: "menuitem", text: "Settings" },
    ]);
    expect(r.opened).toMatchObject({ menu: true, menuLabel: "Profile", telegramMark: true, nameInMenu: false, triggerName: "Elon Mua", triggerExpanded: "true", focusText: "Telegram agents" });
    expect(r.escaped).toMatchObject({ menu: false, focusOnTrigger: true });
    // Telegram agents opens the dialog straight away, with the project's folder, and Settings stays shut.
    expect(r.dialog).toMatchObject({ menu: false, dialogOpen: true, modal: true, focusInDialog: true, dialogTitle: "Telegram agents", folder: "chosen-project" });
    expect(r.dialog.calls).toContain("list");
    expect(r.dialog.calls).not.toContain("settings");
    expect(r.dialogClosed).toMatchObject({ dialogOpen: false, focusOnTrigger: true, menu: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);
