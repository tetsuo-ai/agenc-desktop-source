import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// The real Composer with its model pill, driven by real input events in an
// offscreen, sandboxed Electron window. No daemon, network or model.
it("response detail: placement, selection, automatic collapse, keyboard, dismissal and independence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-response-detail-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {Composer} from './src/renderer/src/components/Composer.tsx';
      import './src/renderer/styles.css';
      window.agenc=new Proxy({}, {get:()=>()=>Promise.resolve(undefined)});
      const calls={detail:[],effort:[],model:[],permission:[]};
      function Fixture(){
        const [value,setValue]=useState(null);
        const [disabledReason,setDisabledReason]=useState(undefined);
        window.fixture={calls,setValue,setDisabledReason};
        return <div className="app"><main className="main">
          <Composer running={false} disabled={false} onSend={()=>true} onStop={()=>{}}
            chips={{modelLabel:'Sonnet 5',modelValue:'claude-sonnet-5',providerId:'anthropic',modelOptions:[{value:'claude-sonnet-5',label:'Sonnet 5'}],
              onPickModel:next=>calls.model.push(next),permissionLabel:'ask every tool',permissionValue:'default',
              permissionOptions:[{value:'default',label:'Ask for every tool'}],onPickPermission:next=>calls.permission.push(next),
              effortValue:'high',onPickEffort:next=>calls.effort.push(next),
              responseDetail:{value,onChange:next=>{calls.detail.push(next);setValue(next);},...(disabledReason?{disabledReason}:{})}}}/>
        </main></div>;
      }
      window.fixtureState=()=>{
        const root=document.querySelector('.response-detail'),trigger=root.querySelector('.response-detail-trigger'),label=root.querySelector('.response-detail-label'),reveal=root.querySelector('.response-detail-reveal');
            const radios=[...root.querySelectorAll('[role=radio]')];const box=el=>el.getBoundingClientRect();
            const pill=document.querySelector('.composer .mep-pill');const cs=getComputedStyle(root);
            return {open:trigger.getAttribute('aria-expanded'),classOpen:root.classList.contains('is-open'),label:label.textContent,
              triggerName:trigger.getAttribute('aria-label'),labelName:label.getAttribute('aria-label'),group:root.querySelector('[role=radiogroup]').getAttribute('aria-label'),
              revealInert:reveal.inert,labelInert:label.inert,radios:radios.map(r=>r.textContent),checked:radios.map(r=>r.getAttribute('aria-checked')),
              tabbable:radios.map(r=>r.tabIndex),icon:trigger.querySelector('path').getAttribute('d'),lines:trigger.querySelector('path').getAttribute('d').split('M').length-1,
              active:document.activeElement===trigger?'trigger':radios.includes(document.activeElement)?'radio:'+document.activeElement.textContent:document.activeElement?.tagName,
              height:box(root).height,pillHeight:box(pill).height,triggerSize:[box(trigger).width,box(trigger).height],
              gap:box(pill).left-box(root).right,rightOfPill:box(root).right<=box(pill).left,
              firstInControls:document.querySelector('.composer-model-controls').firstElementChild===root,
              pillIsNext:root.nextElementSibling?.contains(pill)===true,
              oval:cs.backgroundColor,circle:getComputedStyle(trigger).backgroundColor,labelColor:getComputedStyle(label).color,
              border:cs.borderTopStyle,outline:cs.outlineStyle,shadow:cs.boxShadow,triggerBorder:getComputedStyle(trigger).borderTopStyle,triggerShadow:getComputedStyle(trigger).boxShadow,
              title:root.getAttribute('title'),disabled:trigger.getAttribute('aria-disabled'),calls:JSON.parse(JSON.stringify(window.fixture.calls))};
      };
      createRoot(document.getElementById('root')).render(<Fixture/>);
    `, resolveDir: repo, sourcefile: "response-detail-fixture.jsx", loader: "jsx" }, bundle: true,
      outfile: join(directory, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.app>.main{display:flex;flex-direction:column;justify-content:flex-end;min-width:0;padding:24px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:920,height:520,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,offscreen:true,backgroundThrottling:false}});
        win.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
        win.webContents.session.setPermissionCheckHandler(()=>false);
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const external=/^(https?|wss?):/.test(request.url);if(external)network.push(request.url);callback({cancel:external});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const click=async selector=>{
          const point=await js('const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};');
          win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait(40);
        };
        const key=async keyCode=>{win.webContents.focus();keyCode=keyCode.replace('Arrow','');win.webContents.sendInputEvent({type:'keyDown',keyCode});
          if(keyCode==='Enter')win.webContents.sendInputEvent({type:'char',keyCode:'\r'});if(keyCode==='Space')win.webContents.sendInputEvent({type:'char',keyCode:' '});
          win.webContents.sendInputEvent({type:'keyUp',keyCode});await wait(60);};
        const state=()=>js('return window.fixtureState()');
        try {
          await win.loadFile(path.join(__dirname,'index.html'));await wait(250);
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});

          // Collapsed, default Balanced, immediately left of the model pill and exactly its height.
          let s=await state();
          assert.equal(s.label,'Balanced');assert.equal(s.open,'false');assert.equal(s.revealInert,true);assert.equal(s.lines,2);
          assert.equal(s.triggerName,'Response detail: Balanced');assert.equal(s.labelName,'Change response detail: Balanced');assert.equal(s.group,'Response detail');
          assert.equal(s.firstInControls,true);assert.equal(s.pillIsNext,true);assert.equal(s.rightOfPill,true);assert.ok(s.gap>0&&s.gap<=12,'gap '+s.gap);
          assert.equal(s.height,s.pillHeight);assert.deepEqual(s.triggerSize,[s.pillHeight,s.pillHeight]);
          assert.equal(s.oval,'rgb(55, 55, 59)');assert.equal(s.circle,'rgb(41, 41, 44)');assert.equal(s.labelColor,'rgb(238, 238, 240)');
          assert.equal(s.border,'none');assert.equal(s.outline,'none');assert.equal(s.shadow,'none');assert.equal(s.triggerBorder,'none');assert.equal(s.triggerShadow,'none');

          // Clicking the label expands to the left into exactly three segments.
          const collapsedLeft=await js('return document.querySelector(".response-detail").getBoundingClientRect().left');
          await click('.response-detail-label');await wait(320);s=await state();
          assert.equal(s.open,'true');assert.equal(s.classOpen,true);assert.equal(s.revealInert,false);assert.equal(s.labelInert,true);
          assert.deepEqual(s.radios,['Concise','Balanced','Detailed']);assert.deepEqual(s.checked,['false','true','false']);assert.deepEqual(s.tabbable,[-1,0,-1]);
          assert.equal(s.active,'trigger');
          const openBox=await js('const r=document.querySelector(".response-detail-reveal").getBoundingClientRect(),p=document.querySelector(".composer .mep-pill").getBoundingClientRect();return {left:r.left,right:r.right,pill:p.left}');
          assert.ok(openBox.left<collapsedLeft,'opens toward the left');assert.ok(openBox.right<=openBox.pill,'never covers the model pill');

          // Selecting collapses automatically and keeps the chosen word in the oval.
          await click('.response-detail-segments [role=radio]:nth-child(1)');await wait(320);s=await state();
          assert.equal(s.open,'false');assert.equal(s.label,'Concise');assert.equal(s.lines,1);assert.equal(s.triggerName,'Response detail: Concise');
          assert.deepEqual(s.calls.detail,['low']);assert.equal(s.active,'trigger');
          // The circle opens it too; picking Detailed shows three lines.
          await click('.response-detail-trigger');await wait(320);assert.equal((await state()).open,'true');
          await click('.response-detail-segments [role=radio]:nth-child(3)');await wait(320);s=await state();
          assert.equal(s.label,'Detailed');assert.equal(s.lines,3);assert.deepEqual(s.calls.detail,['low','high']);
          // Picking the level already chosen closes without a change.
          await click('.response-detail-trigger');await wait(300);await click('.response-detail-segments [role=radio]:nth-child(3)');await wait(300);
          s=await state();assert.equal(s.open,'false');assert.equal(s.label,'Detailed');assert.deepEqual(s.calls.detail,['low','high']);

          // Escape dismisses and returns focus to the circle.
          await click('.response-detail-trigger');await wait(300);await key('Escape');await wait(280);s=await state();
          assert.equal(s.open,'false');assert.equal(s.active,'trigger');assert.equal(s.label,'Detailed');
          // Outside click dismisses.
          await click('.response-detail-trigger');await wait(300);await click('.composer textarea');await wait(280);
          assert.equal((await state()).open,'false');

          // Keyboard: Enter opens on the chosen level, arrows move it, Space picks and closes.
          await js('document.querySelector(".response-detail-trigger").focus()');
          await key('Enter');await wait(300);s=await state();assert.equal(s.open,'true');assert.equal(s.active,'radio:Detailed');
          await key('ArrowLeft');s=await state();assert.deepEqual(s.checked,['false','true','false']);assert.equal(s.active,'radio:Balanced');assert.equal(s.open,'true');
          await key('Home');s=await state();assert.equal(s.active,'radio:Concise');
          await key('ArrowLeft');s=await state();assert.equal(s.active,'radio:Detailed');
          await key('ArrowRight');s=await state();assert.equal(s.active,'radio:Concise');
          await key('End');s=await state();assert.equal(s.active,'radio:Detailed');
          await key('ArrowUp');await key('Space');await wait(300);s=await state();
          assert.equal(s.open,'false');assert.equal(s.label,'Balanced');assert.equal(s.active,'trigger');
          assert.deepEqual(s.calls.detail,['low','high',null,'low','high','low','high',null]);

          // Response detail never reaches the model, effort or permission controls.
          assert.deepEqual(s.calls.effort,[]);assert.deepEqual(s.calls.model,[]);assert.deepEqual(s.calls.permission,[]);
          assert.equal(await js('return document.querySelector(".composer .mep-pill").textContent'),'Sonnet 5High');

          // Older Core: visible, labelled, inoperable, explained.
          await js('window.fixture.setValue("high");window.fixture.setDisabledReason("This AgenC Core cannot set response detail. Update AgenC Core to use it.")');await wait(80);
          await click('.response-detail-label');await click('.response-detail-trigger');await wait(250);s=await state();
          assert.equal(s.open,'false');assert.equal(s.label,'Balanced');assert.equal(s.disabled,'true');
          assert.equal(s.title,'This AgenC Core cannot set response detail. Update AgenC Core to use it.');
          assert.deepEqual(s.calls.detail,['low','high',null,'low','high','low','high',null]);
          await js('window.fixture.setDisabledReason(undefined)');await wait(80);

          // Light theme keeps the same shape without the dark palette.
          await js('document.documentElement.className="platform-mac"');await wait(60);s=await state();
          assert.equal(s.label,'Detailed');assert.notEqual(s.oval,'rgb(55, 55, 59)');assert.equal(s.border,'none');assert.equal(s.shadow,'none');assert.equal(s.height,s.pillHeight);

          // Reduced motion removes the transitions.
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          assert.equal(await js('return getComputedStyle(document.querySelector(".response-detail-label")).transitionDuration.split(",").every(v=>parseFloat(v)<0.001)'),true);
          assert.equal(await js('return getComputedStyle(document.querySelector(".response-detail-reveal")).transitionDuration.split(",").every(v=>parseFloat(v)<0.001)'),true);

          assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
          console.log('RESPONSE_DETAIL_OK');win.destroy();app.quit();
        }catch(error){console.error(error);app.exit(1);}
      }).catch(error=>{console.error(error);app.exit(1);});
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let log = "";
      child.stdout.on("data", data => log += data);
      child.stderr.on("data", data => log += data);
      const timer = setTimeout(() => { child.kill(); reject(new Error(`Response detail harness timed out: ${log}`)); }, 45_000);
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("exit", code => { clearTimeout(timer); code === 0 ? resolveOutput(log) : reject(new Error(log)); });
    });
    expect(output).toContain("RESPONSE_DETAIL_OK");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
