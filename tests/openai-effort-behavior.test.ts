import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("shows and selects OpenAI reasoning tiers in native Electron without provider calls", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-openai-effort-"));
  const captures = process.env.AGENC_EFFORT_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-openai-effort-captures-")) : "";
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html"), main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {ModelEffortPill} from './src/renderer/src/components/ModelEffortPill.tsx';
      import {modelsForProvider} from './src/renderer/src/modelCatalog.ts';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      let model='gpt-6-astra',provider='openai',value='medium',generation=0,calls=[];
      const render=()=>flushSync(()=>root.render(<div className="fixture-composer"><ModelEffortPill key={generation}
        modelLabel={model} modelValue={model} providerId={provider}
        modelOptions={modelsForProvider(provider,{chatgptOnly:true}).map(row=>({value:row.model,label:row.label}))}
        effortValue={value} onPickModel={next=>{calls.push({model:next});model=next;render();}}
        onPickEffort={next=>{calls.push({effort:next});value=next;render();}} onBrowseAll={()=>calls.push({browse:true})}/></div>));
      const reset=(next='gpt-6-astra',nextProvider='openai',nextEffort='medium')=>{model=next;provider=nextProvider;value=nextEffort;calls=[];generation++;render();};
      const choose=(selector,text)=>{const nodes=[...document.querySelectorAll(selector)];const node=text?nodes.find(node=>node.textContent.trim()===text):nodes[0];if(!node)throw Error('Missing '+selector+' '+text);node.click();};
      const bounds=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
      const snapshot=()=>({pill:document.querySelector('.mep-pill').textContent.trim(),
        rows:[...document.querySelectorAll('.mep-row-label')].map(n=>n.textContent),
        choices:[...document.querySelectorAll('.mep-sub-title')].map(n=>n.textContent),
        selected:document.querySelector('.mep-sub-item[aria-checked=true] .mep-sub-title')?.textContent,
        menus:[...document.querySelectorAll('[role=menu]')].map(bounds),viewport:{width:innerWidth,height:innerHeight},calls:[...calls]});
      window.fixture={reset,choose,snapshot};reset();
    `, resolveDir: repo, sourcefile: "openai-effort-fixture.jsx", loader: "jsx" }, bundle: true, format: "iife", platform: "browser", outfile: renderer,
      logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.fixture-composer{position:fixed;bottom:40px;right:30px;display:flex}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.EFFORT_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),wait=ms=>new Promise(done=>setTimeout(done,ms));
        const choose=async(selector,text)=>{await js('window.fixture.choose('+JSON.stringify(selector)+','+JSON.stringify(text)+');');await wait(180);};
        const reset=async(model,provider,effort='medium')=>{await js('window.fixture.reset('+JSON.stringify(model)+','+JSON.stringify(provider)+','+JSON.stringify(effort)+');');await wait(50);};
        const snap=()=>js('return window.fixture.snapshot();');
        const openEffort=async()=>{await choose('.mep-pill');await choose('.mep-row-main','EffortMedium');};
        try{
          await win.loadFile(process.env.EFFORT_HTML);const appearances=[],choices=[];
          for(const width of [900,500])for(const theme of ['theme-dark','theme-light']){
            win.setContentSize(width,650);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await reset('gpt-6-astra','openai');await openEffort();appearances.push({theme,...await snap()});
            if(process.env.EFFORT_CAPTURES)await fs.writeFile(path.join(process.env.EFFORT_CAPTURES,theme+'-'+width+'.png'),(await win.webContents.capturePage()).toPNG());
          }
          win.setContentSize(900,650);
          const sol61Appearances=[];
          for(const theme of ['theme-dark','theme-dark theme-glass']){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-linux')+';');
            await reset('gpt-6.1-sol','openai');await openEffort();sol61Appearances.push({theme,...await snap()});
          }
          for(const [label,value] of [['Low','low'],['High','high'],['Extra high','xhigh'],['Max','max']]){
            await reset('gpt-6-astra','openai');await openEffort();await js('const title=[...document.querySelectorAll(".mep-sub-title")].find(n=>n.textContent==='+JSON.stringify(label)+');title.closest("button").click();');await wait(200);choices.push({label,value,...await snap()});
          }
          await reset('gpt-5.4','openai');await openEffort();const older=await snap();
          await reset('gpt-6-astra-unverified','openai');await choose('.mep-pill');const unknown=await snap();
          await reset('gpt-6-astra','other');await choose('.mep-pill');const other=await snap();
          await reset('gpt-6-astra','openai');await choose('.mep-pill');await choose('.mep-row-main','Model6 Astra');const models=await snap();
          const deepseekAppearances=[],deepseekChoices=[];
          win.setContentSize(900,650);
          for(const theme of ['theme-dark','theme-dark theme-glass'])for(const model of ['deepseek-v4-flash','deepseek-v4-pro']){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-linux')+';');
            await reset(model,'deepseek','max');await choose('.mep-pill');await choose('.mep-row-main','EffortMax');
            deepseekAppearances.push({theme,model,...await snap()});
            if(process.env.EFFORT_CAPTURES)await fs.writeFile(path.join(process.env.EFFORT_CAPTURES,model+'-'+theme.replaceAll(' ','-')+'.png'),(await win.webContents.capturePage()).toPNG());
            for(const label of ['Low','High','Max']){
              const initial=label==='High'?'low':'high';
              await reset(model,'deepseek',initial);await choose('.mep-pill');await choose('.mep-row-main',initial==='low'?'EffortLow':'EffortHigh');
              await js('const title=[...document.querySelectorAll(".mep-sub-title")].find(n=>n.textContent==='+JSON.stringify(label)+');title.closest("button").click();');await wait(180);
              deepseekChoices.push({label,...await snap()});
            }
          }
          await reset('deepseek-v4-pro','deepseek','max');await choose('.mep-pill');await choose('.mep-row-main','ModelDeepSeek V4 Pro');const deepseekModels=await snap();
          await reset('deepseek-v4-pro','deepseek','unknown-effort');const invalidEffort=await snap();
          await reset('grok-4.6','grok',null);await choose('.mep-pill');const unsetEffort=await snap();
          await new Promise(done=>process.stdout.write('EFFORT_RESULT:'+JSON.stringify({sol61Appearances,invalidEffort,unsetEffort,appearances,choices,older,unknown,other,models,deepseekAppearances,deepseekChoices,deepseekModels,network,errors})+'\n',done));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, main], { cwd: repo,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", EFFORT_PROFILE: profile, EFFORT_HTML: html, EFFORT_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Effort fixture timed out: " + stderr)); }, 25000);
      child.stdout.on("data", data => { stdout += String(data); }); child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Effort fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("EFFORT_RESULT:"));
    if (!line) throw Error("Missing effort fixture result: " + output);
    const result = JSON.parse(line.slice("EFFORT_RESULT:".length));
    if (captures) console.log("OpenAI effort captures: " + captures);
    for (const appearance of result.appearances) {
      expect(appearance.rows).toContain("Effort");
      expect(appearance.choices).toEqual(["Low", "Medium", "High", "Extra high", "Max"]);
      expect(appearance.selected).toBe("Medium");
      for (const menu of appearance.menus) {
        expect(menu.x).toBeGreaterThanOrEqual(0); expect(menu.y).toBeGreaterThanOrEqual(0);
        expect(menu.right).toBeLessThanOrEqual(appearance.viewport.width); expect(menu.bottom).toBeLessThanOrEqual(appearance.viewport.height);
      }
    }
    for (const choice of result.choices) { expect(choice.calls).toEqual([{ effort: choice.value }]); expect(choice.pill.toLowerCase()).toContain(choice.value); }
    expect(result.older.choices).toEqual(["None", "Low", "Medium", "High", "Extra high"]);
    expect(result.unknown.rows).not.toContain("Effort"); expect(result.other.rows).not.toContain("Effort");
    expect(result.models.choices).toContain("6 Astra");
    expect(result.models.choices).toContain("6.1 Sol");
    for (const appearance of result.sol61Appearances) {
      expect(appearance.pill).toBe("6.1 SolMed");
      expect(appearance.choices).toEqual(["Low", "Medium", "High", "Extra high", "Max"]);
      expect(appearance.selected).toBe("Medium");
    }
    for (const appearance of result.deepseekAppearances) {
      // DeepSeek Flash is V4.1 since db62842; the saved deepseek-v4-flash alias shows the V4.1 label. V4 Pro is unchanged.
      expect(appearance.pill).toBe(appearance.model.endsWith('pro') ? 'V4 ProMax' : 'V4.1 FlashMax');
      expect(appearance.choices).toEqual(['Low', 'High', 'Max']);
      expect(appearance.selected).toBe('Max');
    }
    for (const choice of result.deepseekChoices) expect(choice.calls).toEqual([{ effort: choice.label.toLowerCase() }]);
    expect(result.deepseekModels.choices).toEqual(['DeepSeek V4.1 Flash', 'DeepSeek V4 Pro']);
    expect(result.invalidEffort.pill).toBe("V4 ProHigh");
    expect(result.unsetEffort.rows).toContain("Effort");
    expect(result.network).toEqual([]); expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35000);
