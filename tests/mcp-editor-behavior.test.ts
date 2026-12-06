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

it("keeps MCP lists and dynamic editors readable while preserving safe configuration changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-mcp-editor-"));
  const captures = process.env.AGENC_MCP_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-mcp-captures-")) : "";
  if(captures)console.log("MCP screenshots: "+captures);
  const renderer = join(directory, "renderer.js");
  const html = join(directory, "index.html");
  const main = join(directory, "main.cjs");
  const profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {PluginsPane} from './src/renderer/src/components/plugins/PluginsPane.tsx';
        import {PluginMcpEditor} from './src/renderer/src/components/plugins/PluginMcpEditor.tsx';
        import './src/renderer/src/components/plugins/plugin-polish.css';
        import './src/renderer/styles.css';
        const local={name:'local-research',originalName:'local-research',revision:'fixture-v1',description:'Hidden detail, not a second list row',transport:'stdio',target:'npx',command:'npx',args:['-y','fixture-mcp'],env:[{name:'API_TOKEN',configured:true,sensitive:true},{name:'REGION',configured:true,value:'eu'}],envPassthrough:['PATH'],cwd:'/fixture/work',enabled:true,authenticated:true,editable:true};
        const remote={...local,name:'remote-auth',originalName:'remote-auth',transport:'http',target:'https://example.invalid/mcp',command:undefined,args:[],env:[],envPassthrough:[],enabled:false,authenticated:false,needsAuth:true,authenticationSupported:true};
        const readonly={...local,name:'managed-local',originalName:'managed-local',editable:false};
        let snapshot={mcpCapabilities:{inventory:true,upsert:true,setEnabled:true,authenticate:true,logout:true,oauth:true},plugins:[{id:'fixture-tools',name:'Fixture tools',description:'Local test fixture',source:'Fixture',scope:'public',category:'Featured',icon:'agenc',installed:true,enabled:true}],skills:[],mcps:[local,remote,readonly,{...remote,name:'plugin-service',plugin:'Fixture tools',editable:false}],apps:[],marketplaces:[]};
        const calls={save:[],remove:[],toggle:[],auth:[],back:0};
        window.agenc={openExternal:async()=>{}};
        const save=async config=>{calls.save.push(config);if(window.failSave){window.failSave=false;throw Error('Fixture save rejected')};if(window.holdSave)await new Promise(resolve=>window.finishSave=resolve);snapshot={...snapshot,mcps:[...snapshot.mcps.filter(item=>item.name!==config.name),config]};};
        const remove=async name=>{calls.remove.push(name);if(window.failRemove){window.failRemove=false;throw Error('Fixture removal rejected')};snapshot={...snapshot,mcps:snapshot.mcps.filter(item=>item.name!==name)};};
        const noop=async()=>{};
        const actions={refresh:async()=>snapshot,install:noop,uninstall:noop,update:noop,setEnabled:noop,addMarketplace:noop,removeMarketplace:noop,upgradeMarketplace:noop,setMcpEnabled:async(name,enabled)=>{calls.toggle.push({name,enabled});if(window.failToggle){window.failToggle=false;throw Error('Fixture toggle rejected')};if(window.holdToggle)await new Promise(resolve=>window.finishToggle=resolve);snapshot={...snapshot,mcps:snapshot.mcps.map(item=>item.name===name?{...item,enabled}:item)};},saveMcp:save,removeMcp:remove,authenticateMcp:async name=>calls.auth.push(name)};
        const root=createRoot(document.getElementById('root'));let generation=0;
        window.renderEditor=kind=>{const mcp=kind==='readonly'?readonly:kind==='http'?remote:kind==='sse'?{...remote,name:'legacy-sse',transport:'sse'}:kind==='new'?null:local;flushSync(()=>root.render(React.createElement('div',{className:'plugins-pane plugin-polished plugin-mcp-workspace',key:++generation},React.createElement(PluginMcpEditor,{mcp,onBack:()=>calls.back++,onSave:save,onRemove:remove}))));};
        flushSync(()=>root.render(React.createElement('div',{className:'plugin-workspace-panel'},React.createElement('div',{className:'plugin-workspace-scroll'},React.createElement(PluginsPane,{initialSnapshot:snapshot,actions})))));
        window.fixtureCalls=calls;
        window.findField=name=>{const exact=[...document.querySelectorAll('input,textarea')].find(el=>el.getAttribute('aria-label')===name);if(exact)return exact;const label=[...document.querySelectorAll('label')].find(el=>el.querySelector('span')?.textContent.trim()===name);const field=label?.querySelector('input,textarea');if(!field)throw Error('Missing field '+name);return field;};
        window.setField=(name,value)=>{const input=window.findField(name),prototype=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));};
        window.point=(selector,text)=>{const element=[...document.querySelectorAll(selector)].find(el=>text===undefined||el.textContent.trim()===text);if(!element)throw Error('Missing '+selector+' '+text);element.scrollIntoView({block:'nearest'});const rect=element.getBoundingClientRect();return{x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};};
        const bounds=el=>{const rect=el.getBoundingClientRect();return{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height};};
        window.appearance=view=>{const editor=document.querySelector('.plugin-mcp-editor'),manager=document.querySelector('.plugin-mcp-manager'),scope=editor??manager;
          const rows=[...scope.querySelectorAll('.plugin-server-row')].map(el=>{const rect=bounds(el),name=el.querySelector('.plugin-row-name'),controls=[...el.querySelectorAll('button')].map(button=>({...bounds(button),label:button.getAttribute('aria-label')??button.textContent.trim(),disabled:button.disabled}));return{...rect,name:name.textContent,nameWeight:getComputedStyle(name).fontWeight,extraCopy:!!el.querySelector('.plugin-row-description,.plugin-row-source'),controls,aligned:controls.every(control=>Math.abs(control.top+control.height/2-(rect.top+rect.height/2))<=1),contained:controls.every(control=>control.left>=rect.left&&control.right<=rect.right)};});
          const inputs=[...scope.querySelectorAll('input')].map(el=>({...bounds(el),label:el.getAttribute('aria-label'),type:el.type,radius:getComputedStyle(el).borderRadius,disabled:el.disabled}));
          const basicInput=editor?.querySelector('.plugin-editor-basics input'),commandInput=editor?.querySelector('.plugin-editor-connection input');
          const groups=[...scope.querySelectorAll('.plugin-editor-card,.plugin-server-list')].map(el=>({...bounds(el),radius:getComputedStyle(el).borderRadius,background:getComputedStyle(el).backgroundColor}));
          const controls=[...scope.querySelectorAll('.mcp-editor-type button,.mcp-editor-row>input,.mcp-editor-row>button')].map(el=>{const rect=bounds(el),parent=bounds(el.closest('.plugin-editor-card'));return{label:el.getAttribute('aria-label')??el.textContent.trim(),button:el instanceof HTMLButtonElement,...rect,contained:rect.left>=parent.left&&rect.right<=parent.right,textFits:el.scrollWidth<=el.clientWidth+1};});
          return{view,width:innerWidth,theme:document.documentElement.className,bounds:bounds(scope),noOverflow:document.documentElement.scrollWidth<=innerWidth&&scope.scrollWidth<=scope.clientWidth,inputs,groups,rows,controls,headings:[...scope.querySelectorAll('h2')].map(el=>el.textContent.trim()),nameAndCommandAligned:!basicInput||!commandInput||Math.abs(bounds(basicInput).left-bounds(commandInput).left)<=1&&Math.abs(bounds(basicInput).right-bounds(commandInput).right)<=1,hasNativeSelect:!!scope.querySelector('select'),text:scope.innerText};};
      `,
      resolveDir:repo,sourcefile:"mcp-editor-fixture.jsx",loader:"jsx",
    },bundle:true,format:"iife",platform:"browser",outfile:renderer,loader:{".woff2":"dataurl",".woff":"dataurl",".ttf":"dataurl",".svg":"dataurl",".png":"dataurl",".webp":"dataurl"},logLevel:"silent"});
    await writeFile(html,`<!doctype html><html><head><link rel="stylesheet" href="${pathToFileURL(join(directory,"renderer.css")).href}"><style>html,body{width:100%;height:100%;margin:0}#root{width:100%;height:100%;overflow:auto;padding:18px;box-sizing:border-box;background:var(--ui-surface-0,var(--bg))}</style></head><body><div id="root"></div><script src="${pathToFileURL(renderer).href}"></script></body></html>`);
    await writeFile(main,String.raw`
      const{app,BrowserWindow}=require('electron');const fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.MCP_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:850,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[];win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        const js=code=>win.webContents.executeJavaScript('(()=>{'+code+'})()',true);
        const settle=()=>{win.webContents.sendInputEvent({type:'mouseMove',x:1,y:1});return new Promise(resolve=>setTimeout(resolve,190));};
        const click=async(selector,text)=>{const point=await js('return window.point('+JSON.stringify(selector)+','+JSON.stringify(text)+')');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await settle();};
        const field=async(name,value)=>{await js('window.setField('+JSON.stringify(name)+','+JSON.stringify(value)+')');await settle();};
        const capture=async name=>{if(process.env.MCP_CAPTURES){const image=await win.webContents.capturePage();if(image.isEmpty())throw Error('Empty capture');await fs.writeFile(path.join(process.env.MCP_CAPTURES,name+'.png'),image.toPNG());}};
        const appearances=[];
        const themeCaptures=async view=>{for(const[name,theme]of[['light',''],['dark','theme-dark'],['glass-light','theme-glass'],['glass-dark','theme-dark theme-glass']])for(const width of[900,360]){win.setContentSize(width,850);await js('document.documentElement.className='+JSON.stringify(theme)+';document.getElementById("root").scrollTop=0');await settle();appearances.push(await js('return window.appearance('+JSON.stringify(view)+')'));await capture(view+'-'+name+'-'+width);if(view!=="manager"){await js('const root=document.getElementById("root");root.scrollTop=root.scrollHeight');await settle();await capture(view+'-bottom-'+name+'-'+width);}}};
        const add=async()=>{await click('.plugin-mcp-manager .plugin-manager-section-heading button','Add server');};
        try{
          await win.loadFile(process.env.MCP_HTML);await settle();
          await click('button[aria-label="Manage plugins"]');await click('#plugin-manager-tab-mcps');
          await themeCaptures('manager');
          const managerState=await js('return{authButtons:document.querySelectorAll(".plugin-auth-button").length,readonlyConfigure:document.querySelector("button[aria-label=\\"Configure managed-local\\"]").disabled,pluginManaged:document.querySelector(".plugin-plugin-mcps-heading").textContent.trim()}');
          await js('window.holdToggle=true');await click('button[aria-label="Disable local-research"]');
          const togglePending=await js('const button=document.querySelector("button[aria-label=\\"Enable local-research\\"]");return{checked:button.getAttribute("aria-checked"),disabled:button.disabled,calls:window.fixtureCalls.toggle.length}');
          await js('window.holdToggle=false;window.finishToggle()');await settle();
          await js('window.failToggle=true');await click('button[aria-label="Enable local-research"]');
          const toggleRejected=await js('const button=document.querySelector("button[aria-label=\\"Enable local-research\\"]");return{checked:button.getAttribute("aria-checked"),disabled:button.disabled,error:document.querySelector(".plugin-error-banner")?.textContent.includes("Fixture toggle rejected")}');
          await click('.plugin-auth-button');
          await click('button[aria-label="Configure local-research"]');await themeCaptures('edit-stdio');
          const masked=await js('const field=window.findField("Environment variable 1 value");return{type:field.type,value:field.value,placeholder:field.placeholder}');
          await field('Argument 2','  fixture argument with spaces  ');await field('Environment variable 2 value','  eu west  ');
          await click('button[aria-label="Remove passthrough variable 1"]');
          await click('.plugin-editor-save button');
          const preserved=await js('return window.fixtureCalls.save.at(-1)');
          const backToList=await js('return !!document.querySelector(".plugin-mcp-manager")');
          await add();await themeCaptures('add-stdio');
          const initialSaveDisabled=await js('return document.querySelector(".plugin-editor-save button").disabled');
          await field('Name','created-local');await field('Command to launch','npx');await field('Argument 1','-y');
          await click('button','Add argument');await field('Argument 2','unused');await click('button[aria-label="Remove argument 2"]');
          const argumentCount=await js('return document.querySelectorAll(".mcp-editor-arguments input").length');
          await click('button','Add argument');
          await field('Environment variable 1 name','REGION');await field('Environment variable 1 value','  west region  ');
          await click('button','Add environment variable');await field('Environment variable 2 name','UNUSED');await click('button[aria-label="Remove environment variable 2"]');
          await field('Passthrough variable 1','PATH');await click('button','Add variable');await field('Passthrough variable 2','UNUSED');await click('button[aria-label="Remove passthrough variable 2"]');
          await field('Working directory','/fixture/work');
          await js('window.holdSave=true');await click('.plugin-editor-save button');
          const busy=await js('const editor=document.querySelector(".plugin-mcp-editor");const before=window.fixtureCalls.save.length;editor.querySelector(".plugin-editor-save button").click();editor.querySelector("form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));return{allDisabled:[...editor.querySelectorAll("input,textarea,button")].every(el=>el.disabled),saveCalls:before,afterDuplicate:window.fixtureCalls.save.length}');
          await js('window.holdSave=false;window.finishSave()');await settle();
          const created=await js('return window.fixtureCalls.save.at(-1)');
          const remoteSaves=[];
          for(const[transport,label]of[['http','Streamable HTTP'],['sse','SSE']]){await add();await field('Name','created-'+transport);await click('.plugin-transport-options button',label);await field('Server URL','https://example.invalid/'+transport);await click('.plugin-editor-save button');remoteSaves.push(await js('return window.fixtureCalls.save.at(-1)'));}
          await js('window.renderEditor("readonly")');await settle();
          const readonly=await js('const editor=document.querySelector(".plugin-mcp-editor");return{status:!!editor.querySelector("[role=status]"),fieldsDisabled:[...editor.querySelectorAll("input,textarea")].every(el=>el.disabled),saveDisabled:editor.querySelector(".plugin-editor-save button").disabled,removeAbsent:!editor.querySelector(".plugin-danger-button"),backEnabled:!editor.querySelector(".plugin-back-button").disabled}');
          await capture('readonly');
          await js('window.renderEditor("edit");window.failSave=true');await settle();await click('.plugin-editor-save button');
          const failedSave=await js('return{error:document.querySelector("[role=alert]")?.textContent,command:window.findField("Command to launch").value,saveDisabled:document.querySelector(".plugin-editor-save button").disabled,back:window.fixtureCalls.back}');
          await capture('save-error');await click('.plugin-editor-save button');
          const retryBack=await js('return window.fixtureCalls.back');
          await js('window.renderEditor("edit")');await settle();await field('Environment variable 1 value','fixture replacement');await click('button[aria-label="Remove environment variable 2"]');await click('.plugin-editor-save button');
          const replaced=await js('return window.fixtureCalls.save.at(-1)');
          await js('window.renderEditor("edit");window.failRemove=true');await settle();await click('.plugin-danger-button');
          const failedRemove=await js('return{error:document.querySelector("[role=alert]")?.textContent,removeDisabled:document.querySelector(".plugin-danger-button").disabled}');
          await click('.plugin-danger-button');
          await js('window.renderEditor("sse")');await settle();await click('.plugin-editor-save button');
          const legacy=await js('return window.fixtureCalls.save.at(-1)');
          await js('window.renderEditor("http")');await settle();await click('.plugin-transport-options button','STDIO');
          const remoteToStdio=await js('return{command:window.findField("Command to launch").value,saveDisabled:document.querySelector(".plugin-editor-save button").disabled}');
          await click('.plugin-transport-options button','Streamable HTTP');
          const restoredRemoteUrl=await js('return window.findField("Server URL").value');
          const result='MCP_RESULT:'+JSON.stringify({appearances,managerState,togglePending,toggleRejected,masked,preserved,backToList,initialSaveDisabled,argumentCount,busy,created,remoteSaves,readonly,failedSave,retryBack,replaced,failedRemove,legacy,remoteToStdio,restoredRemoteUrl,calls:await js('return window.fixtureCalls'),network})+'\n';
          await new Promise((resolve,reject)=>process.stdout.write(result,error=>error?reject(error):resolve()));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);}
      });
    `);
    const output=await new Promise<string>((resolveOutput,reject)=>{
      const child=spawn(electron,["--headless","--no-sandbox","--disable-gpu",`--user-data-dir=${profile}`,main],{cwd:repo,env:{...process.env,ELECTRON_DISABLE_SECURITY_WARNINGS:"true",MCP_PROFILE:profile,MCP_HTML:html,MCP_CAPTURES:captures},stdio:["ignore","pipe","pipe"]});
      let stdout="",stderr="";
      const timer=setTimeout(()=>{child.kill("SIGKILL");reject(new Error("MCP harness timed out: "+stderr));},55_000);
      child.stdout.on("data",chunk=>{stdout+=String(chunk);});child.stderr.on("data",chunk=>{stderr+=String(chunk);});
      child.on("error",error=>{clearTimeout(timer);reject(error);});child.on("close",code=>{clearTimeout(timer);code===0?resolveOutput(stdout):reject(new Error(`MCP harness exited ${code}: ${stderr}`));});
    });
    const line=output.split("\n").find(value=>value.startsWith("MCP_RESULT:"));
    if(!line)throw Error("No MCP result: "+output);
    const result=JSON.parse(line.slice("MCP_RESULT:".length));
    if(captures)await writeFile(join(captures,"results.json"),JSON.stringify(result,null,2));
    expect(result.appearances).toHaveLength(24);
    for(const appearance of result.appearances){
      const context=`${appearance.view}, ${appearance.theme||"light"}, ${appearance.width}px`;
      expect(appearance,context).toMatchObject({noOverflow:true,hasNativeSelect:false,nameAndCommandAligned:true});
      expect(appearance.bounds.left,context).toBeGreaterThanOrEqual(0);expect(appearance.bounds.right,context).toBeLessThanOrEqual(appearance.width);
      for(const group of appearance.groups){expect(parseFloat(group.radius),context).toBeGreaterThanOrEqual(8);expect(parseFloat(group.radius),context).toBeLessThanOrEqual(16);}
      if(appearance.view==="manager"){
        expect(appearance.headings,context).toEqual(["Servers","From plugins"]);
        expect(appearance.rows,context).toHaveLength(4);
        for(const row of appearance.rows){expect(row,context).toMatchObject({extraCopy:false,aligned:true,contained:true,nameWeight:"400"});expect(row.height,context).toBeLessThanOrEqual(54);expect(row.height,context).toBeGreaterThanOrEqual(50);}
        expect(appearance.text,context).not.toMatch(/\bAuto\b/);
      }else{
        expect(appearance.inputs.length,context).toBeGreaterThan(4);
        for(const input of appearance.inputs){expect(input.left,context).toBeGreaterThanOrEqual(0);expect(input.right,context).toBeLessThanOrEqual(appearance.width);expect(input.height,context).toBeGreaterThanOrEqual(32);expect(input.height,context).toBeLessThanOrEqual(44);}
        for(const control of appearance.controls){expect(control.contained,`${context}: ${control.label}`).toBe(true);if(control.button)expect(control.textFits,`${context}: ${control.label}`).toBe(true);}
      }
    }
    expect(result.managerState).toEqual({authButtons:2,readonlyConfigure:true,pluginManaged:"From plugins"});
    expect(result.togglePending).toEqual({checked:"false",disabled:true,calls:1});
    expect(result.toggleRejected).toEqual({checked:"false",disabled:false,error:true});
    expect(result.calls.toggle).toEqual([{name:"local-research",enabled:false},{name:"local-research",enabled:true}]);expect(result.calls.auth).toEqual(["remote-auth"]);
    expect(result.masked).toEqual({type:"password",value:"",placeholder:"Saved value"});
    expect(result.preserved).toMatchObject({name:"local-research",originalName:"local-research",revision:"fixture-v1",args:["-y","  fixture argument with spaces  "],env:[{name:"API_TOKEN",configured:true,sensitive:true},{name:"REGION",configured:true,value:"  eu west  "}],envPassthrough:[]});
    expect(result.preserved.env[0]).not.toHaveProperty("value");expect(result.backToList).toBe(true);
    expect(result.initialSaveDisabled).toBe(true);expect(result.argumentCount).toBe(1);
    expect(result.busy.allDisabled).toBe(true);expect(result.busy.afterDuplicate).toBe(result.busy.saveCalls);
    expect(result.created).toMatchObject({name:"created-local",transport:"stdio",target:"npx",command:"npx",args:["-y",""],env:[{name:"REGION",configured:true,value:"  west region  "}],envPassthrough:["PATH"],cwd:"/fixture/work"});
    expect(result.remoteSaves).toHaveLength(2);
    for(const [index,transport]of ["http","sse"].entries()){expect(result.remoteSaves[index]).toMatchObject({name:`created-${transport}`,transport,target:`https://example.invalid/${transport}`});expect(result.remoteSaves[index].command).toBeUndefined();}
    expect(result.readonly).toEqual({status:true,fieldsDisabled:true,saveDisabled:true,removeAbsent:true,backEnabled:true});
    expect(result.failedSave).toEqual({error:"Fixture save rejected",command:"npx",saveDisabled:false,back:0});expect(result.retryBack).toBe(1);
    expect(result.replaced.env).toEqual([{name:"API_TOKEN",configured:true,sensitive:true,value:"fixture replacement"},{name:"REGION",configured:false}]);
    expect(result.failedRemove).toEqual({error:"Fixture removal rejected",removeDisabled:false});expect(result.calls.remove).toEqual(["local-research","local-research"]);
    expect(result.legacy).toMatchObject({name:"legacy-sse",transport:"sse",target:"https://example.invalid/mcp"});
    expect(result.remoteToStdio).toEqual({command:"",saveDisabled:true});expect(result.restoredRemoteUrl).toBe("https://example.invalid/mcp");
    expect(result.network).toEqual([]);
  }finally{await rm(directory,{recursive:true,force:true});}
},65_000);
