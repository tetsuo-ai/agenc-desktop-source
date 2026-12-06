import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
const repo = resolve(import.meta.dirname, '..');
const electron = createRequire(import.meta.url)('electron') as string;
// A Goal sent from the home composer used to leave the Goal tag lit there:
// the next "New session" still showed it, so the next plain message started
// another Goal. Both composers return to chat after accepting the run.
it('consumes Goal in home and its chat, and follow-ups never start a new run', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'goal-home-chip-'));
  const dir = `${temporary}.noindex`;
  await rename(temporary, dir);
  await mkdir(join(dir, 'home.noindex'));
  await mkdir(join(dir, 'agenc.noindex'));
  try {
    await build({stdin:{contents:String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      localStorage.setItem('agenc-desktop:last-cwd','/mock/repo');
      localStorage.setItem('agenc-desktop:last-provider','deepseek');
      localStorage.setItem('agenc-desktop:default-model','deepseek-v4-pro');
      installDevMock();window.agenc.platform='linux';
      window.agenc.providerStatus=async()=>[{provider:'deepseek',usable:true,status:'usable'}];
      const starts=[];const prompts=[];window.fixture={starts,prompts,terminal:false};
      const prompt=window.agenc.prompt;window.agenc.prompt=async(...args)=>{prompts.push(args);return prompt(...args);};
      const goalStatus=window.agenc.goalStatus;window.agenc.goalStatus=async(...args)=>{
        const status=await goalStatus(...args);return window.fixture.terminal?{...status,status:'failed',terminal:true,stopReason:'verification_failed'}:status;
      };
      const goalStart=window.agenc.goalStart;window.agenc.goalStart=async request=>{starts.push(request.goal);return goalStart(request);};
      createRoot(document.getElementById('root')).render(<App/>);
    `,resolveDir:repo,loader:'tsx'},bundle:true,format:'iife',platform:'browser',outfile:join(dir,'renderer.js'),logLevel:'silent',loader:{'.woff2':'dataurl','.ttf':'dataurl','.svg':'dataurl','.png':'dataurl'}});
    await writeFile(join(dir,'index.html'),'<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir,'main.cjs'),String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile.noindex'));app.commandLine.appendSwitch('user-data-dir',path.join(__dirname,'profile.noindex'));app.commandLine.appendSwitch('use-mock-keychain');app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const until=async s=>{for(let i=0;i<200;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,30));}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-600)'));};
        const chip='[...document.querySelectorAll(".composer button")].some(b=>b.getAttribute("aria-label")==="Goal, remove")';
        await win.loadFile(path.join(__dirname,'index.html'));
        await until('document.querySelector("textarea[aria-label=Message]")');
        await js('[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Add").click()');
        await until('[...document.querySelectorAll("button,[role=menuitem],[role=menuitemcheckbox]")].some(b=>(b.textContent||"").trim().startsWith("Goal"))');
        await js('[...document.querySelectorAll("button,[role=menuitem],[role=menuitemcheckbox]")].find(b=>(b.textContent||"").trim().startsWith("Goal")).click()');
        await until(chip);
        await js('document.querySelector("textarea[aria-label=Message]").focus()');win.webContents.focus();
        await win.webContents.insertText('Add mul(a, b) to src/math.js');
        win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
        await until('window.fixture.starts.length===1');
        await until('document.body.innerText.includes("Add mul(a, b) to src/math.js")');
        await until('!('+chip+')');
        const goalChatChip=await js('return '+chip);
        await until('document.querySelector("textarea[aria-label=Message]").placeholder===""');
        const send=async text=>{
          await js('document.querySelector("textarea[aria-label=Message]").focus()');win.webContents.focus();
          await win.webContents.insertText(text);
          win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
        };
        await send('Explain the current plan');
        await until('window.fixture.prompts.length===1');
        await js('window.fixture.terminal=true');
        await until('!document.querySelector(".goal-stage-line")');
        await send('What happened to the Goal?');
        await until('window.fixture.prompts.length===2');
        await js('[...document.querySelectorAll("button")].find(b=>(b.getAttribute("aria-label")||b.textContent.trim())==="New session").click()');
        await until('!document.querySelector(".session-item.active")||document.querySelector("textarea[aria-label=Message]")');
        await new Promise(r=>setTimeout(r,300));
        const homeChip=await js('return '+chip);
        console.log('RESULT:'+JSON.stringify({starts:await js('return window.fixture.starts'),goalChatChip,homeChip,prompts:await js('return window.fixture.prompts.length')}));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const output=await new Promise<string>((done,fail)=>{
      const child=spawn(electron,[join(dir,'main.cjs')],{env:{PATH:process.env.PATH,DISPLAY:process.env.DISPLAY,XAUTHORITY:process.env.XAUTHORITY,XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR,DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS,HOME:join(dir,'home.noindex'),AGENC_HOME:join(dir,'agenc.noindex'),ELECTRON_RUN_AS_NODE:''},stdio:['ignore','pipe','pipe']});
      let text='';const timer=setTimeout(()=>child.kill('SIGKILL'),25000);
      child.stdout.on('data',x=>text+=x);child.stderr.on('data',x=>text+=x);
      child.on('error',fail);child.on('close',code=>{clearTimeout(timer);code===0?done(text):fail(Error(text));});
    });
    const result=JSON.parse(output.split('\n').find(s=>s.startsWith('RESULT:'))!.slice(7));
    expect(result.starts).toEqual(['Add mul(a, b) to src/math.js']);
    expect(result.goalChatChip).toBe(false);
    expect(result.prompts).toBe(2);
    expect(result.homeChip).toBe(false);
  } finally { await rm(dir,{recursive:true,force:true}); }
},40000);
