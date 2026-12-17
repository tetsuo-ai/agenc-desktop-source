// Actual App/store/queue, with a test-only main process and Core that outlive
// a renderer reload. No production preload, Core process or network access.
const { mkdtempSync } = require('node:fs');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { build } = require('esbuild');

const repoRoot = resolve(__dirname, '..');
const scenario = (process.argv.find(argument => argument.startsWith('--scenario=')) ?? '--scenario=reload').slice(11);
const directory = process.env.QUEUED_PROMPTS_DIRECTORY
  || mkdtempSync(join(tmpdir(), 'agenc-queued-prompts-'));
const electron = process.versions.electron ? require('electron') : null;
// Set this before Electron can touch its default profile or singleton lock.
if (electron) electron.app.setPath('userData', join(directory, 'profile'));

async function prepareHarness() {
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

        const errors = [];
        addEventListener('error', event => { if (event.error) errors.push(String(event.error.stack || event.error)); });
        addEventListener('unhandledrejection', event => errors.push(String(event.reason?.stack || event.reason)));
        // The fake main process and Core keep their state under their own key,
        // apart from the app's, so it outlives a reload the way theirs does.
        const BACKEND = 'qa-queued-prompts:backend';
        if (localStorage.getItem(BACKEND) === null) {
          localStorage.clear();
          sessionStorage.clear();
          for (const [key, value] of Object.entries({
            'app-theme': 'dark', 'theme-glass': 'false',
            'last-cwd': '/home/demo/projects/agenc-desktop', 'default-project-mode': 'project',
            'last-provider': 'anthropic', 'default-model': 'claude-sonnet-5',
            'default-permission-mode': 'acceptEdits',
          })) localStorage.setItem('agenc-desktop:' + key, value);
          localStorage.setItem('agenc-desktop:session-meta', JSON.stringify({
            'mock-session-1': { title: 'Queue conversation', pinned: true },
            'mock-session-2': { title: 'Another conversation', pinned: true },
          }));
          localStorage.setItem(BACKEND, JSON.stringify({
            calls: [], admitted: [], cancels: [], terminated: [], active: null, entries: [], sequence: 0,
            admission: [], transcriptFails: false, failHandOffWrite: false,
            dead: [], holdCreate: false, creates: 0, legacy: false, vanished: [],
          }));
        }
        const read = () => JSON.parse(localStorage.getItem(BACKEND));
        const write = backend => localStorage.setItem(BACKEND, JSON.stringify(backend));
        const QUEUE_KEY = 'agenc-desktop:queued-prompts';
        const storedQueue = sessionId =>
          JSON.parse(sessionStorage.getItem(QUEUE_KEY + ':' + sessionId) ?? 'null')
            ?? JSON.parse(sessionStorage.getItem(QUEUE_KEY) ?? '{}')[sessionId];
        // A full storage: the next write that records a hand-off throws.
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (this === sessionStorage && key.startsWith(QUEUE_KEY) && String(value).includes('"sending"')) {
            const backend = read();
            if (backend.failHandOffWrite) {
              backend.failHandOffWrite = false;
              write(backend);
              throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
            }
          }
          return setItem.call(this, key, value);
        };
        installDevMock();
        window.agenc.platform = 'darwin';
        window.agenc.providerStatus = async () => [{ provider: 'anthropic', model: 'claude-sonnet-5', status: 'usable', usable: true }];
        window.agenc.workspaceTrusted = async () => true;
        const emit = event => window.__mockEmit(event);
        const turnState = turn => ({
          sessionId: turn.sessionId, operationId: turn.operationId, clientMessageId: turn.clientMessageId,
          ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
          phase: turn.turnId !== undefined ? 'streaming' : 'submitting', startedAt: turn.startedAt,
          permissionRequestIds: [], elicitationRequestIds: [],
        });
        const originalState = window.agenc.getState;
        window.agenc.getState = async () => {
          const snapshot = await originalState();
          const { active, vanished } = read();
          return { ...snapshot, sessions: snapshot.sessions.filter(session => !vanished.includes(session.sessionId)),
            activeTurns: active === null ? [] : [turnState(active)] };
        };
        window.agenc.transcript = async sessionId => {
          const backend = read();
          if (backend.transcriptFails) throw Error('Transcript unavailable');
          const entries = backend.entries.filter(entry => entry.sessionId === sessionId);
          // A protocol 1.0 or 1.1 daemon: role and text, and no message ids.
          if (backend.legacy) {
            return { schemaVersion: 1, sessionId,
              entries: entries.map((entry, index) => ({ id: 'legacy:' + sessionId + ':' + index, role: entry.role, text: entry.text })) };
          }
          // Like Core, a schema-2 snapshot names the turn it is running.
          const running = backend.active !== null && backend.active.sessionId === sessionId &&
            backend.active.turnId !== undefined;
          return { schemaVersion: 2, sessionId, runId: 'qa-run', historyEpoch: 'qa-epoch', asOfSequence: backend.sequence,
            ...(running ? { activeTurn: { turnId: backend.active.turnId } } : {}),
            entries: entries.map(({ sessionId: _sessionId, ...entry }) => entry) };
        };
        // Core takes the message: the turn gets Core's id and the user row is committed.
        const coreAdmit = operationId => {
          const backend = read();
          const active = backend.active;
          if (active === null || active.operationId !== operationId || active.turnId !== undefined) return;
          active.turnId = 'turn-' + operationId;
          backend.admitted.push({ content: active.content, clientMessageId: active.clientMessageId });
          const sequence = ++backend.sequence;
          backend.entries.push({ sessionId: active.sessionId, id: 'user-' + active.clientMessageId, role: 'user',
            text: active.content, eventId: 'qa-user-' + operationId, sequence,
            turnId: active.turnId, clientMessageId: active.clientMessageId });
          write(backend);
          // A legacy daemon reports neither Core's turn id nor a committed user row.
          if (backend.legacy) return;
          emit({ kind: 'turn-state', turn: turnState(active) });
          emit({ kind: 'turn-event', sessionId: active.sessionId, operationId, clientMessageId: active.clientMessageId,
            turnId: active.turnId, event: { type: 'user_message_committed', text: active.content,
              eventId: 'qa-user-' + operationId, sequence, turnId: active.turnId,
              messageId: 'user-' + active.clientMessageId, clientMessageId: active.clientMessageId } });
        };
        window.agenc.prompt = request => {
          const backend = read();
          // Whether the app had already saved this prompt as sent, under this
          // message id, at the moment it left the window.
          const saved = storedQueue(request.sessionId)?.sending;
          backend.calls.push({ content: request.content, clientMessageId: request.clientMessageId,
            sessionId: request.sessionId, imageAttachments: request.imageAttachments ?? [],
            savedFirst: saved?.clientMessageId === request.clientMessageId });
          // 'answer': Desktop reserves the turn and answers at once; Core takes it just after.
          // 'reserved': as 'answer', but Core takes it or fails it only when the test says.
          // 'lost': Core takes it, but no answer ever comes back to this window.
          // 'unanswered': the request never reaches Core and nothing answers.
          const admission = backend.admission.shift() ?? 'answer';
          if (admission === 'unanswered') { write(backend); return new Promise(() => {}); }
          if (backend.active !== null && backend.active.sessionId === request.sessionId) {
            write(backend);
            return Promise.resolve({ accepted: false, operationId: request.operationId, clientMessageId: request.clientMessageId,
              code: 'TURN_IN_PROGRESS', message: 'This session already has an active turn', activeOperationId: backend.active.operationId });
          }
          backend.active = { sessionId: request.sessionId, operationId: request.operationId,
            clientMessageId: request.clientMessageId, content: request.content, startedAt: new Date().toISOString() };
          write(backend);
          // The session's agent is gone: main reports it before Core takes anything.
          if (backend.dead.includes(request.sessionId)) {
            setTimeout(() => { if (read().active?.operationId === request.operationId) finish('dead'); }, 20);
          } else if (admission !== 'reserved') {
            setTimeout(() => coreAdmit(request.operationId), 20);
          }
          if (admission === 'lost') return new Promise(() => {});
          return Promise.resolve({ accepted: true, operationId: request.operationId,
            clientMessageId: request.clientMessageId, acceptedAt: new Date().toISOString() });
        };
        window.agenc.cancelTurn = async request => {
          const backend = read();
          backend.cancels.push(request.operationId);
          const active = backend.active;
          if (active === null || active.sessionId !== request.sessionId || active.operationId !== request.operationId) {
            write(backend);
            return { accepted: false, sessionId: request.sessionId, operationId: request.operationId,
              code: 'NO_ACTIVE_TURN', message: 'No active turn.' };
          }
          backend.active = null;
          write(backend);
          // A turn stopped before Core took its message ends without Core's turn id.
          setTimeout(() => emit({ kind: 'turn-result', sessionId: active.sessionId, operationId: active.operationId,
            clientMessageId: active.clientMessageId, ...(active.turnId !== undefined ? { turnId: active.turnId } : {}),
            result: { stopReason: 'stopped', exitCode: 130, finalMessage: '' } }), 30);
          return { accepted: true, sessionId: request.sessionId, operationId: request.operationId };
        };
        // Main creates the session; with holdCreate its answer never reaches this window.
        const originalCreate = window.agenc.createSession;
        window.agenc.createSession = options => {
          const backend = read();
          backend.creates += 1;
          const hold = backend.holdCreate;
          backend.holdCreate = false;
          write(backend);
          // Creating a session takes main and the daemon a moment.
          return hold ? new Promise(() => {})
            : new Promise(resolveCreate => setTimeout(resolveCreate, 150)).then(() => originalCreate(options));
        };
        // Ending a session ends the turn it was running.
        window.agenc.terminateSession = async sessionId => {
          const backend = read();
          backend.terminated.push(sessionId);
          const active = backend.active;
          if (active?.sessionId === sessionId) backend.active = null;
          write(backend);
          if (active?.sessionId === sessionId) {
            setTimeout(() => emit({ kind: 'turn-error', sessionId, operationId: active.operationId,
              clientMessageId: active.clientMessageId, ...(active.turnId !== undefined ? { turnId: active.turnId } : {}),
              code: 'PROMPT_FAILED', retryable: false, message: 'Session terminated' }), 30);
          }
        };
        const finish = outcome => {
          const reserved = read().active;
          if (reserved === null) throw Error('No active turn to end');
          // Desktop fails the send before Core ever takes the message, or finds
          // the session's agent gone for good.
          if (outcome === 'unsent' || outcome === 'dead') {
            const backend = read();
            backend.active = null;
            write(backend);
            emit({ kind: 'turn-error', sessionId: reserved.sessionId, operationId: reserved.operationId,
              clientMessageId: reserved.clientMessageId, code: 'PROMPT_FAILED', retryable: outcome === 'unsent',
              message: outcome === 'unsent' ? 'Core could not start the turn'
                : 'Agent agent-1 is no longer running (status: error)' });
            return;
          }
          coreAdmit(reserved.operationId);
          const backend = read();
          const active = backend.active;
          backend.active = null;
          // The turn ends while nobody is listening, as during a reload.
          if (outcome === 'quiet') {
            const sequence = ++backend.sequence;
            backend.entries.push({ sessionId: active.sessionId, id: 'answer-' + active.operationId, role: 'assistant',
              text: 'Answered: ' + active.content, eventId: 'qa-answer-' + active.operationId, sequence, turnId: active.turnId });
            write(backend);
            return;
          }
          if (outcome === 'failed') {
            write(backend);
            emit({ kind: 'turn-error', sessionId: active.sessionId, operationId: active.operationId,
              clientMessageId: active.clientMessageId, turnId: active.turnId, code: 'PROMPT_FAILED', retryable: true,
              message: 'Provider returned 503 Service Unavailable' });
            return;
          }
          const sequence = ++backend.sequence;
          const text = 'Answered: ' + active.content;
          backend.entries.push({ sessionId: active.sessionId, id: 'answer-' + active.operationId, role: 'assistant', text,
            eventId: 'qa-answer-' + active.operationId, sequence, turnId: active.turnId });
          write(backend);
          emit({ kind: 'turn-event', sessionId: active.sessionId, operationId: active.operationId,
            clientMessageId: active.clientMessageId, turnId: active.turnId,
            event: { type: 'message_committed', text, eventId: 'qa-answer-' + active.operationId, sequence,
              turnId: active.turnId, messageId: 'answer-' + active.operationId } });
          emit({ kind: 'turn-result', sessionId: active.sessionId, operationId: active.operationId,
            clientMessageId: active.clientMessageId, turnId: active.turnId,
            result: { stopReason: 'completed', exitCode: 0, finalMessage: text } });
        };
        const update = change => { const backend = read(); change(backend); write(backend); };
        window.qaQueue = {
          complete: () => finish('completed'),
          fail: () => finish('failed'),
          coreAdmit: () => { const active = read().active; if (active === null) throw Error('Nothing reserved'); coreAdmit(active.operationId); },
          coreFail: () => finish('unsent'),
          coreDead: () => finish('dead'),
          completeQuietly: () => finish('quiet'),
          markDead: sessionId => update(backend => { backend.dead.push(sessionId); }),
          holdNextCreate: () => update(backend => { backend.holdCreate = true; }),
          legacy: on => update(backend => { backend.legacy = on; }),
          // The daemon stops listing the session; a turn it had reserved there fails.
          vanish: async sessionId => {
            const backend = read();
            backend.vanished.push(sessionId);
            const active = backend.active;
            if (active?.sessionId === sessionId) backend.active = null;
            write(backend);
            const { sessions } = await window.agenc.getState();
            emit({ kind: 'sessions-updated', sessions });
            if (active?.sessionId === sessionId) {
              setTimeout(() => emit({ kind: 'turn-error', sessionId, operationId: active.operationId,
                clientMessageId: active.clientMessageId, code: 'PROMPT_FAILED', retryable: false,
                message: 'Unknown session ' + sessionId }), 30);
            }
          },
          // Stands for a queue this window saved before the reload that follows.
          seedQueue: (sessionId, items) => sessionStorage.setItem(QUEUE_KEY + ':' + sessionId, JSON.stringify({ queued: items })),
          admitNext: admission => update(backend => { backend.admission.push(admission); }),
          failTranscripts: fails => update(backend => { backend.transcriptFails = fails; }),
          failHandOffWrite: () => update(backend => { backend.failHandOffWrite = true; }),
          snapshot: () => {
            const backend = read();
            return {
              errors,
              active: document.querySelector('.session-item.active')?.dataset.sessionId ?? null,
              running: document.querySelector('.composer .send-btn')?.dataset.running === 'true',
              queued: [...document.querySelectorAll('.queue-row .queue-text')].map(element => element.textContent),
              rowActions: [...document.querySelectorAll('.queue-row .queue-steer')].map(element => element.textContent.trim()),
              paused: document.querySelector('.queue-paused-text')?.textContent.trim() ?? null,
              unsaved: document.querySelector('.queue-unsaved')?.textContent.trim() ?? null,
              creates: backend.creates,
              authorityFailed: !!document.querySelector('.session-authority-wait.error'),
              stored: Object.keys(sessionStorage).filter(key => key.startsWith(QUEUE_KEY))
                .flatMap(key => key === QUEUE_KEY ? Object.keys(JSON.parse(sessionStorage.getItem(key))) : [key.slice(QUEUE_KEY.length + 1)]),
              calls: backend.calls.map(call => call.content),
              callIds: backend.calls.map(call => call.clientMessageId),
              callSessions: backend.calls.map(call => call.sessionId),
              callImages: backend.calls.map(call => call.imageAttachments),
              savedFirst: backend.calls.filter(call => call.savedFirst).map(call => call.content),
              admitted: backend.admitted.map(call => call.content),
              cancels: backend.cancels.length,
              terminated: backend.terminated,
              reserved: backend.active?.content ?? null,
              coreActive: backend.active?.turnId !== undefined ? backend.active.content : null,
            };
          },
        };
        applyTheme(loadSettings());
        document.documentElement.classList.add('platform-mac');
        createRoot(document.getElementById('root')).render(React.createElement(App, { justOnboarded: true }));
      `,
      resolveDir: repoRoot, sourcefile: 'queued-prompts-harness.jsx', loader: 'jsx',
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
  await fs.writeFile(htmlPath, '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="'
    + file(join(directory, 'renderer.css')) + '"><link rel="stylesheet" href="'
    + file(join(repoRoot, 'src/renderer/styles.css')) + '"></head><body><div id="root"></div><script src="'
    + file(rendererPath) + '"></script></body></html>');
  return htmlPath;
}

async function runHarness() {
  assert.ok(electron, 'Run with Electron, or use --prepare-only to compile without opening a window.');
  const { app, BrowserWindow } = electron;
  app.commandLine.appendSwitch('disable-gpu');
  app.on('window-all-closed', () => {});
  let window;
  let completed = false;
  const finish = async (error) => {
    if (completed) return;
    completed = true;
    clearTimeout(deadline);
    if (error) console.error(error.stack || error);
    window?.destroy();
    // Vitest owns the profile and removes it after Chromium exits.
    try {
      if (!process.env.QUEUED_PROMPTS_DIRECTORY) {
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    } catch (cleanupError) { console.error('Harness profile cleanup failed:', cleanupError.message); }
    finally { app.exit(error ? 1 : 0); }
  };
  const deadline = setTimeout(() => void finish(new Error('Queued prompts harness timed out')), 50_000);
  try {
    const htmlPath = await prepareHarness();
    await app.whenReady();
    window = new BrowserWindow({ width: 1180, height: 820, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    const contents = window.webContents;
    contents.session.setPermissionRequestHandler((_owner, _permission, respond) => respond(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.webRequest.onBeforeRequest((details, respond) => {
      respond({ cancel: !['file:', 'data:', 'about:'].includes(new URL(details.url).protocol) });
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    const js = code => contents.executeJavaScript('(()=>{' + code + '})()', true);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const snapshot = () => js('return window.qaQueue.snapshot();');
    const until = async (code, label, timeout = 4500) => {
      const end = Date.now() + timeout;
      while (!await js('return ' + code)) {
        if (Date.now() >= end) throw Error('Missing ' + label + ': ' + JSON.stringify(await snapshot()));
        await pause(30);
      }
    };
    const click = selector => js('const element = document.querySelector(' + JSON.stringify(selector)
      + '); if (!element || element.disabled) throw Error("Missing enabled " + ' + JSON.stringify(selector) + '); element.click();');
    const type = value => js('const input = document.querySelector(".composer textarea");'
      + 'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,' + JSON.stringify(value) + ');'
      + 'input.dispatchEvent(new Event("input",{bubbles:true}));');
    const enter = () => js('document.querySelector(".composer textarea").dispatchEvent('
      + 'new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));');
    const submit = async text => {
      await type(text);
      await until('document.querySelector(".composer textarea").value === ' + JSON.stringify(text), 'typed ' + text);
      await enter();
      await until('document.querySelector(".composer textarea").value === ""', 'submitted ' + text);
    };
    const rowButton = (text, selector) => js('const row = [...document.querySelectorAll(".queue-row")]'
      + '.find(element => element.querySelector(".queue-text")?.textContent === ' + JSON.stringify(text) + ');'
      + 'const button = row?.querySelector(' + JSON.stringify(selector) + ');'
      + 'if (!button) throw Error("Missing queue row action"); button.click();');
    const openSession = async () => {
      await until('!!document.querySelector(".welcome") && document.querySelectorAll(".session-item").length === 2', 'app ready');
      await pause(80);
      if (await js('return document.querySelector(".app").classList.contains("sidebar-hidden");')) {
        await click('.sidebar-reveal');
        await until('!document.querySelector(".sidebar").inert', 'interactive sidebar');
      }
      await click('[data-session-id="mock-session-1"] .session-item-main');
      await until('window.qaQueue.snapshot().active === "mock-session-1" && !!document.querySelector(".composer textarea")', 'open session');
    };
    const reload = async ({ open = true } = {}) => {
      const loaded = new Promise(resolveLoad => contents.once('did-finish-load', resolveLoad));
      contents.reload();
      await loaded;
      if (open) await openSession();
      else await until('!!window.qaQueue', 'app loaded');
    };
    const queuedIs = expected => 'JSON.stringify(window.qaQueue.snapshot().queued) === ' + JSON.stringify(JSON.stringify(expected));
    const callsAre = count => 'window.qaQueue.snapshot().calls.length === ' + count;
    const coreRuns = text => 'window.qaQueue.snapshot().coreActive === ' + JSON.stringify(text);
    // Send one while the session is idle and wait until Core runs it.
    const startTurn = async (text, calls) => {
      await submit(text);
      await until(callsAre(calls) + ' && window.qaQueue.snapshot().running && ' + coreRuns(text), text + ' running');
    };

    await window.loadFile(htmlPath);
    await openSession();
    const result = {};

    if (scenario === 'reload') {
      await startTurn('First message', 1);
      for (const text of ['Second message', 'Third message', 'Fourth message']) await submit(text);
      await until(queuedIs(['Second message', 'Third message', 'Fourth message']), 'three queued prompts');

      await reload();
      await until('window.qaQueue.snapshot().running', 'the running turn after a reload');
      await pause(300);
      const afterReload = await snapshot();
      assert.deepEqual(afterReload.queued, ['Second message', 'Third message', 'Fourth message'],
        'the queue comes back in order after a renderer reload, got ' + JSON.stringify(afterReload.queued));
      assert.deepEqual(afterReload.calls, ['First message'], 'a reload sends nothing, got ' + JSON.stringify(afterReload.calls));
      result.afterReload = afterReload.queued;

      await rowButton('Third message', '.queue-act[title="Remove from the queue"]');
      await until(queuedIs(['Second message', 'Fourth message']), 'removal after a reload');
      await reload();
      await until('window.qaQueue.snapshot().running', 'the running turn after a second reload');
      await pause(300);
      const afterRemoval = await snapshot();
      assert.deepEqual(afterRemoval.queued, ['Second message', 'Fourth message'],
        'a removed prompt stays removed, got ' + JSON.stringify(afterRemoval.queued));

      await js('window.qaQueue.complete();');
      await until(callsAre(2) + ' && ' + queuedIs(['Fourth message']) + ' && ' + coreRuns('Second message'), 'first drain');
      await js('window.qaQueue.complete();');
      await until(callsAre(3) + ' && ' + queuedIs([]) + ' && ' + coreRuns('Fourth message'), 'second drain');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'drained queue');
      const drained = await snapshot();
      assert.deepEqual(drained.calls, ['First message', 'Second message', 'Fourth message']);
      assert.deepEqual(drained.admitted, drained.calls);
      result.drained = drained.admitted;

      // Core took the drained prompt, but the window reloaded before its
      // answer arrived. The prompt must neither come back nor go out again.
      await startTurn('Fifth message', 4);
      await submit('Sixth message');
      await until(queuedIs(['Sixth message']), 'sixth queued');
      await js('window.qaQueue.admitNext("lost");');
      await js('window.qaQueue.complete();');
      await until(callsAre(5) + ' && ' + coreRuns('Sixth message'), 'hand-off whose answer is lost');
      await reload();
      await until('window.qaQueue.snapshot().running', 'the admitted prompt running after a reload');
      await pause(400);
      const lostAnswer = await snapshot();
      assert.deepEqual(lostAnswer.queued, [], 'a prompt Core already took does not reappear, got ' + JSON.stringify(lostAnswer.queued));
      assert.equal(lostAnswer.calls.length, 5, 'a prompt Core already took is not sent again, got ' + JSON.stringify(lostAnswer.calls));
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'sixth turn complete');
      await pause(300);
      const afterLost = await snapshot();
      assert.deepEqual(afterLost.calls.filter(call => call === 'Sixth message'), ['Sixth message']);
      result.lostAnswer = { queued: lostAnswer.queued, sixthSends: afterLost.admitted.filter(call => call === 'Sixth message').length };

      // The request never reached Core and nothing answered before the reload.
      // It comes back and goes out once, under the identity it was sent with.
      await startTurn('Seventh message', 6);
      await submit('Eighth message');
      await until(queuedIs(['Eighth message']), 'eighth queued');
      await js('window.qaQueue.admitNext("unanswered");');
      await js('window.qaQueue.complete();');
      await until(callsAre(7) + ' && window.qaQueue.snapshot().reserved === null', 'unanswered hand-off');
      await reload();
      await until(callsAre(8) + ' && ' + coreRuns('Eighth message'), 'unanswered prompt resent after a reload');
      const resent = await snapshot();
      assert.deepEqual(resent.queued, []);
      assert.equal(resent.callIds[6], resent.callIds[7], 'the resend reuses the message identity Core deduplicates on');
      assert.deepEqual(resent.admitted.filter(call => call === 'Eighth message'), ['Eighth message']);
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'eighth turn complete');
      result.unanswered = { calls: resent.calls.filter(call => call === 'Eighth message').length,
        admitted: resent.admitted.filter(call => call === 'Eighth message').length };

      // Desktop reserved the turn and answered, but Core had not taken the
      // prompt when the window reloaded, and the send then failed. The prompt
      // comes back as a visible row, held, and goes out again only on Resume.
      await startTurn('Ninth message', 9);
      await submit('Tenth message');
      await until(queuedIs(['Tenth message']), 'tenth queued');
      await js('window.qaQueue.admitNext("reserved");');
      await js('window.qaQueue.complete();');
      await until(callsAre(10) + ' && window.qaQueue.snapshot().reserved === "Tenth message" && ' + coreRuns(null), 'hand-off Desktop reserved');
      await pause(200);
      await reload();
      await until('window.qaQueue.snapshot().running', 'the reserved turn after a reload');
      await pause(300);
      const onItsWay = await snapshot();
      assert.deepEqual(onItsWay.queued, [], 'a prompt still on its way stays out of the queue, got ' + JSON.stringify(onItsWay.queued));
      await js('window.qaQueue.coreFail();');
      await until('!window.qaQueue.snapshot().running', 'the failed send');
      await pause(400);
      const unsent = await snapshot();
      assert.deepEqual(unsent.queued, ['Tenth message'],
        'a prompt that never reached Core comes back as a visible row, got ' + JSON.stringify(unsent.queued));
      assert.equal(unsent.paused, 'Paused. The first message was not sent.', 'the queue says why it is held, got ' + JSON.stringify(unsent.paused));
      assert.equal(unsent.calls.length, 10, 'nothing goes out on its own after a failed send');
      await click('.queue-resume');
      await until(callsAre(11) + ' && ' + coreRuns('Tenth message') + ' && ' + queuedIs([]), 'the returned prompt sent again');
      const again = await snapshot();
      assert.equal(again.callIds[9], again.callIds[10], 'the returned prompt keeps the message id it was sent under');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'tenth turn complete');
      result.unsent = { queued: unsent.queued, paused: unsent.paused, tenthSends: again.admitted.filter(call => call === 'Tenth message').length };

      // The same window, but Core takes the prompt after the reload.
      await startTurn('Eleventh message', 12);
      await submit('Twelfth message');
      await until(queuedIs(['Twelfth message']), 'twelfth queued');
      await js('window.qaQueue.admitNext("reserved");');
      await js('window.qaQueue.complete();');
      await until(callsAre(13) + ' && window.qaQueue.snapshot().reserved === "Twelfth message"', 'second reserved hand-off');
      await pause(200);
      await reload();
      await until('window.qaQueue.snapshot().running', 'the second reserved turn after a reload');
      await js('window.qaQueue.coreAdmit();');
      await until(coreRuns('Twelfth message'), 'Core takes it after the reload');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'twelfth turn complete');
      await pause(400);
      const taken = await snapshot();
      assert.deepEqual(taken.queued, [], 'a prompt Core took after the reload does not come back, got ' + JSON.stringify(taken.queued));
      assert.equal(taken.calls.length, 13, 'a prompt Core took after the reload is not sent again');

      const final = await snapshot();
      assert.deepEqual(final.admitted, ['First message', 'Second message', 'Fourth message', 'Fifth message',
        'Sixth message', 'Seventh message', 'Eighth message', 'Ninth message', 'Tenth message',
        'Eleventh message', 'Twelfth message'], 'Core ran every prompt exactly once, in order');
      const fromQueue = call => ['Second message', 'Fourth message', 'Sixth message', 'Eighth message',
        'Tenth message', 'Twelfth message'].includes(call);
      assert.deepEqual(final.savedFirst.filter(fromQueue), final.calls.filter(fromQueue),
        'every drained prompt was saved as sent before it went out');
      assert.deepEqual(final.errors, []);
      result.savedBeforeSend = final.savedFirst.filter(fromQueue);
      result.admitted = final.admitted;
    } else if (scenario === 'stop') {
      await startTurn('First message', 1);
      await submit('Second message');
      await submit('Third message');
      await until(queuedIs(['Second message', 'Third message']), 'two queued prompts');

      await click('.composer .send-btn[data-action="stop"]');
      await until('window.qaQueue.snapshot().cancels === 1', 'stop request');
      await pause(500);
      const stopped = await snapshot();
      assert.deepEqual(stopped.calls, ['First message'], 'Stop does not send the queued prompts, got ' + JSON.stringify(stopped.calls));
      assert.equal(stopped.running, false, 'the stopped turn ended');
      assert.deepEqual(stopped.queued, ['Second message', 'Third message'],
        'the queued prompts stay after Stop, got ' + JSON.stringify(stopped.queued));
      assert.equal(stopped.paused, 'Paused after stop.', 'a paused queue says so, got ' + JSON.stringify(stopped.paused));
      assert.deepEqual(stopped.rowActions, ['Send', 'Send'], 'rows send now instead of steering a stopped turn');
      result.stopped = { calls: stopped.calls, queued: stopped.queued, paused: stopped.paused };

      await reload();
      await pause(500);
      const reloaded = await snapshot();
      assert.deepEqual(reloaded.calls, ['First message'], 'a reload does not release a paused queue, got ' + JSON.stringify(reloaded.calls));
      assert.deepEqual(reloaded.queued, ['Second message', 'Third message']);
      assert.equal(reloaded.paused, 'Paused after stop.');

      await click('.queue-resume');
      await until(callsAre(2) + ' && ' + queuedIs(['Third message']) + ' && window.qaQueue.snapshot().running', 'resumed queue');
      assert.equal((await snapshot()).paused, null);
      // A turn that ends normally keeps draining.
      await js('window.qaQueue.complete();');
      await until(callsAre(3) + ' && ' + queuedIs([]) + ' && window.qaQueue.snapshot().running', 'normal drain after resume');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'drained after resume');
      result.resumed = (await snapshot()).calls;

      // Steer still stops the turn and sends the steered prompt, then the rest drain.
      await startTurn('Fourth message', 4);
      await submit('Fifth message');
      await submit('Sixth message');
      await until(queuedIs(['Fifth message', 'Sixth message']), 'queue before steering');
      assert.deepEqual((await snapshot()).rowActions, ['Steer', 'Steer']);
      await rowButton('Sixth message', '.queue-steer');
      await until(callsAre(5) + ' && ' + queuedIs(['Fifth message']) + ' && ' + coreRuns('Sixth message'), 'steered prompt sent after the abort');
      assert.equal((await snapshot()).paused, null, 'Steer does not pause the queue');
      await js('window.qaQueue.complete();');
      await until(callsAre(6) + ' && ' + queuedIs([]), 'drain after steering');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'drained after steering');
      result.steered = (await snapshot()).calls.slice(3);

      // Submitting again after Stop resumes the queue in order.
      await startTurn('Seventh message', 7);
      await submit('Eighth message');
      await until(queuedIs(['Eighth message']), 'eighth queued');
      await click('.composer .send-btn[data-action="stop"]');
      await until('window.qaQueue.snapshot().cancels === 3', 'second stop request');
      await pause(400);
      const secondStop = await snapshot();
      assert.equal(secondStop.calls.length, 7, 'the second Stop holds the queue too, got ' + JSON.stringify(secondStop.calls));
      assert.equal(secondStop.running, false);
      await submit('Ninth message');
      await until(callsAre(8) + ' && ' + queuedIs(['Ninth message']) + ' && window.qaQueue.snapshot().running', 'submitting again resumes');
      await js('window.qaQueue.complete();');
      await until(callsAre(9) + ' && ' + queuedIs([]), 'submitted prompt follows');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'drained after submitting again');
      result.submittedAgain = (await snapshot()).calls.slice(6);

      // A turn that fails keeps today's behavior: the next prompt goes out.
      await startTurn('Tenth message', 10);
      await submit('Eleventh message');
      await until(queuedIs(['Eleventh message']), 'eleventh queued');
      await js('window.qaQueue.fail();');
      await until(callsAre(11) + ' && ' + queuedIs([]) + ' && window.qaQueue.snapshot().running', 'drain after a failed turn');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'drained after a failure');
      result.afterFailure = (await snapshot()).calls.slice(9);

      // A row's Send in a held queue sends that one now, and the rest follow.
      await startTurn('Twelfth message', 12);
      await submit('Thirteenth message');
      await submit('Fourteenth message');
      await until(queuedIs(['Thirteenth message', 'Fourteenth message']), 'queue before the third stop');
      await click('.composer .send-btn[data-action="stop"]');
      await until('window.qaQueue.snapshot().cancels === 4 && !window.qaQueue.snapshot().running', 'third stop');
      await pause(300);
      assert.equal((await snapshot()).calls.length, 12, 'the third Stop holds the queue');
      await rowButton('Fourteenth message', '.queue-steer');
      await until(callsAre(13) + ' && ' + queuedIs(['Thirteenth message']) + ' && window.qaQueue.snapshot().running', 'row Send in a held queue');
      assert.equal((await snapshot()).paused, null, 'sending one lets the queue go on');
      await js('window.qaQueue.complete();');
      await until(callsAre(14) + ' && ' + queuedIs([]), 'the rest follow a row Send');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'drained after a row Send');
      result.rowSend = (await snapshot()).calls.slice(11);

      // Stop while the drained prompt is still on its way to Core: it never
      // arrived, so it comes back to the queue, held.
      await startTurn('Fifteenth message', 15);
      await submit('Sixteenth message');
      await until(queuedIs(['Sixteenth message']), 'sixteenth queued');
      await js('window.qaQueue.admitNext("reserved");');
      await js('window.qaQueue.complete();');
      await until(callsAre(16) + ' && window.qaQueue.snapshot().reserved === "Sixteenth message" && window.qaQueue.snapshot().running', 'reserved hand-off before the stop');
      await click('.composer .send-btn[data-action="stop"]');
      await until('window.qaQueue.snapshot().cancels === 5 && !window.qaQueue.snapshot().running', 'stop before Core took it');
      await pause(400);
      const stoppedOnItsWay = await snapshot();
      assert.deepEqual(stoppedOnItsWay.queued, ['Sixteenth message'],
        'a prompt stopped before Core took it comes back, got ' + JSON.stringify(stoppedOnItsWay.queued));
      assert.equal(stoppedOnItsWay.paused, 'Paused after stop.');
      assert.equal(stoppedOnItsWay.calls.length, 16, 'and does not go out on its own');
      await click('.queue-resume');
      await until(callsAre(17) + ' && ' + coreRuns('Sixteenth message'), 'the stopped prompt resumed');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'sixteenth turn complete');
      result.stoppedOnItsWay = { queued: stoppedOnItsWay.queued, paused: stoppedOnItsWay.paused };

      // Steer while the drained prompt is still on its way: the steered one
      // goes first and the other follows it.
      await startTurn('Seventeenth message', 18);
      await submit('Eighteenth message');
      await submit('Nineteenth message');
      await until(queuedIs(['Eighteenth message', 'Nineteenth message']), 'queue before the early steer');
      await js('window.qaQueue.admitNext("reserved");');
      await js('window.qaQueue.complete();');
      await until(callsAre(19) + ' && window.qaQueue.snapshot().reserved === "Eighteenth message" && ' + queuedIs(['Nineteenth message']), 'reserved hand-off before the steer');
      await rowButton('Nineteenth message', '.queue-steer');
      await until(callsAre(20) + ' && ' + coreRuns('Nineteenth message') + ' && ' + queuedIs(['Eighteenth message']), 'early steer sends its prompt first');
      assert.equal((await snapshot()).paused, null, 'an early steer does not hold the queue');
      await js('window.qaQueue.complete();');
      await until(callsAre(21) + ' && ' + coreRuns('Eighteenth message') + ' && ' + queuedIs([]), 'the stopped prompt follows the steered one');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'drained after the early steer');
      const final = await snapshot();
      assert.equal(final.callIds[18], final.callIds[20], 'the stopped prompt goes out again under its own id');
      assert.deepEqual(final.errors, []);
      result.earlySteer = final.calls.slice(17);
      result.admitted = final.admitted.length === new Set(final.admitted).size;
    } else if (scenario === 'storage') {
      // Storage is full when the hand-off is written, and the admission
      // answer never arrives. Nothing stale may be left behind that a reload
      // would send a second time.
      await startTurn('First message', 1);
      await submit('Second message');
      await until(queuedIs(['Second message']), 'second queued');
      await js('window.qaQueue.failHandOffWrite();');
      await js('window.qaQueue.admitNext("reserved");');
      await js('window.qaQueue.complete();');
      await until(callsAre(2) + ' && window.qaQueue.snapshot().reserved === "Second message"', 'hand-off whose write failed');
      await pause(300);
      // The only prompt is on its way, with no row left in the queue: the
      // session lives in memory only, and says so all the same.
      const inFlight = await snapshot();
      assert.deepEqual(inFlight.queued, []);
      assert.equal(inFlight.unsaved, 'These messages will not survive a reload.',
        'an unsaved queue says so while its only prompt is in flight, got ' + JSON.stringify(inFlight.unsaved));
      await js('window.qaQueue.coreAdmit();');
      await until(coreRuns('Second message'), 'Core takes the second message');
      await submit('Third message');
      await until(queuedIs(['Third message']), 'third queued after the failed write');
      const unsaved = await snapshot();
      assert.equal(unsaved.unsaved, 'These messages will not survive a reload.',
        'a queue that can no longer be saved says so, got ' + JSON.stringify(unsaved.unsaved));
      await reload();
      await until('window.qaQueue.snapshot().running', 'the running turn after a reload');
      await pause(400);
      const afterReload = await snapshot();
      assert.deepEqual(afterReload.queued, [], 'a failed write never brings a sent prompt back, got ' + JSON.stringify(afterReload.queued));
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'second turn complete');
      await pause(400);
      const final = await snapshot();
      assert.deepEqual(final.calls, ['First message', 'Second message'], 'nothing is sent twice, got ' + JSON.stringify(final.calls));
      assert.deepEqual(final.errors, []);
      result.storage = { inFlight: inFlight.unsaved, unsaved: unsaved.unsaved, afterReload: afterReload.queued, calls: final.calls };
    } else if (scenario === 'hydration') {
      // A prompt was sent just before a reload, with no answer, and its
      // conversation cannot be read after the reload.
      await startTurn('First message', 1);
      await submit('Second message');
      await until(queuedIs(['Second message']), 'second queued');
      await js('window.qaQueue.admitNext("unanswered");');
      await js('window.qaQueue.complete();');
      await until(callsAre(2) + ' && window.qaQueue.snapshot().reserved === null', 'unanswered hand-off');
      await js('window.qaQueue.failTranscripts(true);');
      await reload();
      const end = Date.now() + 8000;
      while (Date.now() < end && !(await snapshot()).authorityFailed) await pause(100);
      await pause(300);
      const unreadable = await snapshot();
      assert.deepEqual(unreadable.queued, ['Second message'],
        'a prompt that cannot be checked comes back as a visible row, got ' + JSON.stringify(unreadable.queued));
      assert.equal(unreadable.paused, 'Paused. The first message may not have been sent.');
      assert.equal(unreadable.calls.length, 2, 'it is not sent on its own');
      await js('window.qaQueue.failTranscripts(false);');
      await js('[...document.querySelectorAll(".session-authority-wait button")].find(button => button.textContent.trim() === "Retry").click();');
      await until('!window.qaQueue.snapshot().authorityFailed', 'the conversation read again');
      await pause(300);
      assert.deepEqual((await snapshot()).queued, ['Second message'], 'still held until the user sends it');
      await click('.queue-resume');
      await until(callsAre(3) + ' && ' + coreRuns('Second message'), 'the held prompt sent');
      const resent = await snapshot();
      assert.equal(resent.callIds[1], resent.callIds[2], 'it goes out under the message id it was first sent with');
      await js('window.qaQueue.complete();');
      await until('!window.qaQueue.snapshot().running', 'second turn complete');
      const final = await snapshot();
      assert.deepEqual(final.admitted, ['First message', 'Second message']);
      assert.deepEqual(final.errors, []);
      result.hydration = { queued: unreadable.queued, paused: unreadable.paused, admitted: final.admitted };
    } else if (scenario === 'dead') {
      // The drained prompt finds the session's agent gone before Core took it.
      // The app's recovery carries it into a fresh session, as it always has;
      // no copy of it may stay behind in the old queue to go out again.
      await startTurn('First message', 1);
      await submit('Second message');
      await until(queuedIs(['Second message']), 'second queued');
      await js('window.qaQueue.admitNext("reserved");');
      await js('window.qaQueue.complete();');
      await until(callsAre(2) + ' && window.qaQueue.snapshot().reserved === "Second message"', 'reserved hand-off');
      await js('window.qaQueue.coreDead();');
      await until('window.qaQueue.snapshot().active !== "mock-session-1"', 'the fresh session the recovery opens');
      await pause(500);
      const recovered = await snapshot();
      assert.deepEqual(recovered.stored.filter(id => id === 'mock-session-1'), [],
        'the dead session keeps no copy of the prompt its recovery took, got ' + JSON.stringify(recovered.stored));
      assert.deepEqual(recovered.errors, []);
      await until('window.qaQueue.snapshot().admitted.includes("Second message")', 'the prompt in the fresh session');
      result.dead = { oldSessionStored: recovered.stored.includes('mock-session-1'),
        admitted: (await snapshot()).admitted };
    } else if (scenario === 'recovery') {
      // The recovery is carrying the prompt into a replacement session when
      // the window reloads: the replacement was asked for, but its answer
      // never arrives. The prompt must neither be lost nor go out twice.
      await startTurn('First message', 1);
      await submit('Second message');
      await until(queuedIs(['Second message']), 'second queued');
      await js('window.qaQueue.markDead("mock-session-1");');
      await js('window.qaQueue.holdNextCreate();');
      await js('window.qaQueue.complete();');
      await until('window.qaQueue.snapshot().creates === 1', 'the replacement the recovery asked for');
      await pause(200);
      // The app picks the saved hand-off up on its own; nothing is opened.
      await reload({ open: false });
      const end = Date.now() + 6000;
      while (Date.now() < end && !(await snapshot()).admitted.includes('Second message')) await pause(100);
      await pause(300);
      const carried = await snapshot();
      assert.deepEqual(carried.admitted.filter(call => call === 'Second message'), ['Second message'],
        'a prompt the recovery was carrying survives a reload and goes out once, got ' + JSON.stringify(carried.admitted));
      assert.deepEqual(carried.stored.filter(id => id === 'mock-session-1'), [], 'the dead session keeps no copy');
      assert.deepEqual(carried.errors, []);
      result.recovery = { admitted: carried.admitted, creates: carried.creates };
    } else if (scenario === 'vanish') {
      // An image prompt from the queue is on its way when the daemon stops
      // listing the session. The recovery that notices it is carrying the
      // prompt to a replacement when the window reloads.
      await startTurn('First message', 1);
      const image = '/home/demo/projects/agenc-desktop/diagram.png';
      await js('window.qaQueue.seedQueue("mock-session-1", ' + JSON.stringify([{
        id: 'image-1', text: 'Explain this\n\n![attachment](' + image + ')', imageAttachments: [image] }]) + ');');
      await reload();
      await until(queuedIs(['Explain this\n\n![attachment](' + image + ')']), 'the saved image prompt');
      await js('window.qaQueue.admitNext("reserved");');
      await js('window.qaQueue.complete();');
      await until(callsAre(2) + ' && window.qaQueue.snapshot().reserved !== null', 'image prompt on its way');
      await js('window.qaQueue.holdNextCreate();');
      await js('window.qaQueue.vanish("mock-session-1");');
      await until('window.qaQueue.snapshot().creates === 1', 'the replacement the recovery asked for');
      await pause(200);
      await reload({ open: false });
      const end = Date.now() + 6000;
      while (Date.now() < end && (await snapshot()).admitted.length < 2) await pause(100);
      await pause(400);
      const recovered = await snapshot();
      const sent = recovered.calls.map((content, index) => ({ content, session: recovered.callSessions[index],
        images: recovered.callImages[index] })).filter(call => call.content.startsWith('Explain this'));
      assert.deepEqual(recovered.admitted.filter(call => call.startsWith('Explain this')).length, 1,
        'the vanished session\'s prompt goes out once, in a replacement, got ' + JSON.stringify(recovered.admitted));
      const last = sent[sent.length - 1];
      assert.notEqual(last?.session, 'mock-session-1', 'the prompt left the vanished session');
      assert.deepEqual(last?.images, [image], 'the prompt keeps its image, got ' + JSON.stringify(last?.images));
      assert.deepEqual(recovered.stored.filter(id => id === 'mock-session-1'), [], 'the vanished session keeps no copy');
      assert.deepEqual(recovered.errors, []);
      result.vanish = { sends: sent.length, admitted: recovered.admitted.length, images: last?.images ?? null };
    } else if (scenario === 'legacy') {
      // A protocol 1.0 or 1.1 daemon: its transcript carries no message ids
      // and it does not deduplicate. The drained prompt's turn finished while
      // the window reloaded, so nothing in reach can say whether it arrived.
      await js('window.qaQueue.legacy(true);');
      await reload();
      await startTurn('First message', 1);
      await submit('Second message');
      await until(queuedIs(['Second message']), 'second queued');
      await js('window.qaQueue.admitNext("lost");');
      await js('window.qaQueue.complete();');
      await until(callsAre(2) + ' && ' + coreRuns('Second message'), 'hand-off to a legacy daemon');
      await js('window.qaQueue.completeQuietly();');
      await reload();
      await pause(800);
      const unconfirmed = await snapshot();
      assert.deepEqual(unconfirmed.calls, ['First message', 'Second message'],
        'a legacy daemon never gets a prompt twice, got ' + JSON.stringify(unconfirmed.calls));
      assert.deepEqual(unconfirmed.queued, ['Second message'], 'the prompt comes back as a visible row, got ' + JSON.stringify(unconfirmed.queued));
      assert.equal(unconfirmed.paused, 'Paused. The first message may not have been sent.');
      assert.deepEqual(unconfirmed.errors, []);
      result.legacy = { calls: unconfirmed.calls, queued: unconfirmed.queued, paused: unconfirmed.paused };
    } else if (scenario === 'delete') {
      // Deleting a session that is working with prompts queued behind it.
      await startTurn('First message', 1);
      await submit('Second message');
      await until(queuedIs(['Second message']) + ' && window.qaQueue.snapshot().stored.includes("mock-session-1")', 'second queued and saved');
      const askToDelete = async selector => {
        await click(selector);
        await until('!!document.querySelector(".session-menu-action.danger")', 'session menu');
        await click('.session-menu-action.danger');
        await until('!!document.querySelector("dialog.routine-confirm[open]")', 'delete confirmation');
        const question = await js('return document.querySelector("dialog.routine-confirm p").textContent');
        assert.ok(question.includes('Queue conversation') && question.includes('running turn will stop'), question);
        assert.equal(await js('return document.activeElement.textContent'), 'Keep');
        assert.deepEqual((await snapshot()).terminated, []);
        assert.deepEqual((await snapshot()).queued, ['Second message']);
      };
      await askToDelete('.session-header-menu-btn');
      await click('dialog.routine-confirm .routine-button:not(.routine-delete)');
      await until('document.activeElement.matches(".session-header-menu-btn")', 'focus back on header menu');
      await askToDelete('[data-session-id="mock-session-1"] .session-menu-btn');
      await click('dialog.routine-confirm .routine-delete');
      await until('window.qaQueue.snapshot().terminated.includes("mock-session-1")', 'session terminated');
      await pause(500);
      const deleted = await snapshot();
      assert.deepEqual(deleted.calls, ['First message'], 'nothing more goes into a deleted session, got ' + JSON.stringify(deleted.calls));
      assert.deepEqual(deleted.stored, [], 'a deleted session keeps no saved queue, got ' + JSON.stringify(deleted.stored));
      assert.deepEqual(deleted.errors, []);
      result.deleted = { calls: deleted.calls, stored: deleted.stored };
    } else {
      throw Error('Unknown scenario ' + scenario);
    }

    await new Promise(resolveWrite => process.stdout.write('QUEUED_PROMPTS_RESULT:' + JSON.stringify(result) + '\n', resolveWrite));
    await finish();
  } catch (error) { await finish(error); }
}

if (process.argv.includes('--prepare-only')) {
  void prepareHarness().then(() => console.log('PASS: actual App queue regression bundle compiles; no window, Core or network.'))
    .finally(() => fs.rm(directory, { recursive: true, force: true }))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else { void runHarness(); }
