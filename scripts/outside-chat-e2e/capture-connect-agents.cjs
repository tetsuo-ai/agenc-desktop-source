// Captures "Connect your agent" with every agent it offers (all the registry knows but a retired one),
// against the Market preview's mock (no wallet, no CLI runs).
// Start the preview first:  npm run dev:market-preview
// Then:  electron scripts/outside-chat-e2e/capture-connect-agents.cjs <captures folder>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const { mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');

app.setPath('userData', mkdtempSync(join(tmpdir(), 'agenc-connect-capture-')));
app.disableHardwareAcceleration();
const captures = process.argv.slice(1).filter(arg => !arg.startsWith('-') && !arg.endsWith('.cjs') && arg !== '.').pop() || mkdtempSync(join(tmpdir(), 'agenc-connect-captures-'));
const origin = process.env.AGENC_MARKET_PREVIEW_URL || 'http://127.0.0.1:5197';
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|private key)\b/i;
setTimeout(() => { console.error('capture timed out'); app.exit(1); }, 180000);

app.whenReady().then(async () => {
  let code = 0;
  try {
    await fs.mkdir(captures, { recursive: true });
    const window = new BrowserWindow({ width: 1180, height: 1000, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, offscreen: true, backgroundThrottling: false } });
    const errors = [];
    window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    const js = source => window.webContents.executeJavaScript(`(()=>{${source}})()`, true);
    const wait = (ms = 300) => new Promise(resolve => setTimeout(resolve, ms));
    const until = async (test, what, ms = 10000) => {
      for (let i = 0; i < ms / 100; i++) { if (await js(test)) return; await wait(100); }
      throw new Error(`waited for ${what}`);
    };
    const click = async (text, scope = 'document') => {
      const found = await js(`const b=[...${scope}.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(text)})&&!x.disabled); if(!b) return false; b.click(); return true;`);
      if (!found) throw new Error(`no enabled button "${text}"`);
      await wait(400);
    };
    const shot = async name => {
      await js(`const el=document.querySelector('.market-connect')||document.querySelector('.market-agents'); el&&el.scrollIntoView({block:'center'});`);
      await wait(300);
      await fs.writeFile(join(captures, name), (await window.webContents.capturePage()).toPNG());
    };
    const screenText = () => js('return document.body.innerText;');
    const checkWords = async step => {
      const text = await screenText();
      assert.ok(!FORBIDDEN.test(text), `${step}: forbidden word on screen: ${text.match(FORBIDDEN)}`);
      assert.ok(!text.includes('—'), `${step}: long dash on screen`);
    };

    await window.loadURL(`${origin}/market-preview.html?connect=1`);
    await until(`return [...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Add an agent');`, 'Add an agent');
    await click('Add an agent');
    await until(`return !!document.querySelector('.market-connect');`, 'Connect your agent');
    const list = await js(`return [...document.querySelectorAll('.market-connect button')].map(b=>({text:b.textContent.trim(),disabled:b.disabled}));`);
    console.log('list:', JSON.stringify(list));
    for (const label of ['Claude Code', 'Codex', 'Grok Build', 'Antigravity CLI', 'OpenCode', 'Pi', 'Hermes Agent']) {
      assert.ok(list.some(entry => entry.text.startsWith(label)), `${label} listed`);
    }
    // Gemini CLI is retired: Connect no longer offers it, as the app's own list does.
    assert.equal(list.some(entry => entry.text.startsWith('Gemini CLI')), false, 'Gemini CLI is not offered');
    // Since 5c8c9716 the choice says "(unavailable)" and keeps the reason on the button's title.
    assert.deepEqual(list.find(entry => entry.text.startsWith('Pi')), { text: 'Pi (unavailable)', disabled: true });
    assert.equal(await js(`return [...document.querySelectorAll('.market-connect button')].find(b=>b.textContent.trim().startsWith('Pi'))?.title ?? null;`),
      'Pi 0.73.1 cannot use Market yet: update it to 0.99.0 or later.');
    await checkWords('list');
    await shot('01-connect-your-agent-list.png');

    await click('Grok Build', "document.querySelector('.market-connect')");
    // Since 5c8c9716 the choice names the agent and the scope, and the whole sentence is the Connect button's title.
    assert.ok((await screenText()).includes('Market tools for Grok Build (current user)'));
    assert.equal(await js(`return document.querySelector('.market-connect-confirm .market-button-primary')?.title ?? null;`),
      "Adds AgenC Market to Grok Build's tools for your user.");
    await shot('02-grok-sentence-before-connect.png');
    await click('Connect', "document.querySelector('.market-connect')");
    await until(`return document.body.innerText.includes('in Grok Build, not used yet');`, 'Grok Build line');
    await checkWords('grok line');
    await shot('03-grok-build-line.png');

    await click('Add an agent');
    await click('OpenCode', "document.querySelector('.market-connect')");
    await click('Connect', "document.querySelector('.market-connect')");
    await until(`return document.body.innerText.includes('in OpenCode, not used yet');`, 'OpenCode line');
    // OpenCode's More: Disconnect, then Put it back.
    const opened = await js(`const row=[...document.querySelectorAll('.market-agents > li')].find(li=>li.innerText.includes('in OpenCode'));
      const b=row&&[...row.querySelectorAll('button')].find(x=>x.textContent.trim()==='More'); if(!b) return false; b.click(); return true;`);
    assert.ok(opened, 'OpenCode More');
    await wait(400);
    await click('Disconnect');
    assert.ok((await screenText()).includes("Removes AgenC Market from OpenCode's settings file, keeping a copy you can put back, and closes its access."));
    await shot('04-opencode-disconnect-sentence.png');
    await click('Yes, disconnect');
    await until(`return document.body.innerText.includes('Put it back');`, 'Put it back');
    assert.ok((await screenText()).includes("Puts OpenCode's settings file back as it was and opens its access again."));
    await checkWords('put back');
    await js(`const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Put it back'); b&&b.scrollIntoView({block:'center'});`);
    await wait(300);
    await fs.writeFile(join(captures, '05-opencode-put-it-back.png'), (await window.webContents.capturePage()).toPNG());
    await click('Put it back');
    await until(`return document.body.innerText.includes('OpenCode uses Market through AgenC Desktop');`, 'OpenCode connected again');
    await fs.writeFile(join(captures, '06-opencode-back.png'), (await window.webContents.capturePage()).toPNG());
    await fs.writeFile(join(captures, 'screen-text.txt'), await screenText());
    assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
    console.log(`captures in ${captures}`);
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    code = 1;
  }
  app.exit(code);
});
