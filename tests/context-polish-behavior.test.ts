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

it("keeps context and activity compact, theme-consistent and operable with native Electron input", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-context-polish-test-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  const profilePath = join(directory, "profile");
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { flushSync } from 'react-dom';
          import { ContextOrb } from './src/renderer/src/components/TokenCore.tsx';
          import { TokenCorePanel } from './src/renderer/src/components/SessionContextPanel.tsx';
          import { TokenActivityDashboard } from './src/renderer/src/components/TokenActivity.tsx';
          import { recordTurnUsage } from './src/renderer/src/usageLocal.ts';
          localStorage.clear();
          recordTurnUsage({ inputTokens:1000,outputTokens:200,totalTokens:1200,costUsd:.1,costKnown:true },'meta','muse-spark-1.3','one');
          recordTurnUsage({ inputTokens:2000,outputTokens:300,totalTokens:2300,costUsd:0,costKnown:false },'qwen','qwen3.8-max','two');
          recordTurnUsage({ inputTokens:100,outputTokens:50,totalTokens:150,costUsd:.02,costKnown:true },'meta','muse-spark-1.2','three');
          const usage = { inputTokens:28000,outputTokens:1500,totalTokens:29500,costUsd:.2,costKnown:true,
            contextModel:'muse-spark-1.3',contextProvider:'meta',contextTokens:29500,
            contextBreakdown:{model:'muse-spark-1.3',provider:'meta',estimated:true,windowTokens:100000,messageTokens:10000,
              systemPromptTokens:1500,systemToolTokens:4000,systemToolCount:18,mcpToolTokens:2000,mcpToolCount:8,
              deferredToolTokens:9000,deferredToolCount:20,memoryFileTokens:500,memoryFileCount:2} };
          window.agenc = { usage: async () => usage };
          let panel=false, pinned=false, gaugeUsed=28000;
          const root=createRoot(document.getElementById('root'));
          const render=()=>flushSync(()=>root.render(React.createElement('main',{className:'polish-test-host'},
            React.createElement('div',{className:'polish-test-gauges'},...[0,gaugeUsed,78000,96000].map((value,index)=>React.createElement(ContextOrb,{
              key:index,contextUsed:value,contextWindow:100000,running:index===1,size:34,title:'Open context '+index,
              onClick:()=>{panel=true;render();}}))),
            React.createElement(TokenActivityDashboard),
            panel?React.createElement('div',{className:pinned?'polish-test-dock session-context-dock':''},React.createElement(TokenCorePanel,{
              sessionId:'visual-test',connectionGeneration:0,model:'muse-spark-1.3',provider:'meta',modelLabel:'Spark 1.3',providerLabel:'Meta',
              reportedContextTokens:29500,lastUsage:usage,lastTurnModels:['Meta / Spark 1.3'],
              spend:{...usage,turns:3,turnsKnown:true,totalsKnown:true,modelUsage:[{provider:'meta',model:'muse-spark-1.3',inputTokens:28000,outputTokens:1500,totalTokens:29500,turns:3}],unattributedTokens:0},
              running:false,liveOutputTokens:0,pinned,onTogglePinned:()=>{pinned=!pinned;render();},
              onOpenActivity:()=>{panel=false;render();},onClose:()=>{panel=false;render();},onUsageSnapshot:()=>{}
            })):null)));
          render();
          window.polishTheme=theme=>{document.documentElement.className='platform-mac '+theme;};
          window.polishGauge=()=>{gaugeUsed=56000;render();};
          window.polishPoint=selector=>{const node=document.querySelector(selector);if(!node)throw Error('Missing '+selector);node.scrollIntoView({block:'nearest'});const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};};
          window.polishSnapshot=()=>{
            const card=document.querySelector('.tka-card'),context=document.querySelector('.tcore'),menu=document.querySelector('.tka-menu');
            const measured=node=>{const s=getComputedStyle(node),r=node.getBoundingClientRect();return{background:s.backgroundColor,color:s.color,shadow:s.boxShadow,filter:s.filter,font:s.fontSize,left:r.left,right:r.right,top:r.top,bottom:r.bottom,overflow:node.scrollWidth>node.clientWidth};};
            const luminance=color=>{const c=color.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return .2126*c[0]+.7152*c[1]+.0722*c[2];};
            const contrast=(fg,bg)=>{const a=luminance(fg),b=luminance(bg);return(Math.max(a,b)+.05)/(Math.min(a,b)+.05);};
            const container=context??card,style=getComputedStyle(container),muted=getComputedStyle(container.querySelector(context?'.tcore-head p':'.tka-cost')).color;
            return{width:innerWidth,height:innerHeight,card:measured(card),context:context?measured(context):null,menu:menu?measured(menu):null,
              textContrast:contrast(style.color,style.backgroundColor),mutedContrast:contrast(muted,style.backgroundColor),
              total:document.querySelector('.tka-total').textContent,cost:document.querySelector('.tka-cost').textContent,
              provider:document.querySelectorAll('.tka-select-value')[0].textContent,model:document.querySelectorAll('.tka-select-value')[1].textContent,
              burn:document.querySelectorAll('.tka-toggle-btn')[1].getAttribute('aria-pressed'),
              menuNames:[...document.querySelectorAll('.tka-option-name')].map(n=>n.textContent),
              gaugeColors:[...document.querySelectorAll('.context-gauge')].map(n=>getComputedStyle(n).color),
              gaugeFilter:getComputedStyle(document.querySelector('.context-gauge')).filter,
              gaugeOffset:document.querySelectorAll('.ctx-meter-value')[1].getAttribute('stroke-dashoffset'),
              gaugeTransition:getComputedStyle(document.querySelector('.ctx-meter-value')).transitionDuration,
              gaugeAnimation:getComputedStyle(document.querySelector('.context-gauge.running')).animationName,
              sources:!!document.querySelector('.tcore-sources'),docked:!!document.querySelector('.tcore.docked'),
              meter:context?.querySelector('[role="meter"]')?.getAttribute('aria-valuenow'),
              meterTransform:context?getComputedStyle(context.querySelector('.tcore-used')).transform:null,
              titleFont:context?getComputedStyle(context.querySelector('h2')).fontSize:null,
              status:context?.querySelector('.tcore-status')?.textContent,
              tooltip:document.querySelector('.tka-tooltip')?.textContent,
            };
          };
        `,
        resolveDir: repoRoot, sourcefile: "context-polish-harness.jsx", loader: "jsx",
      }, bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent",
    });
    // Match application import order: the component stylesheet precedes global CSS.
    await writeFile(htmlPath, `<!doctype html><html class="platform-mac"><head><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}"><style>.polish-test-host{position:fixed;inset:0;overflow:auto;padding:24px}.polish-test-host>.tka-card{max-width:700px;margin:auto}.polish-test-gauges{display:flex;gap:16px;max-width:700px;margin:0 auto 16px}.polish-test-dock.session-context-dock{position:fixed;right:12px;top:12px;bottom:12px;width:min(400px,calc(100vw - 24px));height:auto;z-index:100}</style></head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.CONTEXT_POLISH_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:820,height:880,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const js=code=>win.webContents.executeJavaScript('(()=>{'+code+'})()',true);
        const settle=()=>new Promise(resolve=>setTimeout(resolve,400));
        const click=async selector=>{const point=await js('return window.polishPoint('+JSON.stringify(selector)+');');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await settle();};
        const key=async keyCode=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});await settle();};
        const snap=()=>js('return window.polishSnapshot();');
        const capture=async name=>{if(process.env.CONTEXT_POLISH_SCREENSHOTS){const image=await win.webContents.capturePage();await require('node:fs/promises').writeFile(require('node:path').join(process.env.CONTEXT_POLISH_SCREENSHOTS,name+'.png'),image.toPNG());}};
        try{
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.loadFile(process.env.CONTEXT_POLISH_HTML);await settle();
          const initial=await snap(),themes=[];
          for(const theme of ['', 'theme-dark','theme-glass','theme-dark theme-glass']){await js('window.polishTheme('+JSON.stringify(theme)+');');await settle();themes.push(await snap());await capture('activity-'+(theme.replaceAll(' ','-')||'light'));}
          await click('.tka-select[aria-label^="Provider:"]');const opened=await snap();
          await win.webContents.insertText('meta');await settle();const searched=await snap();
          await click('.tka-option');const filtered=await snap();
          await click('.tka-select[aria-label^="Model:"]');const models=await snap();await key('Escape');
          await click('.tka-toggle-btn:nth-child(2)');const burn=await snap();
          const hoverPoint=await js('return window.polishPoint(".tka-canvas");');win.webContents.sendInputEvent({type:'mouseMove',...hoverPoint});await settle();const hovered=await snap();
          await js('window.polishGauge();');await settle();const gauge=await snap();
          await click('.context-meter-button:nth-child(2)');const panel=await snap();await capture('context-dark');
          await click('.tcore-sources-toggle');const sources=await snap();
          await click('[aria-label="Pin Session context to the right side"]');const docked=await snap();await capture('context-docked');
          await click('[aria-label="Show Session context as a floating panel"]');
          await click('[aria-label="Refresh session context"]');const refreshed=await snap();
          const panelThemes=[];for(const theme of ['', 'theme-dark','theme-glass','theme-dark theme-glass']){await js('window.polishTheme('+JSON.stringify(theme)+');');await settle();panelThemes.push(await snap());await capture('context-'+(theme.replaceAll(' ','-')||'light'));}
          win.setContentSize(360,560);await settle();const narrowPanel=await snap();await capture('context-narrow');
          await key('Escape');const escaped=await snap();
          await click('.tka-select[aria-label^="Provider:"]');const narrowMenu=await snap();await capture('activity-narrow-menu');await key('Escape');
          await capture('activity-narrow');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await settle();const reduced=await snap();
          process.stdout.write('CONTEXT_POLISH_RESULT:'+JSON.stringify({initial,themes,opened,searched,filtered,models,burn,hovered,gauge,panel,sources,docked,refreshed,panelThemes,narrowPanel,escaped,narrowMenu,reduced})+'\n');app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CONTEXT_POLISH_PROFILE: profilePath, CONTEXT_POLISH_HTML: htmlPath }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Context polish harness timed out. ${stderr}`)); }, 30_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(new Error(`Context polish harness exited ${code}. ${stderr}`)); });
    });
    const marker = "CONTEXT_POLISH_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`No polish result: ${output}`);
    const result = JSON.parse(line.slice(marker.length));
    expect(result.initial.total).toBe("3.6k tok");
    expect(result.initial.cost).toBe("Not available");
    expect(result.opened.menuNames).toContain("meta");
    expect(result.searched.menuNames).toEqual(["meta"]);
    expect(result.filtered.provider).toBe("meta");
    expect(result.filtered.total).toBe("1.4k tok");
    expect(result.filtered.cost).toBe("$0.12");
    expect(result.models.menuNames).not.toContain("qwen3.8-max");
    expect(result.burn.burn).toBe("true");
    expect(result.hovered.tooltip).toContain("tokens");
    expect(Number(result.gauge.gaugeOffset)).toBeCloseTo(44);
    expect(result.gauge.gaugeFilter).toBe("none");
    expect(result.gauge.gaugeAnimation).toBe("none");
    expect(new Set(result.gauge.gaugeColors).size).toBe(3);
    expect(result.panel.meter).toBe("30");
    expect(result.panel.titleFont).toBe("14px");
    expect(result.sources.sources).toBe(true);
    expect(result.docked.docked).toBe(true);
    expect(result.refreshed.status).toBe("Snapshot up to date");
    for (const item of [...result.themes, ...result.panelThemes]) {
      expect(item.textContrast).toBeGreaterThanOrEqual(4.5);
      expect(item.mutedContrast).toBeGreaterThanOrEqual(4.5);
      expect((item.context ?? item.card).shadow).toBe("none");
      expect((item.context ?? item.card).overflow).toBe(false);
    }
    for (const item of [result.narrowPanel.context, result.narrowMenu.menu]) {
      expect(item.left).toBeGreaterThanOrEqual(7);
      expect(item.right).toBeLessThanOrEqual(353);
      expect(item.top).toBeGreaterThanOrEqual(7);
      expect(item.bottom).toBeLessThanOrEqual(553);
      expect(item.overflow).toBe(false);
    }
    expect(result.escaped.context).toBe(null);
    expect(result.escaped.card.overflow).toBe(false);
    // The app-wide reduced-motion rule may retain its 0.01ms safety duration.
    expect(parseFloat(result.reduced.gaugeTransition)).toBeLessThanOrEqual(0.00001);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 40_000);
