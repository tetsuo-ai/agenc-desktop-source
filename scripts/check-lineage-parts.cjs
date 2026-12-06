// pw-lineage parts in light, dark and glass, without Desktop main, a daemon or a model call.
// Start: npx vite --config vite.timeline-parts.config.ts
// Run: ELECTRON_DISABLE_SANDBOX=1 ELECTRON_OZONE_PLATFORM_HINT=headless \
//      AGENC_LINEAGE_PART_CAPTURES=<dir> npx electron --no-sandbox scripts/check-lineage-parts.cjs
const { app, BrowserWindow } = require('electron');
const { mkdirSync, mkdtempSync } = require('node:fs');
const { writeFile } = require('node:fs/promises');
const { resolve, join } = require('node:path');
const assert = require('node:assert/strict');
const captures = resolve(process.env.AGENC_LINEAGE_PART_CAPTURES || '../captures/parts');
mkdirSync(captures, { recursive: true });
app.setPath('userData', mkdtempSync(join(require('node:os').tmpdir(), 'lineage-parts-')));
app.disableHardwareAcceleration();
const origin = process.env.AGENC_TIMELINE_PART_URL || 'http://127.0.0.1:5199';
const deadline = setTimeout(() => { console.error('Lineage part check timed out'); app.exit(1); }, 120000);
app.whenReady().then(async () => {
  let window;
  let exitCode = 0;
  const errors = [];
  try {
    window = new BrowserWindow({ width: 1200, height: 1500, show: false, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true,
    } });
    window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    const js = source => window.webContents.executeJavaScript(`(()=>{${source}})()`, true);
    const wait = (ms = 150) => new Promise(r => setTimeout(r, ms));
    const results = {};
    for (const theme of ['light', 'dark', 'glass']) {
      await window.loadURL(`${origin}/lineage-parts.html?theme=${theme}`);
      for (let n = 0; n < 100 && !(await js('return !!document.querySelector(".lineage-panel");')); n++) await wait(100);
      await js('return document.fonts.ready.then(() => true);');
      await wait(400);
      assert.equal(await js('return document.body.innerText.includes("—");'), false, 'No em dashes on screen');
      const facts = await js(`return {
        cards: [...document.querySelectorAll("[data-timeline='child']")].map(c => c.dataset.childState),
        chips: [...document.querySelectorAll(".tl-child-chip")].map(c => c.textContent),
        rows: [...document.querySelectorAll(".lineage-row")].map(r => r.innerText.replace(/\\n+/g, " | ")),
        steps: [...document.querySelectorAll("[data-timeline='child-view'] .ag-step")].length,
        overflow: [...document.querySelectorAll(".tl-child, .lineage-row")].filter(e => e.getBoundingClientRect().right > innerWidth).length,
        contrast: (() => { const s = getComputedStyle(document.querySelector(".tl-child-task")); return s.color; })(),
      };`);
      assert.deepEqual(facts.cards, ['running', 'done', 'running', 'done', 'failed', 'stale', 'stopped']);
      assert.ok(facts.chips.every(c => c === c.toLowerCase()), 'Chip labels are lowercase');
      assert.equal(facts.rows.length, 6);
      assert.equal(facts.overflow, 0, 'Rows fit');
      assert.ok(facts.steps >= 2, 'The child view draws its steps');
      results[theme] = facts;
      const bitmap = await window.webContents.capturePage();
      assert.ok(!bitmap.isEmpty());
      await writeFile(join(captures, `parts-${theme}.png`), bitmap.toPNG());
      console.log(`PASS ${theme}`);
    }
    assert.deepEqual(errors, [], 'No browser console errors');
    await writeFile(join(captures, 'parts-results.json'), JSON.stringify(results, null, 2) + '\n');
  } catch (error) {
    exitCode = 1;
    console.error(error);
    console.error(errors.join('\n'));
  } finally {
    clearTimeout(deadline);
    window?.destroy();
    app.exit(exitCode);
  }
});
