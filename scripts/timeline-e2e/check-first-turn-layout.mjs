// A private Desktop profile and a writable test project must already be selected.
// Set the optional capture directory to keep each state in all three themes.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
const [port, widthText = "1440", directory] = process.argv.slice(2);
const width = Number(widthText);
const cdp = await connect(Number(port));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const shot = async phase => {
  if (!directory) return;
  mkdirSync(directory, {recursive:true});
  for (const theme of ["light", "dark", "glass"]) {
    await cdp.evaluate(`document.documentElement.classList.toggle("theme-dark", ${theme !== "light"}); document.documentElement.classList.toggle("theme-glass", ${theme === "glass"});`);
    await pause(60);
    const {data} = await cdp.send("Page.captureScreenshot",{format:"png"});
    writeFileSync(join(directory, `${phase}-${width}-${theme}.png`), Buffer.from(data,"base64"));
  }
};
const errors = [];
try {
  await cdp.send("Emulation.setDeviceMetricsOverride", {width, height:width === 1440 ? 900 : 700, deviceScaleFactor:1,mobile:false});
  await cdp.evaluate('document.querySelector(".side-primary-new-session").click()');
  await cdp.waitFor('return !!document.querySelector(".welcome") && !!document.querySelector(".composer textarea")', "welcome");
  await shot("home");
  await cdp.evaluate(`window.layoutSamples = [];
    function measure() {
      const composer = document.querySelector(".composer");
      const context = document.querySelector(".chat-context");
      const pill = document.querySelector(".mep-pill");
      if (composer && context && pill) window.layoutSamples.push({
        top: Math.round(composer.getBoundingClientRect().top),
        mark: !!pill.querySelector(".agent-logo"), context: Math.round(context.getBoundingClientRect().width),
        reported: context.dataset.window !== undefined, git: document.querySelector(".git-row.local .git-row-state")?.innerText ?? null,
        ask: !!document.querySelector(".permission-decision"),
      });
      if (window.layoutSamples && window.layoutSamples.length < 5000) window.layoutFrame = requestAnimationFrame(measure);
    }
    window.layoutFrame = requestAnimationFrame(measure);
    document.querySelector(".composer textarea").focus();`);
  await cdp.send("Input.insertText", {text:`In this example git project, use the file edit tool to append this new line to README.md: Cache check ${Date.now()}. Then reply with just Done.`});
  for (const type of ["keyDown","keyUp"]) await cdp.send("Input.dispatchKeyEvent",{type,key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
  await cdp.waitFor('return !!document.querySelector(".msg-user")', "first prompt");
  await shot("sent");
  await cdp.waitFor('return !!document.querySelector(".permission-decision.primary") || !!document.querySelector(".tl-answer-actions")', "edit or answer", 90000);
  await shot("edit");
  // Approve only the specified README edit in the isolated project.
  const ask = await cdp.evaluate('return document.querySelector(".permission-decision.primary")?.closest(".tl-ask")?.innerText ?? ""');
  if (ask) {
    if (!ask.includes("README.md") || !/edit|write|patch/i.test(ask)) throw Error("unexpected approval");
    await cdp.evaluate('document.querySelector(".permission-decision.primary").click()');
  }
  await cdp.waitFor('return !!document.querySelector(".tl-answer-actions") && !document.querySelector(".composer [title=\'Stop turn\']")', "completed edit", 90000);
  await pause(700);
  await shot("done");
  const rows = await cdp.evaluate('cancelAnimationFrame(window.layoutFrame);return window.layoutSamples');
  const before = rows.filter(r => !r.reported);
  const after = rows.filter(r => r.reported);
  const contextWidths = [...new Set(rows.map(r => r.context))];
  const tops = [...new Set(rows.filter(r=>!r.ask).map(r=>r.top))];
  console.log({frames:rows.length, contextWidths, tops, pending:before.length, reported:after.length, marks:[...new Set(rows.map(r=>r.mark))], git:[...new Set(rows.map(r=>r.git))]});
  if (!before.length || !after.length || Math.max(...contextWidths)-Math.min(...contextWidths)>2 || rows.some(r=>!r.mark)) errors.push("#61 model or context moved");
  if (!rows.at(-1)?.git?.includes("uncommitted") || Math.max(...tops)-Math.min(...tops)>3) errors.push("#18 composer moved or branch stale");
} finally {cdp.close();}
if (errors.length) throw Error(errors.join(", "));
