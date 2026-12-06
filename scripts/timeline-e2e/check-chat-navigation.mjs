// Requires a private local chat with four prompts, a long answer and a completed child.
// The send check submits one short prompt through the composer.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const cdp = await connect(Number(process.argv[2]));
const width = Number(process.argv[3] ?? 1440);
const directory = process.argv[4];
const errors = [];
async function capture(state) {
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  for (const theme of ["light", "dark", "glass"]) {
    await cdp.evaluate(`const r = document.documentElement;
      r.classList.toggle("theme-dark", ${theme !== "light"}); r.classList.toggle("theme-glass", ${theme === "glass"});`);
    await pause(75);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(directory, `${state}-${width}-${theme}.png`), Buffer.from(data, "base64"));
  }
}
const note = (id, ok) => { console.log(id, ok ? "PASS" : "FAIL"); if (!ok) errors.push(id); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const openChildFold = () => cdp.waitFor(`
  const child = document.querySelector(".tl-child .tl-child-open");
  if (child) return child.getAttribute("aria-label");
  document.querySelector("[data-timeline='fold'] .tl-work-head[aria-expanded='false']")?.click();
  return false;`, "the child in the completed work", 10000);
try {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: width === 1440 ? 900 : 700, deviceScaleFactor: 1, mobile: false });
  await cdp.waitFor('return !!document.querySelector(".prompt-navigation-rail")', "prompt navigation");
  const childLabel = await openChildFold();
  // Below 1180 CSS pixels the sidebar compacts after the resize, and the rail leaves until the gutter is wide again.
  note("#68 named message markers", await cdp.waitFor(`const rail = document.querySelector(".prompt-navigation-rail");
    if (!rail) return false;
    const label = rail.querySelector(".prompt-navigation-label");
    const markers = [...rail.querySelectorAll(".prompt-navigation-marker")];
    return rail.getAttribute("aria-label") === "User messages" && (!label || !label.getClientRects().length)
      && markers.length === document.querySelectorAll(".msg-user").length
      && markers.every((m, i) => m.getClientRects().length && m.getAttribute("aria-label")?.startsWith("Go to user message " + (i + 1) + ":"));`,
    "named message markers", 10000).catch(() => false));
  await cdp.evaluate('document.querySelector(".tl-child-open").click()');
  await pause(300);
  note("#48 child beside transcript", await cdp.evaluate('return document.querySelector(".transcript").getBoundingClientRect().right <= document.querySelector(".tl-child-view").getBoundingClientRect().left + 1'));
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await pause(200);
  note("#48 Escape", await cdp.evaluate('return !document.querySelector(".tl-child-view")'));
  await cdp.evaluate('document.querySelector(".tl-child-view-back")?.click();document.querySelector(".transcript").scrollTop=0; document.querySelector(".composer textarea").focus({preventScroll:true})');
  await pause(300);
  const prompts = await cdp.evaluate('return document.querySelectorAll(".msg-user").length');
  await capture("reading");
  await cdp.send("Input.insertText", { text: "Reply with the word fresh." });
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.waitFor(`return document.querySelectorAll(".msg-user").length > ${prompts} && [...document.querySelectorAll(".msg-user")].at(-1)?.textContent.includes("the word fresh")`, "new prompt");
  await pause(240);
  note("#29 follow sent message", await cdp.evaluate('const s=document.querySelector(".transcript");return s.scrollHeight-s.clientHeight-s.scrollTop<95'));
  await capture("sent");
  await cdp.waitFor('return !document.querySelector(".composer [title=\'Stop turn\']")', "turn completion");
  await capture("finished");
  // A long project list can hide the active sidebar row after reload.
  const firstPromptId = await cdp.evaluate('return document.querySelector(".msg-user")?.closest("[data-item-id]")?.dataset.itemId');
  if (!firstPromptId) throw new Error("missing prompt identity");
  const oldPage = await cdp.evaluate("return performance.timeOrigin");
  await cdp.send("Page.reload");
  await cdp.waitFor(`return performance.timeOrigin !== ${oldPage} && !!document.documentElement && document.readyState === "complete"`, "new document");
  await cdp.waitFor('return !!document.querySelector(".composer textarea")', "app reload");
  await capture("opening");
  const restored = await cdp.waitFor(`return document.querySelector(".msg-user")?.closest("[data-item-id]")?.dataset.itemId === ${JSON.stringify(firstPromptId)}`, "last chat", 6000).catch(() => false);
  note("#28 reopen last chat", restored && await openChildFold().catch(() => null) === childLabel);
  await capture("reopened");
} finally { cdp.close(); }
if (errors.length) throw new Error(errors.join(", "));
// After a page reload Electron can keep the closing debugger socket alive on Linux.
process.exit(0);
