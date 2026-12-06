// Open a chat whose answer mentions both available.html and missing.html.
// Only available.html should exist in its project.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const [port, directory] = process.argv.slice(2);
const cdp = await connect(Number(port));
try {
  await cdp.waitFor('return !!document.querySelector(".msg-assistant .link-card")', "verified project page");
  for (const [width, height] of [[1440, 900], [1024, 700]]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    for (const theme of ["light", "dark", "glass"]) {
      await cdp.evaluate(`document.documentElement.classList.toggle("theme-dark", ${theme !== "light"});
        document.documentElement.classList.toggle("theme-glass", ${theme === "glass"});
        document.querySelector(".msg-assistant .link-card").scrollIntoView({block:"center"});`);
      await new Promise(resolve => setTimeout(resolve, 300));
      const result = await cdp.evaluate(`
        const answer = [...document.querySelectorAll(".msg-assistant")].find(el => el.textContent.includes("missing.html"));
        const cards = answer?.querySelectorAll(".link-card");
        const card = cards?.[0];
        return {
          valid: cards?.length === 1 && card.textContent.includes("available.html") && !card.textContent.includes("missing.html"),
          right: card?.getBoundingClientRect().right,
          composerRight: document.querySelector(".composer").getBoundingClientRect().right
        };`);
      if (!result.valid || Math.abs(result.right - result.composerRight) > 2) {
        throw Error(`Project page at ${width} in ${theme}: ${JSON.stringify(result)}`);
      }
      if (directory) {
        mkdirSync(directory, { recursive: true });
        const {data} = await cdp.send("Page.captureScreenshot", {format: "png"});
        writeFileSync(join(directory, `after-verified-page-${width}-${theme}.png`), Buffer.from(data, "base64"));
      }
      console.log(width, theme, result);
    }
  }
} finally { cdp.close(); }
