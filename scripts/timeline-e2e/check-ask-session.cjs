// Run Electron against a built renderer, with a fresh profile and the test bridge.
const { app, BrowserWindow } = require('electron');
const { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join, dirname } = require('node:path');
app.setPath('userData', mkdtempSync(join(tmpdir(), 'desktop-ask-session-')));
app.disableHardwareAcceleration();
const { build } = require('esbuild');
const assert = require('node:assert/strict');
const [html, captures] = process.argv.slice(-2).map(p => resolve(p));
const failures = [];
const sleep = ms => new Promise(done => setTimeout(done, ms));
const watchdog = setTimeout(() => { console.error("Ask check timed out"); app.exit(1); }, 120000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, frame: false, width: 1024, height: 700,
    webPreferences: { sandbox: true, contextIsolation: true, offscreen: true, backgroundThrottling: false } });
  const contents = win.webContents;
  const js = body => contents.executeJavaScript('(() => {' + body + '})()', true);
  const until = async expr => {
    for (let i = 0; i < 150; i++) { if (await js('return ' + expr)) return; await sleep(40); }
    throw Error('Missing ' + expr + ': ' + await js('return document.body.innerText.slice(-600)'));
  };
  const key = async (key, code, keyCode) => {
    for (const type of ['keyDown','keyUp']) await contents.debugger.sendCommand('Input.dispatchKeyEvent',
      { type, key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
    await sleep(60);
  };
  const clickOption = async (index) => {
    const point = await js(`const r = document.querySelectorAll('.tl-ask-panel .perm-choice')[${index}].getBoundingClientRect();
      return { x: Math.round(r.right - 12), y: Math.round(r.y + r.height / 2) };`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  };
  async function captureThemes(dir, name, width) {
    for (const theme of ['light','dark','glass']) {
      await js('document.documentElement.classList.toggle("theme-dark",' + (theme !== 'light') + ');document.documentElement.classList.toggle("theme-glass",' + (theme === 'glass') + ')');
      await sleep(220);
      const shot = await contents.capturePage();
      assert.equal(shot.isEmpty(), false);
      writeFileSync(join(dir, name + '-' + width + '-' + theme + '.png'), shot.toPNG());
    }
  }
  function check(problem, state, ok) {
    if (!ok) { failures.push({problem, state}); console.error('B4 #' + problem, JSON.stringify(state)); }
  }
  try {
    const wrapper = mkdtempSync(join(tmpdir(), 'desktop-ask-renderer-'));
    await build({ entryPoints: [join(__dirname, 'ask-session-fixture.ts')], bundle: true, outfile: join(wrapper, 'bridge.js'),
      platform: 'browser', format: 'iife', loader: { '.svg': 'dataurl', '.png': 'dataurl' }, define: { 'process.env.NODE_ENV': '"test"' } });
    symlinkSync(join(dirname(html), 'assets'), join(wrapper, 'assets'), 'dir');
    writeFileSync(join(wrapper, 'index.html'), readFileSync(html, 'utf8').replace('<script type="module"', '<script src="./bridge.js"></script><script type="module"'));
    contents.on('console-message', (_event, level, message) => { if (level >= 3) console.error(message.slice(0,300)); });
    await win.loadURL("about:blank");
    contents.debugger.attach();
    contents.session.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !/^(file|data|about|blob):/.test(details.url) }));
    for (const [width, height] of [[1024,700], [1440,900]]) {
      win.setContentSize(width, height);
      for (const scene of ['core','claude','codex','question','two-questions','elicitation','plan','delegate','claude-question']) {
        console.log("Checking", width, scene);
        await win.loadFile(join(wrapper, "index.html"), { query: { timeline: '1', outsideAgents: '1', scene, theme: 'light' } });
        await until('window.b4 && document.querySelector(\'[data-session-id="\' + b4.sessionId + \'"] .session-item-main\')');
        await js('document.querySelector(\'[data-session-id="\' + b4.sessionId + \'"] .session-item-main\').click()');
        await until('document.querySelector(".session-meta") && !document.querySelector(".session-opening")');
        await sleep(200);
        await js('b4.open()');
        await until('document.querySelector(".tl-ask")');
        await sleep(400);
        if (scene === 'claude-question') {
          win.setContentSize(960, 600);
          await js(`return window.agenc.marketCall('market.post', { agentId: 'agent_1', request: 'Write a report.',
            reward: { usdCents: 300 }, contestEntries: 4, acceptance: Array.from({ length: 8 }, (_, i) => 'Include section ' + (i + 1) + ' of the outline.') });`);
          await until('document.querySelector(".market-toast")');
          await sleep(250);
          await clickOption(1);
          const replies = await js('return b4.responses');
          check('Claude Code question', replies, replies.length === 1 && replies[0].behavior === 'allow' &&
            replies[0].askUserQuestionInput?.answers?.['Which color theme should the cart use?'] === 'Dark');
          win.setContentSize(width, height);
          continue;
        }
        const question = ['question','two-questions','elicitation'].includes(scene);
        const dir = join(captures, {core:'04-coding',claude:'05-approval',codex:'05-approval',question:'06-question','two-questions':'06-question',elicitation:'06-question',plan:'07-plan', delegate:'12-delegate'}[scene]);
        mkdirSync(dir, {recursive:true});
        if (!question) await js('document.querySelector(".tl-ask")?.scrollIntoView({block:"end"})');
        await captureThemes(dir, scene, width);
        const state = await js(`
          const card = document.querySelector('.tl-ask-panel') || document.querySelector('.tl-ask');
          const answer = document.querySelector('.msg-assistant');
          const rect = el => el && [el.getBoundingClientRect().left,el.getBoundingClientRect().right].map(Math.round);
          return { text:[...card.querySelectorAll("h2,.permission-request-summary,.diff-path,.permission-request-reason,.plan-sheet-file,.perm-choice-hint,.permission-request-write-status")].map(e=>e.innerText).join(" "), cards:document.querySelectorAll('.tl-ask').length, focus:card.contains(document.activeElement),
            rect:rect(card), answer:rect(answer), todo:!!document.querySelector('.todo-card'), plan:!!document.querySelector('.tl-plan, [data-timeline="plan"]'),
            nested:document.querySelector('.plan-sheet-body') && getComputedStyle(document.querySelector('.plan-sheet-body')).overflowY,
            choices:[...card.querySelectorAll('.permission-decision')].map(b=>b.innerText) };`);
        if (scene === 'core') {
          check(6,state,state.plan && !state.todo);
          check(8,state,!state.text.includes('requested permissions'));
          // Core's grant for an Edit naming its file covers that file (coreSessionGrant.ts).
          check(9,state,state.choices.includes('Allow this file for this chat'));
        }
        if (scene === 'delegate') {
          check(9, state, state.choices.includes('Allow for this chat') && state.text.includes('Write targets unknown'));
        }
        if (['core','claude','codex'].includes(scene)) check(10,state,!state.text.includes('/home/demo') && state.text.includes('src/cart'));
        if (['core', 'claude', 'codex', 'delegate'].includes(scene)) {
          const clickable = await js(`return [...document.querySelectorAll(".tl-ask .permission-decision")].every(button => {
            const rect = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          });`);
          check(6, {scene, width, clickable}, clickable);
          await js(`document.querySelector(".tl-ask .permission-decision[data-permission-choice='2']")?.click();`);
          const decision = await js("return b4.responses[0]");
          check(9, {scene, decision}, decision?.behavior === "allow" && decision.scope === "session");
        }
        if (question || scene === 'core') check(41,state,state.answer && state.rect.every((v,i)=>Math.abs(v-state.answer[i])<=2));
        if (question) {
          check(11,state,state.cards===1 && !state.text.includes('Answer below'));
          check(12,state,state.focus);
          await key('2','Digit2',50);
          if (scene === 'two-questions') {
            // The second step replaces the first step's buttons: the keyboard must stay in the card.
            await sleep(150);
            const stepFocus = await js('return !!document.activeElement.closest(".tl-ask-panel") && document.activeElement.matches(".perm-choice")');
            check(12,{scene, stepFocus},stepFocus);
            await key('1','Digit1',49);
            const both = await js('return b4.responses[0]?.askUserQuestionInput?.answers');
            check(12,{scene, both},both?.['Which color theme should the cart use?'] === 'Dark' && both?.['Which size should the cart use?'] === 'Small');
            continue;
          }
          if (scene === 'elicitation') {
            const picked = await js('return document.querySelector(".tl-ask-panel .perm-choice.picked")?.innerText');
            const focusedChoice = await js('return document.activeElement.matches(".perm-choice.picked")');
            check(12,{picked, focusedChoice},picked?.includes('Dark') && focusedChoice);
            await captureThemes(dir, 'after-key2', width);
            // Continue using only the keyboard through the form's Send button.
            for (let i=0;i<10 && !await js('return document.activeElement.matches(".ask-send")');i++) await key('Tab','Tab',9);
            const submitFocused = await js('return document.activeElement.matches(".ask-send")');
            check(12,{submitFocused, active:await js('return document.activeElement.outerHTML.slice(0,160)')}, submitFocused);
            if (submitFocused) await key(' ', 'Space', 32);
          }
          const response = await js('return b4.responses[0]');
          check(12,{scene, action:"answer", response},scene === 'question' ? response?.askUserQuestionInput?.answers?.['Which color theme should the cart use?'] === 'Dark' : response?.answers?.color === 'Dark');
          if (response) {
            await js('b4.open("another-question")'); await until('document.querySelector(".tl-ask-panel")');
            await key('Escape','Escape',27);
            const skipped = await js('return b4.responses[1]');
            check(12,{scene, action:"skip", skipped},scene === 'question' ? skipped?.behavior === 'deny' : skipped?.answers?.color === '');
          }
        }
        if (scene === 'plan') {
          check(22,state,state.nested==='visible' && !state.text.includes('frost-grove') && !state.text.includes('Leaves plan mode'));
          await js(`[...document.querySelectorAll('.tl-ask button')].find(b=>b.textContent.trim()==='Keep planning')?.click();return true`);
          await sleep(100);
          const field = await js('return !!document.querySelector(".tl-ask textarea")');
          check(22,{field},field);
          if (field) {
            await contents.debugger.sendCommand('Input.insertText',{text:'Cover negative quantities.'});
            await js('document.querySelector(".tl-ask .ask-send").click()');
            check(22,{response:await js('return b4.responses[0]')}, await js('return b4.responses[0]?.exitPlan?.feedback === "Cover negative quantities."'));
          }
        }
      }
    }
    assert.equal(failures.length,0, 'B4 scene regressions');
    console.log('Passed ask scenes at both sizes and the Claude Code pointer check with a Market card open.');
  } catch (e) { console.error(e); process.exitCode=1; }
  finally { clearTimeout(watchdog); win.destroy(); app.exit(process.exitCode || 0); }
});
