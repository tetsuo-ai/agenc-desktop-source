// The workspace and git panel (AGENC_DESKTOP_TIMELINE=1) in the real App with
// the browser preview's mock (devMockGitPanel.ts). No git, Core or network.
// Captures the panel in light, dark and glass, the welcome screen's
// "new worktree" switch, and proves that with the switch off neither shows.
//   ELECTRON_DISABLE_SANDBOX=1 ELECTRON_OZONE_PLATFORM_HINT=headless \
//   GIT_PANEL_CAPTURES=<folder> npx electron scripts/check-git-panel.cjs
const { mkdtempSync } = require('node:fs');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { build } = require('esbuild');

const repoRoot = resolve(__dirname, '..');
const directory = mkdtempSync(join(tmpdir(), 'agenc-git-panel-'));
const captures = process.env.GIT_PANEL_CAPTURES || join(directory, 'captures');
const electron = require('electron');
electron.app.setPath('userData', join(directory, 'profile'));

async function prepare() {
  const rendererPath = join(directory, 'renderer.js');
  await build({
    stdin: {
      contents: String.raw`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { App } from './src/renderer/src/App.tsx';
        import { installDevMock } from './src/renderer/src/devMock.ts';
        import { applyTheme, loadSettings } from './src/renderer/src/settings.ts';
        import '@xterm/xterm/css/xterm.css';
        window.__errors = [];
        addEventListener('error', event => window.__errors.push(String(event.error?.stack || event.message)));
        addEventListener('unhandledrejection', event => window.__errors.push(String(event.reason?.stack || event.reason)));
        const params = new URLSearchParams(location.search);
        localStorage.clear();
        for (const [key, value] of Object.entries({
          'app-theme': params.get('theme') === 'light' ? 'light' : 'dark',
          'theme-glass': params.get('glass') === '1' ? '1' : '0',
          'last-cwd': '/home/demo/projects/agenc-desktop', 'default-project-mode': 'project',
          'last-provider': 'anthropic', 'default-model': 'claude-sonnet-5', 'default-permission-mode': 'acceptEdits',
        })) localStorage.setItem('agenc-desktop:' + key, value);
        const outside = params.get('outsideAgents') === '1';
        const sessionId = outside ? 'oa-review' : 'mock-session-1';
        localStorage.setItem('agenc-desktop:session-meta', JSON.stringify({ [sessionId]: { title: 'Fix the login redirect', pinned: true } }));
        installDevMock();
        window.agenc.platform = 'linux';
        window.agenc.timeline = params.get('timeline') === '1';
        window.agenc.providerStatus = async () => [{ provider: 'anthropic', model: 'claude-sonnet-5', status: 'usable', usable: true }];
        window.agenc.workspaceTrusted = async () => true;
        if (outside) {
          const state = window.agenc.getState;
          window.agenc.getState = async () => {
            const snapshot = await state();
            return { ...snapshot, sessions: [{ ...snapshot.sessions[0], sessionId, outsideAgent: "claude-code" }] };
          };
          window.agenc.outsideChatTurns = async () => [{
            id: "outside-turn", source: "outside", agent: { kind: "claude-code" }, startedAt: 1, endedAt: 2,
            end: { state: "done" }, usage: { mark: "missing" }, parts: [
              { type: "message", id: "user", role: "user", text: "Update the router", final: true },
              { type: "step", id: "s1", kind: "edit", tool: "Edit", target: "src/router.ts", state: "done" },
              { type: "step", id: "s2", kind: "write", tool: "Write", target: "src/router.ts", state: "done", output: "Replaced router.ts" },
              { type: "changes", id: "changes", from: "tools", sectionSteps: [], files: [
                { path: "src/router.ts", op: "update", added: 0, removed: 0, linesUnknown: true, stepIds: ["s1", "s2"] },
              ] },
              { type: "message", id: "answer", role: "agent", text: "Updated the router.", final: true },
            ],
          }];
        }
        const transcript = window.agenc.transcript;
        window.agenc.transcript = async (...args) => args[0] === "mock-session-1"
          ? { schemaVersion: 2, sessionId: args[0], entries: [] } : transcript(...args);
        window.__commits = [];
        const commit = window.agenc.gitPanelCommit;
        window.agenc.gitPanelCommit = request => { window.__commits.push(request); return commit(request); };
        window.__reviewPrompts = [];
        const prompt = window.agenc.prompt;
        window.agenc.prompt = request => { window.__reviewPrompts.push(request); return prompt(request); };
        window.__diffReads = [];
        window.agenc.turnFileDiff = async (sessionId, turnId, path) => {
          window.__diffReads.push({ sessionId, turnId, path });
          return "--- a/src/router.ts\n+++ b/src/router.ts\n@@ -22 +22 @@\n-return home;\n+return next;\n";
        };
        window.__reviewTurn = (checkpoint = true) => {
          const ids = { sessionId: "mock-session-1", operationId: "review-operation", turnId: "review-turn", clientMessageId: "review-user" };
          const emit = event => window.__mockEmit({ kind: "turn-event", ...ids, event: { ...event, turnId: ids.turnId } });
          emit({ type: "user_message_committed", messageId: ids.clientMessageId, clientMessageId: ids.clientMessageId, text: "Keep the return address" });
          emit({ type: "tool_call", toolName: "FileEdit", requestId: "review-edit", input: { file_path: "src/router.ts", old_string: "return home;", new_string: "return next;" } });
          emit({ type: "tool_result", toolName: "FileEdit", requestId: "review-edit", output: "Updated", isError: false });
          if (checkpoint) {
            emit({ type: "turn_changes", changes: { from: "checkpoint", hasDiff: true, files: [{ path: "src/router.ts", op: "modified", added: 1, removed: 1 }] } });
          } else {
            emit({ type: "tool_call", toolName: "Write", requestId: "review-write", input: { file_path: "src/router.ts", content: "return next;" } });
            emit({ type: "tool_result", toolName: "Write", requestId: "review-write", output: "Replaced router.ts", isError: false });
          }
          emit({ type: "message_committed", messageId: "review-answer", text: "Login now returns to the requested page." });
          window.__mockEmit({ kind: "turn-result", ...ids, result: { exitCode: 0, stopReason: "completed", finalMessage: "Login now returns to the requested page." } });
        };
        applyTheme(loadSettings());
        document.documentElement.classList.add('platform-linux');
        createRoot(document.getElementById('root')).render(React.createElement(App, { justOnboarded: true }));
      `,
      resolveDir: repoRoot, sourcefile: 'git-panel-harness.jsx', loader: 'jsx',
    },
    bundle: true, format: 'iife', platform: 'browser', outfile: rendererPath,
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl' }, logLevel: 'silent',
    plugins: [{ name: 'fake-audio-worklet-url', setup(bundler) {
      bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: 'fixture-worklet', namespace: 'fixture' }));
      bundler.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default "about:blank";', loader: 'js' }));
    } }],
  });
  const file = filename => pathToFileURL(filename).href;
  const htmlPath = join(directory, 'index.html');
  const styles = ['styles.css', 'modal-layout.css', 'motion.css',
    ...['tokens', 'icons', 'prose', 'turn', 'composer', 'frame', 'lead'].map(name => 'src/look/' + name + '.css')];
  const sheets = [join(directory, 'renderer.css'), ...styles.map(name => join(repoRoot, 'src/renderer', name))];
  await fs.writeFile(htmlPath, '<!doctype html><html><head><meta charset="utf-8">'
    + sheets.map(path => '<link rel="stylesheet" href="' + file(path) + '">').join('') + '</head><body><div id="root"></div><script src="'
    + file(rendererPath) + '"></script></body></html>');
  return htmlPath;
}

async function main() {
  const { app, BrowserWindow } = electron;
  app.commandLine.appendSwitch('disable-gpu');
  app.on('window-all-closed', () => {});
  let window;
  const deadline = setTimeout(() => { console.error('git panel check timed out'); app.exit(1); }, 90_000);
  try {
    const htmlPath = await prepare();
    await fs.mkdir(captures, { recursive: true });
    await app.whenReady();
    window = new BrowserWindow({ width: 1320, height: 860, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true } });
    const contents = window.webContents;
    contents.session.setPermissionRequestHandler((_owner, _permission, respond) => respond(false));
    contents.session.webRequest.onBeforeRequest((details, respond) => {
      respond({ cancel: !['file:', 'data:', 'about:'].includes(new URL(details.url).protocol) });
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const js = code => contents.executeJavaScript('(()=>{' + code + '})()', true);
    const pause = ms => new Promise(done => setTimeout(done, ms));
    const until = async (code, label, timeout = 8000) => {
      const end = Date.now() + timeout;
      while (!await js('return ' + code)) {
        if (Date.now() >= end) throw new Error('Missing ' + label + '; errors: ' + JSON.stringify(await js('return window.__errors')));
        await pause(40);
      }
    };
    const click = selector => js('const element = document.querySelector(' + JSON.stringify(selector)
      + '); if (!element || element.disabled) throw Error("Missing enabled " + ' + JSON.stringify(selector) + '); element.click();');
    const capture = async name => {
      await pause(350);
      const image = await contents.capturePage();
      await fs.writeFile(join(captures, name + '.png'), image.toPNG());
    };
    const load = async query => {
      await window.loadURL(pathToFileURL(htmlPath).href + query);
      await until('!!document.querySelector(".composer textarea")', 'app ready');
      await pause(200);
    };
    const openSession = async (id = "mock-session-1") => {
      if (await js('return document.querySelector(".app").classList.contains("sidebar-hidden");')) await click('.sidebar-reveal');
      const row = '[data-session-id="' + id + '"] .session-item-main';
      await until('!!document.querySelector(' + JSON.stringify(row) + ')', 'session row');
      await click(row);
      await until('!!document.querySelector(".session-meta")', 'open session');
    };
    const typeInto = (selector, content) => js('const el = document.querySelector(' + JSON.stringify(selector) + '); '
      + 'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ' + JSON.stringify(content) + '); '
      + 'el.dispatchEvent(new Event("input", { bubbles: true }));');
    const button = label => js('[...document.querySelectorAll(".gitp button")].find(b => b.textContent === ' + JSON.stringify(label) + ').click()');
    const scope = async label => {
      await click('[aria-label="Diff scope"].select-trigger');
      await js('[...document.querySelectorAll(".gitp [role=option]")].find(b => b.querySelector(".select-option-label").textContent === ' + JSON.stringify(label) + ').click()');
    };
    const results = [];

    // Switch off: nothing of the panel exists, on the welcome screen or in a chat.
    await load('?theme=dark');
    if (await js('return !!document.querySelector(".worktree-start")')) throw new Error('worktree switch shown with the switch off');
    await openSession();
    await js('window.__reviewTurn(false)');
    await pause(300);
    if (await js('return !!document.querySelector(".git-panel-toggle, .gitp, .tl-changes")')) throw new Error('file review shown with the switch off');
    results.push('switch off: no panel toggle, no worktree switch');

    for (const [source, theme] of [['core', 'light'], ['outside', 'dark'], ['outside', 'glass']]) {
      await load('?timeline=1&theme=' + theme + (theme === 'glass' ? '&glass=1' : '') + (source === 'outside' ? '&outsideAgents=1' : ''));
      await openSession(source === 'outside' ? 'oa-review' : 'mock-session-1');
      if (source === 'core') await js('window.__reviewTurn(false)');
      await until('document.querySelector(".tl-file .tl-path")?.textContent === "src/router.ts"', 'file in the Changes card');
      if (await js('return !!document.querySelector(".tl-file .tl-added, .tl-file .tl-removed")')) throw Error('Unknown counts shown');
      await click('.tl-file');
      const calls = '[aria-label="Tool calls for src/router.ts"]';
      await until('document.querySelectorAll(' + JSON.stringify(calls + ' .ag-step-head') + ').length === 2', 'both source calls');
      await click(calls + ' .ag-step:last-child button');
      await until('document.querySelector(".tl-changes .ag-out")?.textContent === "Replaced router.ts"', 'the write result');
      await capture('write-card-' + source + '-' + theme);
      await click('.git-panel-toggle');
      await until('!!document.querySelector(".gitp-review .select-trigger")', 'diff scope');
      await scope('tool call');
      await until('document.querySelector(".review-path")?.textContent === "src/router.ts"', 'file under the write call');
      await click('.review-path');
      await until('document.querySelector(".gitp-diff")?.textContent === "Diff unavailable"', 'write without a diff');
      await capture('write-by-call-' + source + '-' + theme);
      results.push(source + ' (' + theme + '): write without counts in call review and both source calls in the Changes card');
    }

    for (const [theme, query] of [['dark', '?timeline=1&theme=dark'], ['light', '?timeline=1&theme=light'], ['glass', '?timeline=1&theme=light&glass=1']]) {
      await load(query);
      if (await js('return document.documentElement.classList.contains("theme-glass")') !== (theme === 'glass') ||
          await js('return document.documentElement.classList.contains("theme-dark")') !== (theme === 'dark')) throw new Error('Wrong theme for ' + theme);
      await until('!!document.querySelector(".worktree-start-btn")', 'worktree switch');
      await click('.worktree-start-btn');
      await until('document.querySelector(".worktree-start-btn").getAttribute("aria-pressed") === "true"', 'worktree switch on');
      await capture('welcome-worktree-' + theme);
      await openSession();
      await until('!!document.querySelector(".git-panel-toggle")', 'panel toggle');
      await until('document.querySelector(".worktree-setup-step summary")?.textContent.includes("passed")', 'worktree setup step');
      await click('.worktree-setup-step summary');
      await until('document.querySelector(".worktree-setup-step[open] pre")?.textContent.includes("added 412 packages")', 'worktree setup output');
      await js('window.__reviewTurn()');
      await click('.git-panel-toggle');
      await until('document.querySelectorAll(".gitp-file").length === 4', 'changed files');
      const text = await js('return document.querySelector(".gitp").innerText');
      for (const expected of ['storefront', 'agenc/fix-login-redirect-3f2a1c', 'worktree', 'Open in VS Code', 'Commit 4 files', 'Push', 'Open pull request', 'Unpublished']) {
        if (!text.includes(expected)) throw new Error(theme + ': panel lacks ' + JSON.stringify(expected));
      }
      if (/—/.test(text)) throw new Error(theme + ': em dash on screen');
      await js('document.querySelectorAll(".gitp-file-btn")[0].click()');
      await until('!!document.querySelector(".gitp-diff .diff")', 'diff');
      await capture('panel-' + theme);
      await click('.gitp-diff [aria-label^="new line 13:"]');
      await js(`document.querySelector('.gitp-diff [aria-label^="new line 15:"]').dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));`);
      await typeInto('.review-form textarea', 'Keep the original destination after sign-in.');
      await capture('line-range-' + theme);
      await click('.review-form button');
      await until('document.querySelector(".review-note")?.innerText.includes("login.ts lines 13 to 15")', 'range reference');
      if (await js('return document.querySelectorAll(".gitp-diff .commented").length') !== 3) throw Error('Missing line markers');
      await scope('branch against base');
      await until('!!document.querySelector(".review-path")', 'branch files');
      await click('.review-path');
      await until('!!document.querySelector(".gitp-diff .review-line")', 'branch diff');
      await scope('one commit');
      await until('!!document.querySelector(".review-path")', 'commit files');
      await click('.review-path');
      await until('!!document.querySelector(".gitp-diff .review-line")', 'commit diff');
      await click('.gitp-diff [aria-label^="old line 13:"]');
      await typeInto('.review-form textarea', 'Cover this redirect in a test.');
      await click('.review-form button');
      await until('document.querySelectorAll(".review-note").length === 2', 'two draft comments');
      await capture('commit-review-' + theme);
      await scope('this turn');
      await until('document.querySelector(".review-path")?.textContent === "src/router.ts"', 'turn snapshot files');
      if (await js('return window.__diffReads.length')) throw Error('turn diff was fetched before opening a file');
      await click('.review-path');
      await until(`!!document.querySelector('.gitp [aria-label^="new line 22:"]')`, 'per-file turn diff');
      if (await js('return JSON.stringify(window.__diffReads[0])') !== JSON.stringify({sessionId:'mock-session-1', turnId:'review-turn', path:'src/router.ts'})) throw Error('wrong snapshot read');
      await capture('turn-diff-' + theme);
      await scope('tool call');
      await until('document.querySelector(".review-path")?.textContent === "src/router.ts"', 'call files');
      await click('.review-path');
      await until(`!!document.querySelector('.gitp [aria-label^="patch line"]')`, 'call snippet');
      await capture('call-diff-' + theme);
      await click('.git-panel-toggle');
      await click('.git-panel-toggle');
      await until('document.querySelectorAll(".review-note").length === 2', 'draft retained when dock closes');
      if (await js('return window.__reviewPrompts.length')) throw Error('sent draft early');
      await button('Send comments');
      await until('window.__reviewPrompts.length === 1', 'one review message');
      const sent = await js('return window.__reviewPrompts[0]');
      if (sent.sessionId !== 'mock-session-1' || !sent.content.includes('login.ts:13-15 [new]') || !sent.content.includes('login.ts:13 [old]')) throw Error('wrong review references');
      if (await js('return document.querySelectorAll(".review-note").length')) throw Error('sent draft still present');
      await button('Draft from staged files');
      await until('document.querySelector(".gitp-message").value === "Preserve the return address after login"', 'Core draft');
      await capture('generated-message-' + theme);
      await typeInto('[aria-label="Commit message"]', 'Keep the return address');
      if (theme === 'dark') {
        await button('Commit staged');
        await until('window.__commits.length === 1', 'explicit staged commit');
        const staged = await js('return window.__commits[0]');
        if (staged.message !== 'Keep the return address' || staged.stagedRevision !== 'fixture-index') throw Error('wrong staged commit');
      } else await button('Use selected files');
      results.push(theme + ': five scopes, range and deleted-line drafts, single chat send, editable generated message and worktree switch');
    }

    // Commit on click with the suggested message, then the PR link.
    await js('document.querySelectorAll(".gitp-file input[type=checkbox]")[2].click()');
    await until('document.querySelector(".gitp-primary").textContent === "Commit 3 files"', 'three picked');
    const message = await js('return document.querySelector(".gitp-message").value');
    if (message || !await js('return document.querySelector(".gitp-primary").disabled')) throw Error('A commit needs a message');
    await typeInto('.gitp-message', 'Preserve the login destination');
    await click('.gitp-primary');
    await until('/Committed 3 files/.test(document.querySelector(".gitp-result")?.textContent ?? "")', 'commit result');
    await until('!!document.querySelector(".gitp .gitp-btn:not([disabled])") && [...document.querySelectorAll(".gitp-btn")].some(b => b.textContent === "Open pull request" && !b.disabled)', 'pr enabled');
    await js('[...document.querySelectorAll(".gitp-btn")].find(b => b.textContent === "Open pull request").click()');
    await until('/draft pull request/.test(document.querySelector(".gitp-result")?.textContent ?? "")', 'pr result');
    await js('[...document.querySelectorAll(".gitp-btn")].find(b => b.textContent === "Clean up").click()');
    await until('!!document.querySelector(".gitp-cleanup")', 'cleanup plan');
    await capture('panel-after-commit-glass');
    await button('Remove 1');
    await until('document.querySelector(".gitp-result")?.textContent.includes("Removed 1 worktree.")', 'confirmed cleanup');
    results.push('setup step and output, commit, pull request, cleanup preview and explicit removal');

    const errors = await js('return window.__errors');
    if (errors.length) throw new Error('renderer errors: ' + errors.join('\n'));
    console.log(results.join('\n'));
    console.log('captures in ' + captures);
    clearTimeout(deadline);
    window.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error.stack || error);
    try { await fs.writeFile(join(captures, 'failure.png'), (await window.webContents.capturePage()).toPNG()); } catch {}
    app.exit(1);
  }
}
void main();
