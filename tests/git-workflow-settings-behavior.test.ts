import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps project Git edits explicit, revision guarded, isolated, and usable in compact Settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-git-workflow-ui-"));
  const captures = process.env.AGENC_GIT_WORKFLOW_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-git-workflow-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {GitProjectSettings} from './src/renderer/src/components/GitProjectSettings.tsx';
      import {Select} from './src/renderer/src/components/Select.tsx';
      import {DEFAULT_GIT_WORKFLOW} from './src/shared/gitWorkflow.ts';
      import './src/renderer/styles.css';
      import './src/renderer/src/components/settings-audit.css';
      import './src/renderer/src/components/settings-surfaces.css';
      import './src/renderer/src/components/settings-selectors.css';
      const root=createRoot(document.getElementById('root')),copy=value=>JSON.parse(JSON.stringify(value));
      const alpha='/fixture/alpha',beta='/fixture/beta',errors=[];
      let mount=0,cwd=alpha,actual,calls,gates,picked=beta;
      addEventListener('error',event=>errors.push(String(event.error?.stack||event.message)));
      addEventListener('unhandledrejection',event=>errors.push(String(event.reason?.stack||event.reason)));
      const makeProject=(path)=>({root:path,branch:path===alpha?'main':'beta-branch',dirtyFiles:path===alpha?2:0,
        branches:['main','release',...Array.from({length:35},(_,index)=>'feature/'+String(index).padStart(2,'0')+'-an-exceptionally-long-branch-name-that-must-not-stretch-settings')],
        remotes:[{name:'origin',url:'https://example.invalid/fixture/a-repository-with-a-long-name-that-must-stay-inside-the-card.git'}],
        identity:{name:path===alpha?'Inherited Alpha':'Inherited Beta',email:path===alpha?'alpha@example.test':'beta@example.test'},
        localIdentity:{name:null,email:null},preferences:{...DEFAULT_GIT_WORKFLOW,branchPrefix:path===alpha?'agenc/':'beta/'},configured:true,revision:'revision-1'});
      const wait=async(kind,path)=>{const gate=gates.get(kind+':'+path);if(gate){gates.delete(kind+':'+path);await new Promise(resolve=>gate.release=resolve);}};
      const hold=(kind,path=alpha)=>{const gate={};gates.set(kind+':'+path,gate);return gate;};
      let held;
      const render=()=>flushSync(()=>root.render(<div className="app settings-app">
        <nav className="settings-nav"><span>Settings fixture</span></nav><main className="main"><section className="panel settings-panel"><div className="settings-scroll">
          <h1 className="settings-heading">Git</h1>
          <div className="settings-group fixture-reference"><div className="setting-row"><div className="setting-text"><div className="setting-title">Shared selector reference</div></div><div className="setting-control">
            <Select ariaLabel="Shared selector reference" value="default" options={[{value:'default',label:'Repository convention'},{value:'other',label:'Other'}]} onChange={()=>{throw Error('Reference changed')}}/>
          </div></div><div className="setting-row"><div className="setting-text"><div className="setting-title">Shared text field reference</div></div><div className="setting-control">
            <input type="text" aria-label="Shared text field reference" defaultValue="Reference" readOnly/>
          </div></div></div>
          <GitProjectSettings key={mount} projectCwd={cwd}/>
        </div></section></main></div>));
      const reset=(options={})=>{
        actual={[alpha]:makeProject(alpha),[beta]:makeProject(beta)};calls={reads:[],workflow:[],identity:[],picks:0,forbidden:[]};gates=new Map();cwd=alpha;
        held=options.hold?hold(options.hold):null;
        const api={platform:'darwin',pickDirectory:async()=>{calls.picks++;return picked},
          gitWorkflowGet:async path=>{calls.reads.push(path);const snapshot=copy(actual[path]);await wait('read',path);return snapshot},
          gitWorkflowSave:async request=>{
            calls.workflow.push(copy(request));await wait('workflow',request.cwd);const project=actual[request.cwd];
            if(request.expectedRevision!==project.revision)throw Error('Project workflow changed. Refresh project before saving.');
            actual[request.cwd]={...project,preferences:copy(request.preferences),configured:true,revision:project.revision+'-saved'};
            return copy(actual[request.cwd]);
          },
          gitProjectIdentitySave:async request=>{
            calls.identity.push(copy(request));await wait('identity',request.cwd);const project=actual[request.cwd];
            if(JSON.stringify(request.expectedLocalIdentity)!==JSON.stringify(project.localIdentity))throw Error('Project identity changed. Refresh project before saving.');
            actual[request.cwd]={...project,localIdentity:request.identity?copy(request.identity):{name:null,email:null},
              identity:request.identity?copy(request.identity):makeProject(request.cwd).identity};return copy(actual[request.cwd]);
          }};
        window.agenc=new Proxy(api,{get:(target,key)=>key in target?target[key]:(...args)=>{calls.forbidden.push({method:String(key),args});throw Error('Unexpected API '+String(key))}});
        mount++;render();
      };
      const input=(label,value)=>{const node=document.querySelector('[aria-label="'+label+'"]');if(!node)throw Error('Missing input '+label);
        const prototype=node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype,'value').set.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));};
      const click=text=>{const node=[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===text);if(!node)throw Error('Missing button '+text);node.click();};
      const rect=node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
      const style=node=>{const s=getComputedStyle(node);return{background:s.backgroundColor,color:s.color,borderColor:s.borderTopColor,
        borderWidth:s.borderTopWidth,borderStyle:s.borderTopStyle,radius:s.borderRadius,padding:s.padding,fontSize:s.fontSize,
        fontFamily:s.fontFamily,lineHeight:s.lineHeight,fontWeight:s.fontWeight}};
      const snap=()=>({text:document.querySelector('.git-project-settings').textContent,location:document.querySelector('.git-project-location')?.textContent??null,
        inputs:Object.fromEntries([...document.querySelectorAll('.git-project-settings input,.git-project-settings textarea')].map(node=>[node.getAttribute('aria-label'),node.value])),
        selections:Object.fromEntries([...document.querySelectorAll('.git-project-settings .select-trigger')].map(node=>[node.getAttribute('aria-label'),node.querySelector('.select-label').textContent])),
        buttons:Object.fromEntries([...document.querySelectorAll('.git-project-settings button:not([role="option"])')].map(node=>[node.textContent.trim(),node.matches(':disabled')])),
        fieldsDisabled:[...document.querySelectorAll('.git-workflow-fields')].every(node=>node.disabled),
        alerts:[...document.querySelectorAll('[role="alert"]')].map(node=>node.textContent),notices:[...document.querySelectorAll('[role="status"]')].map(node=>node.textContent),
        calls:copy(calls),errors:[...errors],storage:localStorage.length,
        overflow:document.documentElement.scrollWidth>innerWidth+1||document.querySelector('.settings-scroll').scrollWidth>document.querySelector('.settings-scroll').clientWidth+1,
        reference:style(document.querySelector('.fixture-reference .select-trigger')),
        textReference:style(document.querySelector('.fixture-reference input')),
        textFields:[...document.querySelectorAll('.git-project-settings input')].map(node=>({label:node.getAttribute('aria-label'),bounds:rect(node),style:style(node)})),
        triggers:[...document.querySelectorAll('.git-project-settings .select-trigger')].map(node=>({label:node.getAttribute('aria-label'),bounds:rect(node),style:style(node),
          caret:rect(node.querySelector('.select-settings-chevron'))}))});
      const point=(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(node=>text===undefined||node.textContent.trim()===text);
        if(!node)throw Error('Missing '+selector+' '+text);node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}};
      const menu=()=>{const node=document.querySelector('.select-menu');if(!node)return null;
        const r=rect(node),scroll=document.querySelector('.settings-scroll'),clip=rect(scroll),s=getComputedStyle(node),focus=document.activeElement;
        const sample={x:Math.min(r.right-8,innerWidth-8),y:Math.min(r.bottom-8,clip.bottom-8)};
        return{bounds:r,clip,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,scrollTop:node.scrollTop,
          count:node.querySelectorAll('[role="option"]').length,focused:focus?.textContent.trim(),focusedBounds:node.contains(focus)?rect(focus):null,
          background:s.backgroundColor,backdrop:s.backdropFilter,visibleAtBottom:node.contains(document.elementFromPoint(sample.x,sample.y))};};
      window.fixture={reset,input,click,snap,point,menu,hold:(kind,path)=>{held=hold(kind,path)},release:()=>held?.release?.(),
        switchProject:path=>{cwd=path;render()},external:patch=>{actual[alpha]={...actual[alpha],...patch}},
        choose:path=>{picked=path},actual:()=>copy(actual)};reset();
    `, resolveDir: repo, loader: "jsx", sourcefile: "git-workflow-settings-fixture.jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.GIT_WORKFLOW_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1100,height:1000,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];let permissions=0;
        win.webContents.session.setPermissionRequestHandler((_owner,_permission,respond)=>{permissions++;respond(false)});
        win.webContents.session.setPermissionCheckHandler(()=>false);
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true).catch(error=>{throw Error(String(error)+' while evaluating '+source)});
        const pause=(ms=55)=>new Promise(resolve=>setTimeout(resolve,ms));
        const call=async source=>{await js(source);await pause()};
        const snap=()=>js('return window.fixture.snap();');
        const click=async(selector,text)=>{const point=await js('return window.fixture.point('+JSON.stringify(selector)+','+JSON.stringify(text)+');');
          win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await pause()};
        const key=async keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await pause()};
        const select=async(label,text)=>{await click('.select-trigger[aria-label='+JSON.stringify(label)+']');await click('[role="option"]',text)};
        const capture=async name=>{if(process.env.GIT_WORKFLOW_CAPTURES)await fs.writeFile(path.join(process.env.GIT_WORKFLOW_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG())};
        try{
          await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.loadFile(process.env.GIT_WORKFLOW_HTML);await pause(120);const initial=await snap();
          await select('Git workspace','Isolated worktree');await select('Git base branch','release');
          await select('Git commit style','Conventional commits');await select('Git pull request mode','Ready for review');await select('Git merge method','Rebase');
          await call('window.fixture.input("Git branch prefix","feature/");window.fixture.input("Git local checks","  npm run typecheck  \\n\\n npm test ");');const draft=await snap();
          await call('window.fixture.hold("workflow");window.fixture.click("Save workflow");window.fixture.click("Save workflow");');const pending=await snap();
          await call('window.fixture.release();');const saved=await snap();
          const invalid=[];
          for(const commands of [Array.from({length:9},(_,i)=>'check '+i).join('\n'),'x'.repeat(501)]){
            await call('window.fixture.input("Git local checks",'+JSON.stringify(commands)+');window.fixture.click("Save workflow");');invalid.push(await snap());
          }
          await call('window.fixture.input("Git local checks",Array(8).fill("x".repeat(500)).join("\\n"));window.fixture.click("Save workflow");');const boundary=await snap();
          await call('window.fixture.reset();');await call('window.fixture.input("Git branch prefix","draft/");window.fixture.input("Git local checks","npm test");');
          await call('window.fixture.external({revision:"revision-2",preferences:{...window.fixture.actual()["/fixture/alpha"].preferences,mergeMethod:"merge"},identity:{name:"External Alpha",email:"external@example.test"}});window.fixture.click("Save workflow");');const conflict=await snap();
          await call('window.fixture.click("Refresh project");');const refreshed=await snap();
          await call('window.fixture.click("Save workflow");');const retried=await snap();
          await call('window.fixture.reset();');await call('window.fixture.input("Git branch prefix","checks-draft/");');
          await call('window.fixture.external({revision:"external-checks",preferences:{...window.fixture.actual()["/fixture/alpha"].preferences,verificationCommands:["npm run external"]}});window.fixture.click("Save workflow");');
          await call('window.fixture.click("Refresh project");');const checksRefreshed=await snap();
          await call('window.fixture.click("Save workflow");');const checksRetried=await snap();
          await call('window.fixture.reset();');await select('Git project identity','Project override');
          await call('window.fixture.input("Project Git name","  Local Alpha  ");window.fixture.input("Project Git email","  local@example.test  ");');const identityDraft=await snap();
          await call('window.fixture.hold("identity");window.fixture.click("Save project identity");window.fixture.click("Save project identity");');const identityPending=await snap();
          await call('window.fixture.release();');const identitySaved=await snap();
          await select('Git project identity','Inherit Git identity');const inheritDraft=await snap();
          await call('window.fixture.click("Save project identity");');const inherited=await snap();
          await select('Git project identity','Project override');await call('window.fixture.input("Project Git email","");window.fixture.click("Save project identity");');const invalidIdentity=await snap();
          await call('window.fixture.input("Project Git name","Identity draft");window.fixture.input("Project Git email","draft@example.test");');
          await call('window.fixture.external({localIdentity:{name:"Elsewhere",email:"elsewhere@example.test"},identity:{name:"Elsewhere",email:"elsewhere@example.test"}});window.fixture.click("Save project identity");');const identityConflict=await snap();
          await call('window.fixture.click("Refresh project");');const identityRefreshed=await snap();
          await call('window.fixture.click("Save project identity");');const identityRetried=await snap();
          await call('window.fixture.reset();');await select('Git project identity','Project override');
          await call('window.fixture.input("Project Git name","Local name only");');
          await call('window.fixture.external({localIdentity:{name:"External name",email:"external-email@example.test"},identity:{name:"External name",email:"external-email@example.test"}});window.fixture.click("Save project identity");');const identityMergeConflict=await snap();
          await call('window.fixture.click("Refresh project");');const identityMergeRefreshed=await snap();
          await call('window.fixture.click("Save project identity");');const identityMergeRetried=await snap();
          await call('window.fixture.reset({hold:"read"});');await call('window.fixture.switchProject("/fixture/beta");');const switchedRead=await snap();
          await call('window.fixture.release();');const staleRead=await snap();
          await call('window.fixture.reset();');await call('window.fixture.input("Git branch prefix","alpha-draft/");window.fixture.hold("workflow");window.fixture.click("Save workflow");');
          await call('window.fixture.choose("/fixture/beta");window.fixture.click("Choose project");');const switchedSave=await snap();
          await call('window.fixture.release();');const staleSave=await snap();
          const appearances=[],identityAppearances=[],menus=[];
          for(const width of [1100,700])for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,1000);win.webContents.sendInputEvent({type:'mouseMove',x:2,y:2});
            await call('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';window.fixture.reset();document.querySelector(".settings-scroll").scrollTop=0;');
            await pause(170);
            appearances.push({width,theme,state:await snap()});
            await capture('git-'+(theme||'light').replaceAll(' ','-')+'-'+width);
            for(const label of ['Git workspace','Git base branch','Git commit style','Git pull request mode','Git merge method','Git project identity']){
              await click('.select-trigger[aria-label='+JSON.stringify(label)+']');
              await js('return Promise.all(document.querySelector(".select-menu").getAnimations({subtree:true}).filter(animation=>animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{})));');
              const menu=await js('return window.fixture.menu();');let end=null;
              if(label==='Git base branch'){await key('End');end=await js('return window.fixture.menu();');await capture('branches-'+(theme||'light').replaceAll(' ','-')+'-'+width)}
              await key('Escape');menus.push({width,theme,label,menu,end,closed:await js('return !document.querySelector(".select-menu");'),
                restored:await js('return document.activeElement?.getAttribute("aria-label");'),state:await snap()});
            }
            await select('Git project identity','Project override');win.webContents.sendInputEvent({type:'mouseMove',x:2,y:2});
            await call('document.activeElement?.blur();');await pause(170);
            identityAppearances.push({width,theme,state:await snap()});await capture('identity-'+(theme||'light').replaceAll(' ','-')+'-'+width);
          }
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify({initial,draft,pending,saved,invalid,boundary,conflict,refreshed,retried,checksRefreshed,checksRetried,
            identityDraft,identityPending,identitySaved,inheritDraft,inherited,invalidIdentity,identityConflict,identityRefreshed,identityRetried,
            identityMergeConflict,identityMergeRefreshed,identityMergeRetried,
            switchedRead,staleRead,switchedSave,staleSave,appearances,identityAppearances,menus,network,errors,permissions}),resolve));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", GIT_WORKFLOW_PROFILE: join(directory, "profile"),
        GIT_WORKFLOW_HTML: join(directory, "index.html"), GIT_WORKFLOW_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => child.kill("SIGKILL"), 50_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Git workflow fixture exited ${code} (${signal}): ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    if (captures) {
      await writeFile(join(captures, "results.json"), JSON.stringify(result, null, 2));
      console.log(`Git workflow screenshots: ${captures}`);
    }
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.permissions).toBe(0);
    expect(result.initial.calls).toEqual({ reads: ["/fixture/alpha"], workflow: [], identity: [], picks: 0, forbidden: [] });
    expect(result.initial.inputs["Git branch prefix"]).toBe("agenc/");
    expect(result.initial.selections["Git project identity"]).toBe("Inherit Git identity");
    expect(result.initial.buttons["Save workflow"]).toBe(true);
    expect(result.draft.calls.workflow).toEqual([]);
    const preferences = { version: 1, workspaceMode: "worktree", baseRef: "release", branchPrefix: "feature/",
      commitStyle: "conventional", verificationCommands: ["npm run typecheck", "npm test"], prMode: "ready", mergeMethod: "rebase" };
    expect(result.pending.calls.workflow).toEqual([{ cwd: "/fixture/alpha", expectedRevision: "revision-1", preferences }]);
    expect(result.pending.fieldsDisabled).toBe(true);
    expect(result.pending.notices).toEqual([]);
    expect(result.saved.notices).toEqual(["Saved for new Desktop sessions. No commands were run."]);
    expect(result.saved.buttons["Save workflow"]).toBe(true);
    for (const state of result.invalid) {
      expect(state.alerts).toContain("Use up to 8 commands, at most 500 characters each.");
      expect(state.buttons["Save workflow"]).toBe(true);
      expect(state.calls.workflow).toHaveLength(1);
    }
    expect(result.boundary.calls.workflow).toHaveLength(2);
    expect(result.boundary.calls.workflow[1]).toMatchObject({ expectedRevision: "revision-1-saved", preferences: { verificationCommands: Array(8).fill("x".repeat(500)) } });
    expect(result.conflict.alerts.join(" ")).toContain("Refresh project before saving");
    expect(result.conflict.notices).toEqual([]);
    for (const state of [result.conflict, result.refreshed]) {
      expect(state.inputs["Git branch prefix"]).toBe("draft/");
      expect(state.inputs["Git local checks"]).toBe("npm test");
    }
    expect(result.refreshed.alerts).toEqual([]);
    expect(result.refreshed.text).toContain("External Alpha");
    expect(result.refreshed.selections["Git merge method"]).toBe("Merge commit");
    expect(result.retried.calls.workflow[1]).toMatchObject({ expectedRevision: "revision-2", preferences: { branchPrefix: "draft/", mergeMethod: "merge", verificationCommands: ["npm test"] } });
    expect(result.checksRefreshed.inputs).toMatchObject({ "Git branch prefix": "checks-draft/", "Git local checks": "npm run external" });
    expect(result.checksRetried.calls.workflow[1]).toMatchObject({ expectedRevision: "external-checks", preferences: { branchPrefix: "checks-draft/", verificationCommands: ["npm run external"] } });
    expect(result.identityDraft.calls.identity).toEqual([]);
    expect(result.identityPending.calls.identity).toEqual([{ cwd: "/fixture/alpha", expectedLocalIdentity: { name: null, email: null }, identity: { name: "Local Alpha", email: "local@example.test" } }]);
    expect(result.identityPending.fieldsDisabled).toBe(true);
    expect(result.identitySaved.notices).toEqual(["Project identity saved and verified."]);
    expect(result.inheritDraft.calls.identity).toHaveLength(1);
    expect(result.inherited.calls.identity[1]).toEqual({ cwd: "/fixture/alpha", expectedLocalIdentity: { name: "Local Alpha", email: "local@example.test" }, identity: null });
    expect(result.inherited.text).toContain("Inherited Alpha");
    expect(result.invalidIdentity.buttons["Save project identity"]).toBe(true);
    expect(result.invalidIdentity.calls.identity).toHaveLength(2);
    for (const state of [result.identityConflict, result.identityRefreshed]) {
      expect(state.inputs["Project Git name"]).toBe("Identity draft");
      expect(state.inputs["Project Git email"]).toBe("draft@example.test");
    }
    expect(result.identityConflict.alerts.join(" ")).toContain("Refresh project before saving");
    expect(result.identityRefreshed.alerts).toEqual([]);
    expect(result.identityRetried.calls.identity[3]).toEqual({ cwd: "/fixture/alpha", expectedLocalIdentity: { name: "Elsewhere", email: "elsewhere@example.test" }, identity: { name: "Identity draft", email: "draft@example.test" } });
    expect(result.identityMergeConflict.alerts.join(" ")).toContain("Refresh project before saving");
    expect(result.identityMergeRefreshed.alerts).toEqual([]);
    expect(result.identityMergeRefreshed.inputs).toMatchObject({ "Project Git name": "Local name only", "Project Git email": "external-email@example.test" });
    expect(result.identityMergeRetried.calls.identity[1]).toEqual({ cwd: "/fixture/alpha", expectedLocalIdentity: { name: "External name", email: "external-email@example.test" }, identity: { name: "Local name only", email: "external-email@example.test" } });
    for (const state of [result.switchedRead, result.staleRead, result.switchedSave, result.staleSave]) {
      expect(state.location).toBe("/fixture/beta");
      expect(state.inputs["Git branch prefix"]).toBe("beta/");
      expect(state.text).toContain("Inherited Beta");
      expect(state.text).not.toContain("Alpha");
      expect(state.notices).toEqual([]);
      expect(state.alerts).toEqual([]);
      expect(state.fieldsDisabled).toBe(false);
    }
    expect(result.staleRead.calls.reads).toEqual(["/fixture/alpha", "/fixture/beta"]);
    expect(result.staleSave.calls.picks).toBe(1);
    expect(result.staleSave.calls.workflow).toHaveLength(1);
    expect(result.appearances).toHaveLength(8);
    expect(result.identityAppearances).toHaveLength(8);
    expect(result.menus).toHaveLength(48);
    for (const { width, theme, state } of result.appearances) {
      const context = JSON.stringify({ width, theme });
      expect(state.triggers, context).toHaveLength(6);
      expect(state.overflow, context).toBe(false);
      expect(state.reference, context).toMatchObject({ fontSize: "12.5px", radius: "6px", padding: "7px 11px", borderWidth: "1px" });
      for (const trigger of state.triggers) {
        expect(trigger.style, context + trigger.label).toEqual(state.reference);
        expect(trigger.bounds.left, context + trigger.label).toBeGreaterThanOrEqual(0);
        expect(trigger.bounds.right, context + trigger.label).toBeLessThanOrEqual(width + 1);
        expect(trigger.bounds.width, context + trigger.label).toBeLessThanOrEqual(260.5);
        expect(trigger.caret.width, context + trigger.label).toBeCloseTo(11, 1);
      }
    }
    for (const { width, theme, state } of [...result.appearances, ...result.identityAppearances]) {
      const context = JSON.stringify({ width, theme, identity: state.selections["Git project identity"] });
      expect(state.overflow, context).toBe(false);
      expect(state.textFields, context).toHaveLength(state.selections["Git project identity"] === "Project override" ? 3 : 1);
      expect(state.textReference, context).toMatchObject({ padding: "8px 12px", fontSize: "13.5px", borderWidth: "1px" });
      for (const field of state.textFields) {
        expect(field.style, context + field.label).toEqual(state.textReference);
        expect(field.bounds.height, context + field.label).toBeGreaterThanOrEqual(32);
        expect(field.bounds.left, context + field.label).toBeGreaterThanOrEqual(0);
        expect(field.bounds.right, context + field.label).toBeLessThanOrEqual(width + 1);
      }
      expect(state.calls.workflow, context).toEqual([]);
      expect(state.calls.identity, context).toEqual([]);
    }
    for (const { width, theme, label, menu, end, closed, restored, state } of result.menus) {
      const context = JSON.stringify({ width, theme, label });
      expect(menu, context).not.toBeNull();
      expect(menu.bounds.left, context).toBeGreaterThanOrEqual(menu.clip.left - 1);
      expect(menu.bounds.right, context).toBeLessThanOrEqual(Math.min(width, menu.clip.right) + 1);
      expect(menu.bounds.top, context).toBeGreaterThanOrEqual(menu.clip.top - 1);
      expect(menu.bounds.bottom, context).toBeLessThanOrEqual(menu.clip.bottom + 1);
      expect(menu.visibleAtBottom, context).toBe(true);
      expect(menu.background, context).not.toBe("rgba(0, 0, 0, 0)");
      expect(menu.backdrop, context).toBe("none");
      expect(closed, context).toBe(true);
      expect(restored, context).toBe(label);
      expect(state.calls.workflow, context).toEqual([]);
      expect(state.calls.identity, context).toEqual([]);
      if (end) {
        expect(end.count, context).toBe(38);
        expect(end.scrollHeight, context).toBeGreaterThan(end.clientHeight);
        expect(end.scrollTop, context).toBeGreaterThan(0);
        expect(end.focused, context).toContain("feature/34-");
        expect(end.focusedBounds.bottom, context).toBeLessThanOrEqual(end.bounds.bottom + 1);
      }
    }
    for (const state of [result.initial, result.saved, result.boundary, result.retried, result.checksRetried, result.identityRetried, result.identityMergeRetried, result.staleRead, result.staleSave,
      ...result.appearances.map((item: { state: unknown }) => item.state), ...result.identityAppearances.map((item: { state: unknown }) => item.state), ...result.menus.map((item: { state: unknown }) => item.state)]) {
      expect(state.calls.forbidden).toEqual([]);
      expect(state.errors).toEqual([]);
      expect(state.storage).toBe(0);
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 60_000);
