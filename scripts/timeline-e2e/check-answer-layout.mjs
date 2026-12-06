// Run against a private Desktop opened on an HTTP caching answer (Core or Claude).
// node scripts/timeline-e2e/check-answer-layout.mjs <debug port> [capture directory]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const [port, directory] = process.argv.slice(2);
const cdp = await connect(Number(port));
const errors = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  for (const width of [1440, 1024]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: width === 1440 ? 900 : 700, deviceScaleFactor: 1, mobile: false });
    for (const theme of ["light", "dark", "glass"]) {
      await cdp.evaluate(`document.documentElement.classList.toggle("theme-dark", ${theme !== "light"});
        document.documentElement.classList.toggle("theme-glass", ${theme === "glass"});`);
      for (const [view, selector] of [["column", ".msg-user"], ["table", ".md-table-wrap"], ["code", ".code-block:not(:has(.code-run))"]]) {
        await cdp.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:"start"});`);
        await pause(260);
        const issues = await cdp.evaluate(`
          const issues = [];
          const find = s => document.querySelector(s);
          const rect = s => find(s).getBoundingClientRect();
          const style = s => getComputedStyle(find(s));
          const table = find(".md-table-wrap");
          if (!table || table.scrollWidth > table.clientWidth + 1) issues.push("#13 last column clipped");
          if (![...document.querySelectorAll(".code-block")].every(e => e.querySelector(".code-header .code-copy") && e.querySelector(".code-header-language")?.textContent.trim())) issues.push("#14 missing fence header");
          if (${theme === "light"} && style(".code-block pre").backgroundColor === "rgb(0, 0, 0)") issues.push("#14 light code uses black");
          if (Math.abs(rect(".composer").right - rect(".msg-assistant").right) > 2) issues.push("#42 answer edge differs from composer");
          if (${width === 1024} && rect(".sidebar").width > 4) issues.push("#57 narrow sidebar stayed open");
          const jump = find(".jump-bottom");
          if (${view === "column"} && (!jump || parseFloat(getComputedStyle(jump).borderTopLeftRadius) < 14)) issues.push("#67 latest button");
          return issues;`);
        errors.push(...issues.map(s => width + " " + theme + " " + s));
        if (directory) {
          mkdirSync(directory, { recursive: true });
          const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
          writeFileSync(join(directory, `${view}-${width}-${theme}.png`), Buffer.from(data, "base64"));
        }
      }
    }
  }
} finally { cdp.close(); }
if (errors.length) throw new Error([...new Set(errors)].join("\n"));
