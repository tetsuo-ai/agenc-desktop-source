import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps provider search and account controls in place while filtering scrolled results", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-provider-search-"));
  const captures = process.env.AGENC_PROVIDER_SEARCH_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-provider-search-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{ProvidersPane}from'./src/renderer/src/components/ProvidersPane.tsx';
      import'./src/renderer/styles.css';
      const noop=()=>{};
      window.agenc={openaiAuthMode:async()=>null,providerAuthState:async provider=>({provider,preference:'auto',effectiveMode:null,available:{oauth:false,apiKey:false},appliesTo:'new-sessions'})};
      const api={entries:[],error:null,storedKeys:[],agencAccount:{authenticated:true,email:'fixture@example.test'},
        onSetKey:noop,onDeleteKey:noop,grokAccount:null,grokBusy:false,grokError:null,grokProgress:null,
        onGrokSignIn:noop,onGrokSignOut:noop,openaiAccount:null,openaiBusy:false,openaiError:null,
        openaiAuthMode:null,openaiAuthModeKnown:true,credentialGeneration:0,openaiCredentialGeneration:0,
        onOpenaiSignIn:noop,onOpenaiSignOut:noop,onProbeCloud:async()=>({ok:true,models:[]}),
        onProbeLocal:async()=>({ok:true,models:[]}),onSaveLocalUrl:async()=>{},compatBaseUrl:null,
        defaultProvider:'deepseek',defaultModel:'deepseek-chat',onUseProvider:noop,onAgencRefresh:async()=>{}};
      createRoot(document.getElementById('root')).render(<div className="app settings-app"><main className="main"><section className="panel settings-panel"><div className="settings-scroll">
        <h1 className="settings-heading">Providers</h1><div className="settings-group-label">Defaults</div>
        <div className="settings-group"><div className="setting-row">Default provider</div><div className="setting-row">Default model</div></div>
        <ProvidersPane api={api}/>
      </div></section></main></div>);
      let inputNode,accountNode;
      const snap=()=>{const input=document.querySelector('.prov-search'),box=input.getBoundingClientRect(),results=document.querySelector('.prov-results');
        return{top:box.top,left:box.left,width:box.width,scroll:document.querySelector('.settings-scroll').scrollTop,
          focused:document.activeElement===input,sameInput:input===inputNode,sameAccount:document.querySelector('[data-provider="agenc"]')===accountNode,
          query:input.value,matches:[...document.querySelectorAll('[data-provider]')].map(n=>n.dataset.provider).filter(id=>id!=='agenc'),
          empty:document.querySelector('.prov-search-empty')?.textContent,
          animations:results?[results,...results.querySelectorAll('.prov-reveal')].flatMap(node=>node.getAnimations()).filter(a=>a.playState==='running')
            .map(a=>({kind:a.constructor.name,property:a.transitionProperty??null,activeDuration:a.effect?.getComputedTiming().activeDuration??null})):[]};};
      window.fixture={snap,remember:()=>{inputNode=document.querySelector('.prov-search');accountNode=document.querySelector('[data-provider="agenc"]');}};
    `, resolveDir: repo, loader: "jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:900,height:650,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:/^https?:/.test(r.url)}));
        await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
        await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
        await win.loadFile(path.join(__dirname,'index.html'));
        // Keep hover-driven scrollbar transitions out of the keyboard search animation checks.
        win.webContents.sendInputEvent({type:'mouseMove',x:1,y:1});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true),pause=ms=>new Promise(r=>setTimeout(r,ms));
        await pause(200);await js('await document.fonts.ready;');const results=[];
        const capture=async name=>{if(process.env.CAPTURES)await fs.writeFile(path.join(process.env.CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG())};
        const replace=async text=>{
          await js('const input=document.querySelector(".prov-search");input.focus({preventScroll:true});input.select();');
          if(text)await win.webContents.insertText(text);
          else{win.webContents.sendInputEvent({type:'keyDown',keyCode:'Backspace'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Backspace'})}
        };
        for(const reduced of[false,true])for(const theme of['','theme-dark','theme-glass','theme-dark theme-glass']){
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduced?'reduce':'no-preference'}]});
          await js('document.documentElement.className='+JSON.stringify(theme)+';');
          for(const scroll of[0,120]){
            await replace('');await pause(240);
            await js('document.querySelector(".settings-scroll").scrollTop='+scroll+';window.fixture.remember();');await pause(30);
            const before=await js('return window.fixture.snap()');await capture('before-'+(theme||'light').replaceAll(' ','-')+'-'+scroll);
            const states=[];
            for(const query of['dee','no-such-provider-fixture','ollama','']){
              await replace(query);await pause(25);const during=await js('return window.fixture.snap()');
              await pause(230);const after=await js('return window.fixture.snap()');states.push({query,during,after});
              if(query==='dee')await capture('filtered-'+(theme||'light').replaceAll(' ','-')+'-'+scroll);
            }
            results.push({reduced,theme,scroll,before,states});
          }
        }
        process.stdout.write('SEARCH_RESULT:'+JSON.stringify(results)+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((done, reject) => {
      const child = spawn(electron, ["--no-sandbox", join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "", CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
      child.stdout.on("data", chunk => stdout += String(chunk)); child.stderr.on("data", chunk => stderr += String(chunk));
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? done(stdout) : reject(Error(stderr)); });
    });
    if (captures) console.log("Provider search screenshots: " + captures);
    const results = JSON.parse(output.split("\n").find(line => line.startsWith("SEARCH_RESULT:"))!.slice("SEARCH_RESULT:".length));
    for (const run of results) {
      for (const { query, during, after } of run.states) {
        const context = JSON.stringify({ theme: run.theme, reduced: run.reduced, scroll: run.scroll, query });
        for (const state of [during, after]) {
          expect(state, context).toMatchObject({ sameAccount: true, sameInput: true, focused: true, query });
          expect(state.top, context).toBeCloseTo(run.before.top, 0);
          expect(state.left, context).toBeCloseTo(run.before.left, 0);
          expect(state.width, context).toBeCloseTo(run.before.width, 0);
          expect(state.scroll, context).toBeCloseTo(run.before.scroll, 0);
        }
        if (query === "dee") expect(after.matches, context).toEqual(["deepseek"]);
        if (query === "no-such-provider-fixture") { expect(after.matches, context).toEqual([]); expect(after.empty, context).toBeTruthy(); }
        if (query === "ollama") expect(after.matches, context).toContain("ollama");
        // The global reduced-motion rule uses 0.01ms instead of transition: none.
        // Chromium may still report those instantaneous scrollbar transitions as running.
        const runningMotion = during.animations.filter(
          ({ activeDuration }: { activeDuration: number | null }) => activeDuration === null || activeDuration > 0.01,
        );
        if (run.reduced) expect(runningMotion, context).toEqual([]);
        else expect(runningMotion.length, context).toBeGreaterThan(0);
      }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35000);
