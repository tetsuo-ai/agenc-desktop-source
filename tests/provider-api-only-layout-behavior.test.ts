import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

it("keeps API-only provider cards compact without changing OAuth layout or credential routes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-api-only-layout-"));
  const captures = process.env.AGENC_API_ONLY_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-api-only-captures-")) : "";
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html"), main = join(directory, "main.cjs");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
        import {ProvidersPane} from './src/renderer/src/components/ProvidersPane.tsx';
        import {initialProviderBalance} from './src/shared/providerBalance.ts';import './src/renderer/styles.css';
        const calls={keys:[],deletes:[],balances:[],auth:[],models:[],probes:[]},root=createRoot(document.getElementById('root'));
        let variant=0,api;
        window.agenc={openaiAuthMode:async()=>null,openExternal:async()=>{},
          providerAuthState:async provider=>({provider,preference:'oauth',effectiveMode:'oauth',available:{oauth:true,apiKey:true},appliesTo:'new-sessions'}),
          setProviderAuthMode:async(provider,mode)=>{calls.auth.push({provider,mode});throw Error('Unexpected auth mutation')},
          providerBalance:async provider=>{calls.balances.push(provider);return {...initialProviderBalance(provider),status:'available',checkedAt:1788652800000,balances:[{currency:'USD',available:12.34}]}}};
        const render=()=>flushSync(()=>root.render(<ProvidersPane key={variant} api={api}/>));
        const reset=stored=>{variant++;api={
          entries:[{provider:'cerebras',usable:stored,keyEnvVar:'CEREBRAS_API_KEY',keyStatus:stored?'api-key':'missing'},
            {provider:'kimi',usable:true,keyEnvVar:'MOONSHOT_API_KEY',keyStatus:'api-key'},
            {provider:'grok',usable:true,keyEnvVar:'XAI_API_KEY',keyStatus:'oauth'}],error:null,
          storedKeys:[...(stored?['CEREBRAS_API_KEY']:[]),'MOONSHOT_API_KEY','XAI_API_KEY'],
          onSetKey:(provider,envVar)=>calls.keys.push({provider,envVar}),onDeleteKey:envVar=>calls.deletes.push(envVar),
          grokAccount:'fixture@example.test',grokBusy:false,grokError:null,grokProgress:null,
          onGrokSignIn:()=>calls.auth.push('grok-in'),onGrokSignOut:()=>calls.auth.push('grok-out'),
          openaiAccount:null,openaiBusy:false,openaiError:null,openaiAuthMode:null,openaiAuthModeKnown:true,
          credentialGeneration:variant,openaiCredentialGeneration:0,onOpenaiSignIn:()=>{},onOpenaiSignOut:()=>{},
          onProbeCloud:async(provider,url,envVar)=>{calls.probes.push({provider,url,envVar});return {ok:true,models:provider==='cerebras'?['qwen-3.8-27b','gpt-oss-120b','gemma-4-31b']:['kimi-k3']}},
          onProbeLocal:async()=>({ok:true,models:[]}),onSaveLocalUrl:async()=>{},compatBaseUrl:null,compatEntry:undefined,
          defaultProvider:'cerebras',defaultModel:'qwen-3.8-27b',onUseProvider:(provider,model)=>calls.models.push({provider,model}),
          spendWarnings:{},onSpendWarningChange:()=>{},onAuthChanged:async()=>{},
        };render()};reset(true);
        const card=provider=>document.querySelector('[data-provider="'+provider+'"]');
        const ready=async provider=>{for(;;){await new Promise(resolve=>requestAnimationFrame(resolve));const animations=card(provider).getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)&&a.playState!=='finished'&&a.playState!=='idle');if(!animations.length)return;await Promise.all(animations.map(a=>a.finished.catch(()=>{})))}};
        const rowGeometry=(row,selectors)=>{if(!row)return null;const bounds=row.getBoundingClientRect(),items=[...row.querySelectorAll(selectors)],rects=items.map(item=>item.getBoundingClientRect()),centers=rects.map(r=>r.top+r.height/2);
          return {height:bounds.height,left:bounds.left,right:bounds.right,top:bounds.top,bottom:bounds.bottom,
            aligned:centers.length>1&&Math.max(...centers)-Math.min(...centers)<2,
            inside:rects.every(r=>r.left>=bounds.left-.5&&r.right<=bounds.right+.5&&r.top>=bounds.top-.5&&r.bottom<=bounds.bottom+.5),
            visible:items.every(item=>item.getBoundingClientRect().width>0&&item.scrollWidth<=item.clientWidth+1),
            text:items.map(item=>item.textContent.trim())}};
        const snapshot=provider=>{const node=card(provider),bounds=node.getBoundingClientRect(),detail=node.querySelector('.prov-detail'),style=getComputedStyle(detail),key=node.querySelector('.prov-key-line'),spend=node.querySelector('.provider-spend-panel'),model=node.querySelector('.prov-models-line');
          return {provider,apiOnly:node.classList.contains('prov-card-api-only'),height:bounds.height,detailPadding:[style.paddingTop,style.paddingRight,style.paddingBottom,style.paddingLeft],
            overflow:document.documentElement.scrollWidth>innerWidth,inside:bounds.left>=0&&bounds.right<=innerWidth,
            key:rowGeometry(key,'.prov-line-title,.prov-line-desc,button'),warning:rowGeometry(node.querySelector('.provider-local-spend form'),'label,input,button'),
            models:rowGeometry(model,'.prov-model-label,.prov-model-btn,.prov-model-count'),
            modelCount:node.querySelector('.prov-model-count')?.textContent,hasModelSelector:!!node.querySelector('.prov-model-btn'),
            keyControls:key?[...key.querySelectorAll('button')].map(button=>({text:button.textContent.trim(),height:button.getBoundingClientRect().height,padding:getComputedStyle(button).paddingLeft})):[],
            warningControlHeight:node.querySelector('.provider-warning-controls')?.getBoundingClientRect().height,
            modelControlHeight:node.querySelector('.prov-model-btn')?.getBoundingClientRect().height??null,
            spendRect:spend?{top:spend.getBoundingClientRect().top,bottom:spend.getBoundingClientRect().bottom,height:spend.getBoundingClientRect().height,left:spend.getBoundingClientRect().left,right:spend.getBoundingClientRect().right}:null,
            balance:node.querySelector('.provider-balance-amounts')?.textContent??null,
            balanceInside:[...node.querySelectorAll('.provider-balance-block button,.provider-balance-amounts strong')].every(item=>{const r=item.getBoundingClientRect();return r.left>=bounds.left&&r.right<=bounds.right&&r.bottom<=bounds.bottom}),
            allControlsInside:[...node.querySelectorAll('button,input')].every(item=>{const r=item.getBoundingClientRect();return r.left>=bounds.left&&r.right<=bounds.right}),
            appCopy:node.textContent,calls:JSON.parse(JSON.stringify(calls))};};
        window.apiOnly={reset,ready,snapshot,point:(selector,label)=>{const nodes=[...document.querySelectorAll(selector)],node=label?nodes.find(node=>node.textContent.trim()===label):nodes[0];if(!node)throw Error('Missing '+selector+' '+label);node.scrollIntoView({block:'nearest'});const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}}};
      `, resolveDir: repoRoot, sourcefile: "api-only-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, `<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><style>html,body{margin:0;width:100%;min-height:100%}body{overflow:auto;background:var(--ui-surface-0)}main{max-width:780px;margin:auto;padding:18px;box-sizing:border-box}</style></head><body><main><div id="root"></div></main><script src="${pathToFileURL(renderer).href}"></script></body></html>`);
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');app.setPath('userData',process.env.API_ONLY_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:900,height:760,show:false,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}}),network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote})});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),pause=()=>new Promise(resolve=>setTimeout(resolve,100));
        const click=async(selector,label)=>{const point=await js('return window.apiOnly.point('+JSON.stringify(selector)+','+JSON.stringify(label)+')');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await pause()};
        const open=async provider=>{await click('.prov-search');await js('document.querySelector(".prov-search").select()');win.webContents.insertText(provider);await pause();await click('[data-provider="'+provider+'"] .prov-row');await js('return window.apiOnly.ready('+JSON.stringify(provider)+')')};
        const snap=async provider=>{await js('return window.apiOnly.ready('+JSON.stringify(provider)+')');return js('return window.apiOnly.snapshot('+JSON.stringify(provider)+')')};
        const capture=async name=>{if(!process.env.API_ONLY_CAPTURES)return;const image=await win.webContents.capturePage();if(image.isEmpty())throw Error('Empty capture');await fs.writeFile(path.join(process.env.API_ONLY_CAPTURES,name+'.png'),image.toPNG())};
        try{await win.loadFile(process.env.API_ONLY_HTML);await pause();const layouts=[];
          for(const stored of [true,false]){await js('window.apiOnly.reset('+stored+')');await pause();await open('cerebras');
            for(const [name,theme]of[['dark','theme-dark'],['light',''],['dark-glass','theme-dark theme-glass'],['light-glass','theme-glass']])for(const width of [900,360]){
              win.setContentSize(width,760);await js('document.documentElement.className='+JSON.stringify(theme));await pause();const state=await snap('cerebras');layouts.push({stored,theme:name,width,...state});await capture('cerebras-'+(stored?'stored':'missing')+'-'+name+'-'+width)}
            if(stored){await click('[data-provider="cerebras"] .prov-key-line button','Update key');await click('[data-provider="cerebras"] .prov-key-line button','Remove')}
            else await click('[data-provider="cerebras"] .prov-key-line button','Add key');
          }
          const mutations=await snap('cerebras');win.setContentSize(900,760);await js('document.documentElement.className="theme-dark"');await open('kimi');const beforeBalance=await snap('kimi');
          await click('[data-provider="kimi"] .provider-balance-block button','Refresh balance');const supported=[];
          for(const width of [900,360]){win.setContentSize(width,760);await pause();supported.push({width,...await snap('kimi')});await capture('kimi-balance-'+width)}
          win.setContentSize(900,760);await open('grok');const oauth=await snap('grok');await capture('oauth-unchanged');
          process.stdout.write('API_ONLY_RESULT:'+JSON.stringify({layouts,mutations,beforeBalance,supported,oauth,network,errors})+'\n');
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1);return}finally{if(!win.isDestroyed())win.destroy()}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", main], { cwd: repoRoot,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "", ELECTRON_DISABLE_SECURITY_WARNINGS: "true", API_ONLY_PROFILE: join(directory, "profile"), API_ONLY_HTML: html, API_ONLY_CAPTURES: captures },
        stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`API-only harness timed out: ${stderr}`)); }, 30_000);
      child.stdout.on("data", data => { stdout += String(data); }); child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`API-only harness exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(line => line.startsWith("API_ONLY_RESULT:"));
    if (!line) throw new Error(`Missing native result: ${output}`);
    const result = JSON.parse(line.slice("API_ONLY_RESULT:".length));
    if (captures) console.log(`API-only screenshots: ${captures}`);
    expect(result.layouts).toHaveLength(16);
    for (const state of result.layouts) {
      const name = `${state.stored ? "stored" : "missing"} ${state.theme} ${state.width}px`;
      expect(state, name).toMatchObject({ apiOnly: true, detailPadding: ["0px", "14px", "0px", "14px"], overflow: false, inside: true, allControlsInside: true, warningControlHeight: 28 });
      // Four compact rows: key, spend, models, and the zero data retention switch.
      expect(state.height, name).toBeGreaterThanOrEqual(216); expect(state.height, name).toBeLessThanOrEqual(225);
      expect(state.key, name).toMatchObject({ aligned: true, inside: true, visible: true });
      expect(state.warning, name).toMatchObject({ aligned: true, inside: true, visible: true, height: 28 });
      expect(state.key.height, name).toBeCloseTo(44, 0); expect(state.spendRect.height, name).toBeCloseTo(45, 0);
      expect(state.models.height, name).toBeGreaterThanOrEqual(44); expect(state.models.height, name).toBeLessThanOrEqual(45);
      expect(state.models, name).toMatchObject({ aligned: true, inside: true, visible: true });
      expect(Math.abs(state.key.bottom - state.spendRect.top), name).toBeLessThanOrEqual(1);
      expect(Math.abs(state.spendRect.bottom - state.models.top), name).toBeLessThanOrEqual(1);
      expect(state.key.left, name).toBe(state.spendRect.left); expect(state.models.left, name).toBe(state.spendRect.left);
      expect(state.key.right, name).toBe(state.spendRect.right); expect(state.models.right, name).toBe(state.spendRect.right);
      for (const control of state.keyControls) expect(control.height, `${name} ${control.text}`).toBe(28);
      const update = state.keyControls.find((control: { text: string }) => control.text === (state.stored ? "Update key" : "Add key"));
      expect(update.padding, name).toBe("9px");
      expect(state.key.text, name).toEqual(state.stored ? ["API key", "Saved", "Remove", "Update key"] : ["API key", "Add key"]);
      expect(state.appCopy, name).not.toMatch(/Not available|Provider balance/);
      expect(state.calls.balances, name).toEqual([]); expect(state.calls.auth, name).toEqual([]);
      if (state.hasModelSelector) expect(state.modelControlHeight, name).toBe(28);
      expect(state.modelCount, name).toMatch(/^\d+ models?$/);
    }
    expect(result.mutations.calls.keys).toEqual([{ provider: "cerebras", envVar: "CEREBRAS_API_KEY" }, { provider: "cerebras", envVar: "CEREBRAS_API_KEY" }]);
    expect(result.mutations.calls.deletes).toEqual(["CEREBRAS_API_KEY"]);
    expect(result.beforeBalance.calls.balances).toEqual([]);
    for (const state of result.supported) {
      expect(state).toMatchObject({ apiOnly: true, balance: "USD 12.34", balanceInside: true, allControlsInside: true, overflow: false });
      expect(state.height).toBeGreaterThan(185); expect(state.calls.balances).toEqual(["kimi"]);
    }
    expect(result.oauth).toMatchObject({ apiOnly: false, detailPadding: ["14px", "14px", "14px", "14px"], allControlsInside: true, overflow: false });
    expect(result.oauth.calls.auth).toEqual([]); expect(result.oauth.calls.models).toEqual([]);
    expect(result.network).toEqual([]); expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35_000);
