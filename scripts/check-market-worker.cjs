// Exercise the real Jobs tab and approval card against a wallet double. It only
// replaces the preview's in-memory read/quote methods, never the service.
// review: the card a Review asks for opens under its row in "Waiting for you".
module.exports = async function checkWorker({ review, js, place, untilText, panelText, clickText, pressInCard, capture, assert }) {
  // The worker card's main button names its amount when there is one ("Take job, put down $0.90", "Submit result for $0.01").
  const clickWork = async (label) => {
    await pressInCard(async () => {
      let ok = false;
      for (let i = 0; i < 20 && !ok; i++) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, 100));
        ok = await js(`const b=[...document.querySelectorAll('.market-approvals button')].find(x=>{const t=x.innerText.trim(); return (t===${JSON.stringify(label)} || t.startsWith(${JSON.stringify(label + ' for ')}) || t.startsWith(${JSON.stringify(label + ', put down ')})) && !x.disabled && x.offsetParent!==null;}); if(!b) return false; b.click(); return true;`);
      }
      assert.ok(ok, `no enabled worker button "${label}"`);
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  await js(`
    const original = window.agenc.marketCall.bind(window.agenc);
    let held = false, revised = false, pending = [], manual = false, paused = false, expired = false, written = '';
    window.__expiredWorkerClaim = () => { held = true; expired = true; };
    const money = cents => ({ usdCents: cents, lamports: String(Math.round(cents * 100000)) });
    const job = { task: 'worker-preview', worker: 'worker-address', buyer: 'buyer-address', title: 'Describe the garden', request: 'Describe the plants.',
      criteria: ['Name two plants.', 'Include the final criterion.'], brief: 'Complete verified brief', reward: money(100), payout: money(95), deposit: money(50),
      networkFee: money(1), modelBudgetCents: 100, rent: money(25), recordRent: money(10), feeReserve: money(1), deadline: 1800003600,
      reviewSeconds: 3600, releaseBy: null, expiresAt: null, resultHash: null, resultBytes: null, preview: null, canRelease: false, canSubmit: false };
    window.agenc.marketCall = async (method, args) => {
      if (method === 'overview') {
        const answer = await original(method, args);
        const agent = answer.result.agents[0];
        agent.earn = { ...agent.earn, enabled: true, retired: false, chooseOpenJobs: manual };
        answer.result.capabilities = [...answer.result.capabilities.filter(c => c !== 'own-delivery-v2'), 'own-delivery-v2'];
        return answer;
      }
      let result;
      const releaseBy = 1800003600;
      const end = new Date(releaseBy * 1000).toISOString();
      const restart = new Date((releaseBy + 1) * 1000).toISOString();
      const active = { ...job, canRelease: !paused, canSubmit: true, depositReturns: null,
        modelBudgetCents: null, networkFee: money(0.05), brief: '', request: '', criteria: [],
        releaseWindow: { phase: paused ? 'paused' : 'early', pauseAt: releaseBy - 600, resumeAt: releaseBy + 1, lateRecipient: 'buyer-address',
          notice: paused ? 'Giving back this claim is paused. Check again at ' + restart + '.' :
            'If the release lands at or before ' + end + ', the worker (worker-address) gets the deposit. If it lands later, the buyer (buyer-address) gets it.' },
        expiresAt: 1800007200, releaseBy: 1800003600, correctionEndsAt: 1800002880, resultBytes: 32, resultHash: 'ab'.repeat(32), preview: 'Room result: lavender and thyme.' };
      if (revised) Object.assign(active, {resultHash: 'cd'.repeat(32), preview: 'Corrected garden report.', resultBytes: 24});
      if (written) Object.assign(active, {resultHash: 'ef'.repeat(32), preview: written, resultBytes: written.length});
      if (expired) Object.assign(active, { cleanup: true, cleanupRecipient: job.buyer, canRelease: true,
        releaseBy: null, releaseWindow: null, canSubmit: false });
      switch (method) {
        case 'work.list': result = { jobs: held || (args.task && args.task !== job.task) ? [] : [job], next: null, held: held ? active : null }; break;
        case 'work.inspect': {
          if (args.hash !== active.resultHash) throw new Error('stale result');
          const file = {name:'garden.txt',sha256:'fef8cec0ffdcbf78b64df6bd244dd57a0224531513cd85e16b354d92264676b6',bytes:8,type:'text/plain'};
          const body = args.part === file.sha256 ? 'lavender' : 'first page '.repeat(5500) + 'last verified line';
          const slice = body.slice(args.offset,args.offset + 45000);
          result = {hash:active.resultHash,part:args.part,base64:btoa(slice),totalBytes:body.length,
            next:args.offset + slice.length < body.length ? args.offset + slice.length : null,files:[file],correctionCents:revised ? 0 : 5};
          break;
        }
        case 'work.correct':
          if (args.hash !== active.resultHash || revised || args.note !== 'Correct the final line') throw new Error('wrong revision');
          revised = true; pending = []; result = {hash:'cd'.repeat(32)}; break;
        case 'work.choose': manual = args.manual; result = { manual }; break;
        case 'work.write':
          if (args.task !== job.task || !held) throw new Error('not held');
          written = args.text; pending = []; result = {hash:'ef'.repeat(32)}; break;
        case 'work.pending': result = pending; break;
        case 'work.quote':
          result = { id: 'choice', agentId: args.agentId, action: args.action, job: held ? active : job,
            flows: [{ label: 'Claim deposit', from: 'worker-address', to: 'claim-address', amount: money(50) }],
            balances: [{ account: 'worker-address', net: money(-86) }],
            charge: money(86), dailyRemaining: money(200), expiresAt: Date.now() + 300000 };
          if (args.action === 'release') {
            const flow = { label: 'Claim deposit returned or paid', from: 'claim-address', to: 'worker-address', amount: money(50) };
            const fee = { label: 'Network fee', from: 'worker-address', to: 'Network', amount: active.networkFee };
            const rent = { label: 'Claim rent and remaining balance returned', from: flow.from, to: flow.to, amount: money(23.0376) };
            const closed = { account: 'claim-address', net: money(-73.0376) };
            result.charge = fee.amount;
            result.flows = [fee, flow, rent];
            result.balances = [closed, { account: 'worker-address', net: money(72.9876) }];
            result.afterWindow = { flows: [fee, { ...flow, to: 'buyer-address' }, rent], balances: [
              closed, { account: 'worker-address', net: money(22.9876) }, { account: 'buyer-address', net: money(50) }] };
          }
          if (expired && args.action === 'release') {
            result.flows = [...result.afterWindow.flows, { label: 'Cleanup reward', from: 'reward-account', to: job.worker, amount: money(0.01) }];
            result.balances = [result.afterWindow.balances[0], { account: job.worker, net: money(22.9976) },
              result.afterWindow.balances[2], { account: 'reward-account', net: money(-0.01) }];
            delete result.afterWindow;
          }
          pending = [result]; break;
        case 'work.decide':
          if (!pending.length || args.id !== pending[0].id) throw new Error('wrong quote');
          if (!args.approve && pending[0].action === 'release') paused = true;
          if (!args.approve && pending[0].action === 'submit') written = '';
          if (args.approve) held = pending[0].action === 'claim';
          pending = []; result = { approved: args.approve }; break;
        default: return original(method, args);
      }
      return { ok: true, result };
    };
    window.__mockMarketEarning({ takeJobs: true, room: null });
  `);
  await place('Jobs');
  await js(`[...document.querySelectorAll('.market-tabs button')].find(b => b.innerText.startsWith('Working on')).click();`);
  // The change to earning reaches the worker list on the next overview.
  await panelText('Browse open jobs', '[aria-labelledby="market-jobs-title"]');
  await clickText('Browse open jobs');
  await untilText('Describe the garden');
  await js(`const input = document.querySelector('input[aria-label="Task address"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'another-task');
    input.dispatchEvent(new Event('input', { bubbles: true }));`);
  await clickText('Find job');
  await untilText('No eligible jobs');
  // A refresh stays on the job that was asked for. Back to open jobs leaves it.
  await clickText('Refresh jobs');
  await untilText('No eligible jobs');
  const asked = () => js('return document.querySelector(\'input[aria-label="Task address"]\')?.value;');
  assert.equal(await asked(), 'another-task');
  await clickText('Back to open jobs');
  await panelText('Browse open jobs', '[aria-labelledby="market-jobs-title"]');
  await clickText('Browse open jobs');
  await untilText('Describe the garden');
  assert.equal(await asked(), '');
  await clickText('Review claim');
  await review();
  await untilText('Counts as spent today');
  const raw = () => js('return document.querySelector(".market-approvals").textContent;');
  assert.match(await js('return document.querySelector(".market-approvals").innerText;'), /Deposit\s+\$0\.50/);
  const terms = await js('return document.querySelector(".market-approvals").innerText;');
  for (const expected of ['Your agent to Job account', 'Leaves your agent now', 'Include the final criterion.', 'its last step can go a little over']) assert.ok(terms.includes(expected), expected);
  assert.ok(!/lamports|worker-address/.test(terms), 'raw amounts and addresses stay behind Details');
  assert.ok((await raw()).includes('worker-address to claim-address'), 'the addresses are under Details');
  assert.ok((await js('return document.querySelector(".market-approvals").innerHTML;')).includes('data-lamports="5000000"'), 'the exact figure stays in data-lamports');
  await capture('market-worker-claim');
  await clickWork('Take job');
  await place('Jobs');
  await clickText('Refresh jobs');
  // A job room has no internet: the person hands in what they did outside it, and the card shows it before their yes.
  await clickText('Write the delivery myself');
  await untilText('Nothing is sent before your yes.');
  const jobs = '[aria-labelledby="market-jobs-title"]';
  assert.ok(await js(`const box = document.querySelector('${jobs} textarea').closest('label').parentElement;
    return [...box.querySelectorAll('button')].find(b => b.innerText.trim() === 'Review submission').disabled;`), 'nothing to hand in yet');
  await js(`const own = document.querySelector('${jobs} textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(own,'The pull request: https://example.com/garden/pull/27');
    own.dispatchEvent(new Event('input',{bubbles:true})); own.scrollIntoView({block:'center'});`);
  assert.equal(await js(`return [...document.querySelectorAll('${jobs} button')].filter(b => b.innerText.trim() === 'Review submission').length;`), 1, 'one button submits while the person writes');
  await capture('market-worker-own-delivery');
  await js(`const box = document.querySelector('${jobs} textarea').closest('label').parentElement;
    [...box.querySelectorAll('button')].find(b => b.innerText.trim() === 'Review submission').click();`);
  await review();
  await untilText('The pull request: https://example.com/garden/pull/27');
  assert.equal(await js(`return document.querySelector('${jobs} textarea');`), null);
  await capture('market-worker-own-delivery-card');
  await clickText('Decline', '.market-approvals');
  await place('Jobs');
  await clickText('Refresh jobs');
  await clickText('Review release');
  await review();
  await untilText('If it is given back too late');
  const release = await js('return document.querySelector(".market-approvals").innerText;');
  // The window in the person's own time and the parties as who they are; the addresses wait behind Details (real test 3).
  for (const expected of ['Give it back by ', 'After that the buyer gets it, as if nothing had been delivered.', 'Job account to Your agent',
    'Job account to Buyer']) assert.ok(release.includes(expected), expected);
  assert.ok(!/worker-address|buyer-address|at or before|\d{4}-\d\d-\d\dT/.test(release), 'no address, UTC time or wallet notice on the release card');
  assert.ok((await raw()).includes('Buyer: buyer-address'), 'the buyer address is under Details');
  for (const expected of ['claim-address to worker-address', 'claim-address to buyer-address']) assert.ok((await raw()).includes(expected), expected);
  assert.ok((await js('return document.querySelector(".market-approvals").innerHTML;')).includes('data-lamports="2298760"'));
  await capture('market-worker-release');
  await clickText('Decline', '.market-approvals');
  await place('Jobs');
  await clickText('Refresh jobs');
  await untilText('Giving it back is paused until ');
  assert.ok(!(await js('return document.body.innerText;')).includes(new Date(1800003601000).toISOString()), 'the pause names local time, not UTC');
  assert.ok(!(await js('return document.body.innerText;')).includes('Review release'));
  await clickText('Review submission');
  await review();
  await untilText('Room result: lavender and thyme.');
  // rt15-a 5: the result's hash and file addresses are behind Details, the preview in the open is plain.
  assert.ok((await raw()).includes('SHA-256'), 'the result hash is under Details');
  await clickText('Inspect full result', '.market-approvals');
  await untilText('last verified line');
  await clickText('garden.txt (8 bytes)', '.market-approvals');
  await untilText('Save verified garden.txt');
  await js(`const note = document.querySelector('.market-approvals textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(note,'Correct the final line');
    note.dispatchEvent(new Event('input',{bubbles:true}));`);
  await untilText('so there is still time to submit or give back the claim.');
  await clickText('Send back for correction', '.market-approvals');
  await place('Jobs');
  await clickText('Refresh jobs');
  await clickText('Review submission');
  await review();
  await untilText('Corrected garden report.');
  await clickWork('Submit result');
  await js('window.__expiredWorkerClaim();');
  await place('Jobs');
  await clickText('Refresh jobs');
  await untilText('Close overdue job');
  assert.ok(!(await js('return document.body.innerText;')).includes('Review submission'));
  await clickText('Close overdue job');
  await review();
  await panelText('Close overdue job for less than $0.01', '.market-approvals');
  await untilText('Close an overdue job: Describe the garden');
  const cleanup = await js('return document.querySelector(".market-approvals").innerText;');
  for (const text of ['Deposit recipient', 'Buyer', 'Job account to Your agent', 'Reward for closing it',
    'This job is over for your agent. Its deposit goes to the buyer. Closing it brings back the rest.']) assert.ok(cleanup.includes(text), text);
  for (const text of ['buyer-address', 'claim-address to worker-address']) assert.ok((await raw()).includes(text), text);
  assert.ok((await js('return document.querySelector(".market-approvals").innerHTML;')).includes('data-lamports="2299760"'));
  await capture('market-worker-expired-claim');
  await clickWork('Close overdue job');
  await place('Jobs');
  await clickText('Refresh jobs');
  await untilText('Review claim');
};
