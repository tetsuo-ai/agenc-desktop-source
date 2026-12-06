import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("exercises the Settings audit with isolated mocked IPC and real rendered controls", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-settings-audit-"));
  const captures = process.env.AGENC_SETTINGS_AUDIT_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-settings-audit-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {SettingsView,SecretPrompt} from './src/renderer/src/components/SettingsView.tsx';
      import {TokenActivityDashboard} from './src/renderer/src/components/TokenActivity.tsx';
      import {loadSettings} from './src/renderer/src/settings.ts';
      import {settingsCache} from './src/renderer/src/settingsData.ts';
      import {initialProviderBalance} from './src/shared/providerBalance.ts';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      const base={status:'connected',statusDetail:null,agencHome:'/fixture/agenc',homeDir:'/fixture',socketPath:'/fixture/daemon.sock',
        appVersion:'0.1.0-test',sessions:[],agents:[],providers:[],uptimeMs:123000,defaultProvider:'grok',defaultModel:'grok-4.6',
        activeTurns:[],pendingPermissions:[],pendingElicitations:[]};
      let mode='settings',initialSection='general',revision=0,settings,snapshot,removePending=null,suspensionFailure=false;
      const calls={settings:[],probes:[],external:[],remove:0,close:0,save:0};
      window.agenc={platform:'darwin',onGrokOauthProgress:()=>()=>{},onWindowFullscreen:()=>()=>{},windowFullscreen:async()=>false,
        setWindowButtonVisibility:async()=>{},setNativeTheme:async()=>{},setZoomFactor:async()=>{},
        setMenuShortcuts:async value=>{if(value.suspended&&suspensionFailure)throw Error('Fixture shortcut suspension failed');},
        providerStatus:async()=>[],providerKeys:async()=>[],configGet:async()=>'',openaiAuthMode:async()=>null,
        providerAuthState:async provider=>({provider,preference:'auto',effectiveMode:null,available:{oauth:false,apiKey:false},appliesTo:'new-sessions'}),
        providerBalance:async provider=>initialProviderBalance(provider),
        probeLocalModels:async(...args)=>{calls.probes.push(args);return {ok:false,models:[],error:'Fixture has no model server'};},
        gitConfig:async()=>({name:'Fixture',email:'fixture@example.test'}),githubStatus:async()=>({installed:true,account:'fixture'}),
        pickDirectory:async()=>'/fixture/project',pickImage:async()=>null,openExternal:async url=>{calls.external.push(url);},
        openConfigFile:async()=>{},openConfigFolder:async()=>{},revealFolder:async()=>{},validateConfig:async()=>({valid:true,errors:[]}),
        marketConnection:async()=>({saved:null,environment:null}),
      };
      const render=()=>flushSync(()=>root.render(mode==='dashboard'?<div className="settings-app"><div className="settings-scroll" style={{padding:16,width:'100%',maxWidth:677,margin:'0 auto'}}><TokenActivityDashboard key={revision}/></div></div>:mode==='secret'?<SecretPrompt key={revision} title="Fixture token" desc="Mock secret control" placeholder="Fixture only"
        saveLabel="Save" removeLabel="Remove" onSave={async()=>{calls.save++}} onRemove={()=>{calls.remove++;return new Promise((resolve,reject)=>{removePending={resolve,reject};});}}
        onClose={()=>calls.close++}/>:<SettingsView key={revision} initialSection={initialSection}
        snapshot={snapshot} settings={settings} appVersion="0.1.0-test" avatarChoice={{kind:'default',index:0}}
        onChangeSettings={next=>{settings=next;calls.settings.push(next);render();}} onChangeAvatar={()=>{}}
        onReconnect={async()=>{}} onReloadDaemon={async()=>{}} projectCwd="/fixture/project" onOpenPlugins={()=>{}} onBack={()=>{}}
        openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
        onProviderCredentialChanged={()=>{}} onOpenAiAuthRefresh={async()=>{}}/>));
      const reset=(section='general',options={})=>{
        mode='settings';initialSection=section;revision++;settings={...loadSettings(),defaultCwd:'/fixture/project',...options.settings};
        snapshot={...base,...options.snapshot};
        Object.assign(settingsCache,{providers:options.providers??[],providersError:null,storedKeys:[],compatBaseUrl:null,localBaseUrls:{},git:null,gitError:null,github:null,githubError:null,
          grokAccount:null,openaiAccount:null,grokBusy:false,openaiBusy:false});render();
      };
      const choose=(selector,text)=>{const node=[...document.querySelectorAll(selector)].find(n=>text===undefined||n.textContent.trim()===text);if(!node)throw Error('Missing '+selector+' / '+text);node.click();};
      const nav=label=>choose('.settings-nav button',label);
      const focus=selector=>{const node=document.querySelector(selector);if(!node)throw Error('Missing focus '+selector);node.focus();};
      const byLabel=label=>{const node=[...document.querySelectorAll('[aria-label]')].find(n=>n.getAttribute('aria-label')===label);if(!node)throw Error('Missing label '+label);return node;};
      const typeInto=(label,text)=>{const node=byLabel(label);node.focus();node.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,text);node.dispatchEvent(new Event('input',{bubbles:true}));};
      const blurLabel=label=>{const node=byLabel(label);node.blur();node.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));};
      // Through the editor, as a paste arrives: a one-line field turns line breaks into spaces there.
      const pasteInto=(label,text)=>{const node=byLabel(label);node.focus();node.select();document.execCommand('insertText',false,text);};
      const chord=(index,key,modifiers={})=>{const node=document.querySelectorAll('.shortcut-btn')[index];node.focus();
        const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...modifiers});node.dispatchEvent(event);return event.defaultPrevented;};
      const snap=()=>({nav:[...document.querySelectorAll('.settings-nav .label')].map(n=>n.textContent),heading:document.querySelector('.settings-heading')?.textContent,
        text:(document.querySelector('.settings-scroll')??document.body).textContent,titles:[...document.querySelectorAll('.setting-title')].map(n=>n.textContent),
        switches:[...document.querySelectorAll('[role="switch"]')].map(n=>({label:n.getAttribute('aria-label'),checked:n.getAttribute('aria-checked')})),
        labels:[...document.querySelectorAll('input,.select-trigger')].map(n=>n.getAttribute('aria-label')),
        palettes:[...document.querySelectorAll('.palette-swatch')].map(n=>({label:n.getAttribute('aria-label'),disabled:n.disabled,pressed:n.getAttribute('aria-pressed')})),
        alerts:[...document.querySelectorAll('[role="alert"]')].map(n=>n.textContent),
        numbers:Object.fromEntries([...document.querySelectorAll('input[type="number"]')].map(n=>[n.getAttribute('aria-label'),{value:n.value,invalid:n.getAttribute('aria-invalid')}])),
        capturing:[...document.querySelectorAll('.shortcut-btn')].map(n=>n.getAttribute('aria-pressed')),
        settings,hosted:!!document.querySelector('.tka-credits'),nameValue:document.querySelector('input[aria-label="Your name"]')?.value,
        namePlaceholder:document.querySelector('input[aria-label="Your name"]')?.getAttribute('placeholder'),
        providerFilter:document.querySelector('.tka-filters button')?.getAttribute('aria-label'),cards:document.querySelectorAll('.tka-card').length,
        progress:[...document.querySelectorAll('progress')].map(n=>({value:n.getAttribute('value'),max:n.getAttribute('max')})),
        focus:{label:document.activeElement?.getAttribute('aria-label'),text:document.activeElement?.textContent?.trim(),role:document.activeElement?.getAttribute('role')},
        listboxes:document.querySelectorAll('[role="listbox"]').length,
        dialogs:document.querySelectorAll('[role="dialog"]').length,
        buttons:[...document.querySelectorAll('button')].map(n=>({text:n.textContent.trim(),disabled:n.disabled})),
        secret:{remove:calls.remove,close:calls.close,inputDisabled:document.querySelector('.secret-input')?.disabled},
        overflow:document.documentElement.scrollWidth>innerWidth+1,
        offscreenControls:[...document.querySelectorAll('.settings-scroll button,.settings-scroll input')].filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&(r.left<0||r.right>innerWidth+1)}).map(n=>n.getAttribute('aria-label')??n.textContent.trim())});
      window.fixture={reset,choose,nav,focus,chord,snap,focusLabel:label=>byLabel(label).focus(),chooseLabel:label=>byLabel(label).click(),
        typeInto,blurLabel,pasteInto,
        dashboard:()=>{mode='dashboard';revision++;snapshot={...base};render();},
        suspensionFailure:value=>{suspensionFailure=value},
        secret:()=>{mode='secret';revision++;calls.remove=0;calls.close=0;removePending=null;render();},
        failRemove:()=>removePending.reject(Error('Fixture removal failed')),
      };reset();
    `, resolveDir: repo, loader: "jsx", sourcefile: "settings-audit-fixture.jsx" }, bundle: true, platform: "browser", format: "iife",
      outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.SETTINGS_AUDIT_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:1100,height:1000,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],errors=[];win.webContents.session.webRequest.onBeforeRequest((request,cb)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);cb({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=async source=>{try{return await win.webContents.executeJavaScript('(()=>{'+source+'})()',true)}catch(error){throw Error(source+'\n'+error.message+'\n'+JSON.stringify(errors))}},pause=()=>new Promise(resolve=>setTimeout(resolve,90));
        const call=async source=>{await js(source);await pause();},snap=()=>js('return window.fixture.snap();');
        const key=async keyCode=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode});if(keyCode==='Return')win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode});await pause();};
        const capture=async name=>{if(process.env.SETTINGS_AUDIT_CAPTURES)await fs.writeFile(path.join(process.env.SETTINGS_AUDIT_CAPTURES,name+'.png'),(await win.webContents.capturePage()).toPNG());};
        try{
          await win.loadFile(process.env.SETTINGS_AUDIT_HTML);await pause();const initial=await snap(),sections=[];
          for(const label of ['General','Profile','Providers','Appearance','Shortcuts','Git','Market','Advanced','About']){
            await call('window.fixture.nav('+JSON.stringify(label)+');');sections.push({label,...await snap()});await capture(label.toLowerCase()+'-dark-wide');
          }
          const aliases=[];for(const section of ['configuration','daemon']){await call('window.fixture.reset('+JSON.stringify(section)+');');aliases.push(await snap());}
          await call('window.fixture.reset("general");window.fixture.focusLabel("New sessions");');
          await key('Down');const opened=await snap();await key('End');const last=await snap();await key('Return');const selected=await snap();
          await call('window.fixture.focusLabel("New sessions");');await key('Up');await key('Escape');const escaped=await snap();
          await call('window.fixture.typeInto("Default project folder","/fixture/typed");');const folderTyped=await snap();
          await call('window.fixture.choose('+JSON.stringify('[role=switch][aria-label="Light mode"]')+');');
          await call('window.fixture.choose('+JSON.stringify('[role=switch][aria-label="Desktop notifications"]')+');');const toggled=await snap();
          const spend='Goal spend limit in US dollars';
          await call('window.fixture.reset("general");window.fixture.typeInto('+JSON.stringify(spend)+',"5000");');const spendTyped=await snap();
          await call('window.fixture.blurLabel('+JSON.stringify(spend)+');');const spendClamped=await snap();
          await call('window.fixture.typeInto('+JSON.stringify(spend)+',"");window.fixture.blurLabel('+JSON.stringify(spend)+');');const spendEmptied=await snap();
          await call('window.fixture.typeInto('+JSON.stringify(spend)+',"50");');const spendLive=await snap();
          await call('window.fixture.reset("appearance");window.fixture.typeInto("UI size","1");');const sizePartial=await snap();
          await call('window.fixture.typeInto("UI size","16");window.fixture.blurLabel("UI size");');const sizeTyped=await snap();
          await call('window.fixture.reset("appearance",{settings:{glassTheme:false}});');const flat=await snap();
          await call('window.fixture.chooseLabel("Glass surfaces");');await call('window.fixture.choose(".palette-swatch[aria-label=Ocean]");');const glass=await snap();
          await call('window.fixture.focusLabel("App theme");');await key('Down');await key('Home');await key('Return');const themeKeyboard=await snap();
          await call('window.fixture.reset("shortcuts");window.fixture.choose(".shortcut-btn");');await call('window.fixture.chord(0,"r",{metaKey:true});');const duplicate=await snap();
          await call('window.fixture.choose(".shortcut-btn");');await call('window.fixture.chord(0,"k",{metaKey:true});');const reserved=await snap();
          await call('window.fixture.choose(".shortcut-btn");');await call('window.fixture.chord(0,"J",{ctrlKey:true,altKey:true,shiftKey:true});');const accepted=await snap();
          await call('window.fixture.choose(".shortcut-btn");window.fixture.focus(".shortcut-btn");');await key('Tab');const tabCapture=await snap();
          await call('window.fixture.choose(".shortcut-btn");');await call('window.fixture.chord(0,"Escape");');const escapeCapture=await snap();
          await call('window.fixture.suspensionFailure(true);window.fixture.choose(".shortcut-btn");');const failedSuspension=await snap();
          await call('window.fixture.chord(0,"q",{metaKey:true});window.fixture.suspensionFailure(false);');const afterFailedSuspension=await snap();
          await call('window.fixture.reset("profile");');const profile=await snap();
          await call('window.fixture.typeInto("Your name","  Mary ");');const nameTyping=await snap();
          await call('window.fixture.blurLabel("Your name");');const nameKept=await snap();
          await call('window.fixture.pasteInto("Your name","Mary\\nJones\\u0007");window.fixture.blurLabel("Your name");');const nameOneLine=await snap();
          await call('window.fixture.typeInto("Your name",'+JSON.stringify("x".repeat(90))+');window.fixture.blurLabel("Your name");');const nameLong=await snap();
          await call('window.fixture.typeInto("Your name","");window.fixture.blurLabel("Your name");');const nameCleared=await snap();
          await call('window.fixture.dashboard();');const dashboard=await snap();
          const activityLayouts=[];
          for(const width of [360,677,1100])for(const theme of ['', 'theme-dark','theme-glass','theme-dark theme-glass']){
            win.setContentSize(width,1000);await call('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');
            activityLayouts.push({width,theme,...await snap()});await capture('activity-'+width+'-'+(theme||'light').replaceAll(' ','-'));
          }
          win.setContentSize(1100,1000);await call('document.documentElement.className="theme-dark platform-mac";');
          await call('window.fixture.secret();window.fixture.choose(".btn-danger");');const removePending=await snap();
          await key('Tab');const busyTab=await snap();
          await call('window.fixture.choose(".btn-secondary","Cancel");window.fixture.choose(".overlay");');await key('Escape');const blockedCancel=await snap();
          await call('window.fixture.failRemove();');const removeFailure=await snap();await capture('secret-removal-error-dark');
          const appearances=[];
          for(const width of [1100,640])for(const theme of ['theme-dark','theme-glass','theme-dark theme-glass'])for(const section of ['general','appearance','profile']){
            win.setContentSize(width,1000);await call('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';window.fixture.reset('+JSON.stringify(section)+');');
            appearances.push({width,theme,section,...await snap()});await capture(section+'-'+theme.replaceAll(' ','-')+'-'+width);
          }
          process.stdout.write('RESULT:'+JSON.stringify({initial,sections,aliases,opened,last,selected,escaped,folderTyped,toggled,spendTyped,spendClamped,spendEmptied,spendLive,sizePartial,sizeTyped,flat,glass,themeKeyboard,duplicate,reserved,accepted,tabCapture,escapeCapture,failedSuspension,afterFailedSuspension,
            profile,nameTyping,nameKept,nameOneLine,nameLong,nameCleared,dashboard,activityLayouts,
            removePending,busyTab,blockedCancel,removeFailure,appearances,network,errors}));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: {
        ...process.env, ELECTRON_RUN_AS_NODE: "", SETTINGS_AUDIT_PROFILE: join(directory, "profile"),
        SETTINGS_AUDIT_HTML: join(directory, "index.html"), SETTINGS_AUDIT_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Settings audit timed out: ${stderr}`)); }, 50_000);
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => { clearTimeout(timeout); code === 0 ? resolveRun(stdout) : reject(new Error(`Settings audit exited ${code}: ${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    expect(marker).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(output.slice(marker + 7));
    if (captures) console.log(`Settings audit screenshots: ${captures}`);
    expect(result.initial.nav).toEqual(["Back to app", "General", "Profile", "Providers", "Connections", "Appearance", "Shortcuts", "Git", "Market", "Advanced", "About"]);
    for (const section of result.sections) expect(section.heading, section.label).toBe(section.label);
    for (const alias of result.aliases) expect(alias.heading).toBe("Advanced");
    const general = result.sections.find((item: { label: string }) => item.label === "General");
    expect(general.titles).not.toEqual(expect.arrayContaining(["Quick start"]));
    expect(general.titles).not.toContain("Default provider");
    expect(general.titles).not.toContain("Default model");
    expect(general.labels).toEqual(expect.arrayContaining(["New sessions", "Permission mode", "Default project folder"]));
    expect(general.switches).toEqual([{ label: "Light mode", checked: "true" }, { label: "Link previews", checked: "false" }, { label: "Desktop notifications", checked: "true" }]);
    const providers = result.sections.find((item: { label: string }) => item.label === "Providers");
    expect(providers.titles.filter((title: string) => title === "Default provider")).toHaveLength(1);
    expect(providers.titles.filter((title: string) => title === "Default model")).toHaveLength(1);
    expect(result.opened).toMatchObject({ listboxes: 1, focus: { role: "option" } });
    expect(result.last.focus.text).toBe("No project");
    expect(result.selected).toMatchObject({ listboxes: 0, settings: { defaultProjectMode: "none" }, focus: { label: "New sessions" } });
    expect(result.escaped).toMatchObject({ listboxes: 0, settings: { defaultProjectMode: "none" }, focus: { label: "New sessions" } });
    expect(result.folderTyped.settings).toMatchObject({ defaultProjectMode: "none", defaultCwd: "/fixture/typed" });
    // Goal limits: an out-of-range draft waits for blur, is then clamped and explained; an emptied
    // field keeps the stored cap instead of writing 0 (no limit); an in-range value applies as typed.
    const spend = "Goal spend limit in US dollars";
    expect(result.spendTyped).toMatchObject({ settings: { goalMaxCostUsd: 20 }, alerts: [], numbers: { [spend]: { value: "5000", invalid: null } } });
    expect(result.spendClamped).toMatchObject({ settings: { goalMaxCostUsd: 1000 }, alerts: ["The highest value is 1000."], numbers: { [spend]: { value: "1000", invalid: "true" } } });
    expect(result.spendEmptied).toMatchObject({ settings: { goalMaxCostUsd: 1000 }, alerts: ["Enter a number from 0 to 1000."], numbers: { [spend]: { value: "1000" } } });
    expect(result.spendLive).toMatchObject({ settings: { goalMaxCostUsd: 50 }, alerts: [], numbers: { [spend]: { value: "50", invalid: null } } });
    // UI size: the first digit of a two-digit size no longer snaps back, and the finished value lands.
    expect(result.sizePartial).toMatchObject({ settings: { uiFontSize: 13 }, numbers: { "UI size": { value: "1" } } });
    expect(result.sizeTyped).toMatchObject({ settings: { uiFontSize: 16 }, alerts: [], numbers: { "UI size": { value: "16", invalid: null } } });
    expect(result.toggled.settings.notifications).toBe(false);
    expect(result.toggled.settings.defaultLightMode).toBe(false);
    expect(result.toggled.text).toContain("Light mode");
    expect(result.toggled.text).toContain("Start new sessions with fewer tools and load others as needed. Existing sessions keep their mode.");
    expect(result.flat.palettes).toHaveLength(5);
    expect(result.flat.palettes.every((item: { disabled: boolean }) => item.disabled)).toBe(true);
    expect(result.glass).toMatchObject({ settings: { glassTheme: true, palette: "ocean" } });
    expect(result.glass.labels).toEqual(expect.arrayContaining(["App theme", "UI size", "Code font size"]));
    expect(result.themeKeyboard).toMatchObject({ listboxes: 0, settings: { appTheme: "system" }, focus: { label: "App theme" } });
    expect(result.duplicate.alerts.join(" ")).toContain("Already used by");
    expect(result.duplicate.settings.shortcutNewSession).toBe("CommandOrControl+N");
    expect(result.reserved.alerts.join(" ")).toContain("Reserved");
    expect(result.accepted.settings.shortcutNewSession).toBe("Control+Alt+Shift+J");
    expect(result.accepted.alerts).toEqual([]);
    expect(result.tabCapture.capturing).toEqual(["false", "false", "false"]);
    expect(result.tabCapture.focus.label).toContain("Reconnect shortcut");
    expect(result.escapeCapture.capturing).toEqual(["false", "false", "false"]);
    expect(result.failedSuspension.capturing).toEqual(["false", "false", "false"]);
    expect(result.failedSuspension.alerts).toContain("Fixture shortcut suspension failed");
    expect(result.afterFailedSuspension.settings.shortcutNewSession).toBe("Control+Alt+Shift+J");
    // Profile: no AgenC account, an optional name kept as Settings stores it.
    expect(result.profile.titles).toEqual(expect.arrayContaining(["Your name", "Profile picture"]));
    expect(result.profile.text).toContain("Token activity");
    expect(result.profile.titles).not.toContain("Account");
    expect(result.profile.text).not.toMatch(/Sign in|Sign out|Not signed in|hosted models|credits/i);
    expect(result.profile.nameValue).toBe("");
    expect(result.profile.namePlaceholder).toBe("Not set");
    expect(result.profile.hosted).toBe(false);
    expect(result.nameTyping.settings.personName).toBe("Mary");
    expect(result.nameTyping.nameValue).toBe("  Mary ");
    expect(result.nameKept).toMatchObject({ nameValue: "Mary", settings: { personName: "Mary" } });
    expect(result.nameOneLine).toMatchObject({ nameValue: "Mary Jones", settings: { personName: "Mary Jones" } });
    expect(result.nameLong.settings.personName).toBe("x".repeat(60));
    expect(result.nameLong.nameValue).toBe("x".repeat(60));
    expect(result.nameCleared).toMatchObject({ nameValue: "", settings: { personName: "" } });
    expect(result.dashboard).toMatchObject({ cards: 1, hosted: false, providerFilter: "Provider: All" });
    for (const layout of result.activityLayouts) {
      expect(layout.overflow, JSON.stringify({ width: layout.width, theme: layout.theme })).toBe(false);
      expect(layout.offscreenControls).toEqual([]);
      expect(layout.cards).toBe(1);
      expect(layout.hosted).toBe(false);
    }
    expect(result.removePending).toMatchObject({ secret: { remove: 1, close: 0, inputDisabled: true }, dialogs: 1 });
    expect(result.removePending.focus.role).toBe("dialog");
    expect(result.busyTab.focus.role).toBe("dialog");
    expect(result.removePending.buttons.find((button: { text: string }) => button.text === "Cancel").disabled).toBe(true);
    expect(result.blockedCancel.secret.close).toBe(0);
    expect(result.removeFailure.alerts).toContain("Fixture removal failed");
    expect(result.removeFailure.secret).toMatchObject({ close: 0, inputDisabled: false });
    expect(result.removeFailure.focus.label).toBe("Fixture token");
    expect(result.sections.find((item: { label: string }) => item.label === "About").text).not.toContain("npm install");
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
    for (const appearance of result.appearances) {
      expect(appearance.overflow, JSON.stringify({ width: appearance.width, theme: appearance.theme, section: appearance.section })).toBe(false);
      expect(appearance.offscreenControls, JSON.stringify({ width: appearance.width, theme: appearance.theme, section: appearance.section })).toEqual([]);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
