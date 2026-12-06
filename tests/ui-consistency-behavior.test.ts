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

/** Real App and store, fake IPC only. Never loads the native main/preload or a daemon. */
it("keeps the integrated welcome, composer and chat navigation consistent in native Electron", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-ui-consistency-test-"));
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
          import { App } from './src/renderer/src/App.tsx';
          import { installDevMock } from './src/renderer/src/devMock.ts';
          import { applyTheme, loadSettings } from './src/renderer/src/settings.ts';
          import '@xterm/xterm/css/xterm.css';
          window.qaErrors=[];
          addEventListener('error',event=>{if(event.error)window.qaErrors.push(String(event.error.stack||event.error));});
          addEventListener('unhandledrejection',event=>window.qaErrors.push(String(event.reason?.stack||event.reason)));
          localStorage.clear();
          localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({
            'mock-session-1':{title:'Desktop architecture',pinned:true},
            'mock-session-2':{title:'Marketplace integration',pinned:true}
          }));
          localStorage.setItem('agenc-desktop:app-theme','dark');
          localStorage.setItem('agenc-desktop:last-cwd','/home/demo/projects/agenc-desktop');
          localStorage.setItem('agenc-desktop:default-project-mode','project');
          installDevMock();
          // This fixture is native: use Electron's page zoom below, not the
          // browser mock's CSS zoom, which scales DOM rectangle measurements.
          window.qaZoomFactor=1;
          window.agenc.setZoomFactor=async factor=>{window.qaZoomFactor=factor;};
          window.agenc.platform='darwin';
          window.agenc.workspaceTrusted=async()=>true;
          window.qaCalls=[];
          for(const name of ['resumeSession','transcript','prompt']){
            const original=window.agenc[name];
            window.agenc[name]=(...args)=>{window.qaCalls.push({name,args});return original(...args);};
          }
          const settings=loadSettings();
          applyTheme(settings);
          document.documentElement.classList.add('platform-mac');
          createRoot(document.getElementById('root')).render(React.createElement(App));
          window.qaTheme=(dark,glass)=>applyTheme({...settings,appTheme:dark?'dark':'light',glassTheme:glass});
          window.qaPoint=selector=>{
            const nodes=[...document.querySelectorAll(selector)];
            const node=nodes.find(node=>{const r=node.getBoundingClientRect();return r.width>0&&r.height>0&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight;});
            if(!node)throw Error('No visible target: '+selector);
            const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
          };
          const measure=node=>{
            if(!node)return null;
            const r=node.getBoundingClientRect(),s=getComputedStyle(node);
            return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,
              font:parseFloat(s.fontSize),cssWidth:parseFloat(s.width),background:s.backgroundColor,color:s.color,shadow:s.boxShadow,
              filter:s.filter,backdrop:s.backdropFilter,radius:s.borderRadius,border:s.borderColor,
              overflow:node.scrollWidth-node.clientWidth};
          };
          const effectiveBackground=node=>{
            if(!node)return [255,255,255];
            const values=getComputedStyle(node).backgroundColor.match(/[\d.]+/g)?.map(Number)??[0,0,0,0];
            const alpha=values[3]??1;
            if(alpha===1)return values.slice(0,3);
            const parent=effectiveBackground(node.parentElement);
            return parent.map((channel,index)=>values[index]*alpha+channel*(1-alpha));
          };
          const luminance=color=>{const c=color.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return .2126*c[0]+.7152*c[1]+.0722*c[2];};
          const contrast=node=>{if(!node)return null;const fg=luminance(getComputedStyle(node).color),bg=luminance('rgb('+effectiveBackground(node).join(',')+')');return(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);};
          window.qaSnapshot=()=>{
            const active=document.querySelector('.session-item.active'),input=document.querySelector('.composer textarea');
            const dialog=document.querySelector('.search-box,.session-project-popover,.session-menu');
            return{width:innerWidth,height:innerHeight,pageOverflow:document.documentElement.scrollWidth-innerWidth,
              cssZoom:Number(getComputedStyle(document.documentElement).zoom),devicePixelRatio,
              home:!!document.querySelector('.welcome'),active:active?.getAttribute('data-session-id')??null,
              activeContrast:contrast(active?.querySelector('.session-item-main')),
              sidebar:measure(document.querySelector('.app-sidebar')),panel:measure(document.querySelector('.panel')),
              input:measure(input),inputFocused:document.activeElement===input,inputValue:input?.value,
              composer:measure(document.querySelector('.composer-inner')),hero:measure(document.querySelector('.welcome-hero')),
              logo:measure(document.querySelector('.welcome-logo')),word:document.querySelector('.word-cycle-word.on')?.textContent,
              wordColor:document.querySelector('.word-cycle-word.on')?getComputedStyle(document.querySelector('.word-cycle-word.on')).color:null,
              nav:[...document.querySelectorAll('.chat-navigation-button')].filter(node=>node.getBoundingClientRect().width>0).map(node=>({label:node.getAttribute('aria-label'),disabled:node.disabled,...measure(node)})),
              dialog:measure(dialog),dialogFonts:dialog?[...dialog.querySelectorAll('button,input,strong,h2')].map(node=>parseFloat(getComputedStyle(node).fontSize)):[],
              searchFocused:document.activeElement?.matches('.search-box input')??false,
              searchTitles:[...document.querySelectorAll('.search-title')].map(node=>node.textContent),
              ticker:[...document.querySelectorAll('.ticker-activity')].map(node=>{
                const ink=document.createRange(),separator=document.createRange(),after=node.nextSibling;
                ink.selectNodeContents(node.querySelector('.ticker-activity-line.in .ticker-activity-ink'));
                const dot=after.textContent.indexOf('·');separator.setStart(after,dot);separator.setEnd(after,dot+1);
                const box=node.getBoundingClientRect();
                return{label:node.getAttribute('aria-label'),text:node.textContent,
                  cssGap:parseFloat(getComputedStyle(node.parentElement).columnGap),
                  activity:measure(node),separatorLeft:separator.getBoundingClientRect().left,
                  inkEndGap:box.right-ink.getBoundingClientRect().right,separatorGap:separator.getBoundingClientRect().left-box.right,
                  overflow:node.scrollWidth-node.clientWidth,
                  lines:[...node.querySelectorAll('.ticker-activity-line')].map(line=>({class:line.className,animation:getComputedStyle(line).animationName,
                    display:getComputedStyle(line).display,hidden:line.getAttribute('aria-hidden'),overflow:line.scrollWidth-line.clientWidth}))};
              }),
              calls:window.qaCalls,errors:window.qaErrors,
            };
          };
        `,
        resolveDir: repoRoot, sourcefile: "ui-consistency-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: rendererPath,
      loader: { ".svg": "dataurl", ".png": "dataurl", ".woff2": "dataurl" }, logLevel: "silent",
    });
    // Preserve production cascade: component CSS first, global foundation last.
    await writeFile(htmlPath, `<!doctype html><html class="platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}"></head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.UI_CONSISTENCY_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:1180,height:820,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const blocked=[];
        win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{
          const external=/^(https?|wss?|agenc-media):/i.test(details.url);
          if(external)blocked.push(details.url);
          callback({cancel:external});
        });
        const js=async code=>{
          const result=await win.webContents.executeJavaScript('(()=>{try{return {value:(()=>{'+code+'})()};}catch(error){return {error:String(error.stack||error)};}})()',true);
          if(result.error)throw Error('Renderer evaluation failed for '+code+': '+result.error);
          return result.value;
        };
        const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const settle=()=>pause(300);
        // Native input coordinates are window DIP; DOM rectangles are logical
        // CSS pixels after Electron zoom. Convert only the input point.
        const click=async(selector,wait=true)=>{const css=await js('return window.qaPoint('+JSON.stringify(selector)+');'),zoom=win.webContents.getZoomFactor(),point={x:Math.round(css.x*zoom),y:Math.round(css.y*zoom)};win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});if(wait)await settle();};
        const key=async(keyCode,wait=true)=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});if(wait)await settle();};
        const snap=()=>js('return window.qaSnapshot();');
        const capture=async name=>{if(process.env.UI_CONSISTENCY_SCREENSHOTS){const image=await win.webContents.capturePage();await require('node:fs/promises').writeFile(require('node:path').join(process.env.UI_CONSISTENCY_SCREENSHOTS,name+'.png'),image.toPNG());}};
        try{
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await win.loadFile(process.env.UI_CONSISTENCY_HTML);
          win.webContents.setZoomFactor(await js('return window.qaZoomFactor;'));
          for(let attempt=0;attempt<30;attempt++){if(await js('return !!document.querySelector(".welcome")&&document.querySelectorAll(".session-item").length===2;'))break;await pause(100);}
          await settle();const initial=await snap();
          const homeThemes=[];
          for(const [name,dark,glass] of [['dark',true,false],['light',false,false],['glass-light',false,true],['glass-dark',true,true]]){
            await js('window.qaTheme('+dark+','+glass+');');await settle();
            await click('.composer textarea');homeThemes.push({name,...await snap()});await capture('home-'+name);
          }
          const cycleBefore=await snap();await pause(3400);const cycleAfter=await snap();
          await click('[aria-label="Search sessions"]');const search=await snap();await capture('search-dark');
          await win.webContents.insertText('Marketplace');await settle();const filtered=await snap();
          await key('Escape');const searchClosed=await snap();
          await click('[data-session-id="mock-session-1"] .session-item-main');const first=await snap();
          await click('[data-session-id="mock-session-2"] .session-item-main');const second=await snap();
          await click('[aria-label="Go back"]');const back=await snap();
          await click('[aria-label="Go forward"]');const forward=await snap();
          await click('.session-title-btn');const project=await snap();await capture('project-dark');await key('Escape');
          const chatThemes=[];
          for(const [name,dark,glass] of [['dark',true,false],['light',false,false],['glass-light',false,true],['glass-dark',true,true]]){
            await js('window.qaTheme('+dark+','+glass+');');await settle();chatThemes.push({name,...await snap()});await capture('chat-'+name);
          }
          await click('[aria-label="Search sessions"]');await win.webContents.insertText('Desktop');await settle();await key('Return');const keyboardSelected=await snap();
          await click('.composer textarea');await win.webContents.insertText('Check this workspace');await settle();const typed=await snap();
          await key('Return',false);
          const streaming=[];let capturedTransition=false;
          for(let index=0;index<52;index++){await pause(25);const sample=await snap();streaming.push(sample.ticker);if(!capturedTransition&&sample.ticker.some(t=>t.lines.some(line=>line.class.includes('out')))){await capture('chat-activity-transition');capturedTransition=true;}}
          await pause(400);const completed=await snap();await capture('chat-completed');
          await click('[aria-label="Hide the sidebar"]');win.setContentSize(560,760);await settle();const narrowChat=await snap();await capture('chat-narrow');
          win.setContentSize(1180,820);await settle();await click('[aria-label="Show the sidebar"]');await click('.side-primary-new-session');
          await click('[aria-label="Hide the sidebar"]');win.setContentSize(560,760);await settle();const narrowHome=await snap();await capture('home-narrow');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await settle();
          const reduced=await js('return {wordTransition:getComputedStyle(document.querySelector(".word-cycle-word.on")).transitionDuration,heroAnimation:getComputedStyle(document.querySelector(".welcome-hero")).animationName,errors:window.qaErrors};');
          process.stdout.write('UI_CONSISTENCY_RESULT:'+JSON.stringify({nativeZoom:win.webContents.getZoomFactor(),initial,homeThemes,cycleBefore,cycleAfter,search,filtered,searchClosed,first,second,back,forward,project,chatThemes,keyboardSelected,typed,streaming,completed,narrowChat,narrowHome,reduced,blocked})+'\n');app.quit();
        }catch(error){await capture('error');process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(await snap())+'\n');app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", UI_CONSISTENCY_PROFILE: profilePath, UI_CONSISTENCY_HTML: htmlPath },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Integrated UI harness timed out. ${stderr}`)); }, 40_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(new Error(`Integrated UI harness exited ${code}. ${stderr}`)); });
    });
    const marker = "UI_CONSISTENCY_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`No integrated UI result: ${output}`);
    const result = JSON.parse(line.slice(marker.length));
    if (process.env.UI_CONSISTENCY_SCREENSHOTS) {
      await writeFile(join(process.env.UI_CONSISTENCY_SCREENSHOTS, "measurements.json"), JSON.stringify(result, null, 2));
    }
    expect(result.initial.home).toBe(true);
    expect(result.nativeZoom).toBeCloseTo(13 / 14, 8);
    expect(result.initial.cssZoom).toBe(1);
    // Native zoom preserves CSS dimensions but Chromium still quantizes layout:
    // the exact 6px flex gap measures 5.99036px at the default 13/14 zoom.
    // Keep the style contract exact; allow at most one physical pixel for rects.
    // devicePixelRatio already includes Electron's native page zoom.
    expect(result.initial.devicePixelRatio).toBeGreaterThan(0);
    const rectTolerance = 1 / result.initial.devicePixelRatio;
    expect(result.initial.nav.every((button: { disabled: boolean }) => button.disabled)).toBe(true);
    expect(result.search.searchFocused).toBe(true);
    expect(result.filtered.searchTitles).toEqual(["Marketplace integration"]);
    expect(result.searchClosed.dialog).toBeNull();
    expect(result.first.active).toBe("mock-session-1");
    expect(result.second.active).toBe("mock-session-2");
    expect(result.back.active).toBe("mock-session-1");
    expect(result.forward.active).toBe("mock-session-2");
    expect(result.forward.nav.find((button: { label: string }) => button.label === "Go forward").disabled).toBe(true);
    expect(result.keyboardSelected.active).toBe("mock-session-1");
    expect(result.keyboardSelected.calls.filter((call: { name: string }) => call.name === "transcript").map((call: { args: string[] }) => call.args[0])).toEqual(expect.arrayContaining(["mock-session-1", "mock-session-2"]));
    expect(result.typed.inputFocused).toBe(true);
    expect(result.typed.inputValue).toBe("Check this workspace");
    expect(result.completed.calls.filter((call: { name: string }) => call.name === "prompt")).toHaveLength(1);
    expect(result.completed.inputValue).toBe("");
    expect(result.completed.ticker).toHaveLength(0);
    const liveLabels = result.streaming.flat().map((ticker: { label: string }) => ticker.label);
    expect(new Set(liveLabels).size).toBeGreaterThanOrEqual(2);
    expect(result.streaming.flat().some((ticker: { lines: { class: string }[] }) => ticker.lines.some(line => line.class.includes("out")))).toBe(true);
    for (const ticker of result.streaming.flat()) {
      const incoming = ticker.lines.filter((line: { class: string }) => line.class.includes(" in"));
      expect(incoming).toHaveLength(1);
      expect(incoming[0].display).not.toBe("none");
      expect(ticker.overflow).toBeLessThanOrEqual(1);
      for (const line of ticker.lines) {
        expect(line.overflow).toBeLessThanOrEqual(1);
        if (line.class.includes(" out")) expect(line.display).toBe("none");
      }
      // These short mock labels fit without ellipsis; the live ink determines the width.
      expect(Math.abs(ticker.inkEndGap)).toBeLessThan(2);
      expect(ticker.cssGap).toBe(6);
      expect(ticker.separatorGap).toBeGreaterThan(0);
      expect(ticker.separatorGap).toBeGreaterThanOrEqual(6 - rectTolerance);
      expect(ticker.separatorGap).toBeLessThanOrEqual(12 + rectTolerance);
    }
    expect(result.cycleAfter.word).not.toBe(result.cycleBefore.word);
    expect(result.cycleAfter.hero.height).toBeCloseTo(result.cycleBefore.hero.height, 1);
    for (const state of [...result.homeThemes, ...result.chatThemes, result.narrowHome, result.narrowChat]) {
      expect(state.cssZoom).toBe(1);
      expect(state.errors).toEqual([]);
      expect(state.pageOverflow).toBeLessThanOrEqual(1);
      expect(state.composer.right).toBeLessThanOrEqual(state.width + 1);
      expect(state.composer.left).toBeGreaterThanOrEqual(0);
      expect(state.composer.shadow).toBe("none");
      expect(state.panel.shadow).toBe("none");
      expect(state.input.font).toBe(14);
      expect(state.input.filter).toBe("none");
      if (state.activeContrast !== null) expect(state.activeContrast).toBeGreaterThanOrEqual(4.5);
      for (const button of state.nav) {
        expect(button.cssWidth).toBe(28);
        expect(Math.abs(button.width - 28)).toBeLessThanOrEqual(rectTolerance);
        expect(button.shadow).toBe("none");
      }
    }
    for (const state of result.homeThemes) {
      expect(state.inputFocused).toBe(true);
      expect(state.logo.filter).toBe("none");
      expect(state.wordColor).toBe(state.name.includes("dark") ? "rgb(226, 197, 91)" : "rgb(128, 98, 0)");
    }
    for (const state of [result.search, result.project]) {
      expect(state.dialog.backdrop).toBe("none");
      expect(state.dialog.filter).toBe("none");
      expect(state.dialog.background).toBe("rgb(28, 28, 31)");
      const shadowColors = [...state.dialog.shadow.matchAll(/rgba\(([^)]+)\)/g)];
      expect(shadowColors).toHaveLength(1);
      expect(Number(shadowColors[0][1].split(",")[3])).toBeLessThanOrEqual(0.2);
      expect(Math.max(...state.dialogFonts)).toBeLessThanOrEqual(14);
      expect(state.dialog.left).toBeGreaterThanOrEqual(0);
      expect(state.dialog.right).toBeLessThanOrEqual(state.width);
    }
    expect(result.narrowHome.home).toBe(true);
    expect(result.narrowChat.home).toBe(false);
    expect(result.reduced.heroAnimation).toBe("none");
    expect(parseFloat(result.reduced.wordTransition)).toBeLessThanOrEqual(0.00001);
    expect(result.reduced.errors).toEqual([]);
    if (process.env.UI_CONSISTENCY_SCREENSHOTS) console.log(`Integrated UI captures: ${process.env.UI_CONSISTENCY_SCREENSHOTS}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 50_000);
