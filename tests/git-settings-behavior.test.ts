import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("refreshes Git honestly, preserves drafts, and confirms saves against mocked readback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-git-settings-"));
  const captures = process.env.AGENC_GIT_SETTINGS_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-git-settings-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {GitSettings} from './src/renderer/src/components/GitSettings.tsx';
      import {settingsCache} from './src/renderer/src/settingsData.ts';
      import './src/renderer/styles.css';import './src/renderer/src/components/settings-surfaces.css';import './src/renderer/src/components/settings-audit.css';
      const root=createRoot(document.getElementById('root'));
      let revision=0,config={},actual,calls,release;
      const reset=(options={})=>{
        config=options;actual={name:'Fixture',email:'fixture@example.test'};
        calls={reads:0,status:0,saves:[],signins:0};release=null;
        Object.assign(settingsCache,{git:null,gitError:null,github:null,githubError:null});
        window.agenc={
          gitConfig:async()=>{calls.reads++;if(config.readError)throw Error('Fixture read failed');return {...actual};},
          githubStatus:async()=>{calls.status++;if(config.githubError)throw Error('Fixture IPC unavailable');return {installed:!config.missing,account:config.missing?undefined:'fixture-account'};},
          gitConfigSet:async(name,email)=>{
            calls.saves.push({name,email});if(config.held)await new Promise(resolve=>{release=resolve});
            if(config.saveError){actual.name=name;throw Error('Fixture email write failed');}
            actual={name,email};if(config.readbackError)config.readError=true;
          },
        };
        if(config.projectError)Object.assign(window.agenc,{platform:'linux',gitWorkflowGet:async()=>{throw Error('Git rev-parse failed. Check the repository, permissions, and selected reference locally.')}});
        flushSync(()=>root.render(<div className="fixture settings-app"><div className="settings-scroll"><GitSettings key={++revision} projectCwd={config.projectError?'/fixture/project':null} onSignIn={()=>calls.signins++}/></div></div>));
      };
      const input=(label,value)=>{const node=document.querySelector('input[aria-label="'+label+'"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,value);
        node.dispatchEvent(new Event('input',{bubbles:true}));};
      const click=text=>{const button=[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===text);if(!button)throw Error('Missing button '+text);button.click();};
      const snap=()=>({text:document.querySelector('.git-settings').textContent,
        projectControls:[...document.querySelectorAll('.git-project-settings button')].filter(node=>['Choose project','Refresh project'].includes(node.textContent.trim())).map(node=>{
          const card=node.closest('.settings-group'),box=node.getBoundingClientRect(),bounds=card?.getBoundingClientRect();
          return {text:node.textContent.trim(),insideCard:!!bounds&&box.left>=bounds.left&&box.right<=bounds.right&&box.top>=bounds.top&&box.bottom<=bounds.bottom};
        }),
        fields:[...document.querySelectorAll('.git-identity-fields label')].map(node=>({column:node.getBoundingClientRect().width,input:node.querySelector('input').getBoundingClientRect().width})),
        name:document.querySelector('[aria-label="Git name"]').value,email:document.querySelector('[aria-label="Git email"]').value,
        inputsDisabled:[...document.querySelectorAll('input')].every(node=>node.disabled),
        buttons:[...document.querySelectorAll('button')].map(node=>({text:node.textContent.trim(),disabled:node.disabled})),
        alerts:[...document.querySelectorAll('[role="alert"]')].map(node=>node.textContent),
        saved:document.querySelector('[role="status"]')?.textContent??null,calls:JSON.parse(JSON.stringify(calls)),
        overflow:document.querySelector('.fixture').scrollWidth>document.querySelector('.fixture').clientWidth+1});
      window.fixture={reset,input,click,snap,external:value=>{actual=value},release:()=>release?.(),recover:()=>{config={}}};reset();
    `, resolveDir: repo, loader: "jsx", sourcefile: "git-settings-fixture.jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body{margin:0}.fixture{max-width:850px;padding:20px;margin:auto}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.GIT_FIXTURE_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:1000,height:900,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[];win.webContents.session.webRequest.onBeforeRequest((req,cb)=>{const remote=/^(https?|wss?):/i.test(req.url);if(remote)network.push(req.url);cb({cancel:remote});});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),pause=()=>new Promise(resolve=>setTimeout(resolve,70));
        const snap=()=>js('return window.fixture.snap();');
        const call=async(source)=>{await js(source);await pause();};
        try{
          await win.loadFile(process.env.GIT_FIXTURE_HTML);await pause();const initial=await snap();
          await call('window.fixture.input("Git name","Draft name");');
          await call('window.fixture.external({name:"External name",email:"external@example.test"});window.fixture.click("Refresh");');const refreshed=await snap();
          await call('window.fixture.click("Save");');const saved=await snap();
          await call('window.fixture.input("Git email","");window.fixture.click("Save");');const empty=await snap();
          await call('window.fixture.reset({held:true});');await call('window.fixture.input("Git name","Pending");window.fixture.click("Save");');
          await call('window.fixture.click("Saving…");');const pending=await snap();await call('window.fixture.release();');
          await call('window.fixture.reset({saveError:true});');await call('window.fixture.input("Git name","Partial");window.fixture.click("Save");');const failed=await snap();
          await call('window.fixture.recover();window.fixture.click("Refresh");');const recovered=await snap();
          await call('window.fixture.reset({readbackError:true});');await call('window.fixture.input("Git name","Unconfirmed");window.fixture.click("Save");');const readback=await snap();
          await call('window.fixture.reset({githubError:true});');const unavailable=await snap();
          await call('window.fixture.reset({missing:true});');const missing=await snap();
          await call('window.fixture.reset({readError:true});');const unreadable=await snap();
          await call('window.fixture.recover();window.fixture.click("Refresh");');const retry=await snap();
          await call('window.fixture.reset({projectError:true});');const projectError=await snap();
          const themes=[];for(const width of [1000,520])for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,900);await call('document.documentElement.className='+JSON.stringify(theme)+';');themes.push({theme,width,...await snap()});
            if(process.env.GIT_SETTINGS_CAPTURES)await fs.writeFile(path.join(process.env.GIT_SETTINGS_CAPTURES,(theme.replaceAll(' ','-')||'light')+'-'+width+'.png'),(await win.webContents.capturePage()).toPNG());
          }
          process.stdout.write('RESULT:'+JSON.stringify({initial,refreshed,saved,empty,pending,failed,recovered,readback,unavailable,missing,unreadable,retry,projectError,themes,network}));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, GIT_SETTINGS_CAPTURES: captures, ELECTRON_RUN_AS_NODE: "", GIT_FIXTURE_PROFILE: join(directory, "profile"), GIT_FIXTURE_HTML: join(directory, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Git fixture timed out: ${stderr}`)); }, 25_000);
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Git fixture exited ${code}: ${stderr}`)); });
    });
    if(captures)console.log("Git settings screenshots: "+captures);
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    expect(result.initial).toMatchObject({ name: "Fixture", email: "fixture@example.test", inputsDisabled: false });
    expect(result.initial.text).toContain("Signed in as fixture-account");
    expect(result.initial.text).not.toContain("can push");
    expect(result.refreshed).toMatchObject({ name: "Draft name", email: "external@example.test" });
    expect(result.saved.saved).toBe("Identity saved and verified.");
    expect(result.saved.calls.saves).toEqual([{ name: "Draft name", email: "external@example.test" }]);
    expect(result.empty.alerts.join(" ")).toContain("Enter both a name and an email");
    expect(result.empty.calls.saves).toHaveLength(1);
    expect(result.pending).toMatchObject({ inputsDisabled: true, saved: null });
    expect(result.pending.calls.saves).toHaveLength(1);
    expect(result.failed.saved).toBeNull();
    expect(result.failed.alerts.join(" ")).toContain("Some values may have changed");
    expect(result.recovered.alerts).toEqual([]);
    expect(result.recovered.name).toBe("Partial");
    expect(result.readback.saved).toBeNull();
    expect(result.readback.alerts.join(" ")).toContain("Save could not be confirmed");
    expect(result.unavailable.text).toContain("GitHub status unavailable");
    expect(result.unavailable.text).not.toContain("GitHub CLI not found");
    expect(result.missing.text).toContain("GitHub CLI not found");
    expect(result.unreadable).toMatchObject({ inputsDisabled: true });
    expect(result.unreadable.alerts).toContain("Fixture read failed");
    expect(result.retry).toMatchObject({ inputsDisabled: false, name: "Fixture" });
    expect(result.projectError.text).toContain("Could not read this folder as a Git repository.");
    expect(result.projectError.alerts.join(" ")).toContain("Choose a folder containing a Git repository");
    expect(result.network).toEqual([]);
    for (const theme of result.themes) {
      expect(theme.overflow, theme.theme).toBe(false);
      expect(theme.projectControls).toEqual([{text:'Choose project',insideCard:true},{text:'Refresh project',insideCard:true}]);
      for (const field of theme.fields) expect(field.input, JSON.stringify({ theme: theme.theme, width: theme.width })).toBeCloseTo(field.column, 0);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 40_000);
