import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
function run(binary: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    const child = spawn(binary, args, { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Timed out: ${stderr}`)); }, timeoutMs);
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(new Error(`Exit ${code}: ${stderr}`)); });
  });
}

it("bundles and inspects the chart gallery in Electron at 360 and 760 px", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-chart-gallery-"));
  const output = join(directory, "dist"), main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await run(process.execPath, [join(repo, "node_modules/vite/bin/vite.js"), "build", "--config", "vite.chart-gallery.config.ts", "--outDir", output], process.env, 30_000);
    await access(join(output, "chart-gallery.html"));
    if (process.env.CHART_GALLERY_BUNDLE_ONLY === "1") return;
    await writeFile(main, await readFile(join(repo, "tests/fixtures/chart-gallery-main.cjs")));
    const result = await run(electron, ["--headless", "--no-sandbox", "--disable-gpu", main], { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CHART_GALLERY_PROFILE: profile, CHART_GALLERY_HTML: join(output, "chart-gallery.html") }, 30_000);
    const line = result.split("\n").find(value => value.startsWith("CHART_GALLERY_RESULT:"));
    if (!line) throw new Error(`No gallery result: ${result}`);
    const parsed = JSON.parse(line.slice("CHART_GALLERY_RESULT:".length));
    for (const item of parsed.cases) { expect(item.count).toBeGreaterThanOrEqual(12); expect(item.financeCount).toBe(2); expect(item.failures).toEqual([]); }
    expect(parsed.cases.map((c: { width: number; theme: string }) => [c.width, c.theme])).toEqual([[360, ""], [360, "theme-dark"], [360, "theme-glass"], [760, ""], [760, "theme-dark"], [760, "theme-glass"]]);
    expect(parsed.financeMounted).toBe(2);
    expect(parsed.interaction).toMatchObject({ home: true, escape: true, visible: 1, data: true });
    expect(parsed.interaction.end).toContain("Q4 2025");
    expect(parsed.interaction.copied).toContain("Category");
    expect(parsed.tipResult.inside).toBe(true);
    expect(parsed.tipResult.text).toContain("0.123456789");
    expect(parsed.activity).toEqual({ home: true, rows: 365 });
    for (const theme of parsed.themes) expect(theme.contrast).toBeGreaterThan(4.5);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
