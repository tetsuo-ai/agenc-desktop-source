import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("isolates SSH host tasks, guards submissions and approvals, and renders usable themes in an isolated profile", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-ssh-ui-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {SshConnections} from './src/renderer/src/components/connections/SshConnections.tsx';import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));let config={},calls=[],hosts=[],releaseSend=null,releaseTranscript=null,generation=0;
      const host=(id,label)=>({id,label,target:'host-'+id,status:'connected',error:null});
      window.agenc={sshList:async()=>{if(config.listError)throw Error('PRIVATE-DIAGNOSTIC');return hosts.map(x=>({...x}))},
        sshAdd:async input=>{calls.push(['add',input]);const value={...host('c',input.label),...input,status:'disconnected'};hosts.push(value);return value},
        sshConnect:async id=>{calls.push(['connect',id]);const h=hosts.find(h=>h.id===id);Object.assign(h,config.connectError?{status:'error',error:'SSH_HOST_KEY'}:{status:'connected',error:null});return {...h}},
        sshDisconnect:async id=>{calls.push(['disconnect',id]);const h=hosts.find(h=>h.id===id);h.status='disconnected';return {...h}},
        sshDelete:async id=>{calls.push(['delete',id]);hosts=hosts.filter(h=>h.id!==id)},
        sshSessions:async id=>({sessions:[{sessionId:'task_'+id,title:'Task '+id,workspaceId:'Workspace '+id,status:config.active?'running':'idle'},...(config.twoTasks?[{sessionId:'task_second',title:'Second task',workspaceId:'Workspace '+id,status:'idle'}]:[])]}),
        sshTranscript:async ({hostId,sessionId})=>{if(config.holdTranscript&&hostId==='a')await new Promise(resolve=>releaseTranscript=resolve);return {sessionId,messages:[{role:'assistant',text:'Private '+hostId+' transcript '+sessionId}],activeTurnId:config.active?'turn_'+hostId:null}},
        sshSend:async input=>{calls.push(['send',input]);if(config.holdSend)await new Promise(resolve=>releaseSend=resolve);if(config.sendError)throw Error('SSH_DISCONNECTED')},
        sshCancel:async input=>{calls.push(['cancel',input]);config.active=false},
        sshApprovals:async id=>config.approval?[{sessionId:'task_'+id,requestId:'request_'+id,toolName:'read_file',reason:'Read this file?',input:'{"path":"README.md"}'}]:[],
        sshApprove:async input=>{calls.push(['approve',input]);config.approval=false}};
      const reset=(value={})=>{config=value;calls=[];hosts=value.empty?[]:[host('a','Computer A'),host('b','Computer B')];if(value.offline)hosts[0].status='disconnected';releaseSend=null;releaseTranscript=null;flushSync(()=>root.render(<div className="fixture"><SshConnections key={++generation}/></div>))};
      const choose=(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(n=>!text||n.textContent.trim()===text||n.textContent.trim().startsWith(text));if(!node)throw Error('Missing '+selector+' '+text);node.click()};
      const input=(selector,value)=>{const node=document.querySelector(selector);const proto=node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}))};
      const snap=()=>({calls:[...calls],text:document.querySelector('.ssh-connections').textContent,transcript:document.querySelector('.ssh-transcript')?.textContent,draft:document.querySelector('textarea')?.value,error:document.querySelector('[role=alert]')?.textContent,
        buttons:[...document.querySelectorAll('button')].map(n=>({text:n.textContent.trim(),disabled:n.disabled,pressed:n.getAttribute('aria-pressed')})),nativeSelects:document.querySelectorAll('select').length,
        selected:document.querySelector('.ssh-host-list [aria-pressed=true]')?.textContent,
        overflow:[...document.querySelectorAll('.ssh-connections,.ssh-host-form,.ssh-workspace,.ssh-transcript,.ssh-actions,.ssh-session-picker')].some(n=>{const r=n.getBoundingClientRect();return r.width&&(r.left<0||r.right>innerWidth+1||n.scrollWidth>n.clientWidth+1)}),
        errorColor:document.querySelector('.ssh-error')?getComputedStyle(document.querySelector('.ssh-error')).color:null});
      window.fixture={reset,choose,input,snap,releaseSend:()=>releaseSend?.(),releaseTranscript:()=>{config.holdTranscript=false;releaseTranscript?.()}};reset();
    `, resolveDir: repo, loader: "jsx", sourcefile: "ssh-fixture.jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.fixture{max-width:740px;padding:18px;margin:auto;box-sizing:border-box}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');app.setPath('userData',process.env.SSH_UI_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:900,height:900,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}}),network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=s=>win.webContents.executeJavaScript('(()=>{'+s+'})()',true),wait=(ms=110)=>new Promise(r=>setTimeout(r,ms)),snap=()=>js('return window.fixture.snap()');
        const reset=async c=>{await js('window.fixture.reset('+JSON.stringify(c??{})+');');await wait()},click=async(s,t)=>{await js('window.fixture.choose('+JSON.stringify(s)+','+JSON.stringify(t)+');');await wait()},input=async(s,v)=>{await js('window.fixture.input('+JSON.stringify(s)+','+JSON.stringify(v)+');');await wait()};
        try {
          await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await win.loadFile(process.env.SSH_UI_HTML);await wait();const initial=await snap();
          await reset({empty:true,connectError:true});await input('.ssh-host-form label:nth-child(1) input','Build server');await input('.ssh-host-form label:nth-child(2) input','builder@example.test');await input('.ssh-host-form label:nth-child(3) input','2222');await input('.ssh-core-home input','/remote/Desktop Core');await click('button','Add host');const added=await snap();await click('button','Connect');const failed=await snap();
          await reset();await click('.ssh-host-list button','Computer A');const a=await snap();await click('.ssh-host-list button','Computer B');const b=await snap();
          await reset({holdTranscript:true});await click('.ssh-host-list button','Computer A');await click('.ssh-host-list button','Computer B');await js('window.fixture.releaseTranscript();');await wait();const stale=await snap();
          await reset({twoTasks:true});await click('.ssh-host-list button','Computer A');await input('textarea','Private draft A');await click('.ssh-host-list button','Computer B');const draftHost=await snap();await click('.select-trigger');await click('[role=option]','Second task');const draftTask=await snap();
          await reset({active:true});await click('.ssh-host-list button','Computer A');await input('textarea','Do not submit twice');await js('document.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}));document.querySelector(".ssh-composer").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));');await wait();const active=await snap();await click('button','Stop');const stopped=await snap();
          await reset({holdSend:true,approval:true,twoTasks:true});await click('.ssh-host-list button','Computer A');await input('textarea','Send once');await click('button','Send');await js('document.querySelector(".ssh-composer").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));');await wait();const sending=await snap();await click('button','Stop');const stoppedPending=await snap();await click('button','Allow once');const approved=await snap();await js('window.fixture.releaseSend();');await wait();
          await reset({sendError:true});await click('.ssh-host-list button','Computer A');await input('textarea','Uncertain send');await click('button','Send');const uncertain=await snap();
          await win.webContents.debugger.sendCommand('DOM.enable');await win.webContents.debugger.sendCommand('CSS.enable');
          const forceFocus=async()=>{
            const doc=await win.webContents.debugger.sendCommand('DOM.getDocument');
            const target=await win.webContents.debugger.sendCommand('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'input'});
            await js('document.querySelector("input").focus({preventScroll:true});');
            await win.webContents.debugger.sendCommand('CSS.forcePseudoState',{nodeId:target.nodeId,forcedPseudoClasses:['focus','focus-visible']});
            // Read the painted focus state after native resize/style invalidation,
            // not in the same task that forces a pseudo class on a hidden window.
            await js('return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));');
            return js('const e=document.querySelector("input"),s=getComputedStyle(e);return {color:s.outlineColor,width:s.outlineWidth,shadow:s.boxShadow,focused:document.activeElement===e,visible:e.matches(":focus-visible"),style:s.outlineStyle,theme:document.documentElement.className}');
          };
          const appearances=[];for(const theme of ['theme-light','theme-dark','theme-glass','theme-glass theme-dark'])for(const width of [900,360]){win.setContentSize(width,900);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await reset({offline:true,connectError:true});await click('.ssh-host-list button','Computer A');await click('button','Connect');const focus=await forceFocus();appearances.push({theme,width,...await snap(),focus});}
          await reset();const focus=await forceFocus();win.webContents.debugger.detach();
          await new Promise(resolve=>process.stdout.write('SSH_UI_RESULT:'+JSON.stringify({initial,added,failed,a,b,stale,draftHost,draftTask,active,stopped,sending,stoppedPending,approved,uncertain,appearances,focus,network,errors})+'\n',resolve));
        } catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);return} finally{if(!win.isDestroyed())win.destroy()}app.quit();});
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const profile = join(directory, "profile");
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", SSH_UI_PROFILE: profile, SSH_UI_HTML: join(directory, "index.html") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("SSH UI timed out: " + stderr)); }, 35_000);
      child.stdout.on("data", data => { stdout += String(data); }); child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); }); child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`SSH UI exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("SSH_UI_RESULT:"));
    if (!line) throw Error("Missing SSH UI result: " + output);
    const r = JSON.parse(line.slice("SSH_UI_RESULT:".length));
    const button = (state: typeof r, text: string) => state.buttons.find((value: { text: string }) => value.text === text);
    const calls = (state: typeof r, name: string) => state.calls.filter((value: unknown[]) => value[0] === name);
    expect(r.initial.calls).toEqual([]);
    expect(r.added.calls).toEqual([["add", { label: "Build server", target: "builder@example.test", port: 2222, coreHome: "/remote/Desktop Core" }]]);
    expect(r.failed.error).toContain("host key");
    expect(r.a.transcript).toContain("Private a"); expect(r.b.transcript).toContain("Private b"); expect(r.b.transcript).not.toContain("Private a"); expect(r.stale.transcript).toContain("Private b"); expect(r.stale.transcript).not.toContain("Private a");
    expect(r.draftHost.selected).toContain("Computer A"); expect(r.draftHost.draft).toBe("Private draft A"); expect(r.draftHost.error).toContain("draft before switching hosts");
    expect(r.draftTask.transcript).toContain("task_a"); expect(r.draftTask.error).toContain("draft before switching tasks");
    expect(calls(r.active, "send")).toHaveLength(0); expect(button(r.active, "Send").disabled).toBe(true);
    expect(calls(r.stopped, "cancel")).toEqual([["cancel", { hostId: "a", sessionId: "task_a" }]]);
    expect(calls(r.sending, "send")).toHaveLength(1); expect(button(r.sending, "Stop").disabled).toBe(false);
    expect(calls(r.stoppedPending, "cancel")).toHaveLength(1);
    expect(calls(r.approved, "approve")).toEqual([["approve", { hostId: "a", sessionId: "task_a", requestId: "request_a", allow: true }]]);
    expect(r.uncertain.draft).toBe("Uncertain send"); expect(button(r.uncertain, "Send").disabled).toBe(true);
    for (const state of r.appearances) { expect(state.overflow, JSON.stringify(state)).toBe(false); expect(state.nativeSelects).toBe(0); const rgb = state.errorColor.match(/[\d.]+/g).map(Number); expect(Math.max(...rgb) - Math.min(...rgb)).toBeLessThan(35);
      const focusRgb = state.focus.color.match(/[\d.]+/g).slice(0, 3).map(Number); expect(Math.max(...focusRgb) - Math.min(...focusRgb), JSON.stringify({ theme: state.theme, width: state.width, focus: state.focus })).toBeLessThan(35); expect(state.focus.width, JSON.stringify(state.focus)).not.toBe("0px"); expect(state.focus.focused).toBe(true); expect(state.focus.visible).toBe(true); expect(state.focus.shadow).toBe("none"); }
    expect(r.focus.width).not.toBe("0px"); expect(r.focus.shadow).toBe("none"); expect(r.network).toEqual([]); expect(r.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 45_000);
