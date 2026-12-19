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
 * Chats reopen where the person stopped reading: the real Transcript (as the
 * chat view draws it, rememberPlace on) and stylesheets in an offscreen
 * window. A chat left above its end opens at the same message at the same
 * height, with the latest button, even when new text came in meanwhile or
 * the chat was still loading; one left at its end opens there and follows new
 * text; sending, the prompt rail's links and the latest button work as before.
 * The place kept and the decisions are tests/chat-place.test.ts.
 */
it("opens each chat where it was left, and leaves sends, links and the latest button as they were", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-chat-place-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {Transcript} from './src/renderer/src/components/Transcript.tsx';
      import './src/renderer/styles.css';
      import './src/renderer/motion.css';
      import './src/renderer/src/look/tokens.css';
      import './src/renderer/src/look/prose.css';
      import './src/renderer/src/look/turn.css';
      import './src/renderer/src/look/composer.css';
      import './src/renderer/src/look/frame.css';
      import './src/renderer/src/look/lead.css';
      const root=createRoot(document.getElementById('root')),errors=[];
      addEventListener('error',event=>errors.push(String(event.error?.stack||event.message)));
      addEventListener('unhandledrejection',event=>errors.push(String(event.reason?.stack||event.reason)));
      window.agenc=new Proxy({timeline:true,platform:'linux',clipboardWrite:async()=>{},readLocalPageTitle:async()=>null,terminalAvailable:async()=>false,terminalRunShells:async()=>({}),resolveMessagePaths:async()=>({})},{get:(target,key)=>key in target?target[key]:undefined});
      const line='A long answer the person reads from the top, one paragraph after another, while other chats go on.';
      const turn=i=>[{kind:'user',id:'user-'+i,text:'Question '+i+': where was I?',delivery:'committed'},
        {kind:'assistant',id:'answer-'+i,text:Array.from({length:5},()=>line).join('\n\n'),turnId:'turn-'+i},
        {kind:'turn-result',id:'result-'+i,ok:true,text:'',turnId:'turn-'+i,stopReason:'completed',durationMs:2000}];
      const turns=(from,count)=>Array.from({length:count},(_,i)=>turn(from+i)).flat();
      let state={items:[],streaming:false,sent:0,session:'chat-a',opening:false};
      const draw=()=>flushSync(()=>root.render(<div className="app"><main className="main"><div className="main-column"><div className="work-row"><div className="panel">
        <Transcript rememberPlace timeline items={state.items} streaming={state.streaming} opening={state.opening} turnStartedAt={Date.now()} sessionKey={state.session} sentMessage={state.sent}/>
        <div className="composer"><div className="composer-inner"><textarea rows="2" defaultValue=""/></div></div>
      </div></div></div></main></div>));
      const set=next=>{state={...state,...next};draw();};
      const scroller=()=>document.querySelector('.transcript');
      // The person scrolls up with the wheel to a point a share of the way down the chat.
      const readAt=share=>{const t=scroller();t.dispatchEvent(new WheelEvent('wheel',{deltaY:-300,bubbles:true}));t.scrollTop=Math.round((t.scrollHeight-t.clientHeight)*share);};
      const top=id=>{const row=document.querySelector('[data-item-id="'+id+'"]');return row?row.getBoundingClientRect().top-scroller().getBoundingClientRect().top:null;};
      const firstOnScreen=()=>{const box=scroller().getBoundingClientRect();
        const row=[...document.querySelectorAll('[data-item-id]')].find(r=>r.getBoundingClientRect().bottom>box.top);
        return{id:row.dataset.itemId,top:row.getBoundingClientRect().top-box.top};};
      const measure=()=>{const t=scroller(),wraps=t.querySelectorAll(':scope > .transcript-inner > .msg-user-wrap'),wrap=wraps[wraps.length-1];
        return{scrollTop:t.scrollTop,distance:t.scrollHeight-t.scrollTop-t.clientHeight,jump:!!document.querySelector('.jump-bottom'),
          messageTop:wrap?wrap.getBoundingClientRect().top-t.getBoundingClientRect().top:null,
          longHistory:t.querySelector('.transcript-inner').classList.contains('long-history'),errors:[...errors]};};
      window.fixture={set,turns,turn,readAt,top,firstOnScreen,measure,state:()=>state};
    `, resolveDir: repo, loader: "jsx", sourcefile: "chat-place-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark tl-motion tl-look"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow,Menu}=require('electron');
      app.setPath('userData',process.env.CHAT_PLACE_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1200,height:800,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        win.webContents.session.setPermissionRequestHandler((_owner,_permission,respond)=>respond(false));
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>cb({cancel:/^(https?|wss?|agenc-media):/i.test(request.url)}));
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        win.webContents.setFrameRate(60);
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
        const settle=(ms=120)=>js('await document.fonts.ready;await new Promise(resolve=>setTimeout(resolve,'+ms+'));await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));');
        const out={};
        try{
          await win.loadFile(process.env.CHAT_PLACE_HTML);await settle();
          // Chat A opens at its end; the person scrolls up into an answer.
          await js('fixture.set({items:fixture.turns(1,12)});');await settle(300);
          out.aOpened=await js('return fixture.measure();');
          await js('fixture.readAt(0.45);');await settle(300);
          out.aLeft={...await js('return fixture.measure();'),row:await js('return fixture.firstOnScreen();')};
          // Chat B, read to its end.
          await js('fixture.set({session:"chat-b",items:fixture.turns(1,10)});');await settle(300);
          out.bOpened=await js('return fixture.measure();');
          // Back to A, which got a whole new turn meanwhile: the same row at the same height, the latest button showing.
          await js('fixture.set({session:"chat-a",items:fixture.turns(1,13)});');await settle(400);
          out.aBack={...await js('return fixture.measure();'),rowTop:await js('return fixture.top('+JSON.stringify(out.aLeft.row.id)+');')};
          // New text while the person reads above: nothing moves, the button stays.
          await js('const s=fixture.state();fixture.set({items:[...s.items,...fixture.turn(14)]});');await settle(400);
          out.aNewText={...await js('return fixture.measure();'),rowTop:await js('return fixture.top('+JSON.stringify(out.aLeft.row.id)+');')};
          // B, left at its end, opens at its end and follows new text.
          await js('fixture.set({session:"chat-b",items:fixture.turns(1,11)});');await settle(400);
          out.bBack=await js('return fixture.measure();');
          await js('const s=fixture.state();fixture.set({items:[...s.items,...fixture.turn(12)]});');await settle(900);
          out.bFollows=await js('return fixture.measure();');
          // A again, then a send: the sent message moves near the top as before.
          await js('fixture.set({session:"chat-a",items:fixture.turns(1,14)});');await settle(400);
          out.aAgain={...await js('return fixture.measure();'),rowTop:await js('return fixture.top('+JSON.stringify(out.aLeft.row.id)+');')};
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-15",text:"Question 15: sent after coming back",delivery:"submitting"}],streaming:true,sent:s.sent+1});');
          await settle(800);
          out.aSent=await js('return fixture.measure();');
          // C: left above its end, reopened, then a link to its second message (the prompt rail).
          await js('fixture.set({session:"chat-c",items:fixture.turns(1,12),streaming:false});');await settle(300);
          await js('fixture.readAt(0.6);');await settle(300);
          await js('fixture.set({session:"chat-b",items:fixture.turns(1,12)});');await settle(300);
          await js('fixture.set({session:"chat-c"});');await settle(400);
          out.cBack=await js('return fixture.measure();');
          await js('document.querySelector(".prompt-navigation-marker[data-prompt-id=user-2]").click();');await settle(1000);
          out.cLink={...await js('return fixture.measure();'),rowTop:await js('return fixture.top("user-2");')};
          // The latest button from a reopened chat goes to the end.
          await js('fixture.set({session:"chat-b"});');await settle(300);
          await js('fixture.set({session:"chat-c"});');await settle(400);
          await js('document.querySelector(".jump-bottom").click();');await settle(1200);
          out.cLatest=await js('return fixture.measure();');
          // A chat past 100 items lays out its answers only near the view: the row still lands where it was.
          await js('fixture.set({session:"chat-long",items:fixture.turns(1,40)});');await settle(400);
          await js('fixture.readAt(0.5);');await settle(400);
          out.longLeft={...await js('return fixture.measure();'),row:await js('return fixture.firstOnScreen();')};
          await js('fixture.set({session:"chat-b"});');await settle(300);
          await js('fixture.set({session:"chat-long"});');await settle(600);
          out.longBack={...await js('return fixture.measure();'),rowTop:await js('return fixture.top('+JSON.stringify(out.longLeft.row.id)+');')};
          // A chat still loading when it opens: the place comes back once its rows arrive.
          await js('fixture.set({session:"chat-d",items:fixture.turns(1,12)});');await settle(300);
          await js('fixture.readAt(0.3);');await settle(300);
          out.dLeft={...await js('return fixture.measure();'),row:await js('return fixture.firstOnScreen();')};
          await js('fixture.set({session:"chat-b"});');await settle(300);
          await js('fixture.set({session:"chat-d",items:[],opening:true});');await settle(300);
          await js('fixture.set({items:fixture.turns(1,12),opening:false});');await settle(400);
          out.dLoaded={...await js('return fixture.measure();'),rowTop:await js('return fixture.top('+JSON.stringify(out.dLeft.row.id)+');')};
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify(out),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", CHAT_PLACE_PROFILE: join(directory, "profile"),
        CHAT_PLACE_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => child.kill("SIGKILL"), 50_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Chat place fixture exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const out = JSON.parse(output.slice(marker + 7));
    const context = JSON.stringify(out);
    for (const step of Object.values(out) as { errors: string[] }[]) expect(step.errors, context).toEqual([]);
    // Opened at the end; left well above it.
    expect(out.aOpened.distance, context).toBeLessThan(2);
    expect(out.aLeft.distance, context).toBeGreaterThan(300);
    expect(out.aLeft.jump, context).toBe(true);
    // Another chat opens at its end.
    expect(out.bOpened.distance, context).toBeLessThan(2);
    expect(out.bOpened.jump, context).toBe(false);
    // Back: the same row at the same height with the latest button, and new text moves nothing.
    for (const step of [out.aBack, out.aNewText, out.aAgain]) {
      expect(Math.abs(step.rowTop - out.aLeft.row.top), context).toBeLessThanOrEqual(1);
      expect(step.jump, context).toBe(true);
    }
    expect(Math.abs(out.aNewText.scrollTop - out.aBack.scrollTop), context).toBeLessThanOrEqual(0.5);
    // A chat left at its end opens there and follows new text.
    expect(out.bBack.distance, context).toBeLessThan(2);
    expect(out.bBack.jump, context).toBe(false);
    expect(out.bFollows.distance, context).toBeLessThan(2);
    expect(out.bFollows.jump, context).toBe(false);
    // A send after coming back: the message 24 px under the top, as before.
    expect(Math.abs(out.aSent.messageTop - 24), context).toBeLessThanOrEqual(1);
    // A link to a message wins over the kept place; the latest button goes to the end.
    expect(out.cBack.jump, context).toBe(true);
    expect(out.cLink.rowTop, context).toBeGreaterThanOrEqual(-1);
    expect(out.cLink.rowTop, context).toBeLessThanOrEqual(48);
    expect(out.cLatest.distance, context).toBeLessThan(2);
    expect(out.cLatest.jump, context).toBe(false);
    // Past 100 items, and after loading, the row lands where it was.
    expect(out.longLeft.longHistory, context).toBe(true);
    expect(Math.abs(out.longBack.rowTop - out.longLeft.row.top), context).toBeLessThanOrEqual(1);
    expect(out.longBack.jump, context).toBe(true);
    expect(Math.abs(out.dLoaded.rowTop - out.dLeft.row.top), context).toBeLessThanOrEqual(1);
    expect(out.dLoaded.jump, context).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
