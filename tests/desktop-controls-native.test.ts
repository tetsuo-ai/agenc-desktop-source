import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

/**
 * Why macOS cannot show this test its window now, or null. Behind a locked
 * screen or a sleeping display it stops telling a page that it is hidden: a
 * minimized window's page stays visible, and the steps that check it fail.
 * Null when the state cannot be read, so the test runs.
 */
function screenUnavailable(): string | null {
  if (process.platform !== "darwin") return null;
  let screen: { onConsole?: boolean; locked?: boolean; asleep?: boolean };
  try {
    screen = JSON.parse(execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", [
      'ObjC.import("CoreGraphics");',
      "const session = ObjC.deepUnwrap(ObjC.castRefToObject($.CGSessionCopyCurrentDictionary())) || {};",
      "JSON.stringify({ onConsole: session.kCGSSessionOnConsoleKey, locked: session.CGSSessionScreenIsLocked === true,",
      "  asleep: $.CGDisplayIsAsleep($.CGMainDisplayID()) !== 0 });",
    ].join("\n")], { encoding: "utf8", timeout: 10_000 })) as typeof screen;
  } catch {
    return null;
  }
  const state = screen.onConsole === false ? "another user's" : screen.locked ? "locked" : screen.asleep ? "asleep" : null;
  return state === null ? null
    : `This Mac's screen is ${state}, so macOS does not say whether a window is shown or minimized, and this test checks both.`;
}

it("drives real Desktop UI, browser tabs and PTY through private MCP in an isolated Electron app", async (context) => {
  const unavailable = screenUnavailable();
  if (unavailable !== null) context.skip(unavailable);
  const directory = await mkdtemp(join(tmpdir(), "agenc-desktop-controls-native-"));
  const captures = process.env.AGENC_DESKTOP_CONTROL_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-desktop-control-captures-")) : "";
  try {
    await symlink(join(repo, "node_modules"), join(directory, "node_modules"), "dir");
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import{useWhisperMode}from'./src/renderer/src/whisperMode.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({'mock-session-1':{title:'Control test'},'mock-session-2':{title:'Second test'}}));
      installDevMock();Object.assign(window.agenc,window.nativeControls);
      window.agenc.platform='darwin';window.agenc.workspaceTrusted=async()=>true;
      // This interaction fixture exercises active voice with a configured
      // chat provider. The general preview intentionally has no Anthropic key.
      window.agenc.providerStatus=async()=>[{provider:'anthropic',model:'claude-sonnet-5',usable:true,status:'usable'}];
      // Keep the actual capture/segmenter/controller and App session binding;
      // only the hardware device and local transcription RPC are synthetic.
      const voice={starts:0,stops:0,installs:0,cancels:0,transcriptions:0,prompts:[],creates:[]};
      let audioNode,resolveTranscript,resolveCreation,state;
      const getState=window.agenc.getState;window.agenc.getState=async()=>state=await getState();
      const prompt=window.agenc.prompt;window.agenc.prompt=request=>{voice.prompts.push(request);return prompt(request)};
      window.agenc.createSession=async options=>{
        voice.creates.push(options);await new Promise(resolve=>{resolveCreation=resolve});
        const session={sessionId:'voice-delayed-session',cwd:options.cwd,status:'idle',createdAt:new Date().toISOString()};
        state.sessions=[session,...state.sessions];window.__mockEmit({kind:'sessions-updated',sessions:state.sessions});
        return session;
      };
      window.agenc.whisper={
        status:async()=>({available:true,engine:'whisper.cpp',optionsVersion:1,models:[{id:'base',installed:true,bytes:147951465},{id:'small',installed:true,bytes:487601967}]}),
        install:async()=>{voice.installs++;throw Error('Whisper settings must not install automatically')},
        transcribe:async()=>{voice.transcriptions++;return new Promise(resolve=>{resolveTranscript=resolve})},
        cancel:async()=>{voice.cancels++;return{cancelled:true}},
      };
      class FakeTrack extends EventTarget {readyState='live';stop(){if(this.readyState==='live')voice.stops++;this.readyState='ended'}}
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{voice.starts++;const track=new FakeTrack();return{getTracks:()=>[track]}}});
      window.AudioContext=class {sampleRate=16000;state='running';destination={};audioWorklet={addModule:async()=>{}};async resume(){}async close(){this.state='closed'}createMediaStreamSource(){return{connect(){},disconnect(){}}}};
      window.AudioWorkletNode=class {constructor(){audioNode=this}port={onmessage:null,postMessage(){},close(){}};connect(){}disconnect(){}};
      let whisperState;function WhisperStateProbe(){whisperState=useWhisperMode();return null}
      window.fixtureVoice={calls:voice,
        utterance(){if(!audioNode?.port.onmessage)throw Error('No live voice capture');for(let frame=0;frame<220;frame++){const samples=new Float32Array(160);if(frame<60)for(let i=0;i<samples.length;i++)samples[i]=i%2?.2:-.2;audioNode.port.onmessage({data:{type:'pcm',samples}})}},
        releaseTranscript(){if(!resolveTranscript)throw Error('No pending transcript');resolveTranscript({provider:'local',model:'base',text:'Stale voice must not reach either chat'});resolveTranscript=null},
        releaseCreation(){if(!resolveCreation)throw Error('No pending creation');resolveCreation();resolveCreation=null},
        delayed:()=>!!resolveCreation,
        snapshot:()=>({calls:voice,active:document.querySelector('.session-item.active')?.dataset.sessionId??null,
          phase:whisperState?.phase??null,pressed:document.querySelector('.whisper-mode-toggle')?.getAttribute('aria-pressed'),
          welcome:!!document.querySelector('.welcome'),hidden:document.hidden,back:document.querySelector('[aria-label="Go back"]')?.disabled}),
      };
      window.fixtureErrors=[];addEventListener('error',e=>window.fixtureErrors.push(String(e.error?.stack||e.message)));addEventListener('unhandledrejection',e=>window.fixtureErrors.push(String(e.reason)));
      createRoot(document.getElementById('root')).render(<><App/><WhisperStateProbe/></>);
    `, resolveDir: repo, loader: "jsx", sourcefile: "desktop-controls-fixture.jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      define: { "import.meta.env.DEV": "true" }, loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      plugins: [{ name: "synthetic-capture-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }] });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="platform-mac theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "preload.cjs"), String.raw`
      const{contextBridge,ipcRenderer}=require('electron');
      const listen=channel=>callback=>{const fn=(_event,value)=>callback(value);ipcRenderer.on(channel,fn);return()=>ipcRenderer.removeListener(channel,fn)};
      contextBridge.exposeInMainWorld('nativeControls',{
        onDesktopControl:listen('agenc:desktopControl'),desktopControlResponse:response=>ipcRenderer.invoke('agenc:desktopControlResponse',response),
        terminalList:()=>ipcRenderer.invoke('agenc:terminalList'),terminalAttach:params=>ipcRenderer.invoke('agenc:terminalAttach',params),
        terminalStart:params=>ipcRenderer.invoke('agenc:terminalStart',params),terminalWrite:(id,data)=>ipcRenderer.invoke('agenc:terminalWrite',{id,data}),
        terminalResize:(id,cols,rows)=>ipcRenderer.invoke('agenc:terminalResize',{id,cols,rows}),terminalKill:id=>ipcRenderer.invoke('agenc:terminalKill',id),terminalFocus:id=>ipcRenderer.invoke('agenc:terminalFocus',id),
        onTerminalOpened:listen('agenc:terminalOpened'),onTerminalClosed:listen('agenc:terminalClosed'),onTerminalOpen:listen('agenc:terminalOpen'),onTerminalNewTab:listen('agenc:terminalNewTab'),
        onTerminalData:listen('agenc:terminalData'),onTerminalExit:listen('agenc:terminalExit'),onTerminalAgent:listen('agenc:terminalAgent'),
        browserState:()=>ipcRenderer.invoke('fixture:browserState'),onBrowserState:listen('agenc:browserState'),browserBounds:rect=>ipcRenderer.invoke('fixture:browserBounds',rect),
        browserSuspend:suspended=>ipcRenderer.invoke('fixture:browserSuspend',suspended),browserShow:visible=>ipcRenderer.invoke('fixture:browserShow',visible),
      });
    `);
    await build({ stdin: { contents: String.raw`
      import{app,BrowserWindow,ipcMain,Menu}from'electron';import{createServer}from'node:http';import{writeFile}from'node:fs/promises';import{join}from'node:path';
      import{Client}from'@modelcontextprotocol/sdk/client/index.js';import{StreamableHTTPClientTransport}from'@modelcontextprotocol/sdk/client/streamableHttp.js';
      import{createUnixMcpFetch}from'./tests/helpers/unix-mcp-fetch.ts';
      import{BrowserPane}from'./src/main/browserPane.ts';import{TerminalHost,registerTerminalIpc}from'./src/main/terminal.ts';import{BrowserMcpServer}from'./src/main/browserMcp.ts';import{DesktopControl}from'./src/main/desktopControl.ts';
      app.setPath('userData',process.env.CONTROL_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);let bridge,server,win,terminal;const clients=[];
        try{
          // Match main/index.ts: keep Electron's default background throttling.
          // Disabling it forces Page Visibility to stay visible on minimize.
          win=new BrowserWindow({width:1100,height:800,minWidth:620,minHeight:440,show:true,webPreferences:{preload:process.env.CONTROL_PRELOAD,sandbox:true,contextIsolation:true}});
          // Another app's window over this one hides its page, as minimizing does, so the steps that
          // check visibility would depend on what else is on screen. Kept above other windows, the
          // window still minimizes and restores, and only those change its page's visibility.
          win.setAlwaysOnTop(true,'floating');
          win.webContents.session.setPermissionRequestHandler((_owner,_permission,done)=>done(false));win.webContents.session.setPermissionCheckHandler(()=>false);
          const pane=new BrowserPane();pane.attach(win,state=>win.webContents.send('agenc:browserState',state));
          terminal=new TerminalHost();registerTerminalIpc(terminal);terminal.onRequestOpen(kind=>win.webContents.send(kind==='pane'?'agenc:terminalOpen':'agenc:terminalNewTab'));
          const control=new DesktopControl(()=>terminal.hasOpenSessions?'open terminal tabs':null);control.register();
          ipcMain.handle('fixture:browserState',()=>pane.state);ipcMain.handle('fixture:browserBounds',(_e,rect)=>pane.setBounds(rect));
          ipcMain.handle('fixture:browserSuspend',(_e,suspended)=>pane.setSuspended(suspended));ipcMain.handle('fixture:browserShow',(_e,visible)=>pane.setVisible(visible));
          bridge=new BrowserMcpServer(pane,terminal,async()=>{throw Error('Global config must not be touched')},control);await bridge.start();await bridge.registerWithDaemon();
          const owner={sessionId:'mock-session-1',windowId:win.id,cwd:process.env.CONTROL_CWD};
          const connect=async owner=>{const config=bridge.sessionConfig(owner);const client=new Client({name:'native-control-fixture',version:'1'});
            await client.connect(new StreamableHTTPClientTransport(new URL(config.endpoint),{requestInit:{headers:config.headers},fetch:createUnixMcpFetch(bridge.socketPath)}));clients.push(client);return client};
          const client=await connect(owner),other=await connect({...owner,sessionId:'mock-session-2'});
          await win.loadFile(process.env.CONTROL_HTML);
          const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()',true);
          const until=async(condition,label)=>{const deadline=Date.now()+4500;while(!await js('return '+condition)){if(Date.now()>deadline)throw Error('Missing '+label+': '+JSON.stringify(await js('return window.fixtureVoice.snapshot()')));await new Promise(resolve=>setTimeout(resolve,25))}};
          const click=selector=>js('const target=document.querySelector('+JSON.stringify(selector)+');if(!target||target.disabled)throw Error("Missing enabled UI control");target.click();');
          await js('await document.fonts.ready;await new Promise(resolve=>setTimeout(resolve,500));');
          // Native restore can acknowledge before Chromium publishes Page Visibility.
          const call=async(name,args={})=>{const response=await client.callTool({name,arguments:args,_meta:{'agenccode/toolUseId':'native-'+name}});if(response.isError)throw Error(name+':'+JSON.stringify(response));if(name==='desktop_window'&&args.action==='restore')await until('!document.hidden','restored window visibility');return JSON.parse(response.content[0].text)};
          const before=await call('desktop_state');if(before.sessions.length!==2)throw Error('Expected two owned fixture sessions');
          await call('desktop_session_open',{sessionId:'mock-session-1'});
          await call('desktop_settings_update',{patch:{appTheme:'dark',glassTheme:true,palette:'forest',uiFontSize:13,codeFontSize:14}});
          await call('desktop_session_update',{sessionId:'mock-session-2',patch:{title:'Renamed through tools',pinned:true}});
          await call('desktop_project_select',{cwd:before.projects[0]});
          await call('desktop_settings_open',{section:'appearance'});
          await js('await new Promise(resolve=>setTimeout(resolve,300));');
          const settingsUi=await js('return{theme:document.documentElement.className,size:localStorage.getItem("agenc-desktop:ui-font-size"),text:document.body.innerText};');
          if(process.env.CONTROL_CAPTURES)await writeFile(join(process.env.CONTROL_CAPTURES,'settings.png'),(await win.webContents.capturePage()).toPNG());
          await call('desktop_window',{action:'maximize'});await call('desktop_window',{action:'restore'});
          const resized=await call('desktop_window',{action:'resize',fraction:0.75});
          await call('desktop_window',{action:'minimize'});await call('desktop_window',{action:'restore'});
          await call('desktop_session_open',{sessionId:'mock-session-1'});
          // These are real private MCP requests through main -> IPC -> App.
          // Voice is activated only by the user's existing toolbar button.
          await until('!!document.querySelector(".whisper-mode-toggle")','Whisper toolbar');
          await click('.whisper-mode-toggle');
          await until('window.fixtureVoice.snapshot().phase==="listening"','voice capture on session one');
          await js('window.fixtureVoice.utterance()');
          await until('window.fixtureVoice.calls.transcriptions===1','pending local transcription');
          await call('desktop_session_open',{sessionId:'mock-session-2'});
          await until('window.fixtureVoice.calls.stops===1','microphone stopped by MCP session navigation');
          await js('window.fixtureVoice.releaseTranscript();await new Promise(resolve=>setTimeout(resolve,100));');
          const sessionVoice=await js('return window.fixtureVoice.snapshot()');
          if(sessionVoice.active!=='mock-session-2'||sessionVoice.calls.prompts.length||sessionVoice.back!==false)throw Error('Session navigation lost history or routed stale speech');
          await click('[aria-label="Go back"]');await until('window.fixtureVoice.snapshot().active==="mock-session-1"','normal back history after tool navigation');
          await click('[aria-label="Go forward"]');await until('window.fixtureVoice.snapshot().active==="mock-session-2"','normal forward history after tool navigation');
          await click('.whisper-mode-toggle');await until('window.fixtureVoice.snapshot().phase==="listening"','voice on session two');
          await call('desktop_settings_open',{section:'whisper'});
          await until('window.fixtureVoice.calls.stops===2','microphone stopped by opening Whisper settings');
          const whisperSettings=await js('return{snapshot:window.fixtureVoice.snapshot(),text:document.body.innerText}');
          if(!whisperSettings.text.includes('Whisper')||whisperSettings.snapshot.calls.installs!==0||whisperSettings.snapshot.calls.starts!==2)throw Error('Whisper settings was not open-only');
          await call('desktop_session_open',{sessionId:'mock-session-2'});
          await click('.whisper-mode-toggle');await until('window.fixtureVoice.snapshot().phase==="listening"','voice before native minimize');
          await call('desktop_window',{action:'minimize'});
          await until('window.fixtureVoice.calls.stops===3','native minimize released microphone');
          await call('desktop_window',{action:'restore'});
          const minimizedVoice=await js('return window.fixtureVoice.snapshot()');
          if(minimizedVoice.calls.starts!==3||minimizedVoice.pressed!=='false')throw Error('Window restore restarted voice');
          await click('.side-primary-new-session');await until('window.fixtureVoice.snapshot().welcome','welcome before delayed voice session');
          await click('.whisper-mode-toggle');await until('window.fixtureVoice.delayed()','delayed voice session creation');
          // Even reselecting the same listed project is an explicit newer intent.
          const selected=await call('desktop_project_select',{cwd:before.projects[0]});
          await js('window.fixtureVoice.releaseCreation();await new Promise(resolve=>setTimeout(resolve,200));');
          const projectVoice=await js('return window.fixtureVoice.snapshot()');
          if(!projectVoice.welcome||projectVoice.active!==null||projectVoice.calls.starts!==3||projectVoice.calls.prompts.length||selected.persistence!=='saved')throw Error('Project selection activated a stale voice session');
          const voiceChecks={session:sessionVoice,settings:whisperSettings.snapshot,minimized:minimizedVoice,project:projectVoice};
          await call('desktop_session_open',{sessionId:'mock-session-1'});
          server=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});res.end('<title>Desktop browser proof</title><h1>Visible browser works</h1><form onsubmit="event.preventDefault();this.dataset.count=String(Number(this.dataset.count||0)+1);document.querySelector(\'output\').textContent=\'Submitted \'+this.dataset.count+\': \'+this.querySelector(\'input\').value"><label>Name <input aria-label="Name" oninput="this.dataset.trusted=String(event.isTrusted)"></label><button type="button" onclick="document.querySelector(\'h1\').textContent=event.isTrusted?\'Clicked successfully\':\'Untrusted click\'">Apply</button><button>Send</button></form><output></output>')});
          await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+server.address().port;
          const tab=await call('browser_open_tab',{url}),tab2=await call('browser_open_tab',{url});
          // App paints the collapsed pane before opening it across two animation frames.
          await until('document.querySelector(".side-stack")?.classList.contains("shown") && document.querySelector(".browser-frame")?.getBoundingClientRect().width > 100','visible browser pane');
          const snapshot=await call('browser_snapshot',{tabId:tab.id});
          const apply=snapshot.elements.find(element=>element.role==='button'&&element.name==='Apply');if(!apply)throw Error('Interactive browser snapshot is missing Apply');
          const clicked=await client.callTool({name:'browser_click',arguments:{tabId:tab.id,ref:apply.ref}});if(clicked.isError)throw Error('Visible browser click failed '+JSON.stringify({clicked,views:win.contentView.children.filter(view=>view.webContents).map(view=>({bounds:view.getBounds(),zoom:view.webContents.getZoomFactor()})),page:await pane.evaluate('({width:innerWidth,height:innerHeight})',{owner,tabId:tab.id})}));
          const pageText=await client.callTool({name:'browser_read_text',arguments:{tabId:tab.id}});if(!pageText.content.some(item=>item.type==='text'&&item.text.includes('Clicked successfully'))){
            const interactionState=await pane.evaluate('({focused:document.hasFocus(),width:innerWidth,height:innerHeight,text:document.body.innerText,button:document.querySelector("button").getBoundingClientRect().toJSON()})',{owner,tabId:tab.id});
            throw Error('Visible page did not change after browser click '+JSON.stringify({windowFocused:win.isFocused(),windowMinimized:win.isMinimized(),windowBounds:win.getBounds(),pane:pane.state,page:interactionState}));
          }
          const name=snapshot.elements.find(element=>element.role==='input:text'&&element.name==='Name');if(!name)throw Error('Interactive browser snapshot is missing Name');
          // Input must reach this owned tab even when another tab and the app chrome have focus.
          await call('browser_select_tab',{tabId:tab2.id});win.webContents.focus();
          const typed=await client.callTool({name:'browser_type',arguments:{tabId:tab.id,ref:name.ref,text:'Native voz 🟣',submit:true}});if(typed.isError)throw Error('Visible browser typing failed');
          const typedSnapshot=await call('browser_snapshot',{tabId:tab.id});if(!typedSnapshot.elements.some(element=>element.name==='Name'&&element.value==='Native voz 🟣'))throw Error('Text was not inserted into the intended browser tab');
          const submitted=await client.callTool({name:'browser_read_text',arguments:{tabId:tab.id}});if(!submitted.content.some(item=>item.type==='text'&&item.text.includes('Submitted 1: Native voz 🟣')))throw Error('browser_type submit did not send a real Enter');
          const pressed=await client.callTool({name:'browser_press_key',arguments:{tabId:tab.id,key:'Enter'}});if(pressed.isError)throw Error('Visible browser Enter failed');
          const submittedAgain=await client.callTool({name:'browser_read_text',arguments:{tabId:tab.id}});if(!submittedAgain.content.some(item=>item.type==='text'&&item.text.includes('Submitted 2: Native voz 🟣')))throw Error('browser_press_key did not submit the visible form');
          const trustedInput=await pane.evaluate('document.querySelector("input").dataset.trusted',{owner,tabId:tab.id});if(trustedInput!=='true')throw Error('Typing did not produce a trusted input event');
          const untouched=await call('browser_snapshot',{tabId:tab2.id});if(untouched.elements.some(element=>element.name==='Name'&&element.value))throw Error('Typing leaked into the other browser tab');
          if(process.env.CONTROL_CAPTURES){const capture=await client.callTool({name:'browser_screenshot',arguments:{tabId:tab.id}});const png=capture.content.find(item=>item.type==='image');if(!png)throw Error('Browser image missing');await writeFile(join(process.env.CONTROL_CAPTURES,'browser.png'),Buffer.from(png.data,'base64'));}
          const denied=await other.callTool({name:'browser_snapshot',arguments:{tabId:tab.id}});if(!denied.isError)throw Error('Foreign tab access accepted');
          await call('browser_select_tab',{tabId:tab.id});
          // BrowserPane intentionally disables throttling on its separate native
          // view. That must not leave this app's microphone active while minimized.
          await click('.whisper-mode-toggle');await until('window.fixtureVoice.snapshot().phase==="listening"','voice with a real browser view');
          await call('desktop_window',{action:'minimize'});
          await until('window.fixtureVoice.calls.stops===4','microphone released with a non-throttled browser view');
          voiceChecks.browserMinimized=await js('return window.fixtureVoice.snapshot()');
          await call('desktop_window',{action:'restore'});
          const browserRestoredVoice=await js('return window.fixtureVoice.snapshot()');
          if(browserRestoredVoice.calls.starts!==4||browserRestoredVoice.pressed!=='false')throw Error('Browser window restore restarted voice');
          const shell=await call('terminal_open');const result=await call('terminal_run',{terminalId:shell.id,command:"printf 'DESKTOP_CONTROL_OK\\n'; pwd",timeoutSeconds:8});
          if(!result.text.includes('DESKTOP_CONTROL_OK')||result.commandExitCode!==0)throw Error('Terminal execution failed '+JSON.stringify(result));
          const interactive=await call('terminal_run',{terminalId:shell.id,command:"printf 'WAITING_FOR_EXIT\\n'; read agenc_test_reply; printf 'INTERACTIVE_EXIT:%s\\n' \"$agenc_test_reply\"",timeoutSeconds:2});
          if(interactive.state!=='unknown'||!interactive.text.includes('WAITING_FOR_EXIT'))throw Error('Interactive command did not wait for input');
          const refused=await client.callTool({name:'terminal_run',arguments:{terminalId:shell.id,command:'stty size'},_meta:{'agenccode/toolUseId':'native-refused-run'}});
          const receipt=refused._meta?.['agenc.desktopControl.effect'];
          if(!refused.isError||receipt?.disposition!=='confirmed_no_effect'||receipt.toolUseId!=='native-refused-run'||receipt.toolName!=='terminal_run')throw Error('Pre-dispatch rejection lost its bound no-effect receipt '+JSON.stringify(refused));
          await call('terminal_type',{terminalId:shell.id,data:'qq\r'});
          let completed;const completionDeadline=Date.now()+4000;
          do{completed=await call('terminal_read',{terminalId:shell.id,cursor:interactive.cursor});if(completed.state==='idle')break;await new Promise(resolve=>setTimeout(resolve,25));}while(Date.now()<completionDeadline);
          if(completed.state!=='idle'||!completed.text.includes('INTERACTIVE_EXIT:qq'))throw Error('Interactive completion was lost after terminal_type '+JSON.stringify(completed));
          const geometry=await call('terminal_run',{terminalId:shell.id,command:'stty size',timeoutSeconds:2});
          if(geometry.commandExitCode!==0||geometry.state!=='idle')throw Error('Next command remained blocked '+JSON.stringify(geometry));
          const interactiveTerminal={receipt,completed:completed.state,nextExitCode:geometry.commandExitCode};
          const foreignShell=await other.callTool({name:'terminal_read',arguments:{terminalId:shell.id}});if(!foreignShell.isError)throw Error('Foreign terminal access accepted');
          await js('await new Promise(resolve=>setTimeout(resolve,400));');
          const terminalUi=await js('return {panes:document.querySelectorAll(".terminal-pane").length,screens:document.querySelectorAll(".terminal-screen").length};');
          if(process.env.CONTROL_CAPTURES)await writeFile(join(process.env.CONTROL_CAPTURES,'browser-terminal.png'),(await win.webContents.capturePage()).toPNG());
          await call('terminal_close',{terminalId:shell.id});await call('browser_close_tab',{tabId:tab2.id});
          const final=await call('desktop_state'),tools=await client.listTools(),errors=await js('return window.fixtureErrors');
          if(terminalUi.panes!==1||terminalUi.screens<1)throw Error('Main-owned terminal was not rendered');
          control.dispose();for(const client of clients)await client.close();await bridge.stop();terminal.killAll();server.close();
          await new Promise(resolve=>process.stdout.write('RESULT:'+JSON.stringify({settingsUi,resized,terminalUi,interactiveTerminal,final,voiceChecks,tools:tools.tools.map(t=>t.name),errors,tabCount:pane.listTabs(owner).length,terminalState:result.state,commandExitCode:result.commandExitCode}),resolve));
          win.destroy();app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');for(const client of clients)await client.close().catch(()=>{});await bridge?.stop().catch(()=>{});terminal?.killAll();server?.close();win?.destroy();app.exit(1)}
      });
    `, resolveDir: repo, loader: "ts", sourcefile: "desktop-controls-native-main.ts" }, bundle: true, platform: "node", format: "cjs", outfile: join(directory, "main.cjs"), logLevel: "silent", external: ["electron", "node-pty"] });
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_RUN_AS_NODE: "", NODE_PATH: join(repo, "node_modules"),
        CONTROL_PROFILE: join(directory, "profile"), CONTROL_CWD: directory, CONTROL_PRELOAD: join(directory, "preload.cjs"), CONTROL_HTML: join(directory, "index.html"), CONTROL_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = ""; const timer = setTimeout(() => child.kill("SIGKILL"), 45_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); }); child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); }); child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`Native Desktop controls exited ${code}: ${stderr}\n${stdout}`)); });
    });
    const marker = output.indexOf("RESULT:"); expect(marker).toBeGreaterThanOrEqual(0); const result = JSON.parse(output.slice(marker + 7));
    expect(result.settingsUi.size).toBe("13"); expect(result.settingsUi.theme).toContain("theme-dark");
    expect(result.final.settings).toMatchObject({ palette: "forest", uiFontSize: 13, codeFontSize: 14 });
    expect(result.final.sessions.find((session: { sessionId: string }) => session.sessionId === "mock-session-2")).toMatchObject({ title: "Renamed through tools", pinned: true });
    expect(result.commandExitCode).toBe(0); expect(result.terminalUi.panes).toBe(1); expect(result.tabCount).toBe(1); expect(result.errors).toEqual([]);
    expect(result.interactiveTerminal).toMatchObject({ receipt: { disposition: "confirmed_no_effect", toolUseId: "native-refused-run", toolName: "terminal_run" }, completed: "idle", nextExitCode: 0 });
    expect(result.voiceChecks.project.calls).toMatchObject({ starts: 3, stops: 3, installs: 0, transcriptions: 1, prompts: [] });
    expect(result.voiceChecks.project.calls.creates).toHaveLength(1);
    expect(result.voiceChecks.browserMinimized.calls).toMatchObject({ starts: 4, stops: 4, installs: 0, prompts: [] });
    expect(result.voiceChecks.browserMinimized.hidden).toBe(true);
    expect(result.tools).toEqual(expect.arrayContaining(["desktop_window", "desktop_settings_update", "browser_open_tab", "terminal_run"]));
    if (captures) { await writeFile(join(captures, "results.json"), JSON.stringify(result, null, 2)); console.log(`Desktop control screenshots: ${captures}`); }
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
}, 55_000);
