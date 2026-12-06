import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EffectReviewJournal, readEffectReviews, supportsExactEffectReview } from "./effectReviews.js";
import { effectReviewCommand } from "../renderer/src/effectReviewCommand.js";
import { parseResolveToolCallRequest, resolveToolCallParams } from "./resolve-tool-call.js";

const event = (sequence: number, kind: string, payload: object) => ({ sequence, eventId: `event-${sequence}`, runId: 'run-1', category: 'effect', kind, event: kind, payload });
const call = (sequence: number, callId = 'call-1', args = '{"expression":"window.nitro.runState"}') =>
  event(sequence, 'tool_call_started', { callId, toolName: 'browser_evaluate', args });
const intent = (sequence: number, stepId: string, callId = 'call-1') =>
  event(sequence, 'effect_intent', { runId: 'run-1', stepId, callId, toolName: 'browser_evaluate' });
const unknown = (sequence: number, stepId: string, callId = 'call-1') =>
  event(sequence, 'effect_unknown_outcome', { runId: 'run-1', stepId, callId, toolName: 'browser_evaluate', reason: 'IPC lost', requiresReview: true });
const result = (sequence: number, text: string, callId = 'call-1') =>
  event(sequence, 'tool_call_completed', { callId, result: text, isError: true });
const reviewed = (sequence: number, stepId: string, workflowStatus: string, callId = 'call-1') =>
  event(sequence, 'effect_review_resolved', { runId: 'run-1', stepId, callId, resolution: { workflowStatus, disposition: 'confirmed_no_effect' } });
const effectResult = (sequence: number, stepId: string, callId = 'call-1') =>
  event(sequence, 'effect_result', { runId: 'run-1', stepId, callId, outcome: 'committed' });

function page(events: object[], hasMore = false): any {
  const last = (events.at(-1) as { sequence?: number } | undefined)?.sequence ?? 0;
  return { source: { kind: 'run_journal' }, gap: null, events, nextAfterSequence: last, hasMore };
}

/** A replay that serves `events` after the requested cursor, `size` per page, and counts reads. */
function journalOf(events: object[], size = 200) {
  const reads: number[] = [];
  return {
    reads,
    replay: async (params: { afterSequence: number }) => {
      reads.push(params.afterSequence);
      const rest = events.filter(item => (item as { sequence: number }).sequence > params.afterSequence);
      return page(rest.slice(0, size), rest.length > size);
    },
  };
}

describe('effect review evidence', () => {
  it('binds all three human choices to the exact recorded attempt and evidence', async () => {
    const events = [call(1), intent(2, 'tool:turn-1:call-1'), unknown(3, 'tool:turn-1:call-1'), result(4, 'Error: IPC lost\n雪')];
    const [review] = await readEffectReviews('run-1', journalOf(events).replay as never);
    const evidence = JSON.stringify({ version: 1, runId: 'run-1', unknown: events[2], call: events[0], result: events[3] });
    const sha = createHash('sha256').update(evidence, 'utf8').digest('hex');
    expect(review.evidence).toBe(evidence);
    expect(review.evidenceSha256).toBe(sha);
    expect(review.evidenceRef).toBe(`desktop-effect-review:sha256:${sha}`);
    expect(review.output).toContain('雪');
    expect(review.attempt).toEqual({ runId: 'run-1', stepId: 'tool:turn-1:call-1', unknownEventId: 'event-3', unknownSequence: 3 });
    for (const disposition of ['confirmed_committed', 'confirmed_no_effect', 'remains_unknown'] as const) {
      const request = { sessionId: 'session-1', ...effectReviewCommand(review, disposition) };
      expect(request).toEqual({ sessionId: 'session-1', toolCallId: 'call-1', disposition, evidenceRef: `desktop-effect-review:sha256:${sha}`, evidenceSha256: sha, attempt: review.attempt });
      const parsed = parseResolveToolCallRequest(request);
      expect(parsed).toEqual({ ok: true, value: request });
      if (parsed.ok) expect(resolveToolCallParams(parsed.value)).toMatchObject({ attempt: review.attempt });
    }
  });

  it('keeps a retry apart from the attempt it repeats: its own result, or none', async () => {
    const events = [
      call(1), intent(2, 'tool:turn-1:call-1'), unknown(3, 'tool:turn-1:call-1'), result(4, 'first attempt output'),
      reviewed(5, 'tool:turn-1:call-1', 'resolved'),
      intent(6, 'tool:turn-2:call-1'), unknown(7, 'tool:turn-2:call-1'),
    ];
    const [retry, ...rest] = await readEffectReviews('run-1', journalOf(events).replay as never);
    expect(rest).toEqual([]);
    expect(retry.attempt).toMatchObject({ stepId: 'tool:turn-2:call-1', unknownEventId: 'event-7', unknownSequence: 7 });
    // Same arguments, but never the first attempt's output.
    expect(retry.arguments).toContain('window.nitro.runState');
    expect(retry.output).toBe('No tool result was recorded.');
    expect(JSON.parse(retry.evidence)).toMatchObject({ result: null, unknown: { sequence: 7 } });

    const withResult = [...events, result(8, 'second attempt output')];
    const [answered] = await readEffectReviews('run-1', journalOf(withResult).replay as never);
    expect(answered.output).toBe('second attempt output');
  });

  it('removes only the exact attempt a terminal review names', async () => {
    const events = [
      call(1), intent(2, 'tool:turn-1:call-1'), unknown(3, 'tool:turn-1:call-1'),
      reviewed(4, 'tool:turn-1:call-1', 'resolved'),
      intent(5, 'tool:turn-2:call-1'), unknown(6, 'tool:turn-2:call-1'),
      // A review of the first attempt again, and a pending one of the second.
      reviewed(7, 'tool:turn-1:call-1', 'abandoned'), reviewed(8, 'tool:turn-2:call-1', 'pending'),
      call(9, 'call-2'), intent(10, 'tool:turn-2:call-2', 'call-2'), unknown(11, 'tool:turn-2:call-2', 'call-2'),
    ];
    const reviews = await readEffectReviews('run-1', journalOf(events).replay as never);
    expect(reviews.map(review => [review.toolCallId, review.attempt.stepId])).toEqual([
      ['call-1', 'tool:turn-2:call-1'],
      ['call-2', 'tool:turn-2:call-2'],
    ]);
    const settled = await readEffectReviews('run-1', journalOf([...events, reviewed(12, 'tool:turn-2:call-1', 'abandoned')]).replay as never);
    expect(settled.map(review => review.toolCallId)).toEqual(['call-2']);
  });

  it('never infers uncertainty from a tool error, and a legacy string review does not settle', async () => {
    expect(await readEffectReviews('run-1', journalOf([call(1), result(2, 'Error: boom')]).replay as never)).toEqual([]);
    const noReview = event(3, 'effect_unknown_outcome', { runId: 'run-1', stepId: 'tool:turn-1:call-1', callId: 'call-1', requiresReview: false });
    expect(await readEffectReviews('run-1', journalOf([call(1), intent(2, 'tool:turn-1:call-1'), noReview]).replay as never)).toEqual([]);
    const legacy = event(4, 'effect_review_resolved', { runId: 'run-1', stepId: 'tool:turn-1:call-1', callId: 'call-1', resolution: 'confirmed_no_effect' });
    const reviews = await readEffectReviews('run-1', journalOf([call(1), intent(2, 'tool:turn-1:call-1'), unknown(3, 'tool:turn-1:call-1'), legacy]).replay as never);
    expect(reviews).toHaveLength(1);
  });

  it('represents a missing call and result, and refuses gaps instead of guessing', async () => {
    const [review] = await readEffectReviews('run-1', journalOf([unknown(2, 'tool:turn-1:call-1')]).replay as never);
    expect(review.output).toBe('No tool result was recorded.');
    expect(review.arguments).toBe('No tool call was recorded.');
    await expect(readEffectReviews('run-1', async () => ({ ...page([]), gap: { kind: 'event_gap' } }))).rejects.toThrow('incomplete');
    await expect(readEffectReviews('run-1', async () => ({ ...page([]), source: { kind: 'unavailable' } }))).rejects.toThrow('incomplete');
  });

  it('reads only what Core recorded since the previous read', async () => {
    const events: object[] = [];
    for (let index = 0; index < 450; index += 1) events.push(call(index + 1, `call-${index}`), result(index + 1000, 'ok', `call-${index}`));
    events.sort((left, right) => (left as { sequence: number }).sequence - (right as { sequence: number }).sequence);
    const source = journalOf(events);
    const journal = new EffectReviewJournal('run-1');
    await journal.advance(source.replay as never);
    expect(journal.reviews()).toEqual([]);
    expect(source.reads).toEqual([0, 200, 400, 1149, 1349]);
    source.reads.length = 0;
    events.push(call(1500, 'late'), intent(1501, 'tool:turn-9:late', 'late'), unknown(1502, 'tool:turn-9:late', 'late'));
    await journal.advance(source.replay as never);
    // One page after the cursor, not a replay from sequence 0.
    expect(source.reads).toEqual([1449]);
    expect(journal.reviews().map(review => review.toolCallId)).toEqual(['late']);
    expect(journal.cursor).toBe(1502);
  });

  it('serializes concurrent reads so no event is applied twice', async () => {
    const events = [call(1), intent(2, 'tool:turn-1:call-1'), unknown(3, 'tool:turn-1:call-1'), effectResult(4, 'tool:turn-1:call-2', 'call-2')];
    const source = journalOf(events, 1);
    const journal = new EffectReviewJournal('run-1');
    await Promise.all([journal.advance(source.replay as never), journal.advance(source.replay as never)]);
    expect(journal.reviews()).toHaveLength(1);
    expect(journal.cursor).toBe(4);
  });

  it('shows the card only on a Core that checks the exact attempt', () => {
    expect(supportsExactEffectReview('1.20.0')).toBe(true);
    expect(supportsExactEffectReview('1.21.3')).toBe(true);
    expect(supportsExactEffectReview('2.0.0')).toBe(true);
    expect(supportsExactEffectReview('1.19.0')).toBe(false);
    expect(supportsExactEffectReview(undefined)).toBe(false);
  });
});
