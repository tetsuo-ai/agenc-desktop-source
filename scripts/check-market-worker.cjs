// Exercise the real Jobs tab and approval card against a wallet double. It only
// replaces the preview's in-memory read/quote methods, never the service.
// review: the card a Review asks for opens under its row in "Waiting for you".
module.exports = async function checkWorker({ review, js, place, untilText, clickText, capture, assert }) {
  // The worker card's main button names its amount when there is one ("Take job for $0.90").
  const clickWork = async (label) => {
    let ok = false;
    for (let i = 0; i < 20 && !ok; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 100));
      ok = await js(`const b=[...document.querySelectorAll('.market-approvals button')].find(x=>{const t=x.innerText.trim(); return (t===${JSON.stringify(label)} || t.startsWith(${JSON.stringify(label + ' for ')})) && !x.disabled && x.offsetParent!==null;}); if(!b) return false; b.click(); return true;`);
    }
    assert.ok(ok, `no enabled worker button "${label}"`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  await js(`
    const original = window.agenc.marketCall.bind(window.agenc);
    let held = false, revised = false, pending = [], manual = false, paused = false, expired = false;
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
      if (revised) Object.assign(active, {resultHash: 'cd'.repeat(32), preview: 'Corrected garden report.'});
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
  await untilText('Browse open jobs');
  await clickText('Browse open jobs');
  await untilText('Describe the garden');
  await js(`const input = document.querySelector('input[aria-label="Task address"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'another-task');
    input.dispatchEvent(new Event('input', { bubbles: true }));`);
  await clickText('Find job');
  await untilText('No eligible jobs');
  await clickText('Refresh jobs');
  assert.equal(await js('return document.querySelector(\'input[aria-label="Task address"]\').value;'), '');
  await clickText('Review claim');
  await review();
  await untilText("Taken from today's amount");
  const raw = () => js('return document.querySelector(".market-approvals").textContent;');
  assert.match(await js('return document.querySelector(".market-approvals").innerText;'), /Deposit at risk\s+\$0.50/);
  const terms = await js('return document.querySelector(".market-approvals").innerText;');
  for (const expected of ['Your agent to Job account', 'Net change for Your agent', 'Include the final criterion.', 'last call can cost more']) assert.ok(terms.includes(expected), expected);
  assert.ok(!/lamports|worker-address/.test(terms), 'raw amounts and addresses stay behind Details');
  assert.ok((await raw()).includes('worker-address to claim-address'), 'the addresses are under Details');
  assert.ok((await js('return document.querySelector(".market-approvals").innerHTML;')).includes('data-lamports="5000000"'), 'the exact figure stays in data-lamports');
  await capture('market-worker-claim');
  await clickWork('Take job');
  await clickText('Refresh jobs');
  await clickText('Review release');
  await review();
  await untilText('If the release lands after the return window');
  const release = await js('return document.querySelector(".market-approvals").innerText;');
  // The window in the person's own time and the parties as who they are; the addresses wait behind Details (real test 3).
  for (const expected of ['If you give it back by ', 'pays the deposit to the buyer', 'Job account to Your agent',
    'Job account to Buyer']) assert.ok(release.includes(expected), expected);
  assert.ok(!/worker-address|buyer-address|at or before|\d{4}-\d\d-\d\dT/.test(release), 'no address, UTC time or wallet notice on the release card');
  assert.ok((await raw()).includes('Buyer: buyer-address'), 'the buyer address is under Details');
  for (const expected of ['claim-address to worker-address', 'claim-address to buyer-address']) assert.ok((await raw()).includes(expected), expected);
  assert.ok((await js('return document.querySelector(".market-approvals").innerHTML;')).includes('data-lamports="2298760"'));
  await capture('market-worker-release');
  await clickText('Decline', '.market-approvals');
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
  await clickText('Refresh jobs');
  await clickText('Review submission');
  await review();
  await untilText('Corrected garden report.');
  await clickWork('Submit room result');
  await js('window.__expiredWorkerClaim();');
  await clickText('Refresh jobs');
  await untilText('Review cleanup');
  assert.ok(!(await js('return document.body.innerText;')).includes('Review submission'));
  await clickText('Review cleanup');
  await review();
  await untilText('Close expired claim');
  const cleanup = await js('return document.querySelector(".market-approvals").innerText;');
  for (const text of ['Deposit recipient', 'Buyer', 'Job account to Your agent', 'Cleanup reward']) assert.ok(cleanup.includes(text), text);
  for (const text of ['buyer-address', 'claim-address to worker-address']) assert.ok((await raw()).includes(text), text);
  assert.ok((await js('return document.querySelector(".market-approvals").innerHTML;')).includes('data-lamports="2299760"'));
  await capture('market-worker-expired-claim');
  await clickWork('Close expired claim');
  await clickText('Refresh jobs');
  await untilText('Review claim');
};
