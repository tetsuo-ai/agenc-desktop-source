/**
 * Rasterizes build/agenc-logo.svg into the app icon using Electron's own
 * Chromium (exact SVG fidelity, no external image tooling).
 *
 * Usage: electron scripts/rasterize-logo.cjs [svg] [dark-out.png] [size] [light-out.png]
 */

const { app, BrowserWindow } = require("electron");
const { readFile, writeFile } = require("node:fs/promises");
const { extname, resolve } = require("node:path");

const args = process.argv.slice(2);
const svgPath = resolve(args[0] ?? "build/agenc-logo.svg");
const outPath = resolve(args[1] ?? "build/icon.png");
const size = Number(args[2] ?? 1024);
const outputExtension = extname(outPath);
const lightOutPath = resolve(
  args[3] ??
    (outputExtension.length > 0
      ? `${outPath.slice(0, -outputExtension.length)}-light${outputExtension}`
      : `${outPath}-light.png`),
);

// Apple's 1024px production grid keeps the rounded plate inside an 824px
// optical boundary. The AgenC mark already matches the visual weight of the
// neighboring Dock glyphs, so only the plate is inset; scaling both made the
// white mark look undersized beside Codex and Claude.
const plate = Math.round(size * (824 / 1024));
const inner = Math.round(size * 0.62);
const radius = Math.round(plate * (185 / 824));
const border = Math.max(1, Math.round(plate * 0.024));

const appearances = [
  {
    path: outPath,
    mark: "#ffffff",
    rim: "linear-gradient(180deg,#555559 0%,#343438 100%)",
    background:
      "linear-gradient(180deg,#303033 0%,#252527 48%,#151517 100%)",
  },
  {
    path: lightOutPath,
    mark: "#111214",
    rim: "linear-gradient(180deg,#d1d1d5 0%,#b8b8be 100%)",
    background:
      "linear-gradient(180deg,#ffffff 0%,#f4f4f6 52%,#e7e7ea 100%)",
  },
];

void app.whenReady().then(async () => {
  const svg = await readFile(svgPath, "utf8");
  const window = new BrowserWindow({
    width: size,
    height: size,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: {
      offscreen: true,
    },
  });
  for (const appearance of appearances) {
    const html =
      `<!doctype html><html><body style="margin:0;width:${size}px;height:${size}px;` +
      `display:grid;place-items:center;overflow:hidden;background:transparent">` +
      `<div style="box-sizing:border-box;width:${plate}px;height:${plate}px;` +
      `padding:${border}px;border-radius:${radius}px;background:${appearance.rim};` +
      `display:grid;place-items:center">` +
      `<div style="box-sizing:border-box;width:100%;height:100%;` +
      `border-radius:${Math.max(0, radius - border)}px;` +
      `background:${appearance.background};display:grid;place-items:center">` +
      `<div style="width:${inner}px;height:${inner}px;color:${appearance.mark}">${svg}</div>` +
      `</div></div></body></html>`;
    await window.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    );
    await new Promise((r) => {
      setTimeout(r, 400);
    });
    const captured = await window.webContents.capturePage();
    const image = captured.resize({
      width: size,
      height: size,
      quality: "best",
    });
    const png = image.toPNG();
    await writeFile(appearance.path, png);
    console.log(`wrote ${appearance.path} (${png.length} bytes)`);
  }
  app.quit();
});
