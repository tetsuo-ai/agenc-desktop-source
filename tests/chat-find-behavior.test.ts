import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

/*
 * Find in chat, in the real Transcript with the real stylesheet: Cmd+F on
 * macOS and Ctrl+F elsewhere open the bar, it marks the open chat's matches
 * only, Enter and Shift+Enter move between them with a count, Esc closes it
 * and gives focus back, and the terminal keeps its own Cmd+F. Only message
 * text is searched, matches stay inside one paragraph, a match in wide code
 * is scrolled into view there, and an open dialog keeps Ctrl+F.
 * Set AGENC_CHAT_FIND_CAPTURES=1 to keep screenshots of a long chat.
 */
it("finds in the open chat with the keyboard alone", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-chat-find-"));
  const captures = process.env.AGENC_CHAT_FIND_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-chat-find-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {Transcript} from './src/renderer/src/components/Transcript.tsx';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root')),errors=[],keys=[];
      addEventListener('error',event=>errors.push(String(event.error?.stack||event.message)));
      addEventListener('unhandledrejection',event=>errors.push(String(event.reason?.stack||event.reason)));
      window.agenc=new Proxy({platform:'linux',clipboardWrite:async()=>{},readLocalPageTitle:async()=>null,terminalAvailable:async()=>false,terminalRunShells:async()=>({})},{get:(target,key)=>key in target?target[key]:()=>{throw Error('Unexpected API '+String(key))}});
      // Registered after the chat's own listener: sees whether the chat took the key.
      const watch=()=>addEventListener('keydown',event=>{if(event.key.toLowerCase()==='f')keys.push({prevented:event.defaultPrevented,meta:event.metaKey,ctrl:event.ctrlKey})});
      const pair=i=>[
        {kind:'user',id:'user-'+i,text:i===4?'Which Harbor release fixed the wallet?':'Question '+i+': what changed in the build?'},
        {kind:'assistant',id:'assistant-'+i,text:i%3===0
          ? 'Step '+i+' moved the harbor check before the release, so the wallet signs only what the review passed. The rest of the build stayed as it was.'
          : 'Step '+i+' kept the build as it was. Nothing in this part touched the wallet or the review window.'},
      ];
      let length=30;
      const set=(next=length)=>{
        length=next;
        const items=[...Array.from({length},(_,i)=>pair(i)).flat(),
          {kind:'assistant',id:'assistant-edges',text:'The tide reached the quay\n\nside streets stayed dry.\n\n\x60\x60\x60text\n'+'x'.repeat(400)+' farpoint\n\x60\x60\x60'}];
        flushSync(()=>root.render(<div className="app"><main className="main"><div className="main-column"><div className="work-row"><div className="panel">
          <Transcript items={items} streaming={false} sessionKey="chat-find-fixture" findInChat/>
          <div className="composer"><div className="composer-inner"><textarea className="fixture-composer" rows="2" defaultValue="harbor in the composer is not the chat"/></div></div>
          <section className="terminal-pane"><textarea className="fixture-terminal" defaultValue="harbor in the terminal is not the chat"/></section>
        </div></div></div></main></div>));
      };
      const state=()=>{
        const bar=document.querySelector('.chat-find'),input=document.querySelector('.chat-find-input');
        const all=CSS.highlights.get('agenc-find'),current=CSS.highlights.get('agenc-find-current');
        const at=current?[...current][0]:undefined,scroller=document.querySelector('.transcript');
        const box=at?.getBoundingClientRect(),view=scroller.getBoundingClientRect();
        const inChat=range=>scroller.contains(range.startContainer)&&scroller.contains(range.endContainer);
        const ranges=[...(all??[]),...(current??[])];
        return{open:!!bar,role:bar?.getAttribute('role')??null,label:input?.getAttribute('aria-label')??null,
          focused:document.activeElement===input,focus:document.activeElement?.className??null,
          count:document.querySelector('.chat-find-count')?.textContent??null,live:document.querySelector('.chat-find-count')?.getAttribute('aria-live')??null,
          marks:ranges.length,allInChat:ranges.every(inChat),current:at?String(at):null,
          currentInView:box?box.top>=view.top&&box.bottom<=view.bottom:null,errors:[...errors],keys:[...keys]};
      };
      const focus=selector=>document.querySelector(selector).focus();
      // A button inside an answer: its label is not message text.
      const button=()=>{const b=document.createElement('button');b.className='fixture-button';b.textContent='harbor action';document.querySelector('.msg-assistant .md').append(b);};
      const dialog=on=>{if(on){const d=document.createElement('div');d.className='fixture-dialog';d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');d.textContent='Settings';d.style.cssText='position:fixed;left:10px;top:10px;width:80px;height:40px';document.body.append(d);}else document.querySelector('.fixture-dialog')?.remove();};
      const codeScroll=()=>{const pre=[...document.querySelectorAll('.md pre')].at(-1);return pre?pre.scrollLeft:-1;};
      const platform=name=>{window.agenc.platform=name;set();};
      const theme=dark=>document.documentElement.classList.toggle('theme-dark',dark);
      watch();set();
      window.fixture={set,state,focus,platform,theme,button,dialog,codeScroll};
    `, resolveDir: repo, loader: "jsx", sourcefile: "chat-find-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.terminal-pane{position:fixed;left:-9999px;top:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.CHAT_FIND_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1100,height:760,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        win.webContents.session.setPermissionRequestHandler((_owner,_permission,respond)=>respond(false));
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>cb({cancel:/^(https?|wss?|agenc-media):/i.test(request.url)}));
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
        const settle=()=>js('await document.fonts.ready;await new Promise(resolve=>setTimeout(resolve,120));await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));');
        const key=(keyCode,modifiers=[])=>{win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});if(keyCode.length===1&&modifiers.length===0)win.webContents.sendInputEvent({type:'char',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});};
        const enter=(modifiers=[])=>{win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter',modifiers});win.webContents.sendInputEvent({type:'char',keyCode:'\r',modifiers});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter',modifiers});};
        const state=async()=>{await settle();return js('return window.fixture.state();');};
        const shot=async name=>{if(process.env.CHAT_FIND_CAPTURES)await fs.writeFile(path.join(process.env.CHAT_FIND_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG());};
        try{
          await win.loadFile(process.env.CHAT_FIND_HTML);win.webContents.focus();await settle();const steps={};
          await js('window.fixture.focus(".fixture-composer");');
          key('F',['control']);steps.opened=await state();
          win.webContents.insertText('harbor');steps.typed=await state();
          await shot('find-dark-first-match');
          await js('window.fixture.theme(false);');await settle();await shot('find-light-first-match');await js('window.fixture.theme(true);');
          enter();steps.next=await state();
          enter(['shift']);enter(['shift']);steps.wrapped=await state();
          await shot('find-dark-last-match');
          await js('window.fixture.set(42);');steps.grown=await state();
          win.webContents.insertText('zzz');steps.none=await state();
          await shot('find-dark-no-results');
          await js('window.fixture.button();');
          await js('document.querySelector(".chat-find-input").select();');win.webContents.insertText('harbor');steps.withButton=await state();
          await js('document.querySelector(".chat-find-input").select();');win.webContents.insertText('quayside');steps.acrossParagraphs=await state();
          await js('document.querySelector(".chat-find-input").select();');win.webContents.insertText('farpoint');steps.wideCode=await state();
          steps.wideCode.codeScroll=await js('return window.fixture.codeScroll();');
          key('Escape');steps.closed=await state();
          await js('window.fixture.dialog(true);window.fixture.focus(".fixture-composer");');
          key('F',['control']);steps.underDialog=await state();
          await js('window.fixture.dialog(false);');
          await js('window.fixture.focus(".fixture-terminal");');
          key('F',['control']);steps.terminal=await state();
          await js('window.fixture.platform("darwin");window.fixture.focus(".fixture-composer");');
          key('F',['control']);steps.macCtrl=await state();
          key('F',['meta']);steps.macCmd=await state();
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify(steps),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, ["--no-sandbox", join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", CHAT_FIND_PROFILE: join(directory, "profile"),
        CHAT_FIND_HTML: join(directory, "index.html"), CHAT_FIND_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => child.kill("SIGKILL"), 35_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Chat find fixture exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const steps = JSON.parse(output.slice(marker + 7));
    if (captures) console.log("Chat find captures: " + captures);
    const context = JSON.stringify(steps);

    // Ctrl+F opens a labelled search bar with focus in it.
    expect(steps.opened, context).toMatchObject({ open: true, role: "search", label: "Find in chat", focused: true, count: "", live: "polite" });
    // Pairs 0, 3, ... 27 say "harbor" once and pair 4 asks about "Harbor": 11 matches, all in the chat.
    expect(steps.typed, context).toMatchObject({ count: "1 of 11", marks: 11, allInChat: true, currentInView: true });
    expect(steps.typed.current.toLowerCase()).toBe("harbor");
    expect(steps.next, context).toMatchObject({ count: "2 of 11", currentInView: true });
    expect(steps.wrapped, context).toMatchObject({ count: "11 of 11", currentInView: true });
    // The chat grows while the bar is open: the count follows, the place stays.
    expect(steps.grown, context).toMatchObject({ count: "11 of 15", marks: 15 });
    expect(steps.none, context).toMatchObject({ count: "No results", marks: 0 });
    // Only message text counts: a button's label inside an answer is not a match.
    expect(steps.withButton, context).toMatchObject({ count: "1 of 15", marks: 15 });
    // A match never runs from the end of one paragraph into the next.
    expect(steps.acrossParagraphs, context).toMatchObject({ count: "No results", marks: 0 });
    // A match at the far end of a wide code block is scrolled into view inside the block too.
    expect(steps.wideCode, context).toMatchObject({ count: "1 of 1", currentInView: true });
    expect(steps.wideCode.codeScroll, context).toBeGreaterThan(0);
    // Esc closes the bar, clears the marks and hands focus back.
    expect(steps.closed, context).toMatchObject({ open: false, marks: 0, focus: "fixture-composer" });
    // An open dialog keeps Ctrl+F: Find does not open behind it.
    expect(steps.underDialog, context).toMatchObject({ open: false });
    // The terminal keeps its own Ctrl+F.
    expect(steps.terminal, context).toMatchObject({ open: false });
    expect(steps.terminal.keys.at(-1), context).toMatchObject({ prevented: false, ctrl: true });
    // macOS: Ctrl+F is not Find, Cmd+F is.
    expect(steps.macCtrl, context).toMatchObject({ open: false });
    expect(steps.macCmd, context).toMatchObject({ open: true, focused: true });
    for (const step of Object.values(steps) as Array<{ errors: string[] }>) expect(step.errors, context).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
