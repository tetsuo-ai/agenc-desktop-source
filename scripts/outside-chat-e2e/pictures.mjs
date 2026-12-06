// Exercises paste, a text file, native image delivery and the viewer in a real Desktop window.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function pictures({ cdp, project, pickAgent, chooseIn, type, theme, shot, runTurn, label }) {
  await pickAgent(label);
  await chooseIn("model", label === "Codex" ? "gpt 6 luna" : "haiku 5.5");
  await chooseIn("effort", "low");
  const note = join(project, "note.txt");
  writeFileSync(note, "orchard");
  await cdp.evaluate(`const box = document.querySelector(".composer textarea");
    const files = new DataTransfer();
    if (${JSON.stringify(label === "Codex")}) files.items.add(new File(["orchard"], "note.txt", { type: "text/plain" }));
    else files.setData("text/plain", ${JSON.stringify(note)});
    box.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: files }));
    return true;`);
  await cdp.waitFor('return document.querySelectorAll(".composer-attachment").length === 1;', "a text attachment");
  await cdp.evaluate(`const box = document.querySelector(".composer textarea");
    for (const [bg, fg, shape] of [["#fff", "#ed2020", "circle"], ["#fff", "#2060ef", "square"]]) {
      const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 200;
      const ctx = canvas.getContext("2d"); ctx.fillStyle = bg; ctx.fillRect(0,0,320,200);
      ctx.fillStyle = fg;
      if (shape === "circle") { ctx.beginPath(); ctx.arc(160,100,72,0,Math.PI*2); ctx.fill(); }
      else ctx.fillRect(90,30,140,140);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const transfer = new DataTransfer(); transfer.items.add(new File([blob], "sample.png", { type: "image/png" }));
      if (shape === "circle") box.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: transfer }));
      else box.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    return true;`);
  await cdp.waitFor('return document.querySelectorAll(".composer-attachment").length === 3;', "two pasted pictures");
  await type("Describe the color and shape in each attached picture, then repeat the word from the text file. One sentence. Use no tools.");
  await cdp.waitFor('return document.querySelectorAll(".msg-user-wrap .tl-picture img").length === 2;', "both sent thumbnails");
  await cdp.waitFor('return [...document.querySelectorAll(".msg-assistant")].some(x => /red/i.test(x.innerText) && /circle/i.test(x.innerText) && /blue/i.test(x.innerText) && /square/i.test(x.innerText) && /orchard/i.test(x.innerText));', "the agent to identify both pictures and read the file", 120000);
  const answer = await cdp.evaluate('return document.querySelector(".msg-assistant").innerText;');
  await cdp.evaluate('document.querySelector(".msg-user-wrap .tl-picture").click(); return true;');
  await cdp.waitFor('return !!document.querySelector(".tl-viewer[open] img")?.naturalWidth;', "a loaded picture");
  const key = async (key, code, vk) => {
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk });
  };
  await key("ArrowRight", "ArrowRight", 39);
  assert.equal(await cdp.evaluate(`return document.querySelector('[aria-label="Picture number"]').textContent;`), "2 / 2");
  await key("ArrowLeft", "ArrowLeft", 37);
  await key("=", "Equal", 187);
  await cdp.waitFor('return document.querySelector(".tl-viewer-canvas")?.dataset.zoomed === "true";', "keyboard zoom");
  for (const name of ["light", "dark", "glass"]) {
    await theme(name); await shot(`${label.split(" ")[0].toLowerCase()}-viewer-${name}`);
  }
  await key("Escape", "Escape", 27);
  await cdp.waitFor('return !document.querySelector(".tl-viewer");', "Escape to close");
  for (const name of ["light", "dark", "glass"]) {
    await theme(name); await shot(`${label.split(" ")[0].toLowerCase()}-sent-${name}`);
  }
  if (label === "Codex") {
    await runTurn("picture-output", "Use view_image to open logo.png in this project, then copy it to proof.png in this folder. Reply with only a Markdown image link to proof.png.");
    await cdp.waitFor(`const imgs = [...document.querySelectorAll(".tl-turn-cards .tl-pictures img")];
      return ["logo.png", "proof.png"].every(name => imgs.some(i => i.naturalWidth && decodeURIComponent(i.src).endsWith(name)));`,
      "the opened image and the output image in the turn strip");
    const groups = await cdp.evaluate(`return [...document.querySelectorAll(".tl-turn-cards .tl-picture-strip")].filter(s =>
      ["logo.png", "proof.png"].every(name => [...s.querySelectorAll("img")].some(i => decodeURIComponent(i.src).endsWith(name)))).length;`);
    assert.equal(groups, 1);
    for (const name of ["light", "dark", "glass"]) {
      await theme(name); await shot(`codex-output-${name}`);
    }
  }
  return answer;
}
