import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps the provider key dialog compact and masked with one focus border and native keyboard actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-provider-key-dialog-"));
  const captures = process.env.AGENC_PROVIDER_KEY_ARTIFACTS === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-provider-key-captures-")) : "";
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html");
  const main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {SecretPrompt} from './src/renderer/src/components/SettingsView.tsx';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root'));
        const calls={save:[],remove:0,close:0,bridge:[],inputs:[],clicks:[]};
        const browser=[];
        const fixture=Array.from({length:24},(_,index)=>String.fromCharCode(97+index%26)).join('');
        let visible=false,generation=0,variant='',release=null,fail=false;
        window.agenc=new Proxy({browserSuspend:async suspended=>{browser.push(suspended);}}, {get:(target,name)=>name in target?target[name]:()=>{calls.bridge.push(name);return Promise.reject(Error('Unexpected bridge call'));}});
        const close=()=>{calls.close++;visible=false;render();};
        const render=()=>flushSync(()=>root.render(visible?<SecretPrompt key={generation}
          title="xAI Grok API key" desc="Stored securely on this device." placeholder="Paste your key" saveLabel="Save"
          onSave={async value=>{calls.save.push({length:value.length,matchesFixture:value===fixture});if(variant==='pending')await new Promise(resolve=>{release=resolve;});if(fail){fail=false;throw Error('Fixture save failed.');}}}
          {...(variant==='remove'?{removeLabel:'Remove key',onRemove:async()=>{calls.remove++;}}:{})} onClose={close}/>:null));
        const reset=next=>{variant=next??'';fail=variant==='error';generation++;visible=true;release=null;
          calls.save=[];calls.remove=0;calls.close=0;calls.bridge=[];calls.inputs=[];calls.clicks=[];render();};
        document.addEventListener('input',event=>{if(event.target.matches?.('.secret-input'))calls.inputs.push({trusted:event.isTrusted,length:event.target.value.length});});
        document.addEventListener('click',event=>{const button=event.target.closest?.('.secret-dialog button');if(button)calls.clicks.push({text:button.textContent.trim(),trusted:event.isTrusted});});
        const rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
        const snapshot=()=>{
          const dialog=document.querySelector('.secret-dialog'),input=dialog?.querySelector('.secret-input');
          const result={open:dialog!==null,calls:JSON.parse(JSON.stringify(calls)),browser:[...browser]};
          if(!dialog||!input)return result;
          const style=getComputedStyle(input),dialogStyle=getComputedStyle(dialog),bounds=rect(dialog);
          const buttons=[...dialog.querySelectorAll('button')];
          // Never serialize an input value, even though this fixture is synthetic.
          return {...result,theme:document.documentElement.className,viewportWidth:innerWidth,bounds,
            role:dialog.getAttribute('role'),modal:dialog.getAttribute('aria-modal'),
            titleLinked:dialog.getAttribute('aria-labelledby')===dialog.querySelector('h2').id,
            descriptionLinked:input.getAttribute('aria-describedby')===dialog.querySelector('.dialog-sub').id,
            title:dialog.querySelector('h2').textContent,description:dialog.querySelector('.dialog-sub').textContent,
            appCopy:dialog.textContent,placeholder:input.placeholder,type:input.type,valueLength:input.value.length,
            masked:style.webkitTextSecurity,focused:document.activeElement===input,focusedButton:document.activeElement?.closest('button')?.textContent.trim()??null,
            padding:dialogStyle.padding,titleSize:getComputedStyle(dialog.querySelector('h2')).fontSize,
            descriptionSize:getComputedStyle(dialog.querySelector('.dialog-sub')).fontSize,blur:dialogStyle.backdropFilter,
            input:{...rect(input),borderWidth:style.borderWidth,borderStyle:style.borderStyle,outlineStyle:style.outlineStyle,outlineWidth:style.outlineWidth,shadow:style.boxShadow},
            buttons:buttons.map(button=>({text:button.textContent.trim(),disabled:button.disabled,...rect(button)})),
            error:[...dialog.querySelectorAll('.secret-error')].map(node=>node.textContent),
            inside:bounds.x>=0&&bounds.right<=innerWidth&&bounds.y>=0&&bounds.bottom<=innerHeight,
            controlsInside:[input,...buttons].every(node=>{const r=rect(node);return r.x>=bounds.x&&r.right<=bounds.right;}),
            noHorizontalOverflow:document.documentElement.scrollWidth<=innerWidth};
        };
        window.providerKey={reset,snapshot,release:()=>release?.(),
          point:(selector,label)=>{const nodes=[...document.querySelectorAll(selector)],node=label?nodes.find(node=>node.textContent.trim()===label):nodes[0];if(!node)throw Error('Missing dialog control');const r=rect(node);return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};},
          captureRect:()=>{const r=rect(document.querySelector('.secret-dialog'));return {x:Math.max(0,Math.floor(r.x-8)),y:Math.max(0,Math.floor(r.y-8)),width:Math.ceil(r.width+16),height:Math.ceil(r.height+16)};},
          frames:async()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return snapshot();},
        };
        reset('');
      `, resolveDir: repo, sourcefile: "provider-key-dialog-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.PROVIDER_KEY_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:880,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const snapshot=()=>js('return window.providerKey.frames();');
        const reset=async variant=>{await js('window.providerKey.reset('+JSON.stringify(variant)+');');await wait(220);};
        const key=async(code,modifiers=[])=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:code,modifiers});win.webContents.sendInputEvent({type:'keyUp',keyCode:code,modifiers});return snapshot();};
        const fill=async()=>{win.webContents.focus();await win.webContents.insertText(Array.from({length:24},(_,index)=>String.fromCharCode(97+index%26)).join(''));return snapshot();};
        const click=async label=>{const point=await js('return window.providerKey.point(".secret-dialog button",'+JSON.stringify(label)+');');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});return snapshot();};
        const capture=async name=>{if(!process.env.PROVIDER_KEY_CAPTURES)return;const rect=await js('return window.providerKey.captureRect();');const image=await win.webContents.capturePage(rect);if(image.isEmpty())throw Error('Empty key dialog capture');await fs.writeFile(path.join(process.env.PROVIDER_KEY_CAPTURES,name+'.png'),image.toPNG());};
        try{
          await win.loadFile(process.env.PROVIDER_KEY_HTML);await wait(220);
          const appearances=[];
          for(const width of [880,360]){
            win.setContentSize(width,650);
            for(const [name,theme] of [['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']]){
              await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await reset('');
              const empty=await snapshot();await capture(name+'-'+width+'-empty');
              const filled=await fill();await capture(name+'-'+width+'-masked');appearances.push({empty,filled});
            }
          }
          win.setContentSize(880,650);await reset('');const emptyEnter=await key('Enter');
          const tabbed=await key('Tab'),cycled=await key('Tab'),backtabbed=await key('Tab',['shift']),cancelled=await key('Space');
          await reset('');const escaped=await key('Escape');
          await reset('pending');await fill();const pending=await key('Enter'),pendingRepeat=await key('Enter');await capture('pending-masked');
          await js('window.providerKey.release();');await wait(80);const saved=await snapshot();
          await reset('error');await fill();const failed=await key('Enter');await capture('error-masked');
          const retried=await click('Save');
          await reset('remove');const removable=await snapshot(),removed=await click('Remove key');
          await reset('');const clickedCancel=await click('Cancel');
          const result={appearances,emptyEnter,tabbed,cycled,backtabbed,cancelled,escaped,pending,pendingRepeat,saved,failed,retried,removable,removed,clickedCancel,network,errors};
          await new Promise(resolve=>process.stdout.write('PROVIDER_KEY_RESULT:'+JSON.stringify(result)+'\n',resolve));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, main], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PROVIDER_KEY_PROFILE: profile,
          PROVIDER_KEY_HTML: html, PROVIDER_KEY_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Provider key harness timed out: " + stderr)); }, 25_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); }); child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Provider key harness exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(value => value.startsWith("PROVIDER_KEY_RESULT:"));
    if (!line) throw Error("Missing provider key result");
    const result = JSON.parse(line.slice("PROVIDER_KEY_RESULT:".length));
    for (const { empty, filled } of result.appearances) {
      expect(empty).toMatchObject({ title: "xAI Grok API key", description: "Stored securely on this device.", placeholder: "Paste your key", valueLength: 0 });
      expect(empty.buttons.find((button: { text: string }) => button.text === "Save").disabled).toBe(true);
      expect(filled.valueLength).toBe(24);
      expect(filled.buttons.find((button: { text: string }) => button.text === "Save").disabled).toBe(false);
      for (const state of [empty, filled]) {
        expect(state).toMatchObject({ open: true, focused: true, role: "dialog", modal: "true", titleLinked: true, descriptionLinked: true, type: "password", masked: "disc", padding: "16px", titleSize: "14px", descriptionSize: "12px", blur: "none", inside: true, controlsInside: true, noHorizontalOverflow: true });
        expect(state.input).toMatchObject({ height: 36, borderWidth: "1px", borderStyle: "solid", outlineStyle: "none", outlineWidth: "0px", shadow: "none" });
        expect(state.appCopy).not.toContain("XAI_API_KEY");
        expect(state.placeholder).not.toContain("XAI_API_KEY");
        expect(state.bounds.width).toBeLessThanOrEqual(400);
        if (state.viewportWidth === 880) expect(state.bounds.width).toBe(400);
        for (const button of state.buttons) expect(button.height).toBe(28);
        expect(state.calls.save).toEqual([]); expect(state.calls.remove).toBe(0); expect(state.calls.close).toBe(0); expect(state.calls.bridge).toEqual([]);
        expect(state.browser.at(-1)).toBe(true);
      }
      expect(filled.calls.inputs).toEqual([{ trusted: true, length: 24 }]);
    }
    expect(result.emptyEnter).toMatchObject({ open: true, calls: { save: [], close: 0 } });
    expect(result.tabbed.focusedButton).toBe("Cancel");
    expect(result.cycled.focused).toBe(true);
    expect(result.backtabbed.focusedButton).toBe("Cancel");
    for (const state of [result.cancelled, result.escaped, result.clickedCancel]) expect(state).toMatchObject({ open: false, calls: { save: [], remove: 0, close: 1 } });
    expect(result.pending).toMatchObject({ open: true, type: "password", valueLength: 24, calls: { save: [{ length: 24, matchesFixture: true }], close: 0 } });
    expect(result.pending.buttons).toContainEqual(expect.objectContaining({ text: "Saving…", disabled: true }));
    expect(result.pendingRepeat.calls.save).toEqual([{ length: 24, matchesFixture: true }]);
    expect(result.saved).toMatchObject({ open: false, calls: { save: [{ length: 24, matchesFixture: true }], close: 1 } });
    expect(result.failed).toMatchObject({ open: true, type: "password", valueLength: 24, error: ["Fixture save failed."], calls: { close: 0 } });
    expect(result.retried).toMatchObject({ open: false, calls: { save: [{ length: 24, matchesFixture: true }, { length: 24, matchesFixture: true }], close: 1 } });
    expect(result.removable.buttons).toContainEqual(expect.objectContaining({ text: "Remove key", disabled: false }));
    expect(result.removed).toMatchObject({ open: false, calls: { save: [], remove: 1, close: 1 } });
    for (const state of [result.emptyEnter, result.tabbed, result.cycled, result.backtabbed, result.pending, result.pendingRepeat, result.failed, result.removable]) {
      expect(state.browser.at(-1)).toBe(true);
      expect(state.calls.bridge).toEqual([]);
    }
    for (const state of [result.cancelled, result.escaped, result.clickedCancel, result.saved, result.retried, result.removed]) {
      expect(state.browser.slice(-2)).toEqual([true, false]);
      expect(state.calls.bridge).toEqual([]);
    }
    expect(result.network).toEqual([]); expect(result.errors).toEqual([]);
    if (captures) console.log("Provider key screenshots: " + captures);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35_000);
