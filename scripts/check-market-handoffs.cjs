// Panels F mounts for tracks A, B and G, against the preview wallet with the
// feature methods answered by a recording double. Nothing here signs or pays.
module.exports = async function checkHandoffs({ js, place, until, untilText, clickText, assert, reload }) {
  await reload();
  await until('.market-balance');
  const install = () => js(`
    const original = window.agenc.marketCall.bind(window.agenc);
    window.__handoff = { sends: [], approve: null, shared: null, rate: null, collects: 0, reads: [] };
    // D's processing lookup: what this computer has configured for the worker the release names.
    window.agenc.marketPrivateProcessing = async recipient => recipient === 'worker-authority' ? 'Room model processing only' : null;
    const fileBytes = new TextEncoder().encode('a,b;1,2;');
    const hex = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
    const buying = async id => (await original('jobs.list', { role: 'buying' })).result.jobs.find(j => j.id === id);
    const money = cents => ({ usdCents: cents, lamports: String(cents * 100000) });
    window.agenc.marketCall = async (method, p) => {
      const ok = result => ({ ok: true, result });
      const h = window.__handoff;
      switch (method) {
        case 'overview': {
          const answer = await original(method, p);
          answer.result.capabilities = [...(answer.result.capabilities ?? []), 'money-operations', 'private-job-inputs', 'child-hires'];
          return answer;
        }
        case 'wallet.pendingTransfers': return ok([{ quote: { id: 'op_pending', payer: 'main-address', recipient: 'agent-address',
          credit: money(100), fee: money(1), maximumDebit: money(101), retained: money(400), expiresAt: Date.now() + 60000 },
          outcome: { id: 'op_pending', signature: 'pending-signature', state: 'pending', canRetry: true } }]);
        case 'wallet.moneyHistory': return ok({ query: {}, next: null, rows: [], gaps: [] });
        case 'jobs.contestRegistrations': return ok([{ jobId: 'contest_1', agentId: 'agent_1' }]);
        case 'jobs.contestStake': return ok({ id: 'stake_q', jobId: p.jobId, registration: 'registration-address', authority: 'main-address',
          expiresAt: Date.now() + 60000, sharedJobs: ['contest_1'], reusedRegistration: false, obligations: [],
          stake: money(50), retainedRent: money(2), fee: money(1), credit: money(48), netCredit: money(47) });
        case 'jobs.ratingQuote': return ok({ id: 'rating_q_' + p.score, jobId: p.jobId, task: 'task', listing: 'listing-address',
          payer: 'agent-address', score: p.score, fee: money(1), rent: money(20), maximumDebit: money(21), expiresAt: Date.now() + 60000 });
        case 'jobs.approve': h.approve = p; return original('jobs.approve', { jobId: p.jobId, quoteId: p.quoteId });
        case 'jobs.rate': h.rate = p; return original('jobs.rate', { jobId: p.jobId, score: p.score });
        case 'jobs.readDeliveryChunk': {
          const job = await buying(p.jobId);
          h.reads.push({ part: p.part, status: job.status });
          return ok({ binding: { task: job.task, deliveryHash: job.result.hash }, manifest: 'manifest-1', part: p.part, offset: p.offset,
            totalBytes: fileBytes.length, base64: btoa(String.fromCharCode(...fileBytes)), inspected: true, challenge: null });
        }
        case 'child.timeline': return { ok: false, error: { code: 'NOT_FOUND', message: 'No supplier.' } };
        case 'child.authorizeShare': h.shared = p; return ok('signed-share-proof');
        case 'jobs.exchange': {
          const r = p.request;
          if (r.action === 'refresh' || r.action === 'status') return ok({ deadline: null, waiting: null, entries: [] });
          if (r.action === 'grantPreview') return ok({ parties: { task: 't', claim: 'c', claimedAt: '1', generation: '1', worker: 'w', buyer: 'b',
            authority: 'worker-authority', room: 'room' }, keySignature: 'k', commitment: 'ab'.repeat(32), deadline: Date.now() + 60000,
            processing: 'Room model processing only', files: [{ name: 'brief.csv', bytes: 12, sha256: 'cd'.repeat(32) }] });
          if (r.action === 'send') { h.sends.push(r.message.id); if (h.sends.length === 1) throw new Error('lost reply'); return ok({ sent: true }); }
          if (r.action === 'collect') {
            h.collects += 1;
            const job = await buying(p.jobId);
            return ok({ text: 'Private delivery text', files: [{ name: 'report.csv', bytes: fileBytes.length, sha256: await hex(fileBytes), type: 'text/csv' }],
              hash: job.result.hash, verified: true, uri: null, textTruncated: false });
          }
          break;
        }
      }
      return original(method, p);
    };`);
  await install();

  // Hiring makes the panel read the overview again, now with the feature capabilities.
  await js(`return window.agenc.marketCall('market.hire', { agentId: 'agent_1', listing: 'HaikuWriter1111111111111111111111111111111', request: 'A handoff poem' })
    .then(r => r.result.approval && window.agenc.marketCall('approvals.decide', { approvalId: r.result.approval.id, approve: true }));`);
  // Home: pending transfers stay visible with no open quote, and registrations can be retired.
  await place('Home');
  await untilText('Pending transfers');
  await untilText('Retry signed transfer');
  await clickText('Review contest registrations');
  await untilText('Contest contest_1');
  await clickText('Review its stake');
  await untilText('Retire identity and return stake');
  // Owner 2026-11-26: what a button opened there, the same button closes.
  const shown = (text) => js(`return document.body.innerText.includes(${JSON.stringify(text)});`);
  const hidden = async (text) => { for (let i = 0; i < 40 && await shown(text); i++) await new Promise(r => setTimeout(r, 50)); assert.equal(await shown(text), false, `${text} still shown`); };
  await clickText('Hide contest registrations');
  await hidden('Contest contest_1');
  await hidden('Retire identity and return stake');
  await untilText('Review contest registrations');
  await clickText('Read wallet history');
  await untilText('Hide wallet history');
  await clickText('Hide wallet history');
  await untilText('Read wallet history');

  // Jobs: a delivered hire gets the private collection, the supplier share and stars quoted with payment.
  await place('Jobs');
  await untilText('Approve and pay $0.20', 20000);
  const row = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('A handoff poem'))`;
  await js(`const r = ${row}; if (!r.classList.contains('open')) r.querySelector('button').click();`);
  await untilText('Collect private delivery');
  await clickText('Collect private delivery', '.market-jobs');
  await untilText('Private delivery text');
  await untilText('Read report.csv');
  // The file read before payment is checked against the manifest's hash.
  await clickText('Read report.csv', '.market-jobs');
  await untilText('Save verified report.csv');

  await clickText('Read job conversation', '.market-jobs');
  await until('.market-jobs textarea');
  await js(`const t = [...document.querySelectorAll('.market-jobs label')].find(l => l.innerText.startsWith('Your message')).querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'Is the CSV final?');
    t.dispatchEvent(new Event('input', { bubbles: true }));`);
  // Before release: the processing configured on this computer, beside the grant's.
  await untilText('Processing set on this computer for this worker: Room model processing only.');
  await clickText('Ask a question', '.market-jobs');
  await untilText('The message could not be sent. Retry while the job is open.');
  await clickText('Ask a question', '.market-jobs');
  await until('.market-jobs', 200);
  for (let i = 0; i < 50 && (await js('return window.__handoff.sends.length')) < 2; i++) await new Promise(r => setTimeout(r, 100));
  const sends = await js('return window.__handoff.sends');
  assert.equal(sends.length, 2);
  assert.equal(sends[0], sends[1], 'a retried message keeps its ID');

  await untilText('Share these files with a supplier');
  await js(`const d = [...document.querySelectorAll('.market-jobs details')].find(e => e.innerText.includes('Share these files with a supplier')); d.open = true;`);
  const fill = (label, value) => js(`const l = [...document.querySelectorAll('.market-jobs label')].find(e => e.innerText.startsWith(${JSON.stringify(label)}));
    const f = l.querySelector('input,textarea'); const proto = f.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(f, ${JSON.stringify(value)}); f.dispatchEvent(new Event('input', { bubbles: true }));`);
  await fill('Supplier address', 'supplier-address');
  await fill('Supplier listing', 'supplier-listing');
  await fill('Public brief for the supplier', 'Check the totals.');
  await untilText('Files to share: brief.csv');
  await clickText('Allow these files for this supplier', '.market-jobs');
  await untilText('Approval signed for supplier-address');
  const shared = await js('return window.__handoff.shared');
  assert.equal(shared.binding.request.privateCommitment, 'ab'.repeat(32));
  assert.deepEqual(shared.binding.request.outputs, ['text']);

  await clickText('4 stars', '.market-jobs');
  // Picking stars reads their cost at once (Review rating cost stays only as a retry).
  await untilText('4 of 5 stars. Permanent rating rent');
  // The button counts the stars' cost with the price.
  await clickText('Approve and pay $0.20 plus $0.21 for the stars', '.market-jobs');
  await untilText('was paid to the provider');
  const approve = await js('return window.__handoff.approve');
  assert.equal(approve.rating, 4);
  assert.equal(approve.ratingQuoteId, 'rating_q_4');

  // After payment: collect again, then read the saved file.
  await clickText('Collect paid private delivery', '.market-jobs');
  await untilText('Saved on this device for offline reading');
  await clickText('Read report.csv', '.market-jobs');
  await untilText('Save verified report.csv');
  for (let i = 0; i < 50 && (await js('return window.__handoff.reads.length')) < 2; i++) await new Promise(r => setTimeout(r, 100));
  const reads = await js('return window.__handoff.reads');
  assert.deepEqual(reads.map(r => r.status), ['delivered', 'paid']);
  assert.equal(await js('return window.__handoff.collects'), 2);

  // Standalone stars: the chosen score gets its own quote and only that ID is sent with jobs.rate.
  await js(`const s = [...document.querySelectorAll('.market-jobs label')].find(l => l.innerText.startsWith('Listing stars')).querySelector('select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '3'); s.dispatchEvent(new Event('change', { bubbles: true }));`);
  await clickText('Review rating cost', '.market-jobs');
  await untilText('3 of 5 stars for this service.');
  // Real test 10: the listing's and the payer's addresses wait behind Details.
  assert.equal(await js(`return [...document.querySelectorAll('.market-jobs p')].some(p => p.checkVisibility() && p.innerText.includes('listing-address'));`), false, 'the listing address is behind Details');
  await clickText('Confirm rating', '.market-jobs');
  for (let i = 0; i < 50 && !(await js('return window.__handoff.rate')); i++) await new Promise(r => setTimeout(r, 100));
  const rate = await js('return window.__handoff.rate');
  assert.equal(rate.score, 3);
  assert.equal(rate.ratingQuoteId, 'rating_q_3');
  await untilText('Listing rating: 3 of 5 stars.');
  await reload();
  await until('.market-balance');
};
