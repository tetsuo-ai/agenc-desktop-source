const { app, BrowserWindow } = require('electron');
app.setPath('userData', require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'tl-asks-profile-')));
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const [directory, captures] = process.argv.slice(-2);
app.disableHardwareAcceleration();
const guard = setTimeout(() => app.exit(1), 90000);
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1100, height: 1000, show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  window.webContents.on('console-message', (_, level, message) => { if (level >= 3) errors.push(message); });
  const js = code => window.webContents.executeJavaScript(`(()=>{${code}})()`, true);
  const wait = () => new Promise(resolve => setTimeout(resolve, 150));
  const click = async selector => { assert.equal(await js(`const b=document.querySelector(${JSON.stringify(selector)}); if(!b || b.matches(':disabled')) return false; b.click(); return true;`), true, selector); await wait(); };
  const setup = async kind => { await js(`window.asksTest.setup(${JSON.stringify(kind)});`); await wait(); };
  const shot = async name => { await wait(); const image = await window.webContents.capturePage(); assert.equal(image.isEmpty(), false); writeFileSync(join(captures, name+'.png'), image.toPNG()); };
  const fill = async (selector, value) => { await js(`const el=document.querySelector(${JSON.stringify(selector)}); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true}));`); await wait(); };
  const checks = [];
  try {
    await window.loadFile(join(directory, 'index.html')); await wait();
    for (const theme of ['light', 'dark', 'glass']) {
      await js(`document.documentElement.className=${JSON.stringify(theme==='light'?'platform-linux':`platform-linux theme-dark${theme==='glass'?' theme-glass':''}`)};`);
      for (const kind of ['command', 'edit', 'plan', 'question', 'consent']) {
        await setup(kind);
        const facts = await js(`const card=document.querySelector('.tl-ask'); return {inside:!!card.closest('.transcript'), fixed:[...document.querySelectorAll('.tl-ask .perm-sheet')].some(el=>getComputedStyle(el).position==='fixed'), wider:[...document.querySelectorAll('.tl-ask')].some(el=>el.getBoundingClientRect().right>innerWidth), composer:!!document.querySelector('.composer'), em:document.body.innerText.includes('—')};`);
        assert.equal(facts.inside, kind!=='question'); assert.equal(facts.fixed, false); assert.equal(facts.wider, false); assert.equal(facts.em, false);
        assert.equal(facts.composer, kind!=='question');
        if (kind === 'edit') {
          // The change preview is drawn by DiffView: a red removed row and a green added row, no raw patch text.
          const diff = await js(`const del=document.querySelector('.tl-ask-diff .diff-del .diff-text'), add=document.querySelector('.tl-ask-diff .diff-add .diff-text'); return {del:del?.textContent, add:add?.textContent, delColor:del&&getComputedStyle(del).color, addColor:add&&getComputedStyle(add).color, raw:!!document.querySelector('pre.tl-ask-diff'), patchText:document.querySelector('.tl-ask details').innerText.includes('*** ')};`);
          assert.equal(diff.del, 'return a - b;'); assert.equal(diff.add, 'return a + b;');
          assert.equal(diff.raw, false); assert.equal(diff.patchText, false);
          const [dr, dg] = diff.delColor.match(/\d+/g).map(Number); const [ar, ag] = diff.addColor.match(/\d+/g).map(Number);
          assert.ok(dr > dg && ag > ar, JSON.stringify(diff));
          facts.diff = diff;
        }
        const contrast = await js(`
          const rgba=s=>{const n=s.match(/[\\d.]+/g)?.map(Number)||[0,0,0,0];return [n[0],n[1],n[2],n[3]??1];};
          const mix=(f,b)=>[0,1,2].map(i=>f[i]*f[3]+b[i]*(1-f[3]));
          const lum=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
          return [...document.querySelectorAll('.tl-ask-label,.tl-ask-note,.tl-ask .perm-choice-hint,.tl-ask .permission-request-reason')].filter(el=>el.textContent.trim()).map(el=>{
            let bg=[255,255,255]; const chain=[];for(let n=el;n;n=n.parentElement)chain.unshift(n);
            for(const n of chain)bg=mix(rgba(getComputedStyle(n).backgroundColor),bg);
            const a=lum(bg),b=lum(mix(rgba(getComputedStyle(el).color),bg));return {text:el.textContent,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
          });`);
        assert.ok(contrast.every(item=>item.ratio>=4.5), JSON.stringify({theme,kind,contrast}));
        await shot(`${kind}-${theme}`);
        checks.push({theme,kind,...facts,contrast});
      }
    }
    await setup('question');
    await click('.tl-ask-panel .perm-choice:nth-of-type(2)');
    assert.match(await js(`return document.querySelector('.tl-ask-panel').innerText;`), /Who will read/);
    await click('.tl-ask-panel .ask-pager-btn');
    assert.match(await js(`return document.querySelector('.tl-ask-panel').innerText;`), /Which report/);
    await click('.tl-ask-panel .ask-pager-btn:last-child');
    await fill('.tl-ask-panel input', 'The project owner');
    await click('.tl-ask-panel .ask-send');
    assert.deepEqual(await js(`return window.asksTest.responses[0].response;`), {kind:'request_user_input',answers:{format:'Detailed report',audience:'The project owner'}});
    assert.equal(await js(`return !!document.querySelector('.composer');`),true);
    await js(`window.asksTest.finish();`); await wait();
    assert.equal(await js(`return !!document.querySelector('[data-timeline="fold"]');`),true);
    await click('.tl-work-head');
    assert.match(await js(`return document.querySelector('.tl-ask-line').innerText;`), /The project owner/);
    await shot('answered-question-fold');
    await setup('question'); await click('.tl-ask-panel .ask-skip');
    assert.deepEqual(await js(`return window.asksTest.responses[0].response.answers;`), {format:'',audience:''});
    await setup('consent');
    assert.equal(await js(`return document.querySelector('.cross-provider-consent').innerText.includes('Allow for this session');`), false);
    await click('.cross-provider-actions button:last-child');
    assert.deepEqual(await js(`return window.asksTest.responses[0].decision;`), {behavior:'allow',scope:'once',approvalKind:'cross_provider_spawn'});
    await setup('plan'); await click('.tl-plan-actions .btn-secondary'); await click('.tl-plan-feedback .ask-send');
    assert.deepEqual(await js(`return window.asksTest.responses[0].decision;`), {behavior:'allow',scope:'once',exitPlan:{action:'revise'}});
    await setup('plan'); await click('.tl-plan-actions .btn-primary');
    assert.deepEqual(await js(`return window.asksTest.responses[0].decision;`), {behavior:'allow',scope:'once',exitPlan:{action:'approve'}});
    await setup('conflict'); assert.equal(await js(`return document.querySelector('.tl-plan-actions .btn-primary').matches(':disabled');`),true);
    await setup('command'); await js(`window.asksTest.finish();`); await wait();
    assert.equal(await js(`return [...document.querySelectorAll('.permission-decision')].every(el=>el.matches(':disabled'));`),true);
    await js(`document.querySelector('.permission-decision.primary').click();`);
    assert.equal(await js(`return window.asksTest.responses.length;`),0);
    await shot('expired-command');
    await setup('command'); await click('.permission-decision.primary');
    assert.deepEqual(await js(`return window.asksTest.responses[0].decision;`),{behavior:'allow',scope:'once'});
    await setup('mcp'); await click('.select-trigger'); await click('[role="option"][data-value="json"]').catch(async()=>{
      await js(`const b=[...document.querySelectorAll('[role="option"]')].find(b=>b.innerText.includes('JSON')); b.click();`); await wait();
    });
    await click('.dialog-actions .btn-primary');
    assert.deepEqual(await js(`return window.asksTest.responses[0].response;`),{kind:'mcp',action:'accept',content:{format:'json'}});
    assert.deepEqual(errors, []);
    writeFileSync(join(captures,'component-result.json'),JSON.stringify({ok:true,checks},null,2));
    console.log('Inline ask interactions and three-theme captures passed.');
  } catch(error) { console.error(error); console.error(errors); await shot('component-failure').catch(()=>{}); process.exitCode=1; }
  finally { clearTimeout(guard); window.destroy(); app.exit(process.exitCode||0); }
});
