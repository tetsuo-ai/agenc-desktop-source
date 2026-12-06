import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

interface MotionFrame {
  readonly time: number;
  readonly height: number;
  readonly detailHeight: number;
  readonly expanded: boolean;
}

function expectInterpolated(frames: readonly MotionFrame[], from: number, to: number): void {
  const low = Math.min(from, to), high = Math.max(from, to);
  const intermediate = frames.filter(frame => frame.height > low + 2 && frame.height < high - 2);
  expect(intermediate.length).toBeGreaterThanOrEqual(3);
  expect(new Set(intermediate.map(frame => Math.round(frame.height))).size).toBeGreaterThanOrEqual(3);
  expect(Math.abs(frames.at(-1)!.height - to)).toBeLessThan(2);
  // A fade over an immediate layout change has no intermediate card heights.
  // A delayed snap after a nominal animation also fails this continuity check.
  for (let index = 1; index < frames.length; index += 1) {
    expect(Math.abs(frames[index]!.height - frames[index - 1]!.height)).toBeLessThan((high - low) * 0.7);
  }
}

it("animates provider card layout, reverses continuously, and respects reduced motion without repeating provider work", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-provider-card-motion-"));
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html");
  const main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {ProvidersPane} from './src/renderer/src/components/ProvidersPane.tsx';
        import {initialProviderBalance} from './src/shared/providerBalance.ts';
        import './src/renderer/styles.css';
        const calls={probes:[],local:[],auth:[],apply:[],changed:[],keys:[],deletes:[],signins:[],signouts:[],models:[],balances:[],warnings:[],clicks:[]};
        let completeProbe;
        window.agenc={
          providerAuthState:async provider=>{calls.auth.push(provider);return {provider,preference:'auto',effectiveMode:null,available:{oauth:false,apiKey:false},appliesTo:'new-sessions'};},
          setProviderAuthMode:async(provider,mode)=>{calls.apply.push({provider,mode});throw Error('Unexpected authentication change');},
          openaiAuthMode:async()=>null,
          providerBalance:async provider=>{calls.balances.push(provider);return initialProviderBalance(provider);},
          openExternal:async()=>{},
        };
        const api={
          entries:[{provider:'cerebras',usable:true,keyEnvVar:'CEREBRAS_API_KEY',keyStatus:'present'}],error:null,
          storedKeys:['CEREBRAS_API_KEY'],
          onSetKey:(provider,envVar)=>calls.keys.push({provider,envVar}),onDeleteKey:envVar=>calls.deletes.push(envVar),
          grokAccount:null,grokBusy:false,grokError:null,grokProgress:null,
          onGrokSignIn:()=>calls.signins.push('grok'),onGrokSignOut:()=>calls.signouts.push('grok'),
          openaiAccount:null,openaiBusy:false,openaiError:null,openaiAuthMode:null,openaiAuthModeKnown:true,
          credentialGeneration:0,openaiCredentialGeneration:0,
          onOpenaiSignIn:()=>calls.signins.push('openai'),onOpenaiSignOut:()=>calls.signouts.push('openai'),
          onProbeCloud:(provider,url,authEnvVar)=>{
            calls.probes.push({provider,url,authEnvVar});
            return provider==='cerebras'?new Promise(resolve=>{completeProbe=resolve;}):Promise.resolve({ok:true,models:[]});
          },
          onProbeLocal:async(provider,url)=>{calls.local.push({provider,url});return {ok:true,models:[]};},
          onSaveLocalUrl:async()=>{},compatBaseUrl:null,compatEntry:undefined,
          defaultProvider:'cerebras',defaultModel:'gpt-oss-120b',onUseProvider:(provider,model)=>calls.models.push({provider,model}),
          onAuthChanged:provider=>calls.changed.push(provider),
          spendWarnings:{},onSpendWarningChange:(provider,amount)=>calls.warnings.push({provider,amount}),
        };
        const root=createRoot(document.getElementById('root'));
        flushSync(()=>root.render(<ProvidersPane api={api}/>));
        const card=()=>document.querySelector('.prov-card[data-provider="cerebras"]');
        const snapshot=()=>{
          const node=card(),disclosure=node.querySelector('.prov-card-disclosure'),detail=node.querySelector('.prov-detail');
          return {time:performance.now(),height:node.getBoundingClientRect().height,
            detailHeight:detail?.getBoundingClientRect().height??0,
            disclosureHeight:disclosure?.getBoundingClientRect().height??0,
            expanded:node.querySelector('.prov-row').getAttribute('aria-expanded')==='true',
            inert:disclosure?.inert??false,ariaHidden:disclosure?.getAttribute('aria-hidden')??null,
            focusInDetail:detail?.contains(document.activeElement)??false,
            detailText:detail?.textContent??'',
            modelCount:node.querySelector('.prov-model-count')?.textContent??null,
            reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
            transitionDuration:disclosure?getComputedStyle(disclosure).transitionDuration:null,
          };
        };
        let trace=[],frame=0;
        const sample=()=>{trace.push(snapshot());frame=requestAnimationFrame(sample);};
        let motionPlan=[],motions=[],heldMotion=null;
        const advanceMotion=(motion,until)=>{
          // Seek the actual browser-created height transition. Sampling its
          // timeline does not depend on the hosted runner painting at 60 fps.
          for(const fraction of [0,.025,.05,.075,.1,.125,.15,.2,.3,.4,.55,.75,1]){
            if(fraction<motion.fraction||fraction>until)continue;
            motion.animation.currentTime=motion.duration*fraction;
            motion.frames.push(snapshot());
          }
          motion.animation.currentTime=motion.duration*until;
          motion.fraction=until;motion.end=snapshot();
          if(until===1)motion.animation.finish();
          return motion;
        };
        const controlMotion=until=>{
          const disclosure=card().querySelector('.prov-card-disclosure');
          // Reading layout commits React's measured height and creates the CSS transition.
          snapshot();
          const animation=disclosure.getAnimations().find(value=>value instanceof CSSTransition&&value.transitionProperty==='height');
          if(!animation)throw Error('Missing native height CSSTransition');
          const duration=animation.effect.getComputedTiming().duration;
          if(typeof duration!=='number'||duration<=0||duration>1000)throw Error('Invalid disclosure transition duration: '+duration);
          animation.pause();animation.currentTime=0;
          const motion={animation,duration,fraction:0,start:snapshot(),frames:[]};
          heldMotion=advanceMotion(motion,until);motions.push(motion);
        };
        const nativeClicks=new WeakMap();
        document.addEventListener('click',event=>{
          if(event.target instanceof Element&&event.target.closest('[data-provider="cerebras"] .prov-row')){
            const click={trusted:event.isTrusted,...snapshot()};nativeClicks.set(event,click);calls.clicks.push(click);
          }
        },true);
        document.addEventListener('click',event=>{
          const click=nativeClicks.get(event);
          // React's root listener has queued its discrete update before this
          // document listener. Sample its commit before another painted frame.
          if(click)queueMicrotask(()=>{
            click.after=snapshot();
            if(motionPlan.length){
              const until=motionPlan.shift();
              try{controlMotion(until);}catch(error){motions.push({error:String(error.stack||error)});}
            }
          });
        });
        window.providerMotion={
          snapshot,
          start:()=>{cancelAnimationFrame(frame);trace=[snapshot()];frame=requestAnimationFrame(sample);},
          stop:()=>{cancelAnimationFrame(frame);return trace;},
          arm:plan=>{motionPlan=[...plan];motions=[];heldMotion=null;},
          motions:()=>motions.map(({animation,...motion})=>motion),
          finishMotion:()=>{if(!heldMotion)throw Error('No paused disclosure transition');advanceMotion(heldMotion,1);},
          point:()=>{const row=card().querySelector('.prov-row');row.scrollIntoView({block:'nearest'});const rect=row.getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};},
          focusRow:()=>card().querySelector('.prov-row').focus(),
          tryDetailFocus:()=>{card().querySelector('.prov-detail button,.prov-detail input')?.focus();return snapshot();},
          resolveModels:()=>{
            if(!completeProbe)throw Error('Missing held Cerebras model request');
            completeProbe({ok:true,models:Array.from({length:5},(_,index)=>'fixture-cerebras-'+index+'-long-live-model-name-'.repeat(7))});
            completeProbe=null;
          },
          calls:()=>JSON.parse(JSON.stringify(calls)),
          frames:async count=>{for(let index=0;index<count;index++)await new Promise(resolve=>requestAnimationFrame(resolve));return snapshot();},
        };
      `, resolveDir: repo, sourcefile: "provider-card-motion-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, `<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><style>html,body{margin:0;width:100%;min-height:100%}body{background:var(--ui-surface-0,var(--bg));overflow:auto}main{max-width:700px;margin:0 auto;padding:18px;box-sizing:border-box}</style></head><body><main><div id="root"></div><button id="after-providers">After providers</button></main><script src="${pathToFileURL(renderer).href}"></script></body></html>`);
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.PROVIDER_MOTION_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:800,height:1000,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const snapshot=()=>js('return window.providerMotion.snapshot();');
        const start=()=>js('window.providerMotion.start();');
        const stop=()=>js('return window.providerMotion.stop();');
        const click=async(count=1)=>{const point=await js('return window.providerMotion.point();');for(let index=0;index<count;index++){win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});}};
        const motions=async count=>{
          const deadline=Date.now()+3000;
          while(true){const values=await js('return window.providerMotion.motions();');const failure=values.find(value=>value.error);if(failure)throw Error(failure.error);if(values.length===count)return values;if(Date.now()>deadline)throw Error('Native clicks did not commit '+count+' transitions');await wait(10);}
        };
        const key=code=>{win.webContents.sendInputEvent({type:'keyDown',keyCode:code});win.webContents.sendInputEvent({type:'keyUp',keyCode:code});};
        const checkpoint=name=>process.stdout.write('PROVIDER_MOTION_STEP:'+name+'\n');
        try{
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await win.loadFile(process.env.PROVIDER_MOTION_HTML);await wait(180);
          checkpoint('loaded');
          const initial=await snapshot(),initialCalls=await js('return window.providerMotion.calls();');
          await js('window.providerMotion.arm([1]);');await click();const [expansion]=await motions(1),expanded=expansion.end,expandFrames=expansion.frames;
          checkpoint('expanded');
          await js('window.providerMotion.arm([.15]);');await click();const [collapse]=await motions(1),closing=collapse.end;
          await js('window.providerMotion.focusRow();');const closedFocusAttempt=await js('return window.providerMotion.tryDetailFocus();');
          win.webContents.focus();key('Tab');await wait(35);const keyboard=await snapshot();
          await js('window.providerMotion.finishMotion();');const collapsed=await snapshot(),collapseFrames=(await motions(1))[0].frames;
          checkpoint('collapsed');
          // Deliver all three native clicks together; their commit microtasks
          // advance/reverse at defined partial progress before the next click.
          await js('window.providerMotion.arm([.2,.2,1]);');await click(3);
          const reversals=await motions(3),beforeReverse=reversals[0].end,afterReverse=reversals[1].start,
            beforeReopen=reversals[1].end,afterReopen=reversals[2].start,reopened=reversals[2].end,
            reverseFrames=reversals.flatMap(motion=>motion.frames);
          checkpoint('reversed');
          await start();await js('window.providerMotion.resolveModels();');await wait(650);
          const modelsArrived=await snapshot(),modelFrames=await stop();
          checkpoint('models');
          await click();await wait(650);await click();await wait(650);const callsAfterMotion=await js('return window.providerMotion.calls();');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          await js('return window.providerMotion.frames(2);');
          checkpoint('reduced');
          await click();const reducedClosed=await js('return window.providerMotion.frames(2);');
          await click();const reducedOpened=await js('return window.providerMotion.frames(2);');
          await wait(100);const reducedSettled=await snapshot();
          await click();const reducedClosedAgain=await js('return window.providerMotion.frames(2);');
          const finalCalls=await js('return window.providerMotion.calls();');
          const result='PROVIDER_MOTION_RESULT:'+JSON.stringify({initial,initialCalls,expanded,expandFrames,closing,closedFocusAttempt,keyboard,collapsed,collapseFrames,beforeReverse,afterReverse,beforeReopen,afterReopen,reopened,reverseFrames,modelsArrived,modelFrames,callsAfterMotion,reducedClosed,reducedOpened,reducedSettled,reducedClosedAgain,finalCalls,network,errors})+'\n';
          await new Promise((resolve,reject)=>process.stdout.write(result,error=>error?reject(error):resolve()));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(!win.isDestroyed())win.destroy();}
        app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", "--force-prefers-reduced-motion", `--user-data-dir=${profile}`, main], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PROVIDER_MOTION_PROFILE: profile, PROVIDER_MOTION_HTML: html },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Provider motion harness timed out: " + stdout + stderr)); }, 25_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Provider motion harness exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(value => value.startsWith("PROVIDER_MOTION_RESULT:"));
    if (!line) throw Error("Missing provider motion result: " + output);
    const result = JSON.parse(line.slice("PROVIDER_MOTION_RESULT:".length));
    expect(result.initial).toMatchObject({ expanded: false, disclosureHeight: 0, reduced: false });
    expect(result.expanded).toMatchObject({ expanded: true, inert: false });
    // Four compact settings rows (key, spend, models, zero data retention switch), including their separators.
    expect(Math.abs(result.expanded.height - result.initial.height - 179)).toBeLessThan(2);
    expectInterpolated(result.expandFrames, result.initial.height, result.expanded.height);
    expect(result.closing).toMatchObject({ expanded: false, inert: true, ariaHidden: "true" });
    expect(result.closing.disclosureHeight).toBeGreaterThan(2);
    expect(result.closedFocusAttempt.focusInDetail).toBe(false);
    expect(result.keyboard.focusInDetail).toBe(false);
    expect(result.collapsed).toMatchObject({ expanded: false, disclosureHeight: 0 });
    expect(Math.abs(result.collapsed.height - result.initial.height)).toBeLessThan(2);
    expectInterpolated(result.collapseFrames, result.expanded.height, result.initial.height);
    expect(result.beforeReverse.height).toBeGreaterThan(result.initial.height + 2);
    expect(result.beforeReverse.height).toBeLessThan(result.expanded.height - 2);
    expect(result.afterReverse.expanded).toBe(false);
    expect(result.beforeReopen.height).toBeLessThan(result.beforeReverse.height - 1);
    expect(result.afterReopen.expanded).toBe(true);
    // Compare the native click's commit in the same frame. Comparing after an
    // IPC round trip would mistake normal fast easing for a layout jump.
    for (const click of result.finalCalls.clicks.slice(3, 5)) {
      expect(click.after.expanded).not.toBe(click.expanded);
      expect(Math.abs(click.after.height - click.height)).toBeLessThan(2);
    }
    expect(Math.abs(result.reopened.height - result.expanded.height)).toBeLessThan(2);
    for (const frame of result.reverseFrames as readonly MotionFrame[]) {
      expect(frame.height).toBeGreaterThanOrEqual(result.initial.height - 1);
      expect(frame.height).toBeLessThanOrEqual(result.expanded.height + 1);
    }
    expect(result.modelsArrived.modelCount).toBe("5 models");
    expect(result.modelsArrived.detailText).not.toContain("fixture-cerebras-");
    // Model discovery updates only the count. Long live identifiers belong in
    // the picker and must not grow the compact card or cause a layout shift.
    for (const frame of result.modelFrames as readonly MotionFrame[]) {
      expect(Math.abs(frame.height - result.reopened.height)).toBeLessThan(2);
    }
    expect(Math.abs(result.modelsArrived.height - result.reopened.height)).toBeLessThan(2);
    expect(result.reducedClosed).toMatchObject({ reduced: true, expanded: false, disclosureHeight: 0 });
    expect(result.reducedOpened).toMatchObject({ reduced: true, expanded: true });
    expect(Math.abs(result.reducedOpened.height - result.modelsArrived.height)).toBeLessThan(2);
    expect(Math.abs(result.reducedOpened.height - result.reducedSettled.height)).toBeLessThan(1);
    expect(parseFloat(result.reducedOpened.transitionDuration)).toBeLessThanOrEqual(0.001);
    expect(result.reducedClosedAgain).toMatchObject({ expanded: false, disclosureHeight: 0 });
    for (const calls of [result.initialCalls, result.callsAfterMotion, result.finalCalls]) {
      expect(calls.probes.filter((probe: { provider: string }) => probe.provider === "cerebras")).toHaveLength(1);
      for (const key of ["auth", "apply", "changed", "keys", "deletes", "signins", "signouts", "models", "balances", "warnings"]) expect(calls[key]).toEqual([]);
    }
    expect(result.finalCalls.probes).toEqual(result.initialCalls.probes);
    expect(result.finalCalls.local).toEqual(result.initialCalls.local);
    expect(result.finalCalls.clicks.length).toBeGreaterThanOrEqual(10);
    expect(result.finalCalls.clicks.every((click: { trusted: boolean }) => click.trusted)).toBe(true);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35_000);
