// Start: npx vite --config vite.timeline-parts.config.ts
// Run: ELECTRON_DISABLE_SANDBOX=1 ELECTRON_OZONE_PLATFORM_HINT=headless \
//      npx electron --no-sandbox scripts/check-timeline-parts.cjs
const { app, BrowserWindow } = require('electron');
const { mkdirSync, mkdtempSync } = require('node:fs');
const { writeFile } = require('node:fs/promises');
const { resolve, join } = require('node:path');
const assert = require('node:assert/strict');
const captures = resolve(process.env.AGENC_TIMELINE_PART_CAPTURES || '../captures');
mkdirSync(captures, { recursive: true });
app.setPath('userData', mkdtempSync(join(captures, 'profile-')));
app.disableHardwareAcceleration();
const origin = process.env.AGENC_TIMELINE_PART_URL || 'http://127.0.0.1:5199';
const deadline = setTimeout(() => { console.error('Timeline part check timed out'); app.exit(1); }, 120000);
app.whenReady().then(async () => {
  let window;
  let exitCode = 0;
  const errors = [];
  const saved = [];
  try {
    window = new BrowserWindow({ width: 1200, height: 1420, show: false, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true,
    } });
    window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    window.webContents.session.webRequest.onBeforeRequest((request, respond) => {
      const url = new URL(request.url);
      const local = url.host === new URL(origin).host && ['http:', 'ws:'].includes(url.protocol);
      respond({ cancel: !local && !['data:', 'blob:'].includes(url.protocol) });
    });
    const js = async source => {
      try { return await window.webContents.executeJavaScript(`(()=>{${source}})()`, true); }
      catch (error) { throw new Error(`${error.message}\nScript: ${source}\nConsole: ${errors.join("\n")}`); }
    };
    const wait = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
    const until = async source => {
      for (let n = 0; n < 100; n++) { if (await js(source)) return; await wait(); }
      throw new Error(`Condition not reached: ${source}`);
    };
    const click = async selector => {
      assert.ok(await js(`const e=document.querySelector(${JSON.stringify(selector)}); if(!e || e.disabled) return false; e.focus(); e.click(); return true;`), `Missing button ${selector}`);
      await wait();
    };
    const capture = async name => {
      await wait(150);
      const bitmap = await window.webContents.capturePage();
      assert.ok(!bitmap.isEmpty(), `Empty capture ${name}`);
      await writeFile(join(captures, name + '.png'), bitmap.toPNG());
      saved.push(name + '.png');
    };
    const load = async (theme, page) => {
      await window.loadURL(`${origin}/timeline-parts.html?theme=${theme}&page=${page}`);
      await until('return !!document.querySelector(".tl-preview h1");');
      await js('return document.fonts.ready.then(() => true);');
      await wait();
      assert.equal(await js('return document.body.innerText.includes("—");'), false, 'No em dashes on screen');
    };
    const noOverflow = async () => {
      const overflowing = await js('return [...document.querySelectorAll(".tl-part, .tl-usage")].filter(e => e.getBoundingClientRect().right > innerWidth || e.scrollWidth > e.clientWidth + 1).map(e => e.className);');
      assert.deepEqual(overflowing, [], 'Cards fit the viewport');
    };
    const contrast = async () => {
      const values = await js(`
        const root=getComputedStyle(document.documentElement);
        const names=['--ui-text','--ui-text-muted','--ui-accent'];
        return {bg:root.getPropertyValue('--ui-surface-0').trim(),fg:names.map(n=>root.getPropertyValue(n).trim())};
      `);
      const luminance = hex => {
        const rgb = hex.replace('#', '').match(/../g).map(x => parseInt(x, 16) / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
        return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
      };
      for (const fg of values.fg) {
        const a = luminance(fg), b = luminance(values.bg);
        assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `${fg} on ${values.bg} meets text contrast`);
      }
    };
    for (const theme of ['light', 'dark', 'glass', 'glass-light']) {
      await load(theme, 'work');
      await contrast(); await noOverflow();
      await capture(`${theme}-work`);
      const fileButtons = '[data-test="changes"] .tl-file';
      for (let i = 0; i < 4; i++) {
        await click(fileButtons);
        // The first row is open now. Select another row by its parent index.
        if (i > 0) await click(`[data-test="changes"] .tl-files li:nth-child(${i + 1}) button`);
        const contents = await js('return document.querySelector("[data-test=changes] .tl-diff").innerText;');
        assert.ok(contents.includes(['formatCost', 'planLabel', 'export const cost', 'Diff not available'][i]), 'Selected file diff');
        await capture(`${theme}-diff-${i + 1}`);
        await click(`[data-test="changes"] .tl-files li:nth-child(${i + 1}) button`);
      }
      await click('[data-test="reasoning"] button');
      assert.ok(await js('return document.querySelector("[data-test=reasoning]").innerText.includes("Cached tokens are part");'));
      await click('[data-test="plan"] .tl-action');
      await until('return window.__tlCopied.includes("- [>] Draw") && document.body.innerText.includes("Plan copied.");');
      await click('[data-test="copy-failed"] .tl-action');
      await until('return document.body.innerText.includes("Could not copy. Try again.");');
      await capture(`${theme}-expanded-and-copy`);
      await click('[data-test="plan"] .tl-disclosure');
      assert.equal(await js('return !!document.querySelector("[data-test=plan] .tl-steps");'), false);
      await click('[data-test="plan"] .tl-disclosure');
      assert.ok(await js('return !!document.querySelector("[data-test=plan] .tl-steps");'));
      await load(theme, 'pictures');
      await until('return document.body.innerText.includes("Pictures could not be loaded.");');
      assert.equal(await js('return document.querySelectorAll(".tl-picture").length;'), 4, 'Broken picture hides its tile');
      await capture(`${theme}-pictures`);
      await click('.tl-picture');
      await until('return !!document.querySelector("dialog[open]");');
      assert.equal(await js('return document.activeElement.textContent;'), 'close', 'Viewer starts on close');
      await capture(`${theme}-viewer-fit`);
      await click('[aria-label="Zoom in"]');
      assert.equal(await js('return document.querySelector("output").textContent;'), '150%');
      await capture(`${theme}-viewer-zoom`);
      await click('[aria-label="Zoom out"]');
      assert.equal(await js('return document.querySelector("output").textContent;'), '100%');
      assert.equal(await js(`return document.querySelector('[aria-label="Zoom out"]').disabled;`), true);
      await js('document.querySelector("dialog").dispatchEvent(new Event("cancel", {cancelable:true}));');
      await until('return !document.querySelector("dialog");');
      assert.ok(await js('return document.activeElement.classList.contains("tl-picture");'), 'Focus returns to opener');
      await load(theme, 'commands');
      assert.equal(await js('return document.querySelectorAll(".tl-output-dropped").length;'), 2);
      assert.ok(await js('return [...document.querySelectorAll(".tl-terminal")].every(e=>e.clientHeight<=260);'));
      assert.ok(await js('return document.querySelectorAll(".tl-terminal")[7].textContent.length<=65536;'));
      assert.ok(await js('return document.querySelectorAll(".tl-terminal")[6].scrollHeight>260;'));
      await noOverflow(); await capture(`${theme}-commands`);
      await js('document.querySelectorAll(".tl-terminal")[7].scrollTop=999999;');
      await capture(`${theme}-command-tail`);
      await load(theme, 'usage');
      assert.equal(await js('return document.querySelectorAll(".tl-end").length;'), 13);
      assert.equal(await js('return document.querySelectorAll(".tl-usage")[4].textContent.includes("$");'), false);
      assert.equal(await js('return document.querySelectorAll(".tl-usage")[2].textContent.includes("0");'), false);
      await noOverflow(); await capture(`${theme}-usage-and-ends`);
      window.setSize(390, 900);
      await load(theme, 'work'); await noOverflow(); await capture(`${theme}-narrow`);
      window.setSize(1200, 1420);
      console.log(`PASS ${theme}: diff, copy, collapse, reasoning, pictures, viewer, output, usage, endings, width and contrast`);
    }
    assert.deepEqual(errors, [], 'No browser console errors');
    await writeFile(join(captures, 'results.json'), JSON.stringify({ themes: ['light', 'dark', 'glass', 'glass-light'], captures: saved, result: 'passed' }, null, 2) + '\n');
    console.log(`PASS ${saved.length} captures in ${captures}`);
  } catch (error) {
    exitCode = 1;
    console.error(error);
  } finally {
    clearTimeout(deadline);
    window?.destroy();
    app.exit(exitCode);
  }
});
