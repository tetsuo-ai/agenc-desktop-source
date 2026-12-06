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

it("restores the original handwritten setup appearance without bypassing runtime readiness", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-first-run-restored-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {FirstRunFlow} from './src/renderer/src/components/FirstRunFlow.tsx';
        let listener;
        const inventory={health:false,providers:false,sessions:false,plugins:false,skills:false};
        window.completed=0;window.renderCompleted=0;
        window.agenc={platform:'darwin',onEvent:next=>{listener=next;return()=>{listener=null}},
          runtimeReadiness:async()=>({phase:'starting',detail:null,inventory}),
          completeFirstRun:async()=>{window.completed++},windowControl:()=>{throw new Error('Unexpected window action')}};
        window.emitInventory=(patch,phase='hydrating')=>listener({kind:'runtime-readiness',readiness:{phase,detail:null,inventory:{...inventory,...patch}}});
        flushSync(()=>createRoot(document.getElementById('root')).render(React.createElement(FirstRunFlow,{onComplete:()=>{window.renderCompleted++}})));
        window.setupSnapshot=()=>{
          const root=document.querySelector('.first-run-root'),section=root.querySelector('section');
          const handwriting=root.querySelector('.first-run-handwriting'),progress=root.querySelector('[role="progressbar"]'),heading=root.querySelector('h1');
          const style=getComputedStyle(root),glass=root.querySelector('.first-run-glass');
          const strokes=[...root.querySelectorAll('.first-run-handwriting-stroke')];
          return {phase:root.dataset.phase,polished:root.classList.contains('first-run-polished'),
            background:style.backgroundColor,color:style.color,radius:style.borderRadius,
            glassRadius:glass&&getComputedStyle(glass).borderRadius,glassBlur:glass&&getComputedStyle(glass).backdropFilter,
            ambient:root.querySelectorAll('.first-run-ambient').length,sectionLabel:section?.getAttribute('aria-label'),
            handwriting:!!handwriting,handwritingHidden:handwriting?.getAttribute('aria-hidden'),strokeCount:strokes.length,
            strokeAnimations:strokes.map(node=>getComputedStyle(node).animationName),
            maskId:root.querySelector('mask')?.id,
            heading:heading?.textContent,fontSize:heading&&getComputedStyle(heading).fontSize,
            percent:progress?Number(progress.getAttribute('aria-valuenow')):null,
            progressLabel:progress?.getAttribute('aria-valuetext'),progressWidth:progress?.getBoundingClientRect().width,
            progressHeight:progress?.getBoundingClientRect().height,progressFill:progress&&getComputedStyle(progress.firstElementChild).backgroundColor,
            live:root.querySelector('[role="status"]')?.getAttribute('aria-live'),status:root.querySelector('[role="status"]')?.textContent?.trim(),
            completed:window.completed,renderCompleted:window.renderCompleted,
            globalRadius:getComputedStyle(document.documentElement).getPropertyValue('--radius-window').trim()};
        };
      `,
      resolveDir: repoRoot, sourcefile: "first-run-restored-harness.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent" });
    await writeFile(htmlPath, `<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}"></head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.RESTORED_SETUP_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:760,height:620,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true}});
        const network=[];
        win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{const external=/^https?:/.test(details.url);if(external)network.push(details.url);callback({cancel:external})});
        const js=code=>win.webContents.executeJavaScript('(()=>{'+code+'})()',true);
        const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const waitFor=async expression=>{const end=Date.now()+9000;while(!(await js('return '+expression))){if(Date.now()>end)throw new Error('Timed out '+expression);await pause(25)}};
        const snapshot=()=>js('return window.setupSnapshot()');
        const capture=async name=>{if(!process.env.FIRST_RUN_RESTORED_CAPTURES)return;const image=await win.webContents.capturePage();if(image.isEmpty())throw new Error('Empty setup capture');await require('node:fs/promises').writeFile(require('node:path').join(process.env.FIRST_RUN_RESTORED_CAPTURES,name+'.png'),image.toPNG())};
        try{
          // Control native presentation state before React reads it, not just the DOM getters.
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await win.loadFile(process.env.RESTORED_SETUP_HTML);await pause(120);
          const welcome=[];
          for(const theme of ['theme-dark','','theme-dark theme-glass','theme-glass']){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac'));await pause(30);
            welcome.push(await snapshot());
          }
          await js('document.documentElement.className="theme-dark platform-mac"');
          await pause(3700);await capture('welcome-restored');
          await waitFor('window.setupSnapshot().phase==="preparing"');
          await pause(1200);const preparing=await snapshot();await capture('preparing-restored');
          const all={health:true,providers:true,sessions:true,plugins:true,skills:true};
          await js('window.emitInventory('+JSON.stringify(all)+')');
          await waitFor('window.setupSnapshot().percent===95');await pause(550);
          const notReady=await snapshot();
          await js('window.emitInventory('+JSON.stringify(all)+',"ready")');
          await waitFor('window.setupSnapshot().percent===100');const full=await snapshot();
          await waitFor('window.setupSnapshot().phase==="ready"');
          await pause(3250);const ready=await snapshot();await capture('ready-restored');
          await waitFor('window.completed===1 && window.renderCompleted===1');
          const result='RESULT:'+JSON.stringify({welcome,preparing,notReady,full,ready,completed:await js('return window.completed'),network});
          await new Promise((resolve,reject)=>process.stdout.write(result,error=>error?reject(error):resolve()));
          app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electronPath, [mainPath], { cwd: repoRoot, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", RESTORED_SETUP_PROFILE: join(directory, "profile"), RESTORED_SETUP_HTML: htmlPath,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Restored setup harness timed out\n${stderr}`)); }, 35_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Restored setup harness exited ${code}\n${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    if (marker < 0) throw new Error(`No restored setup result\n${output}`);
    const result = JSON.parse(output.slice(marker + 7));
    for (const welcome of result.welcome) {
      // Setup sits on true black now, and carries no hue at all: the ambient
      // wash that used to be violet is white at three strengths.
      expect(welcome).toMatchObject({ phase: "welcome", polished: false, background: "rgb(0, 0, 0)", color: "rgb(255, 255, 255)",
        radius: "32px", glassRadius: "26px", glassBlur: "blur(17px)", ambient: 3,
        sectionLabel: "Welcome to AgenC", handwriting: true, handwritingHidden: "true", maskId: "first-run-welcome-ink",
        percent: null, completed: 0, globalRadius: "16px" });
      expect(welcome.strokeCount).toBeGreaterThan(1);
      expect(welcome.strokeAnimations.every((name: string) => name === "first-run-handwriting-trace")).toBe(true);
    }
    expect(result.preparing).toMatchObject({ phase: "preparing", radius: "20px", ambient: 3, handwriting: false,
      heading: "preparing agenc", fontSize: "24px", percent: 0, progressLabel: "getting things ready",
      progressWidth: 380, progressHeight: 4, progressFill: "rgb(255, 255, 255)", live: "polite", completed: 0 });
    expect(result.notReady).toMatchObject({ phase: "preparing", percent: 95, completed: 0 });
    expect(result.full).toMatchObject({ phase: "preparing", percent: 100, completed: 0 });
    expect(result.ready).toMatchObject({ phase: "ready", radius: "20px", ambient: 3, handwriting: true,
      maskId: "first-run-ready-ink", sectionLabel: "AgenC Ready", status: "AgenC Ready", live: "polite", percent: null, completed: 0 });
    expect(result.completed).toBe(1);
    expect(result.network).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 40_000);
