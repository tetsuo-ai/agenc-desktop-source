import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps plugin and skill dialogs compact, neutral, keyboard accessible, and usable on narrow screens", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-plugin-interface-"));
  const captures = process.env.AGENC_PLUGIN_POLISH_ARTIFACTS === "1" ? await mkdtemp(join(tmpdir(), "agenc-plugin-polish-captures-")) : "";
  if(captures)console.log("Plugin polish screenshots: "+captures);
  const renderer = join(directory, "renderer.js");
  const html = join(directory, "index.html");
  const main = join(directory, "main.cjs");
  const profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { PluginsPane } from './src/renderer/src/components/plugins/PluginsPane.tsx';
        import './src/renderer/src/components/plugins/plugin-polish.css';
        import './src/renderer/styles.css';
        const title = 'Research and content consistency validator for complex multi-repository projects and long-running sessions';
        const plugin = { id:'fixture-plugin', name:'Research toolkit', description:'Tools for reading, checking and presenting evidence.', source:'Local fixture', scope:'public', category:'Featured', icon:'agenc', installed:true, enabled:true, prompts:['Check this project and present a concise summary.'], skills:[{name:'calidad',displayName:'Code Quality',description:'Review code structure.'},{name:'escritura',displayName:'Writing',description:'Review writing style.'},{name:'olimpiada',displayName:'Olympiad Practice',description:'Practice original problems.'}], websiteUrl:'https://example.invalid/toolkit' };
        // Match Core's advertised capability: supplying a save action alone must not enable MCP editing.
        const snapshot = { mcpCapabilities:{inventory:true,upsert:true,setEnabled:true,authenticate:false,logout:false,oauth:false}, plugins:[plugin,{...plugin,id:'fixture-review',name:'Code review assistant',description:'Review changes and surface actionable findings.',installed:false,enabled:false},{...plugin,id:'fixture-docs',name:'Documentation checks',description:'Check documentation against project sources.',installed:false,enabled:false}], skills:[{ id:'fixture:skill:research', pluginId:plugin.id, name:title, description:'Validate messaging across repositories and local documentation, then produce a read-only discrepancy report with clear source references.', source:'Personal', scope:'personal', path:'/fixture/research/SKILL.md', installed:true, enabled:true }], mcps:[], apps:[], marketplaces:[] };
        const calls = { saves:[], installs:[], uninstalls:[], enabled:[], open:[], reveal:[], copied:[], prompts:[] };
        window.agenc = { skillMarkdown:async () => '# '+title+'\n\n## Overview\n\nRead **verified source material** before making recommendations.\n\n'+Array.from({length:22},(_,i)=>'### Check '+(i+1)+'\n\n- Inspect the relevant source.\n- Record a concise finding.\n\nUse \`read-only\` checks and retain evidence.').join('\n\n'), skillOpen:async path=>calls.open.push(path), skillReveal:async path=>calls.reveal.push(path), skillTrash:async()=>{}, pickDirectory:async()=>'/fixture/marketplace', openExternal:async()=>{} };
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>calls.copied.push(text)}});
        window.addEventListener('agenc:try-plugin', event=>calls.prompts.push(event.detail.prompt));
        const noop = async()=>{};
        const actions = { refresh:async()=>snapshot, install:async id=>calls.installs.push(id), uninstall:async id=>calls.uninstalls.push(id), update:noop,setEnabled:async(id,enabled)=>{calls.enabled.push({id,enabled});if(window.fixtureHoldEnable)await new Promise(resolve=>{window.fixtureFinishEnable=resolve;});plugin.enabled=enabled;},removeMarketplace:noop,upgradeMarketplace:noop,setMcpEnabled:noop,saveMcp:async value=>calls.saves.push(value),removeMcp:noop,authenticateMcp:noop };
        flushSync(()=>createRoot(document.getElementById('root')).render(React.createElement('div',{className:'plugin-workspace-panel'},React.createElement('div',{className:'plugin-workspace-scroll'},React.createElement(PluginsPane,{initialSnapshot:snapshot,actions})))));
        window.fixtureCalls = calls;
        window.fixturePoint = (selector, text) => {
          const element = [...document.querySelectorAll(selector)].find(element=>text===undefined || element.textContent.includes(text));
          if (!element) throw new Error('Missing '+selector+' '+text);
          element.scrollIntoView({block:'nearest'});
          const rect=element.getBoundingClientRect();
          return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
        };
        window.fixtureSet = (selector, value) => { const input=document.querySelector(selector); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value); input.dispatchEvent(new Event('input',{bubbles:true})); };
        window.pluginTypography = (selector,view) => {
          const root=document.querySelector(selector);if(!root)throw Error('Missing typography root '+selector);
          const rgba=value=>{const parts=value.match(/[\d.]+/g)?.map(Number)??[0,0,0,0];return [...parts.slice(0,3).map(n=>value.startsWith('color(srgb')?n*255:n),parts[3]??1]};
          const blend=(top,bottom)=>top.slice(0,3).map((n,i)=>n*top[3]+bottom[i]*(1-top[3]));
          const luminance=rgb=>rgb.map(n=>{n/=255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4}).reduce((total,n,i)=>total+n*[.2126,.7152,.0722][i],0);
          const inspect=(node,kind)=>{const style=getComputedStyle(node),ancestors=[];let current=node,opacity=1;while(current){ancestors.unshift(current);opacity*=Number(getComputedStyle(current).opacity);current=current.parentElement}
            const bg=ancestors.reduce((base,el)=>blend(rgba(getComputedStyle(el).backgroundColor),base),[255,255,255]);
            const foreground=blend(rgba(style.color),bg),a=luminance(foreground),b=luminance(bg);
            return {kind,text:node.textContent.trim(),weight:Number(style.fontWeight),color:style.color,opacity,danger:node.classList.contains('plugin-row-menu-danger'),contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};};
          const groups=[
            ['title','.plugin-browse-intro h1,.plugin-detail-title h1,.plugin-skill-dialog-title,.plugin-editor-heading h2'],
            ['section','.plugin-section-title h2,.plugin-catalog-section>h2,.plugin-manager-section-heading h2,.plugin-detail-section h2'],
            ['row','.plugin-row-name,.plugin-detail-component-name'],['tab','.plugin-segmented>button.active'],
            ['menu','.plugin-add-menu strong,.plugin-row-menu strong'],['menuButton','.plugin-detail-menu button'],
            ['bodyHeading','.plugin-skill-dialog-body h1,.plugin-skill-dialog-body h2,.plugin-skill-dialog-body h3'],['strong','.plugin-skill-dialog-body strong'],
            ['description','.plugin-browse-intro p,.plugin-row-description,.plugin-skill-dialog-description,.plugin-detail-title p,.plugin-add-menu small,.plugin-editor-heading p'],
            ['primary','.plugin-primary-button:not(:disabled),.plugin-skill-dialog-try:not(:disabled),.plugin-add-button:not(:disabled)']
          ];
          const samples=groups.flatMap(([kind,query])=>[...(root.matches(query)?[root]:[]),...root.querySelectorAll(query)].map(node=>inspect(node,kind)));
          const bounds=root.getBoundingClientRect();
          return {view,width:innerWidth,dark:document.documentElement.classList.contains('theme-dark'),theme:document.documentElement.className,samples,bounds:{left:bounds.left,right:bounds.right,width:bounds.width},
            noPageOverflow:document.documentElement.scrollWidth<=innerWidth,inside:root.getBoundingClientRect().left>=0&&root.getBoundingClientRect().right<=innerWidth,
            portal:!!root.closest('.plugin-modal-backdrop')&&root.closest('.plugin-modal-backdrop').parentElement===document.body};
        };
        window.skillAppearance = () => {
          const dialog=document.querySelector('.plugin-skill-dialog'), body=dialog.querySelector('.plugin-skill-dialog-body'), title=dialog.querySelector('h1'), actions=dialog.querySelector('.plugin-skill-dialog-top-actions');
          const style=getComputedStyle(dialog), titleStyle=getComputedStyle(title), bodyStyle=getComputedStyle(body), muted=getComputedStyle(dialog.querySelector('.plugin-skill-dialog-description'));
          const rect=dialog.getBoundingClientRect(), footer=dialog.querySelector('footer').getBoundingClientRect();
          const lum = c=>{const rgb=c.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]};
          const contrast=c=>{const a=lum(c),b=lum(style.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
          return {dark:document.documentElement.classList.contains('theme-dark'),workspaceBackground:getComputedStyle(document.querySelector('.plugin-workspace-scroll')).backgroundColor,background:style.backgroundColor,radius:style.borderRadius,blur:style.backdropFilter,titleSize:titleStyle.fontSize,bodyHeadingSize:getComputedStyle(body.querySelector('h1')).fontSize,bodySize:getComputedStyle(body.querySelector('p')).fontSize,bodyBackground:bodyStyle.backgroundColor,bodyRadius:bodyStyle.borderRadius,titleClear:title.getBoundingClientRect().right+4<=actions.getBoundingClientRect().left||title.getBoundingClientRect().top>=actions.getBoundingClientRect().bottom+4,descriptionVisible:dialog.querySelector('.plugin-skill-dialog-description').clientHeight>=18,inside:rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight,footerInside:footer.bottom<=rect.bottom,scrollable:body.scrollHeight>body.clientHeight,portal:dialog.parentElement.parentElement===document.body,contrast:contrast(style.color),mutedContrast:contrast(muted.color),focus:document.activeElement?.getAttribute('aria-label'),noPageOverflow:document.documentElement.scrollWidth<=innerWidth};
        };
        window.skillHeaderAppearance = () => {
          const group=document.querySelector('.plugin-skill-dialog-top-actions'), controls=[...group.querySelectorAll('.plugin-switch, .plugin-icon-button')];
          const rects=controls.map(control=>control.getBoundingClientRect()), toggle=controls[0], thumb=toggle.querySelector('span'), track=getComputedStyle(toggle,'::before'), thumbRect=thumb.getBoundingClientRect();
          return {controls:controls.map((control,index)=>({width:rects[index].width,height:rects[index].height,radius:getComputedStyle(control).borderRadius,name:!!control.getAttribute('aria-label')})),aligned:rects.every(rect=>Math.abs(rect.top-rects[0].top)<.1),gaps:rects.slice(1).map((rect,index)=>rect.left-rects[index].right),icons:controls.slice(1).map(control=>{const rect=control.querySelector('svg').getBoundingClientRect(),box=control.getBoundingClientRect();return {width:rect.width,height:rect.height,centered:Math.abs(rect.x+rect.width/2-box.x-box.width/2)<.1&&Math.abs(rect.y+rect.height/2-box.y-box.height/2)<.1};}),track:{width:track.width,height:track.height},thumb:{width:thumbRect.width,height:thumbRect.height,shadow:getComputedStyle(thumb).boxShadow,centered:Math.abs(thumbRect.y+thumbRect.height/2-rects[0].y-rects[0].height/2)<.1},role:toggle.getAttribute('role'),checked:toggle.getAttribute('aria-checked')};
        };
        window.skillTryAppearance = () => {
          const button=document.querySelector('.plugin-skill-dialog-try'),icon=button.querySelector('svg'),text=button.querySelector(':scope > span'),path=icon.querySelector('path');
          const rect=button.getBoundingClientRect(),iconRect=icon.getBoundingClientRect(),textRect=text.getBoundingClientRect(),style=getComputedStyle(button),pathStyle=getComputedStyle(path);
          const lum=value=>{const rgb=value.match(/[\d.]+/g).slice(0,3).map(Number).map(n=>value.startsWith('color(srgb')?n:n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return rgb.reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0)};
          const foreground=lum(style.color),background=lum(style.backgroundColor);
          return {theme:document.documentElement.className,width:innerWidth,label:text.textContent,height:rect.height,radius:style.borderRadius,fontSize:style.fontSize,weight:style.fontWeight,lineHeight:style.lineHeight,gap:textRect.left-iconRect.right,
            icon:{width:iconRect.width,height:iconRect.height,fill:pathStyle.fill,stroke:pathStyle.stroke,hidden:icon.getAttribute('aria-hidden'),focusable:icon.getAttribute('focusable')},color:style.color,
            centered:Math.abs(iconRect.top+iconRect.height/2-rect.top-rect.height/2)<.1&&Math.abs(textRect.top+textRect.height/2-rect.top-rect.height/2)<.1&&Math.abs((iconRect.left+textRect.right)/2-rect.left-rect.width/2)<.1,
            contained:rect.left>=0&&rect.right<=innerWidth&&textRect.left>=rect.left&&textRect.right<=rect.right,
            contrast:(Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05),focused:document.activeElement===button,focusVisible:button.matches(':focus-visible'),outline:style.outlineStyle};
        };
      `,
      resolveDir:repo,sourcefile:'plugin-interface.jsx',loader:'jsx',
    },bundle:true,format:'iife',platform:'browser',outfile:renderer,loader:{'.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl','.svg':'dataurl','.png':'dataurl','.webp':'dataurl'},logLevel:'silent'});
    await writeFile(html, `<!doctype html><html><head><link rel="stylesheet" href="${pathToFileURL(join(directory,"renderer.css")).href}"><style>html,body{width:100%;height:100%;margin:0}#root{width:100%;height:100%;overflow:auto;padding:18px;box-sizing:border-box;background:var(--ui-surface-0,var(--bg))}</style></head><body><div id="root"></div><script src="${pathToFileURL(renderer).href}"></script></body></html>`);
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'); const fs=require('node:fs/promises'); const path=require('node:path');
      app.setPath('userData',process.env.PLUGIN_UI_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:780,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[];win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote})});
        // Theme snapshots measure resting typography, not a leftover Add-button hover.
        const js=async code=>{const result=await win.webContents.executeJavaScript('(()=>{try{'+code+'}catch(error){return{fixtureError:String(error.stack||error)}}})()',true);if(result?.fixtureError)throw Error(code.slice(0,140)+': '+result.fixtureError);return result;}, settle=()=>{win.webContents.sendInputEvent({type:'mouseMove',x:1,y:1});return new Promise(r=>setTimeout(r,240));};
        const click=async(selector,text)=>{const p=await js('return window.fixturePoint('+JSON.stringify(selector)+','+JSON.stringify(text)+');');win.webContents.sendInputEvent({type:'mouseMove',...p});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...p});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...p});await settle();};
        const key=async(keyCode,modifiers=[])=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});if(keyCode==='Enter')win.webContents.sendInputEvent({type:'char',keyCode:'\r',modifiers});win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});await settle();};
        const capture=async(name,selector)=>{if(process.env.PLUGIN_UI_CAPTURES){const area=selector?await js('const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.floor(r.x)-8,y:Math.floor(r.y)-8,width:Math.ceil(r.width)+16,height:Math.ceil(r.height)+16};'):undefined;const image=await win.webContents.capturePage(area);if(image.isEmpty())throw new Error('Empty capture');await fs.writeFile(path.join(process.env.PLUGIN_UI_CAPTURES,name+'.png'),image.toPNG());}};
        try{
          await win.loadFile(process.env.PLUGIN_UI_HTML);win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});await settle();
          const typography=[];
          for(const [name,theme]of[['light',''],['dark','theme-dark'],['glass-light','theme-glass'],['glass-dark','theme-dark theme-glass']])for(const width of [900,360]){
            win.setContentSize(width,780);await js('document.documentElement.className='+JSON.stringify(theme));await settle();
            typography.push(await js('return window.pluginTypography(".plugins-pane.plugin-polished","catalog")'));await capture('catalog-'+name+'-'+width);
            await click('.plugin-add-button');typography.push(await js('return window.pluginTypography(".plugin-add-menu","add-menu")'));await capture('add-menu-'+name+'-'+width);await key('Escape');
          }
          win.setContentSize(900,780);await js('document.documentElement.className=""');await settle();
          await click('#plugin-browse-tab-skills');await click('.plugin-capability-row','Research and content');
          const appearances=[],headers=[],footers=[];
          for(const [name,theme] of [['light',''],['dark','theme-dark'],['glass-light','theme-glass'],['glass-dark','theme-dark theme-glass']]){await js('document.documentElement.className='+JSON.stringify(theme)+';');await settle();appearances.push(await js('return window.skillAppearance();'));headers.push(await js('return window.skillHeaderAppearance();'));typography.push(await js('return window.pluginTypography(".plugin-skill-dialog","skill")'));await capture(name+'-skill');await capture(name+'-skill-header','.plugin-skill-dialog-top-actions');
            footers.push(await js('return window.skillTryAppearance()'));if(name==='light'||name==='dark')await capture(name+'-skill-try','.plugin-skill-dialog-try');
            await click('button[aria-label="Skill actions"]');typography.push(await js('return window.pluginTypography("#plugin-skill-actions-menu","skill-menu")'));await key('Escape');}
          await js('window.fixtureHoldEnable=true;');await click('.plugin-skill-dialog-top-actions [role="switch"]');const switchOff=await js('return document.querySelector(".plugin-skill-dialog-top-actions [role=switch]").getAttribute("aria-checked")==="false";');
          await key('Space');const pendingSwitch=await js('const toggle=document.querySelector(".plugin-skill-dialog-top-actions [role=switch]");return {focused:document.activeElement===toggle,disabled:toggle.getAttribute("aria-disabled"),calls:window.fixtureCalls.enabled.length,aligned:window.skillHeaderAppearance().aligned};');
          await js('window.fixtureHoldEnable=false;window.fixtureFinishEnable();');await settle();await capture('dark-skill-disabled');
          await key('Space');const switchOn=await js('return document.querySelector(".plugin-skill-dialog-top-actions [role=switch]").getAttribute("aria-checked")==="true";');
          await click('button[aria-label="Skill actions"]');
          const menuOpen=await js('return {focused:document.activeElement.textContent,inside:[...document.querySelectorAll(".plugin-detail-menu")].every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})};');await capture('dark-skill-menu');
          await key('Down');const arrowFocus=await js('return document.activeElement.textContent;');
          await key('Escape');const menuClosed=await js('return !document.querySelector("#plugin-skill-actions-menu")&&document.activeElement.getAttribute("aria-label")==="Skill actions";');
          await js('document.querySelector(".plugin-skill-dialog-top-actions [role=switch]").focus();');await key('Tab',['shift']);const tryFocus=await js('return window.skillTryAppearance()');await key('Tab');
          const focusTrapped=await js('return document.querySelector(".plugin-skill-dialog").contains(document.activeElement);');
          await js('const body=document.querySelector(".plugin-skill-dialog-body");body.scrollTop=body.scrollHeight;');
          const scrolled=await js('return document.querySelector(".plugin-skill-dialog-body").scrollTop>100;');
          win.setContentSize(360,650);await settle();appearances.push(await js('return window.skillAppearance();'));headers.push(await js('return window.skillHeaderAppearance();'));await capture('narrow-skill');
          for(const [name,theme]of[['light',''],['dark','theme-dark'],['glass-light','theme-glass'],['glass-dark','theme-dark theme-glass']]){await js('document.documentElement.className='+JSON.stringify(theme));await settle();typography.push(await js('return window.pluginTypography(".plugin-skill-dialog","skill-narrow")'));footers.push(await js('return window.skillTryAppearance()'));await capture('skill-'+name+'-360');}
          await key('Escape');const restored=await js('return document.activeElement.classList.contains("plugin-capability-row");');
          await click('button[aria-label="Manage plugins"]');await click('.plugin-capability-row .plugin-row-name','Research and content');
          const managerSkill=await js('return !!document.querySelector(".plugin-skill-dialog");');await click('.plugin-skill-dialog button[aria-label="Close"]');const closeClicked=await js('return !document.querySelector(".plugin-skill-dialog");');
          await click('.plugin-capability-row .plugin-row-name','Research and content');await js('document.querySelector(".plugin-skill-dialog-top-actions [role=switch]").focus()');await key('Tab',['shift']);await key('Enter');
          const tryActionClosed=await js('return !document.querySelector(".plugin-skill-dialog")');
          if(!tryActionClosed)throw Error('Try now keyboard activation did not close dialog');
          await click('button[aria-label="Back to plugin catalog"]');
          // Only AgenC's own catalog is offered (product decision, 2026-11-22): the Add
          // menu has no other marketplace to add.
          await click('.plugin-add-button');const addMenuItems=await js('return [...document.querySelectorAll(".plugin-add-menu button strong")].map(el=>el.textContent);');
          await click('.plugin-add-menu button','Add MCP server');
          const mcp=await js('const form=document.querySelector(".plugin-editor-form"),groups=[...form.querySelectorAll(".plugin-editor-basics,.mcp-editor-settings")];return {roundedGroups:groups.length===2&&groups.every(el=>getComputedStyle(el).borderRadius==="14px"&&getComputedStyle(el).borderTopWidth==="1px"&&getComputedStyle(el).boxShadow==="none"),title:document.querySelector(".plugin-editor-heading h2").textContent,titleSize:getComputedStyle(document.querySelector(".plugin-editor-heading h2")).fontSize,noPageOverflow:document.documentElement.scrollWidth<=innerWidth};');await capture('narrow-mcp');
          for(const [name,theme]of[['light',''],['dark','theme-dark'],['glass-light','theme-glass'],['glass-dark','theme-dark theme-glass']]){await js('document.documentElement.className='+JSON.stringify(theme));await settle();typography.push(await js('return window.pluginTypography(".plugin-mcp-editor","editor")'));await capture('editor-'+name+'-360');}
          await js('window.fixtureSet(".plugin-editor-basics input","test-server");');await settle();await click('.plugin-transport-options button','Streamable HTTP');
          await js('window.fixtureSet(".plugin-editor-connection input","https://example.invalid/mcp");');await settle();await click('.plugin-editor-save button');
          await click('button[aria-label="Back to plugin catalog"]');await click('#plugin-browse-tab-plugins');await click('.plugin-capability-row','Research toolkit');
          const detail=await js('const hero=document.querySelector(".plugin-detail-hero");return {titleSize:getComputedStyle(document.querySelector(".plugin-detail-title h1")).fontSize,noGradient:getComputedStyle(hero).backgroundImage==="none",noPageOverflow:document.documentElement.scrollWidth<=innerWidth,skillLabels:[...document.querySelectorAll(".plugin-detail-component-name")].map(el=>el.textContent)};');await capture('narrow-plugin-detail');
          for(const [name,theme]of[['light',''],['dark','theme-dark'],['glass-light','theme-glass'],['glass-dark','theme-dark theme-glass']])for(const width of [900,360]){win.setContentSize(width,780);await js('document.documentElement.className='+JSON.stringify(theme));await settle();typography.push(await js('return window.pluginTypography(".plugins-pane.plugin-polished","detail")'));await capture('detail-'+name+'-'+width);
            await click('button[aria-label="More actions for Research toolkit"]');typography.push(await js('return window.pluginTypography(".plugin-detail-menu","detail-menu")'));await capture('detail-menu-'+name+'-'+width);await key('Escape');}
          await click('button[aria-label="More actions for Research toolkit"]');await key('Escape');
          const detailMenuClosed=await js('return !document.querySelector(".plugin-detail-menu")&&document.activeElement.getAttribute("aria-label")==="More actions for Research toolkit";');
          const result='PLUGIN_UI_RESULT:'+JSON.stringify({typography,network,appearances,headers,footers,tryFocus,tryActionClosed,switchOff,switchOn,pendingSwitch,closeClicked,menuOpen,arrowFocus,menuClosed,focusTrapped,scrolled,restored,managerSkill,addMenuItems,mcp,detail,detailMenuClosed,calls:await js('return window.fixtureCalls;')})+'\n';
          // Electron may exit before a large piped write drains; retain the complete assertion payload.
          await new Promise((resolve,reject)=>process.stdout.write(result,error=>error?reject(error):resolve()));app.quit();
        }catch(error){await new Promise(resolve=>process.stderr.write(String(error.stack||error)+'\n',resolve));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveOutput,reject)=>{
      const child=spawn(electron,["--headless","--no-sandbox","--disable-gpu",`--user-data-dir=${profile}`,main],{cwd:repo,env:{...process.env,ELECTRON_DISABLE_SECURITY_WARNINGS:"true",PLUGIN_UI_PROFILE:profile,PLUGIN_UI_HTML:html,PLUGIN_UI_CAPTURES:captures},stdio:["ignore","pipe","pipe"]});
      let stdout="",stderr="";
      const timer=setTimeout(()=>{child.kill("SIGKILL");reject(new Error("Plugin UI harness timed out: "+stderr));},40_000);
      child.stdout.on("data",chunk=>{stdout+=String(chunk);});child.stderr.on("data",chunk=>{stderr+=String(chunk);});
      child.on("error",error=>{clearTimeout(timer);reject(error);});child.on("close",code=>{clearTimeout(timer);code===0?resolveOutput(stdout):reject(new Error(`Plugin UI harness exited ${code}: ${stderr}`));});
    });
    const resultLine=output.split("\n").find(line=>line.startsWith("PLUGIN_UI_RESULT:"));
    if(!resultLine)throw new Error("No plugin UI result: "+output);
    const result=JSON.parse(resultLine.slice("PLUGIN_UI_RESULT:".length));
    if(captures)await writeFile(join(captures,"typography.json"),JSON.stringify(result.typography,null,2));
    const expectedKinds: Record<string,string[]> = {
      catalog:["title","section","row","tab","description","primary"],
      "add-menu":["menu","description"],
      skill:["title","bodyHeading","strong","description","primary"],
      "skill-narrow":["title","bodyHeading","strong","description","primary"],
      "skill-menu":["menuButton"],
      detail:["title","section","row","description","primary"],
      "detail-menu":["menuButton"],
      editor:["title","description"],
    };
    const existingDarkWeights: Record<string,number> = {title:600,section:600,row:550,tab:570,menu:550,menuButton:400,bodyHeading:600,strong:700,description:400};
    const lightWeights: Record<string,number> = {title:550,section:500,row:500,tab:500,menu:500,menuButton:500,bodyHeading:550,strong:550,description:400};
    expect(result.typography).toHaveLength(48);
    for(const appearance of result.typography){
      const context=`${appearance.view}, ${appearance.theme||"light"}, ${appearance.width}px`;
      expect(appearance,context).toMatchObject({noPageOverflow:true,inside:true});
      expect(appearance.samples.map((sample:{kind:string})=>sample.kind),context).toEqual(expect.arrayContaining(expectedKinds[appearance.view]));
      if(appearance.view.startsWith("skill"))expect(appearance.portal,context).toBe(true);
      for(const sample of appearance.samples){
        const message=`${context}: ${sample.kind} ${sample.text}`;
        expect(sample.opacity,message).toBe(1);
        expect(sample.contrast,message).toBeGreaterThanOrEqual(4.5);
        if(sample.kind==="primary")expect(sample.color,message).toBe(appearance.dark?"rgb(20, 20, 22)":"rgb(255, 255, 255)");
        const mcpWeight=appearance.view==="editor"?({title:500,tab:400} as Record<string,number>)[sample.kind]:undefined;
        if(mcpWeight!==undefined)expect(sample.weight,message).toBe(mcpWeight);
        if(mcpWeight===undefined&&appearance.dark&&existingDarkWeights[sample.kind]!==undefined)expect(sample.weight,message).toBe(existingDarkWeights[sample.kind]);
        if(!appearance.dark){
          if(mcpWeight===undefined&&lightWeights[sample.kind]!==undefined)expect(sample.weight,message).toBe(lightWeights[sample.kind]);
          if(["title","section","row","tab","menu","menuButton","bodyHeading","strong"].includes(sample.kind))expect(sample.color,message).toBe(sample.danger?"rgb(172, 49, 59)":"rgb(63, 63, 70)");
        }
      }
    }
    for(const appearance of result.appearances){
      expect(appearance).toMatchObject({radius:"12px",blur:"none",bodyBackground:"rgba(0, 0, 0, 0)",bodyRadius:"0px",titleClear:true,descriptionVisible:true,inside:true,footerInside:true,scrollable:true,portal:true,noPageOverflow:true});
      expect(parseFloat(appearance.titleSize)).toBeLessThanOrEqual(18);expect(parseFloat(appearance.bodyHeadingSize)).toBeLessThanOrEqual(14);expect(parseFloat(appearance.bodySize)).toBeLessThanOrEqual(13);
      expect(appearance.contrast).toBeGreaterThanOrEqual(4.5);expect(appearance.mutedContrast).toBeGreaterThanOrEqual(4.5);
      expect(appearance.workspaceBackground).toBe(appearance.dark ? "rgb(20, 20, 22)" : "rgb(255, 255, 255)");
    }
    expect(result.appearances[0].focus).toBe("Close");
    for(const header of result.headers){
      expect(header.controls).toEqual(Array.from({length:3},()=>({width:32,height:32,radius:"6px",name:true})));
      expect(header).toMatchObject({aligned:true,gaps:[4,4],role:"switch",checked:"true",track:{width:"24px",height:"14px"},thumb:{width:10,height:10,shadow:"none",centered:true}});
      expect(header.icons).toEqual(Array.from({length:2},()=>({width:16,height:16,centered:true})));
    }
    expect(result.footers).toHaveLength(8);
    for(const footer of [...result.footers,result.tryFocus]){
      const context=`Try now, ${footer.theme||"light"}, ${footer.width}px`;
      expect(footer,context).toMatchObject({label:"Try now",height:28,radius:"6px",fontSize:"12px",weight:"500",lineHeight:"16px",gap:6,centered:true,contained:true});
      expect(footer.icon,context).toEqual({width:16,height:16,fill:footer.color,stroke:"none",hidden:"true",focusable:"false"});
      expect(footer.contrast,context).toBeGreaterThanOrEqual(4.5);
    }
    expect(result.tryFocus).toMatchObject({focused:true,focusVisible:true,outline:"solid"});
    expect(result.tryActionClosed).toBe(true);expect(result.calls.prompts).toEqual(["/research "]);
    expect(result.switchOff).toBe(true);expect(result.switchOn).toBe(true);expect(result.closeClicked).toBe(true);
    expect(result.pendingSwitch).toEqual({focused:true,disabled:"true",calls:1,aligned:true});
    expect(result.calls.enabled).toEqual([{id:"fixture-plugin",enabled:false},{id:"fixture-plugin",enabled:true}]);
    expect(result.menuOpen).toEqual({focused:"Open",inside:true});expect(result.arrowFocus).toBe("Reveal in Finder");expect(result.menuClosed).toBe(true);
    expect(result.focusTrapped,"focus remains in skill dialog").toBe(true);expect(result.scrolled,"long skill content scrolls").toBe(true);expect(result.restored,"closing restores row focus").toBe(true);expect(result.managerSkill,"management skill row opens shared dialog").toBe(true);
    expect(result.addMenuItems).toEqual(["Add MCP server"]);
    expect(result.mcp).toEqual({roundedGroups:true,title:"Connect to a custom MCP",titleSize:"20px",noPageOverflow:true});expect(result.detail).toEqual({titleSize:"20px",noGradient:true,noPageOverflow:true,skillLabels:["Code Quality","Writing","Olympiad Practice"]});expect(result.detailMenuClosed).toBe(true);
    expect(result.calls.saves).toHaveLength(1);expect(result.calls.saves[0]).toMatchObject({name:"test-server",transport:"http",target:"https://example.invalid/mcp"});expect(result.calls.installs).toEqual([]);expect(result.calls.uninstalls).toEqual([]);
    expect(result.network).toEqual([]);
  } finally { await rm(directory,{recursive:true,force:true}); }
},50_000);
