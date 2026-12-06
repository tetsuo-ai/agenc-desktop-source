// Local preview wallet and an authenticated recovery/notification fixture.
// review: "Waiting for you" shows one row per item; it presses Review and Details as a person would.
module.exports = async function checkBusiness({review,js,place,until,untilText,clickText,gone,assert,reload}) {
  await reload();
  await until('.market-balance');
  await place('Jobs');
  await js(`[...document.querySelectorAll('.market-tabs button')].find(b => b.innerText.startsWith('Working on')).click();`);
  await untilText('Set up to take work');
  await clickText('Set up to take work');
  await untilText('Set up My assistant to take work');
  await review();
  await untilText('You will choose each open job');
  // Real test 4: the card led with 17 lines and SOL decimals. Now one total and a few lines in cents; every figure behind Details.
  await untilText('from your main balance');
  const setupCard = await js(`const c=document.querySelector('[aria-label="Worker setup"]'); return {text:c.innerText, lines:c.querySelectorAll('.chat-market-lines > div').length};`);
  assert.doesNotMatch(setupCard.text, /\bSOL\b|\$\d+\.\d{3}/, 'worker setup card: SOL or a long decimal before Details');
  assert.doesNotMatch(setupCard.text, /Total from your main balance/, 'worker setup card: every figure in the open');
  assert.ok(setupCard.lines <= 4, `worker setup card: ${setupCard.lines} lines before Details`);
  await js(`document.querySelector('[aria-label="Worker setup"] details summary').click();`);
  await untilText('Total from your main balance');
  await clickText('Approve worker setup');
  await untilText('Browse open jobs');
  const setup = await js("return window.agenc.marketCall('overview',{}).then(v=>v.result.agents[0].earn)");
  assert.equal(setup.chooseOpenJobs,true);
  assert.equal(setup.offers.length,0);

  async function install() {
    await js(`window.__mockMarketTurnedDown();
      const original = window.agenc.marketCall.bind(window.agenc);
      window.agenc.marketCall = async (method,p) => {
        if (method === 'jobs.dismiss') { sessionStorage.setItem('dismissed-event',p.id); return {ok:true,result:{dismissed:true}}; }
        // A second turned-down job, already disputed: it has no row of its own, so its reminders are the rows.
        const disputedCopy = job => ({...job,id:job.id+'-disputed',title:'Shop sign words, disputed',canDispute:false,turnDown:{...job.turnDown,disputed:true}});
        if (method === 'jobs.list' && p.role === 'working') {
          const answer = await original(method,p);
          const turned = answer.result.jobs.find(j=>j.status === 'in_review');
          return turned ? {...answer,result:{...answer.result,jobs:[...answer.result.jobs,disputedCopy(turned)]}} : answer;
        }
        if (method === 'business.status' || method === 'jobs.inbox') {
          const jobs = (await original('jobs.list',{role:'working'})).result.jobs;
          // A reminder for the turned-down job repeats its own turn-down row, so it is not drawn (real test 3: one row per thing).
          const turned = jobs.find(j=>j.status === 'in_review');
          const job = disputedCopy(turned);
          const link = {jobId:job.id,agentId:job.agentId,role:job.role};
          if (method === 'business.status') return {ok:true,result:{
            restoredAt:34,requiresConsent:sessionStorage.getItem('fresh-room') !== '34',
            obligations:[{...link,title:job.title,task:job.task}],pendingSignatures:['pending-record'],drafts:1,services:1}};
          const events = ['earlier','missed'].filter(id=>id !== sessionStorage.getItem('dismissed-event')).map(id=>({
            ...link,id,event:'dispute',title:id === 'earlier' ? 'Earlier reminder' : 'Missed reminder',dueAt:Date.now()+30000,stage:'soon'}));
          events.push({jobId:turned.id,agentId:turned.agentId,role:turned.role,id:'repeat',event:'dispute',title:'Repeated reminder',dueAt:Date.now()+30000,stage:'soon'});
          return {ok:true,result:{actions:events}};
        }
        if (method === 'business.resume') {
          if(p.restoredAt !== 34) throw new Error('stale consent');
          sessionStorage.setItem('fresh-room','34'); return {ok:true,result:{requiresConsent:false}};
        }
        return original(method,p);
      };
      window.__mockMarketEarning({takeJobs:true,room:null});`);
  }
  await install();
  await untilText('Earlier reminder');
  assert.equal(await js("return document.querySelector('.market-needs').innerText.includes('Repeated reminder')"),false,'a reminder that repeats a row is not drawn');
  await review();
  await clickText('Dismiss reminder','[aria-label="Earlier reminder"]');
  await reload();
  await until('.market-balance');
  await install();
  await untilText('Missed reminder');
  assert.equal(await js("return document.querySelector('.market-needs').innerText.includes('Earlier reminder')"),false);
  await clickText('Open job','[aria-label="Missed reminder"]');
  await until('.market-job.open .market-job-panel');
  const selected = await js("return window.agenc.marketCall('jobs.list',{role:'working'}).then(v=>v.result.jobs.find(j=>j.turnDown&&j.turnDown.disputed).title)");
  assert.ok(await js("return [...document.querySelectorAll('.market-job.open')].some(e=>e.innerText.includes(" + JSON.stringify(selected) + "))"));
  const recovery = '[aria-label="Restored business"]';
  await untilText('Review restored work');
  await review();
  await untilText('Signed operations to reconcile');
  assert.ok(await js("return document.querySelector('" + recovery + " button:last-of-type') !== null"));
  assert.ok(await js("return [...document.querySelectorAll('" + recovery + " button')].find(b=>b.innerText.includes('Check room')).disabled"));
  await js("document.querySelector('" + recovery + " input').click();");
  await clickText('Check room and confirm device',recovery);
  await gone(recovery);
};
