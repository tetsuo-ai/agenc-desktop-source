import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

it("fits whole diagrams and supports native keyboard zoom at normal and narrow widths", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-rich-diagram-zoom-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  const profilePath = join(directory, "profile");
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { RichDiagram } from "./src/renderer/src/components/RichDiagram.tsx";
          const root = createRoot(document.getElementById("root"));
          window.renderDiagram = (source = "graph LR; A[Symmetric matrix]-->B{All eigenvalues positive?}; B-->|Yes|C[Positive definite]; B-->|No|D[Not positive definite]") => flushSync(() => root.render(React.createElement(RichDiagram,{ source })));
          window.renderDiagram();
          window.diagramSnapshot = () => {
            const viewport = document.querySelector('.rich-diagram-viewport');
            const svg = document.querySelector('svg');
            const v = viewport?.getBoundingClientRect();
            const s = svg?.getBoundingClientRect();
            return {
              fit: document.querySelector('[aria-label="Fit diagram to view"]')?.getAttribute('aria-pressed'),
              actual: document.querySelector('[aria-label="Show diagram at 100 percent"]')?.getAttribute('aria-pressed'),
              zoom: document.querySelector('.rich-diagram-zoom-status')?.textContent,
              svgWidth: s?.width, svgHeight: s?.height, nativeWidth: svg?.viewBox.baseVal.width,
              viewportWidth: v?.width, scrollLeft: viewport?.scrollLeft,
              horizontalScroll: viewport ? viewport.scrollWidth > viewport.clientWidth + 1 : false,
              allNodesVisible: v ? [...document.querySelectorAll('.rich-diagram-node')].every(node => { const n = node.getBoundingClientRect(); return n.left >= v.left - 1 && n.top >= v.top - 1 && n.right <= v.right + 1 && n.bottom <= v.bottom + 1; }) : false,
              noPageOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
              zoomInDisabled: document.querySelector('[aria-label="Zoom in diagram"]')?.disabled,
              focusLabel: document.activeElement?.getAttribute('aria-label'),
              focusOutline: getComputedStyle(document.activeElement).outlineWidth,
            };
          };
          window.diagramControl = label => { const r=document.querySelector('[aria-label="'+label+'"]').getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; };
        `,
        resolveDir: repoRoot, sourcefile: "diagram-zoom-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent",
    });
    await writeFile(htmlPath, `<!doctype html><html><head><link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}"><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><style>body{margin:0;padding:20px;height:auto;overflow:auto}#root{max-width:688px;min-width:0}</style></head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.RICH_DIAGRAM_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:740,height:740,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
        const js=code=>win.webContents.executeJavaScript('(()=>{'+code+'})()',true);
        const settle=()=>new Promise(resolve=>setTimeout(resolve,70));
        const activate=async label=>{
          await js('document.querySelector(\'[aria-label="'+label+'"]\').focus();');
          win.webContents.focus();
          win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});
          win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});
          await settle();
        };
        try {
          await win.loadFile(process.env.RICH_DIAGRAM_HTML); await settle();
          const initial=await js('return window.diagramSnapshot();');
          const point=await js('return window.diagramControl("Show diagram at 100 percent");');
          win.webContents.sendInputEvent({type:'mouseMove',...point});
          win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
          await settle();
          const actual=await js('return window.diagramSnapshot();');
          await activate('Zoom in diagram');
          const larger=await js('return window.diagramSnapshot();');
          await activate('Zoom out diagram');
          const smaller=await js('return window.diagramSnapshot();');
          await js('document.querySelector(".rich-diagram-viewport").scrollLeft=150;');
          await activate('Fit diagram to view');
          const refit=await js('return window.diagramSnapshot();');
          win.setContentSize(300,740); await settle();
          const narrow=await js('return window.diagramSnapshot();');
          await activate('Show diagram at 100 percent');
          const narrowActual=await js('return window.diagramSnapshot();');
          await js('window.renderDiagram("graph TD; A-->B-->C-->D-->E-->F-->G-->H-->I-->J");'); await settle();
          const tall=await js('return window.diagramSnapshot();');
          const themes=[];
          for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            await js('document.documentElement.className='+JSON.stringify(theme)); await settle();
            themes.push(await js('return window.diagramSnapshot();'));
          }
          await activate('Show diagram at 100 percent');
          for(let i=0;i<5;i++) await activate('Zoom in diagram');
          const maximum=await js('return window.diagramSnapshot();');
          await js('window.renderDiagram("sequenceDiagram");'); await settle();
          const invalid=await js('return {controls:document.querySelectorAll(".rich-diagram-zoom button").length,svg:document.querySelectorAll("svg").length,error:document.querySelector(".rich-diagram-header").textContent};');
          process.stdout.write('RICH_DIAGRAM_RESULT:'+JSON.stringify({initial,actual,larger,smaller,refit,narrow,narrowActual,tall,themes,maximum,invalid})+'\n');
          app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", RICH_DIAGRAM_PROFILE: profilePath, RICH_DIAGRAM_HTML: htmlPath },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Diagram harness timed out. ${stderr}`)); }, 20_000);
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => { clearTimeout(timeout); code === 0 ? resolveOutput(stdout) : reject(new Error(`Diagram harness exited ${code}. ${stderr}`)); });
    });
    const line = output.split("\n").find((line) => line.startsWith("RICH_DIAGRAM_RESULT:"));
    if (!line) throw new Error(`No diagram harness result: ${output}`);
    const result = JSON.parse(line.slice("RICH_DIAGRAM_RESULT:".length));
    expect(result.initial).toMatchObject({ fit: "true", allNodesVisible: true, horizontalScroll: false, noPageOverflow: true });
    expect(result.initial.svgWidth).toBeLessThanOrEqual(result.initial.viewportWidth + 1);
    expect(result.actual).toMatchObject({ actual: "true", zoom: "100%", horizontalScroll: true, noPageOverflow: true });
    expect(result.actual.svgWidth).toBeCloseTo(result.actual.nativeWidth, 0);
    expect(result.larger).toMatchObject({ zoom: "125%", focusLabel: "Zoom in diagram", noPageOverflow: true });
    expect(parseFloat(result.larger.focusOutline)).toBeGreaterThanOrEqual(2);
    expect(result.smaller.zoom).toBe("100%");
    expect(result.refit).toMatchObject({ fit: "true", allNodesVisible: true, horizontalScroll: false, scrollLeft: 0 });
    expect(result.narrow).toMatchObject({ fit: "true", allNodesVisible: true, horizontalScroll: false, noPageOverflow: true });
    expect(result.narrowActual).toMatchObject({ actual: "true", horizontalScroll: true, noPageOverflow: true });
    expect(result.tall).toMatchObject({ fit: "true", allNodesVisible: true, noPageOverflow: true });
    expect(result.tall.svgHeight).toBeLessThanOrEqual(501);
    for (const theme of result.themes) expect(theme).toMatchObject({ allNodesVisible: true, noPageOverflow: true });
    expect(result.maximum).toMatchObject({ zoom: "300%", zoomInDisabled: true, noPageOverflow: true });
    expect(result.invalid).toEqual({ controls: 0, svg: 0, error: "Diagram preview unavailable" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
