import { describe, expect, it } from 'vitest';

import { planWrittenRefusal, refusedRunWords, type PlanWritten } from './mcpClonePlanRuns.js';
import type { ClonePlanReceipt } from './mcpClonePlans.js';

const JOURNAL = '/runs/run.ndjson';

const receipt: ClonePlanReceipt = {
  version: 1,
  id: 'co-20261114-190000-abcd',
  createdAt: '2026-11-14T19:00:00.000Z',
  expiresAt: '2026-11-15T19:00:00.000Z',
  source: 'SRC',
  target: 'TGT',
  args: [],
  mode: 'whole',
  totalRows: 3,
  accepted: [],
  runs: [],
};

const RESUME = `clone_org with plan "${receipt.id}", resume: true and confirm "TGT"`;

describe('a run of a plan its script refused', () => {
  it('ends the plan of a first run refused for a change since, and sends to a new one', () => {
    const { dead, words } = refusedRunWords(receipt, undefined, { code: 'STORAGE_EXCEEDED' });

    expect(dead).toBe(true);
    expect(words.join('\n')).toBe(
      'The plan no longer holds (STORAGE_EXCEEDED): what it was drawn or counted from changed ' +
        'since. clone_org_plan again with the same parameters says what a clone would write now; ' +
        'show the person its question, then clone_org with its plan. Nothing was written.',
    );
  });

  it('says of a run taken up that its earlier part is still there, the removal before the new plan, and keeps the plan', () => {
    const { dead, words } = refusedRunWords(receipt, JOURNAL, { code: 'STORAGE_EXCEEDED' });

    expect(dead).toBe(false);
    expect(words).toEqual([
      'The run was not taken up (STORAGE_EXCEEDED), and this call wrote nothing. The part of ' +
        `plan "${receipt.id}" written before is still in TGT: its journal is ${JOURNAL}.`,
      `run_remove with module "forge", org "TGT" and run "${JOURNAL}" deletes what that part wrote: ` +
        'preview: true first says what it would delete. Then clone_org_plan again with the same ' +
        'parameters says what a clone would write now; show the person its question, then ' +
        'clone_org with its plan. Written with that part still there, the new plan would put its ' +
        'records in TGT twice.',
      `Or, once TGT has the room named above, ${RESUME} takes the run up, writing nothing twice.`,
    ]);
  });

  it('offers no resume of what only a new plan answers', () => {
    const { words } = refusedRunWords(receipt, JOURNAL, { code: 'SAMPLE_PLAN_GONE' });

    expect(words.join('\n')).not.toContain('resume: true');
  });

  it('keeps a plan refused for the day’s requests, to write again or to take up again', () => {
    const first = refusedRunWords(receipt, undefined, { code: 'API_BUDGET_EXCEEDED' });
    const resumed = refusedRunWords(receipt, JOURNAL, { code: 'API_BUDGET_EXCEEDED' });

    expect([first.dead, resumed.dead]).toEqual([false, false]);
    expect(first.words[0]).toContain(`still holds until ${receipt.expiresAt}`);
    expect(resumed.words[0]).toContain(`${RESUME} again once the org has the requests it takes`);
    expect(resumed.words[0]).toContain(`run "${JOURNAL}" deletes what that part wrote`);
  });

  it('says when a resume refused for the calls left under way goes again, else takes the run back', () => {
    const at = '2026-11-14T20:10:00.000Z';

    expect(
      refusedRunWords(receipt, JOURNAL, { code: 'RESUME_UNCERTAIN', retryAt: at }).words[0],
    ).toContain(`${RESUME} again from ${at}`);
    expect(refusedRunWords(receipt, JOURNAL, { code: 'RESUME_UNCERTAIN' }).words[0]).toContain(
      `run "${JOURNAL}" deletes what it wrote`,
    );
  });

  it('adds nothing to a refusal it does not know', () => {
    expect(refusedRunWords(receipt, JOURNAL, { code: 'RUN_WRITING' })).toEqual({
      dead: false,
      words: [],
    });
  });
});

describe('a plan a run of it wrote', () => {
  const written = (over: Partial<PlanWritten> = {}): PlanWritten => ({
    receipt,
    run: {
      run: 'mr-20261114-190012-a1b2',
      startedAt: '2026-11-14T19:00:12.000Z',
      summary: '/runs/s.json',
      resume: false,
      ended: { code: 3, wrote: true, journal: JOURNAL },
    },
    journal: JOURNAL,
    under: false,
    followed: false,
    ...over,
  });
  const exitWords = (code: number): string => `words of ${code}`;

  it('says how a run that left no handle ended, and names no run_status', () => {
    const refusal = planWrittenRefusal(written(), false, exitWords);

    expect(refusal?.code).toBe('PLAN_USED');
    expect(refusal?.message).toContain(
      `run "mr-20261114-190012-a1b2", which ended on 3 (words of 3), and whose journal is ${JOURNAL}`,
    );
    expect(refusal?.message).not.toContain('run_status');
    expect(refusal?.message).toContain(RESUME);
    expect(refusal?.message).toContain('Refused: nothing was read or written.');
  });

  it('names run_status for a run a server handed back, and run_stop while it runs, a resume refused then too', () => {
    const followed = planWrittenRefusal(written({ followed: true }), false, exitWords);
    const under = planWrittenRefusal(written({ followed: true, under: true }), true, exitWords);

    expect(followed?.message).toContain('says how it ended');
    expect(followed?.message).not.toContain('words of 3');
    expect(under?.code).toBe('PLAN_USED');
    expect(under?.message).toContain('follows it, and run_stop stops it');
  });

  it('takes a journal up, and says where to look when no run named one', () => {
    expect(planWrittenRefusal(written(), true, exitWords)).toBeUndefined();
    const none = written();
    delete none.run.ended;
    delete none.journal;

    const refusal = planWrittenRefusal(none, true, exitWords);

    expect(refusal?.code).toBe('NOTHING_TO_RESUME');
    expect(refusal?.message).toContain('runs_left with org "TGT" says what');
    expect(planWrittenRefusal(none, false, exitWords)?.message).toContain(
      'whose end no server saw: a plan is written once',
    );
  });
});
