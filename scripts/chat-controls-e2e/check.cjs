// Driven by run.mjs against a production renderer and an isolated test profile.
const { app, BrowserWindow, protocol } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "agenc-chat-controls-"));
app.setPath("userData", path.join(temp, "profile"));
app.disableHardwareAcceleration();
const repo = path.resolve(__dirname, "../..");
const renderer = process.env.CHAT_RENDERER || path.join(repo, "out/renderer");
const captures = process.env.CHAT_CAPTURES;
const errors = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
protocol.registerSchemesAsPrivileged([{scheme:"agenc-media", privileges:{secure:true, supportFetchAPI:true}}]);

app.whenReady().then(async () => {
  let win;
  try {
    const fixture = fs.readFileSync(path.join(repo, "src/main/outsideAgents/chat/fixtures/claude-pictures.jsonl"), "utf8");
    const images = JSON.parse(fixture.split("\n")[0]).record.message.content.filter(item => item.type === "image");
    protocol.handle("agenc-media", request => {
      const image = request.url.includes("detail.png") ? images[1] : images[0];
      return new Response(Buffer.from(image.source.data, "base64"), { headers: { "content-type": "image/png" } });
    });
    fs.symlinkSync(path.join(renderer, "assets"), path.join(temp, "assets"));
    fs.copyFileSync(process.env.CHAT_FIXTURE, path.join(temp, "fixture.js"));
    const html = fs.readFileSync(path.join(renderer, "index.html"), "utf8");
    fs.writeFileSync(path.join(temp, "index.html"), html.replace('<script type="module"', '<script src="fixture.js"></script><script type="module"')
      .replace("img-src 'self'", "img-src agenc-media: 'self'"));
    win = new BrowserWindow({width:1440,height:900,show:false,useContentSize:true, webPreferences:{offscreen:true, backgroundThrottling:false}});
    const wc = win.webContents;
    const js = body => wc.executeJavaScript(`(async () => { const q = s => document.querySelector(s); const all = s => [...document.querySelectorAll(s)]; ${body} })()`, true);
    const key = (keyCode, modifiers = []) => {
      wc.sendInputEvent({type:"keyDown",keyCode,modifiers});
      wc.sendInputEvent({type:"keyUp",keyCode,modifiers});
    };
    const until = async (label, body) => {
      for (let n = 0; n < 100; n++) { if (await js(body)) return; await sleep(50); }
      throw Error("Timed out: " + label + " | " + (await js("return document.body.innerText.slice(-700)")));
    };
    const click = async selector => { await js(`q(${JSON.stringify(selector)}).click()`); await sleep(280); };
    const type = async text => {
      await js(`const field=q(".composer textarea"); field.focus();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ${JSON.stringify(text)});
        field.setSelectionRange(field.value.length, field.value.length);
        field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}));`);
      await sleep(220);
    };
    const check = async (id, name, body) => {
      if (!await js(body)) { errors.push(id + " " + name); console.error("FAIL", id, name); }
    };
    const shot = async (name, theme, width) => {
      if (!captures) return;
      const file = path.join(captures, name + "-" + width + "-" + theme + ".png");
      fs.mkdirSync(path.dirname(file), {recursive:true});
      const bitmap = await wc.capturePage();
      if (bitmap.isEmpty()) throw Error("Empty capture " + name);
      fs.writeFileSync(file, bitmap.toPNG());
    };
    const open = async (theme, empty, query = {}) => {
      await win.loadFile(path.join(temp, "index.html"), {query:{timeline:"1", outsideAgents:"1", theme, ...(empty ? {empty:"1"} : {}), ...query}});
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", {enabled:true});
      wc.focus();
      await until("home", 'return !!q(".composer textarea") && !!q(".composer-ws")');
      await sleep(370);
    };
    const cases = process.env.CHAT_QUICK ? [[1440,900]] : [[1440,900],[1024,700]];
    for (const [width, height] of cases) {
      win.setContentSize(width, height);
      for (const theme of process.env.CHAT_QUICK ? ["light"] : ["light","dark","glass"]) {
        console.log(width, height, theme);
        await open(theme, true);
        await check(31,"no message placeholder", 'return q(".composer textarea").placeholder === "" && q(".composer textarea").getAttribute("aria-label") === "Message"');
        await shot("01-first/home",theme,width);
        await click(".composer-ws");
        await check(60,"empty workspace choices", 'return q(".ws-empty")?.textContent.trim() === "No projects yet" && !q(".ws-search input")');
        await shot("01-first/workspaces",theme,width);
        await open(theme, false);
        await until("15 chats and worktree", 'return all(".project-list .session-item").length === 15 && !!q(".worktree-start-btn")');
        const openNarrowSidebar = async () => {
          if (width >= 1180 || await js('return q("[data-session-id=chat-0]").getBoundingClientRect().width > 100')) return;
          await click('[aria-label^="Show the sidebar"]');
          await until("narrow sidebar open", 'return q("[data-session-id=chat-0]").getBoundingClientRect().width > 100');
        };
        // Below 1180 px the sidebar folds (#57); the sidebar checks open it with its own toggle.
        if (width < 1180) await check(57,"narrow sidebar folded", 'return q(".sidebar").getBoundingClientRect().width < 4');
        await openNarrowSidebar();
        await check(32,"aligned workspace and worktree", 'const box=s=>q(s).getBoundingClientRect();return Math.abs(box(".composer-inner").left-box(".composer-ws").left)<2 && Math.abs(box(".worktree-start-btn").top-box(".composer-ws").top)<5 && box(".composer-ws").width<box(".composer-inner").width/2');
        await shot("01-first/home-with-project",theme,width);
        // The chat look keeps a long title whole and fades its end out (product decision, 2026-11-18), never "…".
        await check(26,"whole title fading before the menu target", 'const row=q("[data-session-id=chat-0]");const label=row.querySelector(".label");return label.textContent==="Describe the shapes in this picture and compare their sizes" && label.scrollWidth>label.clientWidth && getComputedStyle(label).maskImage.includes("linear-gradient") && label.getBoundingClientRect().right<=row.querySelector(".session-menu-btn").getBoundingClientRect().left && q("[data-session-id=chat-3] .label").textContent==="Refresh the catalog"');
        await check(27,"agent identity, activity and timestamps", 'return all(".project-entry").length===9 && all(".project-list .session-agent-mark").length===15 && all(".project-list time").length===15 && !q(".project-list .session-glyph") && !!q("[data-session-id=chat-1] .running") && !!q("[data-session-id=chat-2] .waiting")');
        // The owner's chips (2026-11-18): a word at rest; the menu opens out of the chip with each option in full.
        await check(34,"permission chip fits at rest", 'const t=q(".permission-trigger");return t.textContent==="Ask" && t.getAttribute("aria-expanded")==="false" && t.offsetWidth<115');
        await click(".permission-trigger");
        await check(34,"permission menu marks the chip's row", 'const t=q(".permission-trigger"), row=q(".permission-options [aria-checked=true]");return t.getAttribute("aria-expanded")==="true" && row?.textContent==="Ask for every tool" && row.textContent.includes(t.textContent) && all(".permission-options [aria-checked]").length===4');
        await shot("04-coding/permission-menu",theme,width);
        await click(".permission-trigger");
        for (const [trigger,name] of [["@","files"],["$","skills"],["/","commands"]]) {
          await type(trigger);
          await until(name, 'return !!q(".composer-catalog-menu [role=option]")');
          if(trigger === "$") await check(55,"project skills, tooltips and compact rows", 'const rows=all(".composer-catalog-menu [role=option]");return rows.every(r=>r.textContent.trim()===r.querySelector(".composer-catalog-label").textContent && r.title && r.offsetHeight<=36) && !rows.some(r=>r.textContent.includes("solana"))');
          await shot("18-composer/" + name,theme,width);
          if(trigger === "$") { await type("$solana"); await check(55,"other skills searchable",'return q(".composer-catalog-label")?.textContent==="$solana-market"'); }
          await type("");
        }
        await click("[data-session-id=chat-0] .session-item-main");
        await until("chat transcript", 'return !!q(".msg-user-text") && !!q(".tl-sent-pictures img")');
        await sleep(280);
        await type("/");
        await until("chat commands", 'return !!q(".composer-catalog-label")');
        await check(56,"internal command hidden", 'return !all(".composer-catalog-label").some(n=>n.textContent==="/resolve") && !q(".composer-mention-menu-kind")');
        await shot("18-composer/chat-commands",theme,width);
        await type("");
        await js('q(".composer textarea").focus()');
        await openNarrowSidebar();
        wc.sendInputEvent({type:"mouseMove",x:width-15,y:height-50});
        await sleep(200);
        await check(69,"inactive options and empty project actions quiet", 'return getComputedStyle(q(".session-item.active .session-menu-btn")).opacity==="0" && all(".project-entry").some(p=>!p.querySelector(".session-item") && getComputedStyle(p.querySelector(".project-add-btn")).opacity==="0")');
        const point = await js('const rect=q("[data-session-id=chat-1]").getBoundingClientRect();return {x:Math.round(rect.left+32),y:Math.round(rect.top+rect.height/2)}');
        wc.sendInputEvent({type:"mouseMove",...point}); await sleep(300);
        await check(69,"hover reveals only hovered menu", 'return getComputedStyle(q("[data-session-id=chat-1] .session-menu-btn")).opacity==="1" && getComputedStyle(q(".session-item.active .session-menu-btn")).opacity==="0"');
        await shot("17-sidebar/many-hover",theme,width);
        if (captures) {
          await js('all(".project-entry").at(-1).scrollIntoView({block:"nearest",behavior:"instant"})');
          await sleep(180);
          await shot("17-sidebar/empty-projects",theme,width);
          await js('q("[data-session-id=chat-0]").scrollIntoView({block:"nearest",behavior:"instant"})');
        }
        await type("plan");
        // A pinned mode is its icon, named for assistive tech. Reply length shows only on a model that takes it (not Sonnet).
        await check(33,"mode chip and no reply length on this model", 'return q(".permission-trigger").textContent==="Ask" && !q(".permission-trigger svg") && q(".mode-chip")?.getAttribute("aria-label")==="Plan mode, remove" && !!q(".mode-chip .mode-chip-icon svg") && !q(".mode-chip-name") && !q(".response-detail-trigger")');
        await shot("07-plan/composer-modes",theme,width);
        await type("");
        await click('.composer [aria-label=Add]');
        await click(".composer-add-menu button");
        await until("attachment", 'return !!q(".composer-attachment-x")');
        await check(65,"attachment name and visible remove", 'return q(".composer-attachment-name")?.textContent==="shapes.png" && getComputedStyle(q(".composer-attachment-x")).opacity==="1" && q(".composer-attachment-x").getAttribute("aria-label")==="Remove shapes.png"');
        await shot("10-pictures/composer-with-picture",theme,width);
        await click(".composer-attachment-x");
        await check(65,"remove works",'return !q(".composer-attachment")');
        await check(58,"composer under the transcript", 'return q(".composer").getBoundingClientRect().top >= q(".transcript-zone").getBoundingClientRect().bottom - 2');
        await check(65,"sent picture right above its bubble",'const pic=q(".msg-user-wrap > .tl-sent-pictures"), bubble=pic?.parentElement.querySelector(":scope > .msg-user"), agent=q(".tl-pictures:not(.tl-sent-pictures)");return !!bubble && pic.getBoundingClientRect().bottom<=bubble.getBoundingClientRect().top && !!agent?.querySelector("img") && agent.offsetWidth<=115');
        await shot("10-pictures/turn-done",theme,width);
        await click(".tl-sent-pictures button");
        await check(65,"viewer separates senders and uses UI type",'return !!q(".tl-viewer[open]") && !q(".tl-viewer-bar > span[aria-label]") && !getComputedStyle(q(".tl-viewer strong")).fontFamily.includes("Mono")');
        await shot("10-pictures/viewer",theme,width);
        await click('[aria-label="Close viewer"]');
        await openNarrowSidebar();
        await js('q(".composer textarea").focus()');
        const stops=[];
        // The composer's model trigger (always enabled; the look draws no microphone, Whisper is the header's).
        let gotControl=false, gotSidebar=false;
        for(let i=0; i<160; i++) {
          key("Tab"); await sleep(15);
          const focus=await js('const e=document.activeElement;return {zone:e.closest(".composer")?"composer":e.closest(".transcript-zone")?"transcript":e.closest(".sidebar")?"sidebar":"other",control:e.matches(".composer .mep-pill"), ring:getComputedStyle(e).outlineWidth, name:e.className,visible:e.matches(":focus-visible"),docFocus:document.hasFocus()};');
          if(stops.at(-1)!==focus.zone) stops.push(focus.zone);
          if(focus.control) {gotControl=focus.visible && parseFloat(focus.ring)>=2;await shot("20-narrow/control-focus",theme,width);}
          if(!gotSidebar && focus.name==="session-item-main") {
            gotSidebar=focus.visible && parseFloat(focus.ring)>=2;
            await shot("20-narrow/sidebar-focus",theme,width);
          }
          if(stops.includes("sidebar") && stops.includes("transcript") && focus.zone==="composer")break;
        }
        if(stops.indexOf("transcript")<1 || stops.indexOf("sidebar")<=stops.indexOf("transcript") || !gotSidebar || !gotControl) {
          errors.push("58 keyboard " + stops.join(" > ") + " rings " + [gotSidebar,gotControl]); console.error(errors.at(-1));
        }
        // An outside agent's chat uses the same chip word, and has no reply length.
        await openNarrowSidebar();
        await click("[data-session-id=chat-1] .session-item-main");
        await until("Claude Code chat", 'return !!q(".composer .permission-trigger")');
        await check(33,"outside chat chips match", 'return q(".composer .permission-trigger").textContent==="Ask" && !q(".composer .permission-trigger svg") && !q(".composer .response-detail-trigger")');
        await shot("15-picker/claude-chat-controls",theme,width);
      }
    }
    await open("light", false, { slowEffort: "1" });
    await type("One short answer");
    key("Enter");
    await until("new Core session", "return window.effortProbe.created");
    await js("window.effortProbe.release()");
    await until("first Core prompt", "return window.effortProbe.sent.length === 1");
    await check("effort", "first Core prompt uses the saved effort", 'return window.effortProbe.sent[0].reasoningEffort === "low"');
    if(errors.length) throw Error(errors.join("\n"));
    console.log("PASS: 12 chat controls findings");
  } catch(error) { console.error(error); process.exitCode=1; }
  finally { win?.destroy(); app.exit(process.exitCode ?? 0); }
});
app.on("quit",()=>fs.rmSync(temp,{recursive:true,force:true}));
