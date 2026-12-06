const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const { mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');
const profile = mkdtempSync(join(tmpdir(), 'agenc-whisper-check-'));
app.setPath('userData', profile);
const captures = mkdtempSync(join(tmpdir(), 'agenc-whisper-design-'));
const deadline = setTimeout(() => { console.error('Preview check timed out'); app.exit(1); }, 55000);

app.whenReady().then(async () => {
  let window;
  let exitCode = 0;
  const errors = [];
  const requests = [];
  let permissionRequests = 0;
  try {
    window = new BrowserWindow({ width: 1180, height: 820, show: true, title: 'AgenC · Whisper visual check',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    window.webContents.session.setPermissionRequestHandler((_webContents, _permission, respond) => { permissionRequests++; respond(false); });
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    window.webContents.session.webRequest.onBeforeRequest((request, respond) => {
      const url = new URL(request.url);
      const local = url.hostname === '127.0.0.1' && url.port === '5193' && ['http:', 'ws:'].includes(url.protocol);
      if (!local && !['data:', 'blob:'].includes(url.protocol)) requests.push(request.url);
      respond({ cancel: !local && !['data:', 'blob:'].includes(url.protocol) });
    });
    const js = source => window.webContents.executeJavaScript(`(()=>{${source}})()`, true);
    const wait = (ms = 300) => new Promise(resolve => setTimeout(resolve, ms));
    const until = async selector => {
      for (let i = 0; i < 80; i++) {
        if (await js(`return !!document.querySelector(${JSON.stringify(selector)});`)) return;
        await wait(100);
      }
      throw new Error(`Missing ${selector}`);
    };
    const click = async selector => { assert.ok(await js(`const e=document.querySelector(${JSON.stringify(selector)}); if(!e || e.disabled)return false; e.click(); return true;`), selector); await wait(); };
    const capture = async name => fs.writeFile(join(captures, name + '.png'), (await window.webContents.capturePage()).toPNG());
    const rect = selector => js(`const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};`);
    const fits = async selector => {
      const box = await rect(selector);
      const viewport = await js('return {width:innerWidth,height:innerHeight};');
      assert.ok(box.x >= -1 && box.y >= -1 && box.right <= viewport.width+1 && box.bottom <= viewport.height+1, `${selector} clipped: ${JSON.stringify(box)}`);
    };
    await window.loadURL('http://127.0.0.1:5193/whisper-preview.html?whisperPreview=1');
    await until('.whisper-mode-toggle');
    await until('.composer textarea');
    await wait(600);
    assert.equal(await js('return document.querySelectorAll(".whisper-panel").length;'), 0);
    await js(`window.__whisperMicCalls=0; navigator.mediaDevices.getUserMedia=async()=>{window.__whisperMicCalls++;throw new Error('No microphone in a visual preview');};`);
    const before = await rect('.composer-inner');
    await js(`const t=document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Keep my draft unchanged.'); t.dispatchEvent(new Event('input',{bubbles:true}));`);
    await click('.whisper-mode-toggle');
    await until('.composer-action[data-action="whisper-stop"]');
    await wait(300);
    await fits('.composer-action');
    await fits('.composer');
    assert.equal(await js('return document.querySelector(".whisper-mode-toggle").getAttribute("aria-pressed");'), 'true');
    assert.equal(await js('return document.querySelector(".composer textarea").value;'), 'Keep my draft unchanged.');
    assert.equal(await js('return document.querySelectorAll(".side-bottom .whisper-panel,.side-bottom .whisper-presence").length;'), 0, 'voice controls are absent from sidebar');
    const input = await rect('.composer-inner');
    const profileRow = await rect('.profile-trigger-row');
    assert.ok(Math.abs(await js('return parseFloat(getComputedStyle(document.querySelector(".composer-action")).width);') - 82) < 0.1, 'Whisper Stop has a generous 82px click target before app UI scaling');
    assert.ok(Math.abs(await js('return parseFloat(getComputedStyle(document.querySelector(".composer-action-whisper")).width);') - 64) < 0.1, 'wave stays inside the 64px Whisper capsule');
    assert.ok(Math.abs(await js('return parseFloat(getComputedStyle(document.querySelector(".composer-action-whisper")).height);') - 24) < 0.1, 'capsule stays within the toolbar row');
    assert.equal(await js('return document.querySelector(".composer-action-whisper").dataset.waveStyle;'), 'aurora', 'fresh previews default to Aurora');
    assert.ok(Math.abs(input.width - before.width) < 1, 'input width retained');
    assert.ok(Math.abs(input.height - before.height) < 1, 'input height retained');
    await capture('whisper-active-dark');
    assert.equal(await js(`const list=document.querySelector('.side-scroll'); return list.scrollHeight>list.clientHeight;`), true, 'stress list must overflow');
    for (const position of [0.5, 1, 0]) {
      await js(`const list=document.querySelector('.side-scroll'); list.scrollTop=(list.scrollHeight-list.clientHeight)*${position};`);
      await wait();
      const currentFooter = await rect('.side-bottom');
      const scrollBox = await rect('.side-scroll');
      const currentProfile = await rect('.profile-trigger-row');
      assert.ok(scrollBox.bottom <= currentFooter.y + 1, 'session scrolling is clipped before footer');
      assert.ok(Math.abs(currentProfile.y - profileRow.y) < 1, 'profile stays pinned during scrolling');
    }
    await capture('whisper-full-sidebar');
    await click('.profile-trigger');
    await fits('.profile-menu');
    assert.equal(await js(`const menu=document.querySelector('.profile-menu'),r=menu.getBoundingClientRect(); return menu.contains(document.elementFromPoint(r.x+r.width/2,r.y+15));`), true, 'profile menu stays above list and is not clipped');
    await capture('whisper-profile-menu');
    await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));');
    await wait();
    await click('.composer button[aria-label="Stop Whisper"]');
    assert.equal(await js('return document.querySelector(".whisper-mode-toggle").getAttribute("aria-pressed");'), 'false');
    assert.equal(await js('return document.querySelector(".composer-action").dataset.action;'), 'send', 'retained draft restores Send');
    await capture('whisper-stopped');
    await click('.whisper-mode-toggle');
    await js('window.dispatchEvent(new Event("agenc:whisper-settings"));');
    await wait();
    await until('.whisper-settings');
    assert.equal(await js('return document.querySelectorAll(".whisper-settings select").length;'), 0);
    await fits('.settings-scroll');
    assert.equal(await js(`const s=document.querySelector('.settings-scroll'); return s.scrollWidth<=s.clientWidth+1;`), true, 'settings must not overflow horizontally');
    await capture('whisper-settings-dark');
    const pickSetting = async (label, value) => {
      const selector = `[aria-label="${label}"]`;
      await js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'});`);
      await wait();
      await click(selector);
      await fits('.whisper-settings .select-menu');
      await js(`[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent.trim()===${JSON.stringify(value)})?.click();`);
      await wait();
    };
    await pickSetting('Whisper silence delay', '2 seconds');
    await pickSetting('Whisper microphone sensitivity', 'High');
    await pickSetting('Whisper language', 'German');
    await pickSetting('Whisper output language', 'Translate to English');
    await pickSetting('Whisper acceleration', 'CPU only');
    await js(`const t=document.querySelector('[aria-label="Whisper vocabulary hints"]'); t.scrollIntoView({block:'center'}); t.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(t,'AgenC, PostgreSQL'); t.dispatchEvent(new Event('input',{bubbles:true}));`);
    await wait();
    await js(`document.querySelector('[aria-label="Whisper vocabulary hints"]').blur();`);
    await wait();
    const preferences = await js('return JSON.parse(localStorage.getItem("agenc-desktop:whisper-preview-config:v1"));');
    assert.deepEqual({task:preferences.task,compute:preferences.compute,prompt:preferences.prompt,language:preferences.language,silenceDelay:preferences.silenceDelay,sensitivity:preferences.sensitivity},
      {task:'translate',compute:'cpu',prompt:'AgenC, PostgreSQL',language:'de',silenceDelay:2000,sensitivity:'high'});
    await capture('whisper-transcription-options-dark');
    for (const theme of ['theme-dark theme-glass', 'theme-light']) {
      await js(`document.documentElement.className='platform-mac '+${JSON.stringify(theme)};`);
      await wait(); await fits('.settings-scroll');
      await capture('whisper-settings-'+theme.replaceAll(' ', '-'));
    }
    await js(`document.documentElement.className='platform-mac theme-dark'; document.querySelector('[aria-label="Whisper model"]').scrollIntoView({block:'center'});`);
    await wait();
    await click('[aria-label="Whisper model"]');
    await js(`[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent.trim()==='Small')?.click();`);
    await wait();
    assert.match(await js('return localStorage.getItem("agenc-desktop:whisper-preview-config:v1");'), /"model":"small"/);
    assert.equal(await js(`return !!document.querySelector('[aria-label="Whisper pause on silence"]');`), false,
      'active Whisper always retains gentle ambient motion');
    await js(`[...document.querySelectorAll('.settings-nav button')].find(e=>e.textContent.trim()==='Back to app').click();`);
    await until('.composer-action');
    if (await js('return document.querySelector(".whisper-mode-toggle").getAttribute("aria-pressed") === "false";')) await click('.whisper-mode-toggle');
    await until('.composer-action[data-action="whisper-stop"]');
    for (const theme of ['theme-dark theme-glass', 'theme-light']) {
      await js(`document.documentElement.className='platform-mac '+${JSON.stringify(theme)};`);
      await wait(); await fits('.composer-action'); await fits('.composer');
      await capture('whisper-'+theme.replaceAll(' ', '-'));
    }
    await js(`document.documentElement.className='platform-mac theme-dark';`);
    window.setSize(800, 640);
    await wait(); await fits('.composer-action'); await fits('.composer');
    await capture('whisper-compact-desktop');
    window.setSize(1180, 820);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await wait();
    const reduced = await js('return document.querySelector(".composer-action-whisper-wave").toDataURL();');
    await wait(450);
    assert.equal(await js('return document.querySelector(".composer-action-whisper-wave").toDataURL();'), reduced, 'reduced motion is static');
    window.webContents.debugger.detach();
    // Test Whisper stop independently of the app's existing Settings view
    // unmount behavior. A fresh draft must survive the mode control itself.
    await js(`const t=document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Keep this draft when stopping Whisper.'); t.dispatchEvent(new Event('input',{bubbles:true}));`);
    await wait();
    await click('.whisper-mode-toggle');
    assert.equal(await js('return document.querySelectorAll(".whisper-panel").length;'), 0);
    assert.equal(await js('return document.querySelector(".composer textarea").value;'), 'Keep this draft when stopping Whisper.');
    assert.equal(await js('return window.__whisperMicCalls;'), 0);
    assert.equal(permissionRequests, 0);
    await new Promise(resolve => { window.webContents.once('did-finish-load', resolve); window.reload(); });
    await until('.whisper-mode-toggle');
    assert.equal(await js('return document.querySelectorAll(".whisper-panel").length;'), 0, 'reload never activates mode');
    assert.match(await js('return localStorage.getItem("agenc-desktop:whisper-preview-config:v1");'), /"model":"small"/);
    await window.loadURL('http://127.0.0.1:5193/index.html'); await until('.composer');
    assert.equal(await js('return document.querySelectorAll(".whisper-mode-toggle.on,.whisper-panel").length;'), 0, 'functional mode starts off in regular app');
    assert.equal(permissionRequests, 0, 'regular app does not activate the microphone');
    assert.equal(errors.length, 0, errors.join('\n'));
    assert.equal(requests.length, 0, requests.join('\n'));
    console.log('PASS: composer voice/Stop; no sidebar voice control; input unchanged; stop/restart/toggle off; Settings; preference persistence; reload off; dark/glass/light; compact desktop; reduced motion; no microphone or external requests; regular app starts with Whisper off.');
    console.log('CAPTURES', captures);
  } catch (error) {
    exitCode = 1;
    console.error(error);
    console.log('ERRORS', errors);
    console.log('CAPTURES', captures);
    if (window) await fs.writeFile(join(captures, 'failure.png'), (await window.webContents.capturePage()).toPNG());
  } finally {
    window?.destroy();
    clearTimeout(deadline);
    app.exit(exitCode);
  }
});
