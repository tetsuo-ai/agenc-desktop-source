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

it("switches provider connections explicitly without deleting credentials or using OAuth for BYOK discovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-provider-connections-"));
  const captures = process.env.AGENC_PROVIDER_CONNECTION_ARTIFACTS === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-provider-connection-captures-")) : "";
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html");
  const main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {ProvidersPane} from './src/renderer/src/components/ProvidersPane.tsx';
        import {initialProviderBalance} from './src/shared/providerBalance.ts';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root'));
        const calls={read:[],apply:[],changed:[],keys:[],deletes:[],signins:[],signouts:[],probes:[],local:[],balances:[],models:[],warnings:[],clicks:[]};
        let fixtureKey=0,api,current,heldApply=null,failApply=false,holdApply=false;
        const copy=value=>JSON.parse(JSON.stringify(value));
        const render=()=>flushSync(()=>root.render(<ProvidersPane key={fixtureKey} api={api}/>));
        window.agenc={
          providerAuthState:async provider=>{calls.read.push(provider);return provider==='grok'?copy(current):{provider,preference:'auto',effectiveMode:null,available:{oauth:false,apiKey:false},appliesTo:'new-sessions'};},
          setProviderAuthMode:async(provider,mode)=>{
            calls.apply.push({provider,mode});
            if(holdApply)await new Promise(resolve=>{heldApply=resolve;});
            if(failApply){failApply=false;throw Error('Fixture: authentication preference could not be saved.');}
            current={...current,preference:mode,effectiveMode:mode};return copy(current);
          },
          openaiAuthMode:async()=>null,
          providerBalance:async provider=>{calls.balances.push(provider);return initialProviderBalance(provider);},
          openExternal:async()=>{},
        };
        document.addEventListener('click',event=>{
          const button=event.target instanceof Element?event.target.closest('button,[role="button"]'):null;
          if(button?.closest('[data-provider="grok"]'))calls.clicks.push({text:button.textContent.trim(),trusted:event.isTrusted});
        });
        const reset=variant=>{
          for(const values of Object.values(calls))values.length=0;
          fixtureKey+=1;heldApply=null;holdApply=false;failApply=false;
          const available={oauth:variant!=='missing-oauth'&&variant!=='disconnected',apiKey:variant!=='missing-api'&&variant!=='disconnected'};
          const mode=variant==='missing-oauth'?'api-key':variant==='disconnected'?null:'oauth';
          current={provider:'grok',preference:mode??'auto',effectiveMode:mode,available,appliesTo:'new-sessions'};
          api={
            entries:[{provider:'grok',usable:mode!==null,keyEnvVar:'XAI_API_KEY',keyStatus:mode??'missing'}],error:null,
            storedKeys:available.apiKey?['XAI_API_KEY']:[],
            onSetKey:(provider,envVar)=>calls.keys.push({provider,envVar}),onDeleteKey:envVar=>calls.deletes.push(envVar),
            grokAccount:available.oauth?'fixture@example.test':null,grokBusy:false,grokError:null,grokProgress:null,
            onGrokSignIn:()=>calls.signins.push('grok'),onGrokSignOut:()=>calls.signouts.push('grok'),
            openaiAccount:null,openaiBusy:false,openaiError:null,openaiAuthMode:null,openaiAuthModeKnown:true,
            credentialGeneration:0,openaiCredentialGeneration:0,
            onOpenaiSignIn:()=>calls.signins.push('openai'),onOpenaiSignOut:()=>calls.signouts.push('openai'),
            onProbeCloud:async(provider,url,authEnvVar)=>{calls.probes.push({provider,url,authEnvVar});return {ok:true,models:['grok-fixture-byok']};},
            onProbeLocal:async(provider,url)=>{calls.local.push({provider,url});return {ok:true,models:[]};},
            onSaveLocalUrl:async()=>{},compatBaseUrl:null,compatEntry:undefined,
            defaultProvider:'grok',defaultModel:'grok-4.6',onUseProvider:(provider,model)=>calls.models.push({provider,model}),
            onAuthChanged:async provider=>{calls.changed.push(provider);api={...api,credentialGeneration:api.credentialGeneration+1};render();},
            spendWarnings:{},onSpendWarningChange:(provider,amount)=>calls.warnings.push({provider,amount}),
          };render();
        };
        const card=()=>document.querySelector('[data-provider="grok"]');
        let resizeFrame=0,resizeHeights=[];
        const measureResize=()=>{resizeHeights.push(card().getBoundingClientRect().height);resizeFrame=requestAnimationFrame(measureResize);};
        const point=(selector,text)=>{
          const elements=[...document.querySelectorAll(selector)],element=text===undefined?elements[0]:elements.find(node=>node.textContent.trim()===text);
          if(!element)throw Error('Missing target '+selector+' / '+text);
          element.scrollIntoView({block:'nearest'});
          const rect=element.getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
        };
        const connectionRowGeometry=(selector,allowTruncatedTitle=false)=>{
          const node=card(),row=node?.querySelector(selector);if(!row)return null;
          const activation=row.querySelector('.prov-activate > button'),items=[...row.querySelectorAll('.prov-line-title,.prov-line-desc,button')];
          const bounds=row.getBoundingClientRect(),rects=items.map(item=>item.getBoundingClientRect()),centers=rects.map(r=>r.top+r.height/2);
          const label=row.querySelector('.prov-line-title');
          return {activationNested:!!activation,activationCount:node.querySelectorAll('.prov-activate > button').length,
            activationScope:activation?.title||activation?.parentElement?.title||'',visibleActivationHints:node.querySelectorAll('.prov-activate > span').length,
            labels:items.map(item=>item.textContent.trim()),flexWrap:getComputedStyle(row).flexWrap,
            titleText:label?.textContent.trim(),titleAttribute:label?.title,titleWhiteSpace:label?getComputedStyle(label).whiteSpace:null,
            titleOverflow:label?getComputedStyle(label).textOverflow:null,titleTruncated:!!label&&label.scrollWidth>label.clientWidth+1,
            itemSizes:items.map(item=>({text:item.textContent.trim(),width:item.getBoundingClientRect().width,clientWidth:item.clientWidth,scrollWidth:item.scrollWidth})),
            actionStyles:[...row.querySelectorAll('button')].map(button=>{const style=getComputedStyle(button);return {text:button.textContent.trim(),height:button.getBoundingClientRect().height,
              fontSize:style.fontSize,fontWeight:style.fontWeight,radius:style.borderRadius,transform:style.transform,
              borders:['borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth'].map(key=>parseFloat(style[key])),
              borderColors:['borderTopColor','borderRightColor','borderBottomColor','borderLeftColor'].map(key=>style[key]),
              background:style.backgroundColor,color:style.color,primary:button.classList.contains('btn-primary'),disabled:button.disabled,focused:document.activeElement===button,focusVisible:button.matches(':focus-visible'),
              outlineStyle:style.outlineStyle,outlineWidth:parseFloat(style.outlineWidth)}}),
            aligned:rects.length>=3&&Math.max(...centers)-Math.min(...centers)<2,
            inside:rects.every(r=>r.left>=bounds.left-.5&&r.right<=bounds.right+.5&&r.top>=bounds.top-.5&&r.bottom<=bounds.bottom+.5),
            visible:items.every(item=>item.getBoundingClientRect().width>0&&((allowTruncatedTitle&&item===label)||item.scrollWidth<=item.clientWidth+1)),
            ordered:rects.every((r,index)=>index===0||rects[index-1].right<=r.left+.5)};
        };
        const keyGeometry=()=>connectionRowGeometry('.prov-key-line');
        const oauthGeometry=()=>connectionRowGeometry('.prov-oauth-line',true);
        const state=()=>{
          const node=card(),activate=node?.querySelector('.prov-activate button');
          return {current:node?.querySelector('.prov-connection-current')?.textContent??null,
            appCopy:node?.textContent??'',searchCopy:document.querySelector('.prov-search')?.getAttribute('placeholder')??'',
            selected:node?.querySelector('.prov-method[aria-pressed="true"] strong')?.textContent??null,
            action:activate?.textContent??null,disabled:activate?.disabled??null,
            methodsDisabled:[...node.querySelectorAll('.prov-method')].every(button=>button.disabled),
            error:node?.querySelector('.prov-auth-error')?.textContent??null,
            detail:node?.querySelector('.prov-detail')?.textContent??'',
            modelCount:node?.querySelector('.prov-model-count')?.textContent??null,
            modelDescriptions:node?.querySelectorAll('.prov-models-line .prov-line-desc').length??0,
            controls:[...node.querySelectorAll('button')].map(button=>({text:button.textContent.trim(),disabled:button.disabled})),
            keyGeometry:keyGeometry(),oauthGeometry:oauthGeometry(),storedKeys:[...api.storedKeys],grokAccount:api.grokAccount,actual:copy(current),calls:copy(calls)};
        };
        const appearance=async()=>{
          // Theme colors and disclosure geometry now transition. Read their
          // settled appearance, including a resize queued by ResizeObserver,
          // rather than treating the interaction delay as an animation timer.
          for(;;){
            await new Promise(resolve=>requestAnimationFrame(resolve));
            const animations=card().getAnimations({subtree:true}).filter(animation=>
              Number.isFinite(animation.effect?.getComputedTiming().endTime)&&
              animation.playState!=='finished'&&animation.playState!=='idle');
            if(animations.length===0)break;
            await Promise.all(animations.map(animation=>animation.finished.catch(()=>{})));
          }
          const node=card(),connection=node.querySelector('.prov-connection'),rect=node.getBoundingClientRect();
          const methods=[...node.querySelectorAll('.prov-method')],styles=getComputedStyle(node);
          const luminance=color=>{const rgb=color.match(/[\d.]+/g).slice(0,3).map(Number).map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;});return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];};
          const contrast=color=>{const foreground=luminance(color),background=luminance(styles.backgroundColor);return (Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05);};
          const labels=[...node.querySelectorAll('.prov-line-title,.prov-line-desc,.prov-connection-hint,.prov-section-heading:not(.prov-models-heading),.prov-model-label,.prov-model-count,.prov-model-btn>span,.prov-activate>span,.prov-method strong,.prov-method small,.provider-spend-note,.provider-spend-panel h4')];
          const labelLines=labels.map(label=>{const range=document.createRange();range.selectNodeContents(label);const tops=[];
            for(const r of range.getClientRects())if(r.width>0&&r.height>0&&!tops.some(top=>Math.abs(top-r.top)<4))tops.push(r.top);
            return {text:label.textContent.trim(),lines:tops.length};});
          const modelRow=node.querySelector('.prov-models-line'),modelLabel=modelRow.querySelector('.prov-model-label'),modelButton=modelRow.querySelector('.prov-model-btn'),modelCount=modelRow.querySelector('.prov-model-count');
          const modelItems=[modelLabel,modelButton,modelCount].filter(Boolean),modelRects=modelItems.map(item=>item.getBoundingClientRect()),modelBounds=modelRow.getBoundingClientRect();
          const centers=modelRects.map(r=>r.top+r.height/2),modelText=modelButton?.querySelector('span'),countRect=modelCount.getBoundingClientRect();
          const modelGeometry={label:modelLabel?.textContent??null,hasSelector:!!modelButton,selectorCount:node.querySelectorAll('.prov-model-btn').length,
            directChildren:modelItems.every(item=>item.parentElement===modelRow),flexWrap:getComputedStyle(modelRow).flexWrap,
            aligned:modelItems.length===3&&Math.max(...centers)-Math.min(...centers)<2,
            inside:modelRects.every(r=>r.left>=modelBounds.left-.5&&r.right<=modelBounds.right+.5&&r.top>=modelBounds.top-.5&&r.bottom<=modelBounds.bottom+.5),
            ordered:modelRects.length===3&&modelRects[0].right<=modelRects[1].left+.5&&modelRects[1].right<=modelRects[2].left+.5,
            countVisible:countRect.width>0&&modelCount.scrollWidth<=modelCount.clientWidth+1,countWhiteSpace:getComputedStyle(modelCount).whiteSpace,
            selectorText:modelText?.textContent??null,selectorTitle:modelButton?.title??null,
            textWhiteSpace:modelText?getComputedStyle(modelText).whiteSpace:null,textOverflow:modelText?getComputedStyle(modelText).textOverflow:null,
            truncated:!!modelText&&modelText.scrollWidth>modelText.clientWidth+1};
          return {theme:document.documentElement.className,width:innerWidth,noHorizontalOverflow:document.documentElement.scrollWidth<=innerWidth,
            inside:rect.left>=0&&rect.right<=innerWidth,radius:styles.borderRadius,shadow:styles.boxShadow,blur:styles.backdropFilter,
            fontSizes:methods.map(button=>getComputedStyle(button.querySelector('strong')).fontSize),
            controlRadii:methods.map(button=>getComputedStyle(button).borderRadius),
            iconSizes:methods.map(button=>{const rect=button.querySelector('svg').getBoundingClientRect();return {width:rect.width,height:rect.height};}),
            methodsInside:methods.every(button=>{const r=button.getBoundingClientRect();return r.left>=rect.left&&r.right<=rect.right;}),
            controlsInside:[...node.querySelectorAll('button,input')].every(control=>{const r=control.getBoundingClientRect();return r.left>=rect.left&&r.right<=rect.right;}),
            labelLines,modelGeometry,keyGeometry:keyGeometry(),oauthGeometry:oauthGeometry(),
            stacked:Math.abs(methods[0].getBoundingClientRect().left-methods[1].getBoundingClientRect().left)<1&&methods[1].getBoundingClientRect().top>methods[0].getBoundingClientRect().bottom,
            textContrast:contrast(getComputedStyle(methods[0]).color),hintContrast:contrast(getComputedStyle(connection.querySelector('.prov-connection-hint')??connection.querySelector('.prov-connection-current')).color)};
        };
        window.providerConnection={reset,point,state,appearance,
          defaultModel:model=>{api={...api,defaultModel:model};render();},
          startResize:()=>{cancelAnimationFrame(resizeFrame);resizeHeights=[card().getBoundingClientRect().height];resizeFrame=requestAnimationFrame(measureResize);},
          stopResize:()=>{cancelAnimationFrame(resizeFrame);return resizeHeights;},
          hold:()=>{holdApply=true;},release:()=>{holdApply=false;heldApply?.();},fail:()=>{failApply=true;},
          top:()=>card().scrollIntoView({block:'start'}),
        };
        reset('both');
      `,resolveDir:repo,sourcefile:"provider-connection-fixture.jsx",loader:"jsx",
    },bundle:true,format:"iife",platform:"browser",outfile:renderer,logLevel:"silent",
      loader:{".woff2":"dataurl",".woff":"dataurl",".ttf":"dataurl",".svg":"dataurl",".png":"dataurl"}});
    await writeFile(html, `<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="${pathToFileURL(join(directory,"renderer.css")).href}"><style>html,body{margin:0;width:100%;min-height:100%}body{background:var(--ui-surface-0,var(--bg));overflow:auto}main{max-width:780px;margin:0 auto;padding:18px;box-sizing:border-box}h1{font-size:20px;margin:0 0 16px}</style></head><body><main><h1>Providers</h1><div id="root"></div></main><script src="${pathToFileURL(renderer).href}"></script></body></html>`);
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.PROVIDER_CONNECTION_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:1000,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true),settle=()=>new Promise(resolve=>setTimeout(resolve,140));
        const click=async(selector,text)=>{const point=await js('return window.providerConnection.point('+JSON.stringify(selector)+','+JSON.stringify(text)+');');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await settle();};
        const state=()=>js('return window.providerConnection.state();');
        const selector=suffix=>'[data-provider="grok"] '+suffix;
        const method=async which=>click(selector('.prov-method:nth-child('+which+')'));
        const apply=()=>click(selector('.prov-activate button'));
        const search=async()=>{await click('.prov-search');await js('const input=document.querySelector(".prov-search");input.focus();input.select();');await win.webContents.insertText('grok');await settle();};
        const reset=async variant=>{await js('window.providerConnection.reset('+JSON.stringify(variant)+');');await settle();await search();};
        const capture=async name=>{if(!process.env.PROVIDER_CONNECTION_CAPTURES)return;const image=await win.webContents.capturePage();if(image.isEmpty())throw Error('Empty provider capture');await fs.writeFile(path.join(process.env.PROVIDER_CONNECTION_CAPTURES,name+'.png'),image.toPNG());};
        try{
          await win.loadFile(process.env.PROVIDER_CONNECTION_HTML);
          // An offscreen page can receive Tab yet remain unfocused, suppressing
          // :focus-visible. Emulate page focus without activating any real app.
          win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await settle();await search();
          const beforeOpen=await state();await click(selector('.prov-row'));const opened=await state();
          await js('return window.providerConnection.appearance();');await capture('oauth-dark');
          await js('window.providerConnection.startResize();');await method(2);await settle();await settle();
          const draftApi=await state(),draftResize=await js('return window.providerConnection.stopResize();');
          const actionAppearances=[];
          for(const [name,theme]of[['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']])for(const width of [900,360]){
            win.setContentSize(width,1000);await js('document.documentElement.className='+JSON.stringify(theme)+';document.activeElement?.blur();window.providerConnection.top();');
            win.webContents.sendInputEvent({type:'mouseMove',x:1,y:1});await settle();const normal=await js('return window.providerConnection.appearance();');await capture('key-actions-'+name+'-'+width);
            const point=await js('return window.providerConnection.point("[data-provider=grok] .prov-remove-key")');win.webContents.sendInputEvent({type:'mouseMove',...point});await settle();const hover=await js('return window.providerConnection.appearance();');
            await js('document.querySelector("[data-provider=grok] .prov-remove-key").focus()');win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'});await settle();const focused=await js('return window.providerConnection.appearance();');await capture('key-actions-focus-'+name+'-'+width);
            win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});await settle();const pressed=await js('return window.providerConnection.appearance();');
            win.webContents.sendInputEvent({type:'mouseMove',x:1,y:1});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:1,y:1});await settle();
            actionAppearances.push({theme:name,width,normal,hover,focused,pressed});
          }
          await js('document.documentElement.className="theme-dark";document.activeElement?.blur()');
          win.setContentSize(360,1000);await settle();await js('return window.providerConnection.appearance();');const draftApiNarrow=await state();await capture('draft-api-key-narrow');
          await js('window.providerConnection.hold();');await apply();const applying=await state();await capture('applying-api-key-narrow');
          await js('window.providerConnection.release();');await settle();const activeApi=await state();
          win.setContentSize(900,1000);await settle();
          const appearances=[];
          for(const [name,theme] of [['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']]){
            await js('document.documentElement.className='+JSON.stringify(theme)+';window.providerConnection.top();');await settle();
            appearances.push(await js('return window.providerConnection.appearance();'));await capture(name);
          }
          win.setContentSize(360,1000);await js('document.documentElement.className="theme-dark";window.providerConnection.top();');await settle();
          appearances.push(await js('return window.providerConnection.appearance();'));await capture('narrow');
          win.setContentSize(900,1000);await settle();await method(1);const draftOauth=await state();
          win.setContentSize(360,1000);await settle();await js('return window.providerConnection.appearance();');const draftOauthNarrow=await state();await capture('draft-oauth-narrow');
          await apply();const activeOauth=await state();win.setContentSize(900,1000);await settle();
          for(const [name,theme] of [['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']]){
            await js('document.documentElement.className='+JSON.stringify(theme)+';window.providerConnection.top();');await settle();
            appearances.push(await js('return window.providerConnection.appearance();'));await capture('oauth-'+name);
          }
          win.setContentSize(360,1000);await js('document.documentElement.className="theme-dark";window.providerConnection.top();');await settle();
          appearances.push(await js('return window.providerConnection.appearance();'));await capture('oauth-narrow');
          win.setContentSize(900,1000);await settle();
          await method(2);await js('window.providerConnection.fail();');await apply();const failed=await state();await capture('apply-error');
          win.setContentSize(360,1000);await settle();await reset('missing-api');await click(selector('.prov-row'));await method(2);await js('return window.providerConnection.appearance();');const missingApi=await state();await capture('missing-api-key-narrow');
          await click(selector('.prov-line button'),'Add key');const addKey=await state();
          win.setContentSize(900,1000);await settle();
          win.setContentSize(360,1000);await settle();await reset('missing-oauth');await click(selector('.prov-row'));await method(1);await js('return window.providerConnection.appearance();');const missingOauth=await state();await capture('missing-oauth-narrow');
          await click(selector('.prov-line button'),'Sign in');const signIn=await state();
          win.setContentSize(900,1000);await settle();
          await reset('disconnected');await click(selector('.prov-quick'));const disconnected=await state();
          // Selecting the methods with actual keyboard events must not activate them.
          await js('document.querySelector("[data-provider=grok] .prov-method").focus();');
          win.webContents.focus();
          win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'});await settle();
          win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});await settle();
          const keyboard=await state();keyboard.focus=await js('return document.activeElement?.querySelector("strong")?.textContent;');
          // The live identifiers removed from the card remain selectable in
          // the existing dialog, with the same provider and model callback.
          await reset('missing-oauth');await click(selector('.prov-row'));await js('return window.providerConnection.appearance();');
          const beforePicker=await state();await click(selector('.prov-model-btn'));await settle();
          const picker=await js('return {names:[...document.querySelectorAll(".mp-row-name")].map(node=>node.textContent),count:document.querySelectorAll(".mp-row:not(.custom)").length};');
          await click('.mp-refresh');const refreshedPicker=await state();
          await click('.mp-search');await win.webContents.insertText('grok-fixture-byok');await settle();await click('.mp-row.match');await settle();
          const picked=await state();
          const longModel='grok-fixture-model-with-a-very-long-provider-and-deployment-name-that-must-truncate-without-hiding-the-model-count-2026-09-05';
          await js('window.providerConnection.defaultModel('+JSON.stringify(longModel)+');');const longAppearances=[];
          for(const [name,theme] of [['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']]){
            for(const width of [900,360]){win.setContentSize(width,1000);await js('document.documentElement.className='+JSON.stringify(theme)+';window.providerConnection.top();');await settle();
              longAppearances.push(await js('return window.providerConnection.appearance();'));await capture('long-model-'+name+'-'+width);}
          }
          const result={beforeOpen,opened,draftApi,draftApiNarrow,draftResize,actionAppearances,applying,activeApi,draftOauth,draftOauthNarrow,activeOauth,failed,missingApi,addKey,missingOauth,signIn,disconnected,keyboard,beforePicker,picker,refreshedPicker,picked,appearances,longAppearances,longModel,network,errors};
          await new Promise(resolve=>process.stdout.write('PROVIDER_CONNECTION_RESULT:'+JSON.stringify(result)+'\n',resolve));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(!win.isDestroyed())win.destroy();}
        app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput,reject) => {
      const child=spawn(electron,["--headless","--no-sandbox","--disable-gpu",`--user-data-dir=${profile}`,main],{
        cwd:repo,env:{...process.env,ELECTRON_DISABLE_SECURITY_WARNINGS:"true",PROVIDER_CONNECTION_PROFILE:profile,
          PROVIDER_CONNECTION_HTML:html,PROVIDER_CONNECTION_CAPTURES:captures},stdio:["ignore","pipe","pipe"],
      });
      let stdout="",stderr="";
      const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("Provider connection harness timed out: "+stderr));},35_000);
      child.stdout.on("data",chunk=>{stdout+=String(chunk);});child.stderr.on("data",chunk=>{stderr+=String(chunk);});
      child.on("error",error=>{clearTimeout(timer);reject(error);});
      child.on("close",code=>{clearTimeout(timer);code===0?resolveOutput(stdout):reject(Error(`Provider connection harness exited ${code}: ${stderr}`));});
    });
    const line=output.split("\n").find(line=>line.startsWith("PROVIDER_CONNECTION_RESULT:"));
    if(!line)throw Error("Missing provider connection result: "+output);
    const result=JSON.parse(line.slice("PROVIDER_CONNECTION_RESULT:".length));
    if(captures)console.log("Provider connection screenshots: "+captures);
    const grokProbes=(value: {calls:{probes:Array<{provider:string}>}}) => value.calls.probes.filter(probe=>probe.provider==="grok");
    expect(result.beforeOpen.calls.read).toEqual([]);
    expect(result.opened).toMatchObject({current:"Using account",selected:"Account · OAuth",action:"Active",disabled:true});
    expect(result.opened.calls.signins).toEqual([]);expect(result.opened.calls.apply).toEqual([]);expect(grokProbes(result.opened)).toEqual([]);
    expect(result.draftApi).toMatchObject({current:"Using account",selected:"API key",action:"Use API key",disabled:false});
    expect(result.draftApiNarrow).toMatchObject({current:"Using account",selected:"API key",action:"Use API key",disabled:false});
    expect(result.draftApi.calls.apply).toEqual([]);expect(grokProbes(result.draftApi)).toEqual([]);
    // Selecting API key reveals its local warning controls. ResizeObserver must
    // animate this content change while the disclosure remains open.
    const resizeLow=Math.min(result.draftResize[0],result.draftResize.at(-1)),resizeHigh=Math.max(result.draftResize[0],result.draftResize.at(-1));
    expect(resizeHigh-resizeLow).toBeGreaterThan(2);
    expect(result.draftResize.filter((height:number)=>height>resizeLow+2&&height<resizeHigh-2).length).toBeGreaterThanOrEqual(3);
    expect(result.applying).toMatchObject({current:"Using account",action:"Applying…",disabled:true,methodsDisabled:true});
    expect(result.activeApi).toMatchObject({current:"Using API key",selected:"API key",action:"Active",disabled:true,grokAccount:"fixture@example.test",storedKeys:["XAI_API_KEY"]});
    expect(result.activeApi.calls.apply).toEqual([{provider:"grok",mode:"api-key"}]);expect(result.activeApi.calls.changed).toEqual(["grok"]);
    expect(grokProbes(result.activeApi).length).toBeGreaterThan(0);
    for(const probe of grokProbes(result.activeApi))expect(probe).toEqual({provider:"grok",url:"https://api.x.ai/v1",authEnvVar:"XAI_API_KEY"});
    expect(result.activeApi.detail).not.toContain("grok-fixture-byok");
    expect(result.activeApi.modelCount).toMatch(/^\d+ models?$/);
    expect(result.activeApi.modelDescriptions).toBe(0);
    expect(result.draftOauth).toMatchObject({current:"Using API key",selected:"Account · OAuth",action:"Use account",disabled:false});
    expect(result.draftOauthNarrow).toMatchObject({current:"Using API key",selected:"Account · OAuth",action:"Use account",disabled:false});
    expect(result.activeOauth).toMatchObject({current:"Using account",action:"Active",disabled:true,storedKeys:["XAI_API_KEY"]});
    expect(result.activeOauth.modelCount).toMatch(/^\d+ models?$/);
    expect(result.activeOauth.modelDescriptions).toBe(0);
    expect(result.activeOauth.detail).not.toContain("subscription models");
    expect(grokProbes(result.activeOauth)).toEqual(grokProbes(result.activeApi));
    expect(result.failed).toMatchObject({current:"Using account",selected:"API key",action:"Use API key",disabled:false});
    expect(result.failed.error).toContain("authentication preference could not be saved");
    expect(result.failed.actual.effectiveMode).toBe("oauth");
    expect(grokProbes(result.failed)).toEqual(grokProbes(result.activeApi));
    for(const value of [result.opened,result.draftApi,result.activeApi,result.activeOauth,result.failed]){
      expect(value.calls.deletes).toEqual([]);expect(value.calls.signouts).toEqual([]);expect(value.calls.signins).toEqual([]);
      expect(value.calls.keys).toEqual([]);expect(value.calls.models).toEqual([]);expect(value.calls.balances).toEqual([]);
      expect(value.calls.clicks.every((click:{trusted:boolean})=>click.trusted)).toBe(true);
    }
    expect(result.missingApi).toMatchObject({action:"Use API key",disabled:true});
    expect(result.missingApi.controls).toContainEqual({text:"Add key",disabled:false});
    expect(result.addKey.calls.keys).toEqual([{provider:"grok",envVar:"XAI_API_KEY"}]);expect(result.addKey.calls.apply).toEqual([]);
    expect(result.missingOauth).toMatchObject({action:"Use account",disabled:true});
    expect(result.missingOauth.controls).toContainEqual({text:"Sign in",disabled:false});
    expect(result.signIn.calls.signins).toEqual(["grok"]);expect(result.signIn.calls.apply).toEqual([]);
    expect(result.disconnected.current).toBe("Not connected");expect(result.disconnected.calls.signins).toEqual([]);
    expect(result.keyboard).toMatchObject({selected:"API key",focus:"API key",disabled:true});expect(result.keyboard.calls.apply).toEqual([]);
    expect(result.beforePicker.detail).not.toContain("grok-fixture-byok");
    expect(result.picker.names).toContain("grok-fixture-byok");
    expect(result.beforePicker.modelCount).toBe(`${result.picker.count} model${result.picker.count===1?"":"s"}`);
    expect(grokProbes(result.refreshedPicker)).toHaveLength(grokProbes(result.beforePicker).length+1);
    expect(result.refreshedPicker.calls.apply).toEqual([]);
    expect(result.picked.calls.models).toEqual([{provider:"grok",model:"grok-fixture-byok"}]);
    expect(result.picked.calls.apply).toEqual([]);
    // Read real rendered card/placeholder copy. Do not sanitize provider results,
    // model messages, or any other dynamic content as a presentation shortcut.
    for(const state of [result.opened,result.draftApi,result.activeApi,result.activeOauth,result.disconnected]){
      expect(state.appCopy).not.toContain(String.fromCodePoint(0x2014));
      expect(state.searchCopy).not.toContain(String.fromCodePoint(0x2014));
    }
    expect(result.opened.appCopy).toContain('Grok models. Sign in with your X account or use an API key.');
    for(const state of [result.draftApi,result.draftApiNarrow,result.applying,result.activeApi,result.failed,result.missingApi,result.keyboard,result.beforePicker]){
      expect(state.keyGeometry, `${state.action}: ${JSON.stringify(state.keyGeometry.itemSizes)}`).toMatchObject({activationNested:true,activationCount:1,visibleActivationHints:0,
        flexWrap:"nowrap",aligned:true,inside:true,visible:true,ordered:true});
      expect(state.keyGeometry.activationScope).toMatch(/Existing sessions keep their connection/i);expect(state.keyGeometry.activationScope).toMatch(/credentials/i);
      if(!state.disabled)expect(state.keyGeometry.activationScope).toMatch(/new sessions/i);
      expect(state.appCopy).not.toMatch(/Applies to new sessions|Active for new sessions|Add a key first/);
    }
    expect(result.draftApiNarrow.keyGeometry.labels).toEqual(["API key","Saved","Remove","Update key","Use API key"]);
    expect(result.applying.keyGeometry.labels).toEqual(["API key","Saved","Remove","Update key","Applying…"]);
    expect(result.activeApi.keyGeometry.labels).toEqual(["API key","Saved","Remove","Update key","Active"]);
    expect(result.missingApi.keyGeometry.labels).toEqual(["API key","Add key","Use API key"]);
    for(const state of [result.opened,result.draftOauth,result.activeOauth,result.missingOauth])expect(state.keyGeometry).toBeNull();
    for(const state of [result.opened,result.draftOauth,result.draftOauthNarrow,result.activeOauth,result.missingOauth]){
      expect(state.oauthGeometry, `${state.action}: ${JSON.stringify(state.oauthGeometry?.itemSizes)}`).toMatchObject({activationNested:true,activationCount:1,visibleActivationHints:0,
        flexWrap:"nowrap",aligned:true,inside:true,visible:true,ordered:true,titleWhiteSpace:"nowrap",titleOverflow:"ellipsis"});
      expect(state.oauthGeometry.titleAttribute).toBe(state.oauthGeometry.titleText);
      expect(state.oauthGeometry.activationScope).toMatch(/Existing sessions keep their connection/i);expect(state.oauthGeometry.activationScope).toMatch(/credentials/i);
      if(!state.disabled)expect(state.oauthGeometry.activationScope).toMatch(/new sessions/i);
      expect(state.appCopy).not.toMatch(/Applies to new sessions|Active for new sessions|Sign in first/);
    }
    expect(result.opened.oauthGeometry.labels).toEqual(["Signed in as fixture@example.test","Sign out","Active"]);
    expect(result.draftOauthNarrow.oauthGeometry.labels).toEqual(["Signed in as fixture@example.test","Sign out","Use account"]);
    expect(result.draftOauthNarrow.oauthGeometry.titleTruncated).toBe(true);
    expect(result.missingOauth.oauthGeometry.labels.slice(-2)).toEqual(["Sign in","Use account"]);
    expect(result.actionAppearances).toHaveLength(8);
    for(const sample of result.actionAppearances){
      const normal=sample.normal.keyGeometry.actionStyles,hover=sample.hover.keyGeometry.actionStyles,focused=sample.focused.keyGeometry.actionStyles;
      expect(normal.map((button:{text:string})=>button.text)).toEqual(["Remove","Update key","Use API key"]);
      expect(normal.map((button:{primary:boolean})=>button.primary)).toEqual([false,false,true]);
      for(const quiet of normal.slice(0,2))expect(quiet).toMatchObject({borders:[1,1,1,1],borderColors:Array(4).fill("rgba(0, 0, 0, 0)"),background:"rgba(0, 0, 0, 0)"});
      expect(normal[2].background).not.toBe("rgba(0, 0, 0, 0)");
      expect(hover[0].color).not.toBe(normal[0].color);
      expect(focused[1], `${sample.theme} ${sample.width}px focus: ${JSON.stringify(focused)}`).toMatchObject({text:"Update key",focusVisible:true});expect(focused[1].outlineStyle).not.toBe("none");expect(focused[1].outlineWidth).toBeGreaterThan(0);
      for(const state of [sample.normal,sample.hover,sample.focused,sample.pressed]){
        expect(state,`${sample.theme} ${sample.width}px actions`).toMatchObject({noHorizontalOverflow:true,controlsInside:true});
        expect(state.keyGeometry).toMatchObject({aligned:true,inside:true,visible:true,ordered:true});
        for(const button of state.keyGeometry.actionStyles)expect(button).toMatchObject({height:28,fontSize:"12px",fontWeight:"500",radius:"6px",transform:"none"});
      }
    }
    for(const state of [result.applying,result.activeApi,result.missingApi])for(const button of state.keyGeometry.actionStyles)expect(button).toMatchObject({height:28,fontSize:"12px",fontWeight:"500",radius:"6px",transform:"none"});
    for(const appearance of [...result.appearances,...result.longAppearances]){
      expect(appearance).toMatchObject({noHorizontalOverflow:true,inside:true,methodsInside:true,controlsInside:true,radius:"8px",shadow:"none",blur:"none",fontSizes:["12px","12px"],controlRadii:["6px","6px"],iconSizes:[{width:16,height:16},{width:16,height:16}]});
      expect(appearance.modelGeometry, `${appearance.theme} ${appearance.width}px models row`).toMatchObject({
        label:"Models",hasSelector:true,selectorCount:1,directChildren:true,flexWrap:"nowrap",aligned:true,inside:true,ordered:true,
        countVisible:true,countWhiteSpace:"nowrap",textWhiteSpace:"nowrap",textOverflow:"ellipsis",
      });
      if(appearance.keyGeometry)expect(appearance.keyGeometry, `${appearance.theme} ${appearance.width}px API-key row`).toMatchObject({
        activationNested:true,activationCount:1,visibleActivationHints:0,flexWrap:"nowrap",aligned:true,inside:true,visible:true,ordered:true,
      });
      if(appearance.oauthGeometry)expect(appearance.oauthGeometry, `${appearance.theme} ${appearance.width}px OAuth row`).toMatchObject({
        activationNested:true,activationCount:1,visibleActivationHints:0,flexWrap:"nowrap",aligned:true,inside:true,visible:true,ordered:true,
        titleWhiteSpace:"nowrap",titleOverflow:"ellipsis",
      });
      for(const label of appearance.labelLines)expect(label.lines,`${appearance.theme} ${appearance.width}px: ${label.text}`).toBeLessThanOrEqual(1);
      expect(appearance.textContrast).toBeGreaterThanOrEqual(4.5);expect(appearance.hintContrast).toBeGreaterThanOrEqual(4.5);
    }
    expect(result.longAppearances).toHaveLength(8);
    for(const appearance of result.longAppearances)expect(appearance.modelGeometry).toMatchObject({
      selectorText:result.longModel,selectorTitle:result.longModel,truncated:true,
    });
    expect(result.appearances.at(-1)).toMatchObject({width:360,stacked:true});
    expect(result.network).toEqual([]);expect(result.errors).toEqual([]);
  } finally { await rm(directory,{recursive:true,force:true}); }
},45_000);
