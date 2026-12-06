import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
const opening = "I will inspect the project and run the local checks. Then I will review the results and report any issues before continuing.";

it("keeps the streamed opening note above the live ticker after later tool events, commit, and hydration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-opening-narration-ui-"));
  const captures = process.env.AGENC_OPENING_NARRATION_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-opening-narration-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {createSessionProjection,isTurnBusy,materializeTranscript,reduceSessionProjection} from './src/renderer/src/sessionProjection.ts';
      import {Transcript} from './src/renderer/src/components/Transcript.tsx';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root')),errors=[],calls=[];
      const opening=OPENING_TEXT,now=Date.now(),turnId='turn-1';
      let projection,mount=0,hydrations=0;
      addEventListener('error',event=>errors.push(String(event.error?.stack||event.message)));
      addEventListener('unhandledrejection',event=>errors.push(String(event.reason?.stack||event.reason)));
      window.agenc=new Proxy({platform:'darwin',clipboardWrite:async()=>{},readLocalPageTitle:async()=>null,terminalAvailable:async()=>false,terminalRunShells:async()=>({})},{get:(target,key)=>key in target?target[key]:(...args)=>{calls.push({method:String(key),args});throw Error('Unexpected API '+String(key))}});
      const render=()=>flushSync(()=>root.render(<Transcript key={mount} items={materializeTranscript(projection)}
        streaming={isTurnBusy(projection.turn)} turnStartedAt={now} sessionKey="opening-narration-fixture"/>));
      const action=value=>{projection=reduceSessionProjection(projection,value)};
      const live=event=>action({type:'live_event',envelope:{event,operationId:'op-1',clientMessageId:'client-1',turnId},receivedAt:now+10});
      const reset=()=>{
        projection=createSessionProjection();mount++;hydrations=0;
        action({type:'submit_requested',operationId:'op-1',clientMessageId:'client-1',itemId:'user-client-1',content:'Inspect the project.',submittedAt:now});
        live({type:'user_message_committed',text:'Inspect the project.',messageId:'user-1',clientMessageId:'client-1',eventId:'user-event',sequence:3});
        render();
      };
      const advance=stage=>{
        if(stage==='streamed'){
          for(const [start,end,sequence] of [[0,35,28],[35,75,50],[75,opening.length,74]])
            live({type:'text_delta',delta:opening.slice(start,end),messageId:'assistant-opening',eventId:'opening-delta-'+sequence,sequence});
        }else if(stage==='tools'){
          live({type:'tool_call',requestId:'tool-1',toolName:'Bash',input:{command:'git status --short'},eventId:'tool-event-1',sequence:79});
          live({type:'tool_call',requestId:'tool-2',toolName:'Read',input:{file_path:'/fixture/package.json'},eventId:'tool-event-2',sequence:80});
        }else if(stage==='committed'){
          live({type:'message_committed',text:opening,messageId:'assistant-opening',eventId:'opening-commit',sequence:83});
        }else if(stage==='hydrated'||stage==='hydrated-again'){
          const requestId='hydrate-'+(++hydrations);
          action({type:'hydrate_started',requestId});
          // Core names the running turn in a schema-2 snapshot; without it the turn reads as idle.
          action({type:'hydrate_succeeded',requestId,snapshot:{schemaVersion:2,sessionId:'session-1',historyEpoch:'epoch-1',asOfSequence:83,
            activeTurn:{turnId},
            entries:[{id:'user-1',role:'user',text:'Inspect the project.',sequence:3,clientMessageId:'client-1'},
              {id:'assistant-opening',role:'assistant',text:opening,sequence:83,commitEventId:'opening-commit',turnId}]}});
        }else throw Error('Unknown fixture stage '+stage);
        render();
      };
      const rect=node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
      const snapshot=()=>{
        const items=materializeTranscript(projection),messages=[...document.querySelectorAll('.msg-assistant')],message=messages.find(node=>node.textContent===opening);
        const ticker=document.querySelector('.turn-ticker'),scroller=document.querySelector('.transcript'),r=message?rect(message):null;
        const point=r?{x:r.left+Math.min(30,r.width/2),y:r.top+Math.min(8,r.height/2)}:null;
        return{items:items.map(item=>({kind:item.kind,id:item.id,...('text'in item?{text:item.text}:{})})),
          messages:messages.map(node=>({id:node.dataset.itemId,text:node.textContent})),streaming:isTurnBusy(projection.turn),
          note:r,ticker:ticker?rect(ticker):null,tickerText:ticker?.textContent??null,
          noteInFront:point?message.contains(document.elementFromPoint(point.x,point.y)):false,
          textOpacity:message?getComputedStyle(message.querySelector('.md > *')).opacity:null,
          scroller:rect(scroller),overflow:scroller.scrollWidth>scroller.clientWidth+1,errors:[...errors],calls:[...calls],storage:localStorage.length};
      };
      window.fixture={reset,advance,snapshot};reset();
    `.replace("OPENING_TEXT", JSON.stringify(opening)), resolveDir: repo, loader: "jsx", sourcefile: "assistant-opening-narration-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column;max-width:880px;margin:auto;padding:24px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.OPENING_NARRATION_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:920,height:760,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];let permissions=0;
        win.webContents.session.setPermissionRequestHandler((_owner,_permission,respond)=>{permissions++;respond(false)});
        win.webContents.session.setPermissionCheckHandler(()=>false);
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?|agenc-media):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
        const settle=()=>js('await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));await Promise.all(document.getAnimations().filter(animation=>animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{})));');
        const capture=async name=>{if(process.env.OPENING_NARRATION_CAPTURES)await fs.writeFile(path.join(process.env.OPENING_NARRATION_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG())};
        try{
          await win.loadFile(process.env.OPENING_NARRATION_HTML);await settle();const cases=[];
          for(const width of [920,420])for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,760);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';window.fixture.reset();');await settle();
            const empty=await js('return window.fixture.snapshot();');
            for(const stage of ['streamed','tools','committed','hydrated','hydrated-again']){
              await js('window.fixture.advance('+JSON.stringify(stage)+');');await settle();
              cases.push({width,theme,stage,state:await js('return window.fixture.snapshot();')});
              await capture((theme||'light').replaceAll(' ','-')+'-'+width+'-'+stage);
            }
            if(!empty.streaming||empty.messages.length!==0||!empty.ticker)throw Error('Fixture must start with one running turn and no assistant response');
          }
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify({cases,network,errors,permissions}),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", OPENING_NARRATION_PROFILE: join(directory, "profile"),
        OPENING_NARRATION_HTML: join(directory, "index.html"), OPENING_NARRATION_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => child.kill("SIGKILL"), 35_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Opening narration fixture exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    if (captures) {
      await writeFile(join(captures, "results.json"), JSON.stringify(result, null, 2));
      console.log(`Opening narration screenshots: ${captures}`);
    }
    expect(opening.length).toBeLessThanOrEqual(200);
    expect(result.cases).toHaveLength(40);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.permissions).toBe(0);
    for (const { width, theme, stage, state } of result.cases) {
      const context = JSON.stringify({ width, theme, stage });
      expect(state.messages, context).toEqual([{ id: expect.any(String), text: opening }]);
      expect(state.items.filter((item: { kind: string }) => item.kind === "assistant"), context).toEqual([{ id: expect.any(String), kind: "assistant", text: opening }]);
      expect(state.streaming, context).toBe(true);
      expect(state.note, context).not.toBeNull();
      expect(state.ticker, context).not.toBeNull();
      expect(state.note.bottom, context).toBeLessThanOrEqual(state.ticker.top + 1);
      expect(state.note.top, context).toBeGreaterThanOrEqual(state.scroller.top - 1);
      expect(state.note.right, context).toBeLessThanOrEqual(width + 1);
      expect(state.noteInFront, context).toBe(true);
      expect(state.textOpacity, context).toBe("1");
      expect(state.overflow, context).toBe(false);
      const firstTool = state.items.findIndex((item: { kind: string }) => item.kind === "tool");
      if (stage === "tools" || stage === "committed") expect(firstTool, context).toBeGreaterThan(-1);
      if (firstTool !== -1) expect(state.items.findIndex((item: { kind: string }) => item.kind === "assistant"), context).toBeLessThan(firstTool);
      expect(state.errors, context).toEqual([]);
      expect(state.calls, context).toEqual([]);
      expect(state.storage, context).toBe(0);
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 45_000);
