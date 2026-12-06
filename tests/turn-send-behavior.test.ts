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
 * Sending a message in the chat look: the real Transcript and stylesheets in
 * an offscreen window. The message moves --look-send-top under the top of the
 * transcript and stays there while the answer fills the space under it; the
 * held space never shows between turns; a chat opened again starts at its
 * end; a chat past 100 items lands the same; with the switch off nothing of
 * this happens.
 */
it("holds a sent message near the top while its answer fills the view, and leaves no blank between turns", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-turn-send-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {Transcript} from './src/renderer/src/components/Transcript.tsx';
      import {timelineStepTitle} from './src/renderer/src/components/TimelineWork.tsx';
      import {outsideTurnView} from './src/renderer/src/outsideTurns.ts';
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
      const asked=new Set();
      window.agenc=new Proxy({timeline:true,platform:'linux',clipboardWrite:async()=>{},readLocalPageTitle:async()=>null,terminalAvailable:async()=>false,terminalRunShells:async()=>({}),resolveMessagePaths:async()=>({})},{get:(target,key)=>key in target?target[key]:(asked.add(String(key)),undefined)});
      const line='The answer fills the space under the message while the view holds still, and the person reads it from the top.';
      const turn=(i,end=true)=>[{kind:'user',id:'user-'+i,text:'Question '+i+': does the view hold?',delivery:'committed'},{kind:'assistant',id:'answer-'+i,text:line+' '+line,turnId:'turn-'+i},...(end?[{kind:'turn-result',id:'result-'+i,ok:true,text:'',turnId:'turn-'+i,stopReason:'completed',durationMs:2000}]:[])];
      // An outside agent's chat: whole turns with their times (six turns three hours ago, then one now).
      const ago=Date.now()-3*3600000;
      const wireTurn=(i,start,end)=>({id:'t'+i,source:'outside',agent:{kind:'claude-code'},startedAt:start,...(end!==undefined?{endedAt:end,end:{state:'done'}}:{}),usage:{mark:'missing'},
        parts:[{id:'user-o'+i,type:'message',role:'user',text:'Question '+i+': and the outside agent?',final:true},...(end!==undefined?[{id:'answer-o'+i,type:'message',role:'agent',text:line+' '+line,final:true}]:[])]});
      const wire=count=>Array.from({length:count},(_,i)=>wireTurn(i+1,ago+i*300000,ago+i*300000+60000));
      const running=i=>wireTurn(i,Date.now(),undefined);
      let state={items:[],streaming:false,sent:0,session:'chat-a',timeline:true,wire:null};
      const draw=()=>{
        const view=state.wire?outsideTurnView(state.wire,state.streaming,timelineStepTitle):null;
        flushSync(()=>root.render(<div className="app"><main className="main"><div className="main-column"><div className="work-row"><div className="panel">
          <Transcript items={view?view.items:state.items} {...(view?{timelineTurns:view.turns}:{})} streaming={state.streaming} turnStartedAt={Date.now()} sessionKey={state.session} {...(state.timeline?{timeline:true,sentMessage:state.sent}:{})}/>
          <div className="composer"><div className="composer-inner"><textarea rows="2" defaultValue=""/></div></div>
        </div></div></div></main></div>));
      };
      const set=next=>{state={...state,...next};draw();};
      const turns=(from,count)=>Array.from({length:count},(_,i)=>turn(from+i)).flat();
      const measure=()=>{
        const scroller=document.querySelector('.transcript'),box=scroller.getBoundingClientRect(),inner=scroller.querySelector(':scope > .transcript-inner');
        const wraps=inner.querySelectorAll(':scope > .msg-user-wrap'),wrap=wraps[wraps.length-1],prev=wrap?.previousElementSibling;
        const ticker=document.querySelector('.ticker-flow .turn-ticker');
        const time=prev?.classList.contains('tl-turn-time')?prev:null,words=time?document.createRange():null;
        words?.selectNodeContents(time);
        const column=inner.getBoundingClientRect(),said=words?.getBoundingClientRect();
        return{scrollTop:scroller.scrollTop,distance:scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight,minHeight:inner.style.minHeight,
          messageTop:wrap?wrap.getBoundingClientRect().top-box.top:null,
          prevGap:prev&&wrap?wrap.getBoundingClientRect().top-prev.getBoundingClientRect().bottom:null,prevClass:prev?prev.className:null,
          ticker:ticker&&wrap?ticker.getBoundingClientRect().top-wrap.querySelector('.msg-user').getBoundingClientRect().bottom:null,
          time:time?{text:time.textContent,top:time.getBoundingClientRect().top-box.top,
            gap:wrap.querySelector('.msg-user').getBoundingClientRect().top-time.getBoundingClientRect().bottom,
            centre:(said.left+said.right)/2-(column.left+column.right)/2}:null,
          timesInWraps:inner.querySelectorAll('.msg-user-wrap .tl-turn-time').length,
          jump:!!document.querySelector('.jump-bottom'),
          overlay:!!document.querySelector('.ticker-overlay'),longHistory:inner.classList.contains('long-history'),errors:[...errors],asked:[...asked]};
      };
      window.fixture={set,turns,turn,wire,running,line,measure,state:()=>state};
    `, resolveDir: repo, loader: "jsx", sourcefile: "turn-send-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark tl-motion tl-look"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow,Menu}=require('electron');
      app.setPath('userData',process.env.TURN_SEND_PROFILE);app.commandLine.appendSwitch('disable-gpu');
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
          await win.loadFile(process.env.TURN_SEND_HTML);await settle();
          // A full chat, opened at its end.
          await js('fixture.set({items:fixture.turns(1,8)});');await settle(300);
          out.opened=await js('return fixture.measure();');
          // Send: the new message, the turn running, nothing answered yet.
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-9",text:"Question 9: does the view hold?",delivery:"submitting"}],streaming:true,sent:s.sent+1});');
          await settle(700);
          out.sent=await js('return fixture.measure();');
          // The first words, then the whole answer: the message does not move.
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"assistant",id:"answer-9",text:"The first words",turnId:"turn-9"}]});');await settle(200);
          out.first=await js('return fixture.measure();');
          await js('const s=fixture.state();fixture.set({items:[...s.items.slice(0,-1),...fixture.turn(9).slice(1)].map(i=>i.id==="user-9"?{...i,delivery:"committed"}:i),streaming:false});');await settle(300);
          out.finished=await js('return fixture.measure();');
          // The next message comes right after the finished turn: no blank between them.
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-10",text:"Question 10: and now?",delivery:"submitting"}],streaming:true,sent:s.sent+1});');
          await settle(700);
          out.next=await js('return fixture.measure();');
          // A message sent from the queue when the turn ends (no send from the composer): held the same.
          await js('const s=fixture.state();fixture.set({items:[...s.items,...fixture.turn(10).slice(1)].map(i=>i.id==="user-10"?{...i,delivery:"committed"}:i),streaming:false});');await settle(300);
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-11",text:"Question 11: sent from the queue",delivery:"submitting"}],streaming:true});');
          await settle(700);
          out.queued=await js('return fixture.measure();');
          // The person scrolls up to read; the next queued message leaves the view where they are.
          await js('const s=fixture.state();fixture.set({items:[...s.items,...fixture.turn(11).slice(1)],streaming:false});');await settle(300);
          await js('const t=document.querySelector(".transcript");t.dispatchEvent(new WheelEvent("wheel",{deltaY:-300,bubbles:true}));t.scrollTop=Math.max(0,t.scrollTop-300);');await settle(300);
          out.reading=await js('return fixture.measure();');
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-12",text:"Question 12: sent while they read",delivery:"submitting"}],streaming:true});');
          await settle(700);
          out.readingQueued=await js('return fixture.measure();');
          // A chat just started: its first message, with the time, at the top; a long first answer is not followed.
          await js('fixture.set({session:"chat-new",items:[{kind:"user",id:"user-1",text:"Question 1: a new chat",delivery:"submitting"}],streaming:true});');await settle(500);
          out.fresh=await js('return fixture.measure();');
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"assistant",id:"answer-1",text:Array.from({length:30},()=>fixture.line).join("\\n\\n"),turnId:"turn-1"}]});');await settle(500);
          out.freshLong=await js('return fixture.measure();');
          // An outside agent's chat: a message sent hours after the last turn gets the time, and the page turns to it.
          await js('fixture.set({session:"chat-outside",wire:fixture.wire(6),items:[],streaming:false,sent:0});');await settle(300);
          out.outsideOpened=await js('return fixture.measure();');
          await js('const s=fixture.state();fixture.set({wire:[...s.wire,fixture.running(7)],streaming:true,sent:1});');
          await settle(700);
          out.pause=await js('return fixture.measure();');
          // Going to a message that has a time (as the prompt rail does) shows the time with it.
          await js('document.querySelector("[data-item-id=user-o1]").scrollIntoView({block:"start"});');await settle(200);
          out.toTimedMessage=await js('const t=document.querySelector(".transcript"),w=document.querySelector("[data-item-id=user-o1]"),time=w.previousElementSibling;return{isTime:time.classList.contains("tl-turn-time"),timeTop:time.getBoundingClientRect().top-t.getBoundingClientRect().top,errors:[]};');
          await js('fixture.set({wire:null});');
          // Another chat, then back: each opens at its end with no held space.
          await js('fixture.set({session:"chat-b",items:fixture.turns(1,3),streaming:false,sent:0});');await settle(300);
          out.otherChat=await js('return fixture.measure();');
          // A chat past 100 items: answers are laid out only near the view, and the message lands the same.
          await js('fixture.set({session:"chat-long",items:fixture.turns(1,40),streaming:false,sent:0});');await settle(400);
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-41",text:"Question 41: does the view hold?",delivery:"submitting"}],streaming:true,sent:1});');
          await settle(800);
          out.long=await js('return fixture.measure();');
          // Reduced motion: the page turns at once, to the same place.
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          await js('fixture.set({session:"chat-reduced",items:fixture.turns(1,8),streaming:false,sent:0});');await settle(300);
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-9",text:"Question 9: and with reduced motion?",delivery:"submitting"}],streaming:true,sent:1});');
          await settle(300);
          out.reduced=await js('return fixture.measure();');
          // A second send changes the held height the first one set: it lands the same.
          await js('const s=fixture.state();fixture.set({items:[...s.items,...fixture.turn(9).slice(1)].map(i=>i.id==="user-9"?{...i,delivery:"committed"}:i),streaming:false});');await settle(300);
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-10",text:"Question 10: and again?",delivery:"submitting"}],streaming:true,sent:2});');
          await settle(300);
          out.reducedAgain=await js('return fixture.measure();');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          // The switch off: a send keeps today's behaviour, at the end with no held space.
          await js('fixture.set({session:"chat-off",timeline:false,items:fixture.turns(1,8),streaming:false,sent:0});');await settle(300);
          await js('const s=fixture.state();fixture.set({items:[...s.items,{kind:"user",id:"user-9",text:"Question 9",delivery:"submitting"}],streaming:true});');await settle(500);
          out.off=await js('return fixture.measure();');
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify(out),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", TURN_SEND_PROFILE: join(directory, "profile"),
        TURN_SEND_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => child.kill("SIGKILL"), 50_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Turn send fixture exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const out = JSON.parse(output.slice(marker + 7));
    const context = JSON.stringify(out);
    for (const step of Object.values(out) as { errors: string[] }[]) expect(step.errors, context).toEqual([]);
    // Opened at the end, nothing held.
    expect(out.opened.distance, context).toBeLessThan(2);
    expect(out.opened.minHeight, context).toBe("");
    // Sent: the message 24 px under the top, the live line where the answer starts, in the turn.
    expect(Math.abs(out.sent.messageTop - 24), context).toBeLessThanOrEqual(1);
    expect(out.sent.minHeight, context).not.toBe("");
    expect(out.sent.overlay, context).toBe(false);
    expect(Math.abs(out.sent.ticker - 40), context).toBeLessThanOrEqual(1);
    // The first words and the finished answer move nothing.
    for (const step of [out.first, out.finished]) {
      expect(Math.abs(step.scrollTop - out.sent.scrollTop), context).toBeLessThanOrEqual(0.5);
      expect(Math.abs(step.messageTop - out.sent.messageTop), context).toBeLessThanOrEqual(0.5);
    }
    // The next message sits the turn gap after the finished turn's row: the held space never shows between turns.
    expect(out.next.prevClass, context).toContain("tl-answer-actions");
    expect(Math.abs(out.next.prevGap - 40), context).toBeLessThanOrEqual(1);
    expect(Math.abs(out.next.messageTop - 24), context).toBeLessThanOrEqual(1);
    // A message from the queue turns the page like a send.
    expect(Math.abs(out.queued.messageTop - 24), context).toBeLessThanOrEqual(1);
    expect(out.queued.minHeight, context).not.toBe("");
    // While the person reads above, a message from the queue does not move the view.
    expect(out.reading.jump, context).toBe(true);
    expect(Math.abs(out.readingQueued.scrollTop - out.reading.scrollTop), context).toBeLessThanOrEqual(0.5);
    expect(out.readingQueued.jump, context).toBe(true);
    // A chat just started: the time over its first message, centred, --look-time-gap above the bubble.
    expect(out.fresh.scrollTop, context).toBe(0);
    expect(out.fresh.minHeight, context).not.toBe("");
    expect(out.fresh.time?.text, context).toMatch(/^Today \d/);
    expect(Math.abs(out.fresh.time.gap - 16), context).toBeLessThanOrEqual(1);
    expect(Math.abs(out.fresh.time.centre), context).toBeLessThanOrEqual(1);
    expect(out.fresh.timesInWraps, context).toBe(0);
    // Its long first answer runs past the bottom: the view stays and the latest button shows.
    expect(out.freshLong.scrollTop, context).toBe(0);
    expect(out.freshLong.jump, context).toBe(true);
    // A message hours after the last turn: its time sits where the message would, the bubble under it.
    expect(out.outsideOpened.distance, context).toBeLessThan(2);
    expect(out.pause.time?.text, context).toMatch(/^Today \d/);
    expect(Math.abs(out.pause.time.top - 24), context).toBeLessThanOrEqual(1);
    expect(Math.abs(out.pause.time.gap - 16), context).toBeLessThanOrEqual(1);
    expect(out.pause.prevClass, context).toBe("tl-turn-time");
    expect(out.toTimedMessage.isTime, context).toBe(true);
    expect(Math.abs(out.toTimedMessage.timeTop), context).toBeLessThanOrEqual(1);
    // Another chat opens at its end, with no held space.
    expect(out.otherChat.distance, context).toBeLessThan(2);
    expect(out.otherChat.minHeight, context).toBe("");
    // Past 100 items the message lands the same.
    expect(out.long.longHistory, context).toBe(true);
    expect(Math.abs(out.long.messageTop - 24), context).toBeLessThanOrEqual(1);
    // Reduced motion lands the message in the same place, at once.
    expect(Math.abs(out.reduced.messageTop - 24), context).toBeLessThanOrEqual(1);
    expect(Math.abs(out.reducedAgain.messageTop - 24), context).toBeLessThanOrEqual(1);
    // Switch off: today's behaviour, followed at the end with the live line over the bottom.
    expect(out.off.minHeight, context).toBe("");
    expect(out.off.overlay, context).toBe(true);
    expect(out.off.messageTop, context).toBeGreaterThan(200);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
