// Real built Desktop, fresh profile, and an already-running isolated scripted Core.
// First run Core's runtime/scripts/check-desktop-mcp-delivery.mjs --serve.
// Add --routines to that command for real chat -> routine -> visible-card smoke.
// This launcher never uses a cloud API key or an existing Desktop profile.
const { app, BrowserWindow } = require('electron');
const { mkdtempSync, realpathSync, readFileSync, statSync, lstatSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, basename, dirname, isAbsolute, relative } = require('node:path');
const { randomUUID } = require('node:crypto');

const recipePath = process.env.AGENC_DESKTOP_CONTROL_RECIPE;
if (!recipePath || !isAbsolute(recipePath)) throw Error('Set AGENC_DESKTOP_CONTROL_RECIPE to the isolated Core launch recipe.');
const readPrivateJson = path => {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || info.size > 64 * 1024) throw Error('A private, bounded fixture JSON file is required.');
  return JSON.parse(readFileSync(path, 'utf8'));
};
const recipe = readPrivateJson(recipePath);
const smoke = process.argv.includes('--smoke');
const exitOnSmoke = process.argv.includes('--exit-on-smoke');
if (exitOnSmoke && !smoke) throw Error('--exit-on-smoke requires --smoke.');
if (recipe.mode !== undefined && !['controls', 'routines'].includes(recipe.mode)) throw Error('Unknown isolated smoke mode.');
const routines = recipe.mode === 'routines';
const expectedTools = routines ? ['desktop_routine_list', 'desktop_routine_create', 'desktop_routines_open']
  : ['desktop_state', 'desktop_window_state', 'desktop_settings_open'];
const expectedFinal = routines ? 'DESKTOP_ROUTINES_CHAT_OK' : 'DESKTOP_MCP_DELIVERY_OK';
const routineName = 'Chat routine smoke';
if (exitOnSmoke) {
  // Production shutdown awaits resource cleanup and finally calls app.exit(0).
  // Keep that orderly path, but retain this isolated test's failure exit code.
  const nativeExit = app.exit.bind(app);
  app.exit = code => nativeExit(process.exitCode || code || 0);
}
const fixtureRoot = realpathSync(dirname(recipePath));
const temporaryRoots = [realpathSync(tmpdir()), realpathSync('/tmp')];
const owner = readPrivateJson(join(fixtureRoot, '.agenc-tui-gate-owner.json'));
if (!basename(fixtureRoot).startsWith('agt-') || owner.kind !== 'agenc-tui-gate-state-v1' || owner.root !== fixtureRoot || owner.label !== 'agenc-desktop-mcp-delivery-' || !temporaryRoots.some(root => {
  const part = relative(root, fixtureRoot); return part && !part.startsWith('..') && !isAbsolute(part);
}) || (statSync(fixtureRoot).mode & 0o077) !== 0 || statSync(fixtureRoot).uid !== process.getuid()) throw Error('Only a private temporary Core fixture may be used.');
const coreHome = realpathSync(recipe.env.AGENC_HOME);
if (coreHome !== join(fixtureRoot, '.agenc') || statSync(coreHome).uid !== process.getuid() || !statSync(join(coreHome, 'daemon.sock')).isSocket()) throw Error('The isolated Core daemon is not running.');
const modelUrl = new URL(recipe.env.OPENAI_BASE_URL);
if (modelUrl.hostname !== '127.0.0.1' || modelUrl.protocol !== 'http:' || recipe.env.OPENAI_API_KEY !== 'isolated-scripted-key') throw Error('A loopback scripted model is required.');
const project = realpathSync(recipe.project);
if (!relative(fixtureRoot, project) || relative(fixtureRoot, project).startsWith('..')) throw Error('Project must belong to the temporary fixture.');
const profile = mkdtempSync(join(tmpdir(), 'agenc-desktop-controls-profile-'));
app.setPath('userData', profile);
app.setPath('home', profile);
app.setName('AgenC Controls Local');
process.once('SIGTERM', () => app.quit());
const isolatedEnv = {};
for (const key of ['PATH', 'LANG', 'LC_ALL', 'TERM', 'TZ']) if (recipe.env[key] !== undefined) isolatedEnv[key] = recipe.env[key];
for (const key of ['HOME', 'USERPROFILE', 'AGENC_HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'TEMP', 'TMP', 'TMPDIR']) {
  const value = recipe.env[key];
  if (typeof value !== 'string' || !isAbsolute(value) || (value !== fixtureRoot && (relative(fixtureRoot, value).startsWith('..') || isAbsolute(relative(fixtureRoot, value))))) throw Error('Invalid fixture environment path.');
  isolatedEnv[key] = value;
}
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, isolatedEnv, { NODE_OPTIONS: '', AGENC_AUTH_BACKEND: 'local', AGENC_DISABLE_NONESSENTIAL_TRAFFIC: '1', AGENC_ONBOARDING: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' });
process.env.AGENC_HOME = coreHome;
process.env.AGENC_BIN = realpathSync(recipe.bin);
for (const key of ['AGENC_PROVIDER', 'AGENC_MODEL', 'OPENAI_BASE_URL', 'OPENAI_API_KEY', 'AGENC_AUTH_MANAGED_KEYS_ENABLED']) process.env[key] = recipe.env[key];
delete process.env.ELECTRON_RENDERER_URL;
app.on('browser-window-created', (_event, window) => {
  window.webContents.on('page-title-updated', event => event.preventDefault());
  window.setTitle('AgenC · Controls local (scripted model)');
});
console.log('Isolated Desktop profile:', profile);
require('../out/main/index.js');

if (smoke) {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  void (async () => {
    await app.whenReady();
    let win;
    for (let attempt = 0; attempt < 120; attempt++) {
      win = BrowserWindow.getAllWindows()[0];
      const ready = win && await win.webContents.executeJavaScript('window.agenc?.runtimeReadiness().then(value => value.phase === "ready")').catch(() => false);
      if (ready) break;
      if (attempt === 119) throw Error('Desktop runtime did not become ready.');
      await pause(500);
    }
    const js = source => win.webContents.executeJavaScript('(async()=>{' + source + '})()', true);
    await js('await window.agenc.completeFirstRun();');
    const session = await js('return await window.agenc.createSession(' + JSON.stringify({ cwd: project, model: recipe.model, provider: recipe.provider, permissionMode: 'default' }) + ');');
    await js('localStorage.setItem("agenc-desktop:session-meta",JSON.stringify({' + JSON.stringify(session.sessionId) + ':' + JSON.stringify({ title: routines ? 'Routine chat integration' : 'Desktop controls integration', provider: recipe.provider, model: recipe.model, permissionMode: 'default' }) + '}));');
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.reload(); });
    await pause(700);
    if (routines) {
      const existing = await js('return await window.agenc.routineList();');
      if (existing.routines.some(routine => routine.name === routineName)) throw Error('Use a fresh --serve --routines fixture; the smoke routine already exists.');
    }
    // Only exact fixture tools may be approved once. Routines mode additionally
    // approves its one disabled plan-mode definition, never run/cancel or Cron.
    // No shell, file, browser mutation, privilege change or general allow rule.
    await js(`window.__controlEvents=[];window.__controlApprovals=[];const approved=new Set();const pending=new Set();window.agenc.onEvent(event=>{
      window.__controlEvents.push(event);
      const expected=${JSON.stringify(expectedTools)}.flatMap(name=>[name,'mcp.agenc-desktop-control.'+name,'mcp__agenc-desktop-control__'+name]);
      expected.push('system.searchTools','system_searchTools','system__searchTools');
      if(event.kind==='permission-request'&&event.permission.sessionId===${JSON.stringify(session.sessionId)}&&expected.includes(event.permission.toolName)){
        if(${JSON.stringify(routines)}){
          if(pending.has(event.permission.pendingId))return;
          pending.add(event.permission.pendingId);
          const name=event.permission.toolName.replace(/^mcp\\.agenc-desktop-control\\.|^mcp__agenc-desktop-control__/,'').replaceAll('_','.');
          if(approved.has(name)){
            window.__controlApprovals.push({tool:event.permission.toolName,repeated:true});
            void window.agenc.permissionRespond(event.permission.pendingId,{behavior:'deny',reason:'This isolated smoke approves each expected tool only once.'});return;
          }
          approved.add(name);
        }
        window.__controlApprovals.push({tool:event.permission.toolName,pendingId:event.permission.pendingId});
        void window.agenc.permissionRespond(event.permission.pendingId,{behavior:'allow',scope:'once'});
      }
    });`);
    const admission = await js('return await window.agenc.prompt(' + JSON.stringify({ sessionId: session.sessionId, content: recipe.prompt, operationId: randomUUID(), clientMessageId: randomUUID() }) + ');');
    console.log('CONTROL_ADMISSION:', JSON.stringify(admission));
    for (let attempt = 0; attempt < 180; attempt++) {
      const state = await js('return {state:await window.agenc.getState(),events:window.__controlEvents,approvals:window.__controlApprovals,heading:document.querySelector(".settings-heading")?.textContent,routineNames:[...document.querySelectorAll(".routines-workspace .routine-card h2")].filter(node=>node.getClientRects().length>0).map(node=>node.textContent)};');
      if (state.events.some(event => event.kind === 'turn-error')) throw Error('Desktop reported a turn error.');
      if (state.state.activeTurns.length === 0 && state.events.some(event => event.kind === 'turn-result' && event.sessionId === session.sessionId)) {
        const transcript = await js('return await window.agenc.transcript(' + JSON.stringify(session.sessionId) + ');');
        const events = state.events.filter(event => event.kind === 'turn-event' && event.sessionId === session.sessionId).map(event => event.event);
        const delivered = expectedTools.every(name => {
          const matching = events.filter(event => event.type === 'tool_call' && [name, 'mcp.agenc-desktop-control.' + name, 'mcp__agenc-desktop-control__' + name].includes(event.toolName));
          if (routines && new Set(matching.map(event => event.requestId)).size !== 1) return false;
          const call = matching[0];
          const result = call && events.find(event => event.type === 'tool_result' && event.requestId === call.requestId);
          return result && result.isError !== true && !/permission denied|not connected|unknown.outcome/i.test(result.output || '');
        });
        let definition;
        if (routines) {
          const inventory = await js('return await window.agenc.routineList();');
          const matches = inventory.routines.filter(routine => routine.name === routineName);
          if (matches.length === 1) definition = (await js('return await window.agenc.routineGet(' + JSON.stringify({ id: matches[0].id }) + ');')).routine;
          // The open tool resolves before React's asynchronous list hydration.
          for (let settle = 0; settle < 40 && !state.routineNames.includes(routineName); settle++) {
            await pause(100);
            state.routineNames = await js('return [...document.querySelectorAll(".routines-workspace .routine-card h2")].filter(node=>node.getClientRects().length>0).map(node=>node.textContent);');
          }
        }
        const final = state.events.findLast(event => event.kind === 'turn-result' && event.sessionId === session.sessionId)?.result;
        const routineVerified = definition?.name === routineName && definition.cwd === project && definition.schedule?.kind === 'manual'
          && definition.instructions === 'Inspect this workspace and report findings without changing files.'
          && definition.enabled === false && definition.permissionMode === 'plan' && definition.lastRun === null && definition.nextRunAt === null;
        const success = delivered && JSON.stringify(transcript).includes(expectedFinal)
          && (routines ? final?.finalMessage === expectedFinal && final.exitCode === 0 && final.stopReason === 'completed'
            && routineVerified && state.routineNames.includes(routineName)
            && !state.approvals.some(entry => entry.repeated) : state.heading === 'Appearance');
        writeFileSync(join(profile, 'control-smoke.json'), JSON.stringify({ success, mode: recipe.mode ?? 'controls', sessionId: session.sessionId,
          final, definition, visibleRoutineNames: state.routineNames, approvals: state.approvals, transcript, events: state.events }, null, 2), { mode: 0o600 });
        if (!success) throw Error(routines ? 'Chat did not create and display exactly one disabled plan routine. Inspect isolated control-smoke.json.'
          : 'Turn did not confirm delivery and open Appearance. Inspect the isolated control-smoke.json.');
        writeFileSync(join(profile, 'control-smoke.png'), (await win.webContents.capturePage()).toPNG());
        console.log('CONTROL_SMOKE_OK:', join(profile, 'control-smoke.png'));
        if (exitOnSmoke) app.quit();
        return;
      }
      await pause(500);
    }
    throw Error('Desktop control integration timed out.');
  })().catch(error => {
    process.exitCode = 1;
    writeFileSync(join(profile, 'control-smoke-error.json'), JSON.stringify({ success: false, mode: recipe.mode ?? 'controls', error: error.message }), { mode: 0o600 });
    console.error('CONTROL_SMOKE_FAILED:', error.message);
    if (exitOnSmoke) app.quit();
  });
}
