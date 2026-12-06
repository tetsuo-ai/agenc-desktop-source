const { app, BrowserWindow } = require("electron");
app.setPath("userData", process.env.CHART_GALLERY_PROFILE);
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 750, show: false, webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true } });
  const js = code => win.webContents.executeJavaScript("(() => {" + code + "})()", true);
  const settle = () => new Promise(resolve => setTimeout(resolve, 120));
  try {
    await win.loadFile(process.env.CHART_GALLERY_HTML);
    for (let i = 0; i < 30; i++) {
      if (await js("return document.querySelectorAll('.rich-chart-svg').length >= 12;")) break;
      await settle();
    }
    const cases = [];
    for (const width of [360, 760]) for (const theme of ['', 'theme-dark', 'theme-glass']) {
      await js(`document.querySelectorAll('[aria-label="Chart width"] button')[${width === 360 ? 0 : 2}].click();`);
      await js(`document.documentElement.className = ${JSON.stringify(theme)};`);
      await settle();
      const result = await js(String.raw`
        const list = document.querySelector('.chart-gallery-list');
        const figures = [...list.querySelectorAll('section .rich-chart:not(.rich-chart-error)')];
        const failures = [];
        for (const figure of figures) {
          const svg = figure.querySelector('svg');
          if (!svg) { failures.push('missing svg'); continue; }
          const box = svg.getBoundingClientRect();
          const labels = [...svg.querySelectorAll('text')].map(el => el.getBoundingClientRect()).filter(r => r.width && r.height);
          if (labels.some(r => r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1)) failures.push('text overflow: ' + figure.querySelector('figcaption')?.textContent);
          const ticks = [...svg.querySelectorAll('.rich-chart-tick text')].map(el => el.getBoundingClientRect());
          for (let i = 0; i < ticks.length; i++) for (let j = i + 1; j < ticks.length; j++) {
            const a = ticks[i], b = ticks[j];
            if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) failures.push('tick overlap: ' + figure.querySelector('figcaption')?.textContent);
          }
        }
        return { count: figures.length, financeCount: list.querySelectorAll('.financial-chart:not(.financial-chart-error)').length, failures, width: Math.round(list.getBoundingClientRect().width), theme: document.documentElement.className };
      `);
      await js(String.raw`
        const figure = [...document.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent === 'Grouped bars').querySelector('.rich-chart');
        const svg = figure.querySelector('svg'), mark = svg.querySelector('.rich-chart-bar'), r = mark.getBoundingClientRect();
        svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
      `);
      await settle();
      const tooltipInside = await js(String.raw`
        const figure = [...document.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent === 'Grouped bars').querySelector('.rich-chart');
        const plot = figure.querySelector('.rich-chart-plot').getBoundingClientRect(), tip = figure.querySelector('.rich-chart-tooltip')?.getBoundingClientRect();
        return !!tip && tip.left >= plot.left - 1 && tip.right <= plot.right + 1 && tip.top >= plot.top - 1 && tip.bottom <= plot.bottom + 1;
      `);
      cases.push({ ...result, tooltipInside });
    }
    for (const figure of await js("return [...document.querySelectorAll('.financial-chart')].map((_, i) => i);")) {
      await js(`document.querySelectorAll('.financial-chart')[${figure}].scrollIntoView();`);
      for (let i = 0; i < 30 && !await js(`return !!document.querySelectorAll('.financial-chart')[${figure}].querySelector('canvas');`); i++) await settle();
    }
    const financeMounted = await js("return [...document.querySelectorAll('.financial-chart')].filter(figure => figure.querySelector('canvas')).length;");
    const grouped = String.raw`[...document.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent === 'Grouped bars').querySelector('.rich-chart')`;
    await js(`const svg = ${grouped}.querySelector('svg'); svg.focus(); svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));`);
    await settle(); const home = await js(`return !!${grouped}.querySelector('.rich-chart-tooltip');`);
    await js(`const svg = ${grouped}.querySelector('svg'); svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));`);
    await settle(); const end = await js(`return ${grouped}.querySelector('.rich-chart-tooltip')?.textContent;`);
    await js(`const svg = ${grouped}.querySelector('svg'); svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));`);
    await settle(); const escape = await js(`return !${grouped}.querySelector('.rich-chart-tooltip');`);
    await js(`(${grouped}).querySelectorAll('.rich-chart-legend button').forEach(b => b.click());`);
    await settle(); const visible = await js(`return [...(${grouped}).querySelectorAll('.rich-chart-legend button[aria-pressed="true"]')].length;`);
    await js(`(${grouped}).querySelector('.rich-chart-actions button').click();`);
    await settle(); const data = await js(`return !!(${grouped}).querySelector('table');`);
    await js(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copiedCsv = text; } } }); (${grouped}).querySelector('.rich-chart-actions button:nth-child(2)').click();`);
    await settle(); const copied = await js(`return window.copiedCsv;`);
    await js(String.raw`
      const figure = [...document.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent === 'XY scatter').querySelector('.rich-chart');
      const svg = figure.querySelector('svg'), point = svg.querySelector('circle'), r = point.getBoundingClientRect();
      svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    `);
    await settle();
    const tipResult = await js(String.raw`
      const figure = [...document.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent === 'XY scatter').querySelector('.rich-chart');
      const plot = figure.querySelector('.rich-chart-plot').getBoundingClientRect(), tip = figure.querySelector('.rich-chart-tooltip'), r = tip?.getBoundingClientRect();
      return { text: tip?.textContent, inside: !!r && r.left >= plot.left - 1 && r.right <= plot.right + 1 && r.top >= plot.top - 1 && r.bottom <= plot.bottom + 1 };
    `);
    const themes = [];
    for (const theme of ['', 'theme-dark', 'theme-glass', 'theme-dark theme-glass']) {
      await js(`document.documentElement.className = ${JSON.stringify(theme)};`);
      await settle();
      themes.push(await js(String.raw`
        const chart = document.querySelector('.rich-chart');
        const style = getComputedStyle(chart);
        const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
        const lum = value => { const [r,g,b] = rgb(value); return .2126*r + .7152*g + .0722*b; };
        const a = lum(style.color), b = lum(style.backgroundColor);
        return { contrast: (Math.max(a,b) + .05) / (Math.min(a,b) + .05), surface: style.backgroundColor };
      `));
    }
    await js("const canvas = document.querySelector('.tka-canvas'); canvas.focus(); canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));");
    await settle(); const activityHome = await js("return !!document.querySelector('.tka-tooltip');");
    await js("document.querySelector('.tka-canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('.tka-chart-actions button').click();");
    await settle(); const activityRows = await js("return document.querySelectorAll('.tka-table-scroll tbody tr').length;");
    process.stdout.write('CHART_GALLERY_RESULT:' + JSON.stringify({ cases, themes, financeMounted, interaction: { home, end, escape, visible, data, copied }, tipResult, activity: { home: activityHome, rows: activityRows } }) + '\n');
    app.quit();
  } catch (error) { process.stderr.write(String(error.stack || error) + '\n'); app.exit(1); }
});
