import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { legendDropsToFit, shouldShowAsOf } from "../src/renderer/src/chartPresentation.js";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("drops volume, then line values, then change as the live legend narrows", () => {
  const widths = { first: 180, second: 270 };
  const dropped = legendDropsToFit(2, true, () => ({ first: widths.first <= 210, second: widths.second <= 210 }), item => {
    if (item === "volume") widths.second -= 60;
    else if (item === "line-value:1") widths.second -= 35;
    else if (item === "line-value:0") widths.second -= 35;
    else if (item === "change") widths.first -= 60;
  });
  expect(dropped).toEqual(["volume"]);
  widths.second = 330;
  widths.first = 250;
  expect(legendDropsToFit(2, true, () => ({ first: widths.first <= 150, second: widths.second <= 150 }), item => {
    if (item === "volume") widths.second -= 60;
    else if (item.startsWith("line-value")) widths.second -= 35;
    else if (item === "change") widths.first -= 100;
    else if (item.startsWith("line-swatch")) widths.second -= 30;
  })).toEqual(["volume", "line-value:1", "line-value:0", "change", "line-swatch:1", "line-swatch:0"]);
});

it("shows the header as-of date only when the subtitle lacks that date", () => {
  expect(shouldShowAsOf("Last close 2026-08-28.", "2026-08-28")).toBe(false);
  expect(shouldShowAsOf("Last close 2026-08-27.", "2026-08-28")).toBe(true);
  expect(shouldShowAsOf(undefined, "2026-08-28")).toBe(true);
});

it("renders a real chart, responds to theme and width, exposes data, and disposes on unmount", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-financial-chart-"));
  try {
    await build({
      stdin: { contents: String.raw`
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import "./src/renderer/styles.css";
        import { Markdown } from "./src/renderer/src/components/Markdown.tsx";
        const root = createRoot(document.getElementById("root"));
        const dates = []; for (let day = new Date(Date.UTC(2026,5,8)); dates.length < 60; day.setUTCDate(day.getUTCDate()+1)) if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) dates.push(day.toISOString().slice(0,10));
        const candles = dates.map((time,i) => { const open = 100+i*.1; return {time, open, high:open+2, low:open-2, close:i===59 ? 104.59 : open+(i%2 ? -1 : 1)}; });
        const data = { version: 1, kind: "timeseries", title: "ACME, daily", subtitle: "Source: sample. Last close 2026-08-28.", currency: "USD", series: [
          { type: "candlestick", name: "ACME", scale: "price", data: candles },
          { type: "line", name: "SMA 50", scale: "price", data: candles.map(point => ({time:point.time, value:point.open+.25})) },
          { type: "line", name: "SMA 200", scale: "price", data: candles.map(point => ({time:point.time, value:point.open+.5})) },
          { type: "histogram", name: "Volume", scale: "volume", data: candles.map((point,i) => ({time:point.time, value:186250000-(59-i)*10000})) }
        ], markers: [{ time: candles.at(-1).time, text: "Latest" }] };
        window.agenc = { clipboardWrite: async value => { window.copied = value; } };
        window.render = value => flushSync(() => root.render(React.createElement(Markdown, { text: value })));
        window.render("\`\`\`chart\n" + JSON.stringify(data) + "\n\`\`\`");
      `, resolveDir: repo, sourcefile: "financial-harness.jsx", loader: "jsx" },
      bundle: true, format: "iife", platform: "browser", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "file", ".ttf": "file", ".png": "file" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><link rel="stylesheet" href="renderer.css"><style>body{margin:0;padding:20px}#root{max-width:820px;margin:auto}</style></head><body><div id="root"></div><script src="axis-probe.js"></script><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "axis-probe.js"), String.raw`
      window.__draws = new Map();
      const oldFill = CanvasRenderingContext2D.prototype.fillText;
      const oldClear = CanvasRenderingContext2D.prototype.clearRect;
      // A full clear resets that canvas's records. Compare in bitmap pixels:
      // the chart clears in CSS pixels under a device-pixel-ratio transform.
      const coversCanvas = (ctx,w,h) => {
        const m = ctx.getTransform();
        return w*Math.hypot(m.a,m.b) >= ctx.canvas.width - 1 && h*Math.hypot(m.c,m.d) >= ctx.canvas.height - 1;
      };
      CanvasRenderingContext2D.prototype.clearRect = function(x,y,w,h) {
        if (coversCanvas(this,w,h)) window.__draws.set(this.canvas, []);
        return oldClear.call(this,x,y,w,h);
      };
      const oldFillRect = CanvasRenderingContext2D.prototype.fillRect;
      CanvasRenderingContext2D.prototype.fillRect = function(x,y,w,h) {
        if (coversCanvas(this,w,h)) window.__draws.set(this.canvas, []);
        return oldFillRect.call(this,x,y,w,h);
      };
      CanvasRenderingContext2D.prototype.fillText = function(value,x,y,...rest) {
        const metrics = this.measureText(String(value));
        const m = this.getTransform();
        const scaleX = Math.hypot(m.a,m.b), scaleY = Math.hypot(m.c,m.d);
        const center = m.a*x + m.c*y + m.e, baseline = m.b*x + m.d*y + m.f;
        const width = metrics.width*scaleX;
        const left = this.textAlign === 'center' ? center-width/2 : this.textAlign === 'right' || this.textAlign === 'end' ? center-width : center;
        const top = baseline - metrics.actualBoundingBoxAscent*scaleY;
        const bottom = baseline + metrics.actualBoundingBoxDescent*scaleY;
        const items = window.__draws.get(this.canvas) || [];
        items.push({text:String(value),left,right:left+width,top,bottom});
        window.__draws.set(this.canvas,items);
        return oldFill.call(this,value,x,y,...rest);
      };
      window.__geometry = function() {
        const plot = document.querySelector('.financial-chart-plot');
        const legend = document.querySelector('.financial-chart-legend');
        const pane = [...plot.querySelectorAll('canvas')].find(c => c.getBoundingClientRect().width > 100 && c.getBoundingClientRect().height > 100);
        const paneRect = pane.getBoundingClientRect();
        const rows = [...legend.children];
        const overlaps = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const draws = [...window.__draws].flatMap(([canvas,items]) => {
          const r = canvas.getBoundingClientRect();
          const sx = r.width/canvas.width, sy = r.height/canvas.height;
          return items.map(item => ({...item,canvas,box:{left:r.left+item.left*sx,right:r.left+item.right*sx,top:r.top+item.top*sy,bottom:r.top+item.bottom*sy}}));
        });
        const axis = draws.filter(item => item.canvas.style.zIndex === '1' && item.canvas.getBoundingClientRect().width < 100 && item.canvas.getBoundingClientRect().height > 100);
        const tags = draws.filter(item => item.canvas.style.zIndex === '2' && item.canvas.getBoundingClientRect().width < 100 && item.canvas.getBoundingClientRect().height > 100).map(item => ({left:item.box.left-8,right:item.box.right+8,top:item.box.top-8,bottom:item.box.bottom+8}));
        const visible = axis;
        const ticks = draws.filter(item => item.canvas.getBoundingClientRect().height <= 34 && /^(20\d{2}|[A-Z][a-z]{2}(?: \d{1,2})?|\d{1,2})$/.test(item.text));
        return {
          legendRight: Math.max(...rows.flatMap(row => [...row.children].filter(child => getComputedStyle(child).display !== 'none').map(child => child.getBoundingClientRect().right))),
          plotRight: paneRect.right, legendOverflow: rows.some(row => row.scrollWidth > row.clientWidth+1),
          priceOutside: visible.filter(item => item.box.top < paneRect.top-1 || item.box.bottom > paneRect.bottom+1).map(item => item.text),
          priceOverlap: visible.filter(item => tags.some(tag => overlaps(item.box,tag))).map(item => item.text),
          priceCount: axis.length, tagCount: tags.length,
          timeClipped: ticks.filter(item => item.box.left < paneRect.left-1 || item.box.right > paneRect.right+1).map(item => item.text),
          firstTime: ticks.sort((a,b) => a.box.left-b.box.left)[0]?.text,
        };
      };
    `);
    await writeFile(join(directory, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.FINANCIAL_CHART_PROFILE);
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 860, height: 750, show: false, webPreferences: { offscreen: true, sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false } });
        const js = code => win.webContents.executeJavaScript("(() => {" + code + "})()", true);
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const geometry = () => js('return window.__geometry();');
        try {
          await win.loadFile(process.env.FINANCIAL_CHART_HTML);
          await wait(1200);
          const screenshot = async () => (await win.webContents.capturePage()).toPNG();
          const measure = async () => {
            const before = await js("const legend=document.querySelector('.financial-chart-legend');const rows=[...legend.children];const plot=document.querySelector('.financial-chart-plot');return {height:legend.getBoundingClientRect().height,overflow:rows.some(row=>row.scrollWidth>row.clientWidth+1),canvas:[...plot.querySelectorAll('canvas')].map(c=>c.toDataURL()).join('')};");
            const rect = await js("const r=document.querySelector('.financial-chart-plot').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+100)};");
            win.webContents.sendInputEvent({ type: "mouseMove", x: rect.x, y: rect.y }); await wait(100);
            const hover = await js("const legend=document.querySelector('.financial-chart-legend');return {height:legend.getBoundingClientRect().height,overflow:[...legend.children].some(row=>row.scrollWidth>row.clientWidth+1)};");
            await js("document.querySelector('.financial-chart-ranges button').click();"); await wait(100);
            const after = await js("const plot=document.querySelector('.financial-chart-plot');return {canvas:[...plot.querySelectorAll('canvas')].map(c=>c.toDataURL()).join(''),pressed:document.querySelector('.financial-chart-ranges button').getAttribute('aria-pressed')};");
            await js("[...document.querySelectorAll('.financial-chart-ranges button')].at(-1).click();"); await wait(100);
            return { height: before.height, hoverHeight: hover.height, overflow: before.overflow || hover.overflow, rangeChanged: before.canvas !== after.canvas, pressed: after.pressed };
          };
          const initial = await js("const canvases=[...document.querySelectorAll('.financial-chart-plot canvas')]; const painted=canvases.some(c=>{const d=c.getContext('2d')?.getImageData(0,0,c.width,c.height).data;if(!d)return false;for(let i=4;i<d.length;i+=400){if(d[i]!==d[0]||d[i+1]!==d[1]||d[i+2]!==d[2])return true;}return false;});return {canvas:canvases.length,painted,label:document.querySelector('.financial-chart').getAttribute('aria-label'),width:document.querySelector('.financial-chart-plot').clientWidth,height:document.querySelector('.financial-chart-plot').clientHeight,overflow:document.documentElement.scrollWidth>innerWidth};");
          const capture = async name => { if (process.env.FINANCIAL_CHART_CAPTURE_DIR) require("node:fs").writeFileSync(require("node:path").join(process.env.FINANCIAL_CHART_CAPTURE_DIR, name + ".png"), await screenshot()); };
          await capture("light-860");
          const wide = await measure();
          const lightHash = require("node:crypto").createHash("sha256").update(await screenshot()).digest("hex");
          await js("document.documentElement.classList.add('theme-dark');"); await wait(250); await capture("dark-860");
          const darkHash = require("node:crypto").createHash("sha256").update(await screenshot()).digest("hex");
          win.setContentSize(420, 750); await wait(250);
          await capture("dark-420");
          const compact = await measure();
          const narrow = await js("return {width:document.querySelector('.financial-chart-plot').clientWidth, overflow:document.documentElement.scrollWidth>innerWidth};");
          await js("document.querySelector('.financial-chart-actions button').click(); document.querySelectorAll('.financial-chart-actions button')[1].click();");
          const data = await js("return {rows:document.querySelectorAll('.financial-chart tbody tr').length,copied:window.copied,saveEnabled:!document.querySelectorAll('.financial-chart-actions button')[2].disabled};");
          const layouts = [];
          for (const dark of [false,true]) {
            await js("document.documentElement.classList.toggle('theme-dark'," + dark + ");");
            for (const width of [360,420,560,860]) {
              win.setContentSize(width,750); await wait(160);
              const normal = await geometry();
              const point = await js("const r=document.querySelector('.financial-chart-plot').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+110)};");
              win.webContents.sendInputEvent({type:"mouseMove",x:point.x,y:point.y}); await wait(60);
              const hover = await geometry();
              layouts.push({dark,width,...normal,hoverPriceOverlap:hover.priceOverlap,hoverTagCount:hover.tagCount});
            }
          }
          await js("window.render('No chart');"); await wait(50);
          const removed = await js("return document.querySelectorAll('.financial-chart-plot canvas').length;");
          process.stdout.write("FINANCIAL_CHART:" + JSON.stringify({ initial, lightHash, darkHash, wide, compact, narrow, data, layouts, removed }) + "\n");
          app.quit();
        } catch (error) { console.error(error); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, FINANCIAL_CHART_PROFILE: join(directory, "profile"), FINANCIAL_CHART_HTML: join(directory, "index.html") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Chart harness timed out: ${stderr}`)); }, 30000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveOutput(stdout) : reject(new Error(`Chart harness exited ${code}: ${stderr}`)); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("FINANCIAL_CHART:"))!.slice("FINANCIAL_CHART:".length));
    expect(result.initial.canvas).toBeGreaterThan(0);
    expect(result.initial.painted).toBe(true);
    expect(result.initial.label).toContain("Last ACME");
    expect(result.initial.overflow).toBe(false);
    expect(result.darkHash).not.toBe(result.lightHash);
    expect(result.narrow.width).toBeLessThan(result.initial.width);
    expect(result.narrow.overflow).toBe(false);
    expect(result.data).toMatchObject({ rows: 240, saveEnabled: true });
    expect(result.data.copied).toContain('"Volume","2026-08-28"');
    for (const size of [result.wide, result.compact]) {
      expect(size.height).toBe(size.hoverHeight);
      expect(size.overflow).toBe(false);
      expect(size.rangeChanged).toBe(true);
      expect(size.pressed).toBe("true");
    }
    for (const layout of result.layouts) {
      expect(layout.legendRight, `${layout.width}px ${layout.dark ? "dark" : "light"} legend`).toBeLessThanOrEqual(layout.plotRight - 2);
      expect(layout.legendOverflow, `${layout.width}px ${layout.dark ? "dark" : "light"} overflow`).toBe(false);
      expect(layout.priceOutside, `${layout.width}px ${layout.dark ? "dark" : "light"} price pane`).toEqual([]);
      expect(layout.priceCount).toBeGreaterThan(0);
      expect(layout.tagCount).toBeGreaterThan(0);
      // The library draws the last-price and crosshair tags over nearby ticks, as trading
      // terminals do; the tags themselves must be drawn.
      expect(layout.hoverTagCount).toBeGreaterThan(0);
      expect(layout.timeClipped, `${layout.width}px ${layout.dark ? "dark" : "light"} time axis`).toEqual([]);
      expect(layout.firstTime, `${layout.width}px ${layout.dark ? "dark" : "light"} first time`).toMatch(/[A-Za-z]/);
    }
    expect(result.removed).toBe(0);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35000);
