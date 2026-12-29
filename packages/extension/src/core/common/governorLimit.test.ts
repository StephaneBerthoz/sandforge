import { limitCauseOf } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';

import { sayIn } from '../../test/sayIn.js';
import {
  ALONE,
  ALONE_PROBES,
  allowedFor,
  BULK_CHUNK,
  CallSizes,
  FULL_CALL_SIZE,
  GOVERNOR_LIMIT_ALONE,
  GOVERNOR_LIMIT_KEPT_WHOLE,
  KEPT_WHOLE,
  NOT_SPLIT,
  OBJECT_SPLIT_CALLS,
  RUN_SPLIT_CALLS,
  SplitAllowance,
  extraCallsOf,
  governorLimitNotSplit,
  isExtraCall,
  jobGoesByRest,
  limitCostOf,
  limitNoteText,
  limitSplitting,
  notSplitNote,
  sendSplittingOnLimits,
  smallerCallsNote,
  splitAllowanceOf,
  takeSmallerCalls,
  type CallKey,
  type LimitNote,
  type SplitRun,
} from './governorLimit.js';

/**
 * What a trap org answered every record of a delete of 116, its trigger
 * running a query per record: the same code and words it gave an insert.
 */
const LIMIT_REFUSAL_TEXT =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Ledger_Trigger: System.LimitException: Too many SOQL queries: 101';

/** What it answered a record whose trigger looped past the CPU limit, and the one sent beside it. */
const CPU_REFUSAL_TEXT =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Ledger_Trigger: System.LimitException: Apex CPU time limit exceeded';

const LEDGER: CallKey = { objectApiName: 'Ledger__c', op: 'delete' };

interface Answer {
  success: boolean;
  errors: string[];
}

const ok: Answer = { success: true, errors: [] };
const limitRefusal: Answer = { success: false, errors: [LIMIT_REFUSAL_TEXT] };
const cpuRefusal: Answer = { success: false, errors: [CPU_REFUSAL_TEXT] };
const otherRefusal: Answer = {
  success: false,
  errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'],
};

const ids = (n: number, prefix = 'r'): string[] =>
  Array.from({ length: n }, (_, i) => `${prefix}${i}`);

interface Settled {
  id: string;
  answer: Answer | undefined;
  note?: LimitNote;
  held?: true;
}

interface Harness {
  calls: string[][];
  settled: Settled[];
  run: SplitRun<string, Answer>;
}

/**
 * A run on Ledger__c whose org answers each row as `answer` says for a call
 * of that many rows; every call and every settled row is kept.
 */
function harness(
  answer: (id: string, call: readonly string[]) => Answer,
  overrides: Partial<SplitRun<string, Answer>> = {},
): Harness {
  const calls: string[][] = [];
  const settled: Settled[] = [];
  const run: SplitRun<string, Answer> = {
    key: LEDGER,
    sizes: new CallSizes(),
    allowance: new SplitAllowance(),
    send: async (part) => {
      calls.push([...part]);
      return { answers: part.map((id) => answer(id, part)) };
    },
    limited: (a) => (a && !a.success ? limitCauseOf(a.errors) : undefined),
    settle: (part, answers, again, notes, held) => {
      part.forEach((id, index) => {
        if (again.has(index)) return;
        const note = notes.get(index);
        settled.push({
          id,
          answer: answers[index],
          ...(note ? { note } : {}),
          ...(held ? { held } : {}),
        });
      });
    },
    ...overrides,
  };
  return { calls, settled, run };
}

/** An org whose trigger refuses, for a limit, every row of a call of more than `max` rows. */
const refusesOver =
  (max: number) =>
  (_id: string, call: readonly string[]): Answer =>
    call.length > max ? limitRefusal : ok;

/**
 * An org whose trigger passes the CPU limit for the records of `heavy`, alone
 * or not, and refuses with them every record of their call, as a trap org did.
 */
const cpuHeavy =
  (heavy: ReadonlySet<string>) =>
  (_id: string, call: readonly string[]): Answer =>
    call.some((id) => heavy.has(id)) ? cpuRefusal : ok;

describe('constants', () => {
  it('bound the splitting', () => {
    expect(FULL_CALL_SIZE).toBe(200);
    expect(RUN_SPLIT_CALLS).toBe(2000);
    expect(OBJECT_SPLIT_CALLS).toBe(500);
    expect(ALONE_PROBES).toBe(2);
  });
});

describe('CallSizes', () => {
  it('goes at 200 until a limit cuts it, then at half the call refused', () => {
    const sizes = new CallSizes();
    expect(sizes.of(LEDGER)).toBe(200);
    expect(sizes.firstRefusal(LEDGER, 116)).toBe(true);
    expect(sizes.firstRefusal(LEDGER, 116)).toBe(false);
    expect(sizes.wasCut(LEDGER)).toBe(false);
    expect(sizes.of(LEDGER)).toBe(200);
    expect(sizes.refusedAt(LEDGER, 116)).toBe(58);
    expect(sizes.wasCut(LEDGER)).toBe(true);
    expect(sizes.of(LEDGER)).toBe(58);
  });

  it('halves down to one record, and never under', () => {
    const sizes = new CallSizes();
    const seen: number[] = [];
    let size = 200;
    while (size > 1) {
      size = sizes.refusedAt(LEDGER, size);
      seen.push(size);
    }
    expect(seen).toEqual([100, 50, 25, 13, 7, 4, 2, 1]);
    expect(sizes.refusedAt(LEDGER, 1)).toBe(1);
  });

  it('never goes back up, even for a larger call refused later', () => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 100);
    expect(sizes.refusedAt(LEDGER, 200)).toBe(50);
    expect(sizes.of(LEDGER)).toBe(50);
  });

  it('keeps one size per object and per operation', () => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 200);
    expect(sizes.of({ objectApiName: 'Ledger__c', op: 'insert' })).toBe(200);
    expect(sizes.of({ objectApiName: 'Account', op: 'delete' })).toBe(200);
  });

  it('goes at 200 again once spent, and once kept whole is not split', () => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 200);
    sizes.spend(LEDGER);
    expect(sizes.isSpent(LEDGER)).toBe(true);
    expect(sizes.of(LEDGER)).toBe(200);
    const whole = new CallSizes();
    whole.firstRefusal(LEDGER, 200);
    whole.keepWhole(LEDGER);
    expect(whole.isKeptWhole(LEDGER)).toBe(true);
    expect(whole.of(LEDGER)).toBe(200);
  });

  it('keeps the first refusal’s size, limit and trigger for the notes', () => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 116, limitCauseOf([LIMIT_REFUSAL_TEXT]));
    sizes.refusedAt(LEDGER, 58, { limit: 'Apex CPU time limit exceeded' });
    sizes.countExtraCalls(LEDGER, 2);
    sizes.countSmallCallRows(LEDGER, 116);
    sizes.countNoted(LEDGER, ALONE, 2);
    sizes.countNoted(LEDGER, NOT_SPLIT, 3);
    sizes.countNoted(LEDGER, KEPT_WHOLE, 4);
    expect(sizes.report(LEDGER)).toEqual({
      objectApiName: 'Ledger__c',
      op: 'delete',
      from: 116,
      to: 29,
      rows: 116,
      extraCalls: 2,
      limit: 'Too many SOQL queries',
      automation: 'Ledger_Trigger',
      alone: 2,
      notSplit: 3,
      keptWhole: 4,
      wholeAlone: false,
      spent: false,
    });
    expect(sizes.report({ objectApiName: 'Account', op: 'delete' })).toBeUndefined();
    expect(sizes.reports('delete')).toHaveLength(1);
    expect(sizes.reports('insert')).toEqual([]);
  });
});

describe('SplitAllowance', () => {
  it('grants part of what is asked when the run’s allowance does not cover it all', () => {
    const allowance = new SplitAllowance(5);
    expect(allowance.take(LEDGER, 3)).toBe(3);
    expect(allowance.take({ objectApiName: 'Account', op: 'insert' }, 4)).toBe(2);
    expect(allowance.take(LEDGER, 1)).toBe(0);
    expect(allowance.spent).toBe(5);
  });

  it('grants one object 500 calls at most, whatever its operations', () => {
    const allowance = new SplitAllowance(RUN_SPLIT_CALLS);
    expect(allowance.take(LEDGER, 450)).toBe(450);
    expect(allowance.take({ objectApiName: 'Ledger__c', op: 'insert' }, 100)).toBe(50);
    expect(allowance.left(LEDGER)).toBe(0);
    expect(allowance.taken(LEDGER)).toBe(500);
    expect(allowance.take({ objectApiName: 'Account', op: 'delete' }, 100)).toBe(100);
  });

  it('grants the run 2 000 calls at most, across objects', () => {
    const allowance = new SplitAllowance();
    for (let i = 0; i < 4; i++) {
      expect(allowance.take({ objectApiName: `O${i}`, op: 'delete' }, 500)).toBe(500);
    }
    expect(allowance.take({ objectApiName: 'O4', op: 'delete' }, 1)).toBe(0);
    expect(allowance.spent).toBe(2000);
  });

  it('grants nothing from a nil, negative or unreadable allowance', () => {
    expect(new SplitAllowance(0).take(LEDGER, 1)).toBe(0);
    expect(new SplitAllowance(-10).granted).toBe(0);
    expect(new SplitAllowance(Number.NaN).take(LEDGER, 1)).toBe(0);
  });

  it('is lowered to what a gate allows, never raised', () => {
    const allowance = new SplitAllowance();
    allowance.limitTo(120);
    expect(allowance.granted).toBe(120);
    allowance.limitTo(5_000);
    expect(allowance.granted).toBe(120);
    allowance.limitTo(Number.NaN);
    expect(allowance.granted).toBe(0);
  });
});

describe('splitAllowanceOf', () => {
  it('allows half of what the requests leave past the act, 2 000 at most', () => {
    expect(splitAllowanceOf(10_000, 2_000)).toBe(2_000);
    expect(splitAllowanceOf(3_000, 1_000)).toBe(1_000);
    expect(splitAllowanceOf(1_001, 1_000)).toBe(0);
    expect(splitAllowanceOf(1_003, 1_000)).toBe(1);
    expect(splitAllowanceOf(500, 1_000)).toBe(0);
    expect(splitAllowanceOf(Number.NaN, 0)).toBe(0);
  });

  it('gives sizes of their own and the allowance asked, 2 000 when not asked', () => {
    expect(limitSplitting().allowance.granted).toBe(2000);
    expect(limitSplitting(12).allowance.granted).toBe(12);
  });
});

describe('takeSmallerCalls', () => {
  it('counts what it granted and spends the key granted fewer than it asked', () => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 200);
    const allowance = new SplitAllowance(3);
    expect(takeSmallerCalls(sizes, allowance, LEDGER, 2)).toBe(2);
    expect(sizes.isSpent(LEDGER)).toBe(false);
    expect(takeSmallerCalls(sizes, allowance, LEDGER, 2)).toBe(1);
    expect(sizes.isSpent(LEDGER)).toBe(true);
    expect(sizes.report(LEDGER)?.extraCalls).toBe(3);
    expect(takeSmallerCalls(sizes, new SplitAllowance(), LEDGER, 1)).toBe(0);
    expect(takeSmallerCalls(sizes, allowance, LEDGER, 0)).toBe(0);
  });
});

describe('jobGoesByRest', () => {
  const soql = limitCauseOf(limitRefusal.errors);

  it('only once a limit cut the key, and the allowance pays for every call', () => {
    const splitting = limitSplitting(5);
    expect(jobGoesByRest(splitting, LEDGER, 250)).toBe(false);
    splitting.sizes.firstRefusal(LEDGER, 200, soql);
    expect(jobGoesByRest(splitting, LEDGER, 250)).toBe(false);
    splitting.sizes.refusedAt(LEDGER, 100, soql);
    expect(jobGoesByRest(splitting, LEDGER, 250)).toBe(true);
    expect(jobGoesByRest(splitting, LEDGER, 251)).toBe(false);
    expect(jobGoesByRest(splitting, { objectApiName: 'Account', op: 'delete' }, 250)).toBe(false);
    expect(splitting.allowance.spent).toBe(0);
  });

  it('not of a key one record took the limit of alone', () => {
    const splitting = limitSplitting();
    splitting.sizes.refusedAt(LEDGER, 2, soql);
    expect(jobGoesByRest(splitting, LEDGER, 250)).toBe(true);
    splitting.sizes.tookItAlone(LEDGER);
    expect(jobGoesByRest(splitting, LEDGER, 250)).toBe(false);
  });

  it('not of a key kept whole or spent', () => {
    const { sizes, allowance } = limitSplitting();
    sizes.refusedAt(LEDGER, 200, soql);
    sizes.spend(LEDGER);
    expect(jobGoesByRest({ sizes, allowance }, LEDGER, 250)).toBe(false);
  });
});

describe('extra calls', () => {
  it('count the calls more than calls of 200 would have taken', () => {
    expect(extraCallsOf(400, 100)).toBe(2);
    expect(extraCallsOf(116, 58)).toBe(1);
    expect(extraCallsOf(50_000, 50)).toBe(750);
    expect(extraCallsOf(150, 200)).toBe(0);
    expect(extraCallsOf(0, 50)).toBe(0);
    expect(extraCallsOf(120, 50, 50)).toBe(0);
  });

  it('are paid call by call to what they come to at once', () => {
    for (const [rows, size] of [
      [400, 100],
      [1000, 58],
      [116, 58],
      [199, 1],
      [201, 100],
    ] as const) {
      let paid = 0;
      for (let left = rows; left > 0; left -= size) if (isExtraCall(left, size)) paid++;
      expect(paid).toBe(extraCallsOf(rows, size));
    }
    // The last call never is one more: it holds what is left.
    expect(isExtraCall(100, 100)).toBe(false);
  });
});

describe('allowedFor', () => {
  it('names the object’s share when that ran out first, the run’s otherwise', () => {
    const allowance = new SplitAllowance(2000, 500);
    allowance.take(LEDGER, 500);
    expect(allowedFor(allowance, LEDGER)).toBe(500);
    const small = new SplitAllowance(10, 500);
    small.take(LEDGER, 10);
    expect(allowedFor(small, LEDGER)).toBe(10);
    // Nothing to spend: the note says none was allowed, not 500.
    expect(allowedFor(new SplitAllowance(0), LEDGER)).toBe(0);
  });
});

describe('limitCostOf', () => {
  const CAUSE = { automation: 'Ledger_Trigger', limit: 'Too many SOQL queries' };

  it('gives in figures what the notes of a refused call say, the size only once rows went at it', () => {
    const splitting = limitSplitting();
    expect(limitCostOf(splitting, LEDGER)).toBeUndefined();

    splitting.sizes.refusedAt(LEDGER, 200, CAUSE);
    // Refused, and no row settled after: nothing to say, but what became of a job's rows.
    expect(limitCostOf(splitting, LEDGER)).toBeUndefined();
    const rowsAgain = { written: 0, mayHaveWritten: 0, left: 200 };
    const job = { from: 200, cause: CAUSE, rowsAgain };
    expect(limitCostOf(splitting, LEDGER, job)).toMatchObject({
      ...CAUSE,
      from: 200,
      jobRowsAgain: rowsAgain,
    });
    expect(limitCostOf(splitting, LEDGER, job)).not.toHaveProperty('size');
  });

  it('gives a job’s refusal where the run stopped before a call of the object went', () => {
    const splitting = limitSplitting();
    const rowsAgain = { written: 0, mayHaveWritten: 0, left: 200 };
    expect(limitCostOf(splitting, LEDGER, { from: 200, cause: CAUSE, rowsAgain })).toMatchObject({
      ...CAUSE,
      from: 200,
      extraCalls: 0,
      jobRowsAgain: rowsAgain,
    });
    expect(
      limitCostOf(splitting, LEDGER, { from: 200, cause: CAUSE, rowsAgain: undefined }),
    ).toBeUndefined();
  });
});

describe('notes', () => {
  it('say what happened in engine English', () => {
    expect(GOVERNOR_LIMIT_ALONE).toMatch(/^Sent on its own/);
    expect(GOVERNOR_LIMIT_KEPT_WHOLE).toMatch(/^Not sent in smaller calls: records of the same/);
    expect(governorLimitNotSplit(2000)).toBe(
      'Not sent in smaller calls: the run had spent the 2000 smaller calls it allows itself.',
    );
    expect(limitNoteText(ALONE, 2000)).toBe(GOVERNOR_LIMIT_ALONE);
    expect(limitNoteText(KEPT_WHOLE, 2000)).toBe(GOVERNOR_LIMIT_KEPT_WHOLE);
    expect(limitNoteText(NOT_SPLIT, 0, 'removal')).toBe(
      'Not sent in smaller calls: what the org has left today allowed the removal none.',
    );
    expect(notSplitNote(116, 0, 'removal')).toBe(
      '116 not sent in smaller calls: what the org has left today allowed the removal none.',
    );
    expect(notSplitNote(58, 1, 'removal')).toBe(
      '58 not sent in smaller calls: the removal had spent the 1 smaller calls it allows itself.',
    );
    // A session runs for days: its allowance is a day's.
    expect(notSplitNote(58, 500, 'session')).toBe(
      '58 not sent in smaller calls: the session had spent the 500 smaller calls it allows itself in a day.',
    );
  });

  it('name the trigger, or the target’s automation, and what became of the calls', () => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 116, limitCauseOf([LIMIT_REFUSAL_TEXT]));
    sizes.countExtraCalls(LEDGER, 3);
    sizes.countSmallCallRows(LEDGER, 116);
    const report = sizes.report(LEDGER);
    expect(report && smallerCallsNote(report)).toBe(
      'Ledger_Trigger hit Too many SOQL queries on a call of 116: sent 58 at a time, 3 calls more.',
    );
    const unnamed = new CallSizes();
    unnamed.firstRefusal(LEDGER, 200, { limit: 'Apex CPU time limit exceeded', event: 'x' });
    const plain = unnamed.report(LEDGER);
    expect(plain && smallerCallsNote(plain)).toBe(
      "The target's automation hit Apex CPU time limit exceeded on a call of 200.",
    );
    const whole = new CallSizes();
    whole.firstRefusal(LEDGER, 200, limitCauseOf([CPU_REFUSAL_TEXT]));
    whole.countNoted(LEDGER, ALONE, 2);
    whole.countExtraCalls(LEDGER, 2);
    whole.keepWhole(LEDGER);
    const kept = whole.report(LEDGER);
    expect(kept && smallerCallsNote(kept)).toBe(
      'Ledger_Trigger hit Apex CPU time limit exceeded on a call of 200, and 2 records sent on their own were refused too: not sent in smaller calls, 2 calls more.',
    );
  });

  it('are said in the editor’s language to who asks for it, the org’s own words kept', () => {
    const say = sayIn('fr');
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 116, limitCauseOf([LIMIT_REFUSAL_TEXT]));
    sizes.countExtraCalls(LEDGER, 1);
    sizes.countSmallCallRows(LEDGER, 116);
    const split = sizes.report(LEDGER);
    expect(split && smallerCallsNote(split, say)).toBe(
      'Ledger_Trigger a atteint Too many SOQL queries sur un appel de 116 : envoyés par 58 à la fois, 1 appel de plus.',
    );
    const unnamed = new CallSizes();
    unnamed.firstRefusal(LEDGER, 200);
    const plain = unnamed.report(LEDGER);
    expect(plain && smallerCallsNote(plain, say)).toBe(
      "L'automatisation de la cible a atteint une limite de Salesforce sur un appel de 200.",
    );
    expect(notSplitNote(58, 500, 'session', say)).toBe(
      "58 non renvoyés en appels plus petits : la session avait utilisé les 500 appels plus petits qu'elle s'accorde par jour.",
    );
    expect(notSplitNote(58, 0, 'session', say)).toBe(
      "58 non renvoyés en appels plus petits : ce qui reste à l'org aujourd'hui n'en permettait aucun à la session.",
    );
  });
});

describe('sendSplittingOnLimits', () => {
  it('sends a record of the 116 on its own, then the rest as 58 + 57, all settled', async () => {
    const { calls, settled, run } = harness(refusesOver(100));
    const outcome = await sendSplittingOnLimits(ids(116), run);
    expect(outcome).toEqual({});
    expect(calls.map((call) => call.length)).toEqual([116, 1, 58, 57]);
    expect(settled).toHaveLength(116);
    expect(settled.every((row) => row.answer?.success)).toBe(true);
    expect(settled.map((row) => row.id).sort()).toEqual(ids(116).sort());
    expect(run.sizes.report(LEDGER)).toMatchObject({
      from: 116,
      to: 58,
      rows: 116,
      extraCalls: 3,
      automation: 'Ledger_Trigger',
      notSplit: 0,
      alone: 0,
      wholeAlone: false,
    });
    expect(run.allowance.spent).toBe(3);
  });

  it('stops after two records refused on their own: the key is left whole, the rest settled as the org refused them', async () => {
    // Every record passes the CPU limit by itself: halved down to one record
    // each, 200 of them would have cost some 400 calls.
    const { calls, settled, run } = harness(cpuHeavy(new Set(ids(200))));
    await sendSplittingOnLimits(ids(200), run);
    expect(calls.map((call) => call.length)).toEqual([200, 1, 1]);
    expect(settled).toHaveLength(200);
    expect(settled.filter((row) => row.note === ALONE).map((row) => row.id)).toEqual(['r0', 'r1']);
    const kept = settled.filter((row) => row.note === KEPT_WHOLE);
    expect(kept).toHaveLength(198);
    // Held while the key was probed, they are settled with what their call answered.
    expect(kept.every((row) => row.held === true && row.answer === cpuRefusal)).toBe(true);
    expect(run.sizes.isKeptWhole(LEDGER)).toBe(true);
    expect(run.sizes.report(LEDGER)).toMatchObject({ alone: 2, keptWhole: 198, extraCalls: 2 });
    expect(run.allowance.spent).toBe(2);

    // The next calls of the key go at 200, and are not split again.
    const next = harness(cpuHeavy(new Set(ids(250, 'n'))), {
      sizes: run.sizes,
      allowance: run.allowance,
    });
    await sendSplittingOnLimits(ids(250, 'n'), next.run);
    expect(next.calls.map((call) => call.length)).toEqual([200, 50]);
    expect(next.settled.every((row) => row.note === KEPT_WHOLE)).toBe(true);
  });

  it('takes no record sent as the only one of its write for a probe: a longer call after it is split', async () => {
    const heavy = new Set(['h1']);
    const refuses = (id: string, call: readonly string[]) =>
      call.length > 50 ? limitRefusal : cpuHeavy(heavy)(id, call);
    const onFirstRefusal = vi.fn();
    const first = harness(refuses, { onFirstRefusal });
    const { sizes, allowance } = first.run;
    for (let n = 0; n < ALONE_PROBES; n++) await sendSplittingOnLimits(['h1'], first.run);
    expect(first.settled.map((row) => row.note)).toEqual([ALONE, ALONE]);
    expect(sizes.isKeptWhole(LEDGER)).toBe(false);
    expect(allowance.spent).toBe(0);

    const next = harness(refuses, { sizes, allowance, onFirstRefusal });
    await sendSplittingOnLimits(ids(100), next.run);

    expect(next.calls.map((call) => call.length)).toEqual([100, 1, 50, 49]);
    expect(next.settled.every((row) => row.answer?.success)).toBe(true);
    // The notes name the call that was split, and the limit it hit.
    expect(sizes.report(LEDGER)).toMatchObject({
      from: 100,
      to: 50,
      limit: 'Too many SOQL queries',
      alone: 2,
    });
    expect(onFirstRefusal.mock.calls.map(([report]) => report.from)).toEqual([1, 100]);
  });

  it('names in its notes the call that was cut, not a shorter one refused before it', async () => {
    const first = harness(cpuHeavy(new Set(['r0'])));
    const { sizes, allowance } = first.run;
    await sendSplittingOnLimits(ids(2), first.run);
    expect(sizes.report(LEDGER)).toMatchObject({ from: 2, to: 200 });
    const next = harness(refusesOver(100), { sizes, allowance });
    await sendSplittingOnLimits(ids(200, 'n'), next.run);
    expect(sizes.report(LEDGER)).toMatchObject({
      from: 200,
      to: 100,
      limit: 'Too many SOQL queries',
    });
  });

  it('probes a key left whole again once told to, a size found kept', async () => {
    const first = harness(cpuHeavy(new Set(ids(2))));
    const { sizes, allowance } = first.run;
    await sendSplittingOnLimits(ids(2), first.run);
    expect(sizes.isKeptWhole(LEDGER)).toBe(true);
    sizes.probeAgain();
    const next = harness(refusesOver(100), { sizes, allowance });
    await sendSplittingOnLimits(ids(200, 'n'), next.run);
    expect(next.calls.map((call) => call.length)).toEqual([200, 1, 100, 99]);
    sizes.probeAgain();
    expect(sizes.of(LEDGER)).toBe(100);
  });

  it('takes no record left over in the last call for a probe either', async () => {
    const { settled, run } = harness(cpuHeavy(new Set(['r200'])));
    await sendSplittingOnLimits(ids(201), run);
    await sendSplittingOnLimits(ids(201), run);
    expect(settled.filter((row) => row.note === ALONE).map((row) => row.id)).toEqual([
      'r200',
      'r200',
    ]);
    expect(run.sizes.isKeptWhole(LEDGER)).toBe(false);
  });

  it('settles the record refused on its own and writes the one sent beside it, as the CPU limit did live', async () => {
    const { calls, settled } = await (async () => {
      const h = harness(cpuHeavy(new Set(['r0'])));
      await sendSplittingOnLimits(ids(2), h.run);
      return h;
    })();
    expect(calls).toEqual([['r0', 'r1'], ['r0'], ['r1']]);
    expect(settled).toEqual([
      { id: 'r0', answer: cpuRefusal, note: ALONE },
      { id: 'r1', answer: ok },
    ]);
  });

  it('isolates one heavy record among 200 in a few calls, and writes the others', async () => {
    const { calls, settled, run } = harness(cpuHeavy(new Set(['r150'])));
    await sendSplittingOnLimits(ids(200), run);
    expect(calls.length).toBeLessThan(20);
    expect(settled.filter((row) => row.answer?.success)).toHaveLength(199);
    expect(settled.find((row) => row.id === 'r150')).toMatchObject({ note: ALONE });
    expect(run.sizes.isKeptWhole(LEDGER)).toBe(false);
  });

  it('goes on halving once the second record sent on its own is taken', async () => {
    const { calls, settled, run } = harness(cpuHeavy(new Set(['r0'])));
    await sendSplittingOnLimits(ids(10), run);
    expect(calls.map((call) => call.length)).toEqual([10, 1, 1, 5, 3]);
    expect(settled.filter((row) => row.answer?.success)).toHaveLength(9);
    expect(settled.find((row) => row.id === 'r0')).toMatchObject({ note: ALONE });
    expect(run.sizes.isKeptWhole(LEDGER)).toBe(false);
  });

  it('sends again only the rows refused for a limit, in order', async () => {
    const limitedIds = new Set(['r1', 'r3', 'r4', 'r7']);
    const { calls, settled, run } = harness((id, call) => {
      if (call.length > 2 && limitedIds.has(id)) return limitRefusal;
      if (id === 'r5') return otherRefusal;
      return ok;
    });
    await sendSplittingOnLimits(ids(8), run);
    // A record of the four goes on its own and is taken; the three held go
    // at half the call refused, 4, refused again, then in calls of 2.
    expect(calls).toEqual([ids(8), ['r1'], ['r3', 'r4', 'r7'], ['r3', 'r4'], ['r7']]);
    const byId = new Map(settled.map((row) => [row.id, row]));
    expect(byId.get('r5')?.answer).toBe(otherRefusal);
    expect(byId.get('r5')?.note).toBeUndefined();
    expect(['r1', 'r3', 'r4', 'r7'].every((id) => byId.get(id)?.answer?.success)).toBe(true);
    expect(settled).toHaveLength(8);
  });

  it('settles a row refused for a limit sent on its own with ALONE once the key is cut', async () => {
    const { calls, settled, run } = harness((id, call) =>
      id === 'r9' || call.length > 4 ? limitRefusal : ok,
    );
    await sendSplittingOnLimits(ids(16), run);
    const r9 = settled.find((row) => row.id === 'r9');
    expect(r9).toMatchObject({ answer: limitRefusal, note: ALONE });
    expect(settled).toHaveLength(16);
    expect(settled.filter((row) => row.answer?.success)).toHaveLength(15);
    expect(calls[0]).toHaveLength(16);
  });

  it('settles with NOT_SPLIT once the allowance is spent, and goes at 200 again', async () => {
    const { calls, settled, run } = harness(refusesOver(100), {
      allowance: new SplitAllowance(0),
    });
    await sendSplittingOnLimits(ids(316), run);
    expect(calls.map((call) => call.length)).toEqual([200, 116]);
    expect(settled.filter((row) => row.note === NOT_SPLIT)).toHaveLength(316);
    expect(run.sizes.isSpent(LEDGER)).toBe(true);
    expect(run.sizes.report(LEDGER)).toMatchObject({ notSplit: 316, extraCalls: 0 });
  });

  it('gives every row refused for a limit up when the allowance is 0, writing none of them twice', async () => {
    const { calls, settled, run } = harness(refusesOver(100), {
      allowance: new SplitAllowance(0),
    });
    await sendSplittingOnLimits(ids(116), run);
    expect(calls).toEqual([ids(116)]);
    expect(settled.map((row) => row.note)).toEqual(Array.from({ length: 116 }, () => NOT_SPLIT));
    expect(settled.every((row) => row.answer === limitRefusal)).toBe(true);
  });

  it('splits what a partial grant covers and settles the rest with NOT_SPLIT', async () => {
    const { calls, settled, run } = harness(refusesOver(50), {
      allowance: new SplitAllowance(2),
    });
    await sendSplittingOnLimits(ids(116), run);
    // The record on its own takes one call, the first half of 58 the other:
    // refused again, the key is spent.
    expect(calls.map((call) => call.length)).toEqual([116, 1, 58]);
    expect(settled.filter((row) => row.note === NOT_SPLIT)).toHaveLength(115);
    expect(settled.filter((row) => row.answer?.success)).toHaveLength(1);
    expect(run.sizes.report(LEDGER)).toMatchObject({ extraCalls: 2, spent: true });
  });

  it('cuts the following calls at the size that went through, each paid', async () => {
    const { calls, run } = harness(refusesOver(100));
    await sendSplittingOnLimits(ids(1000), run);
    expect(calls.map((call) => call.length)).toEqual([
      200, 1, 100, 99, 100, 100, 100, 100, 100, 100, 100, 100,
    ]);
    // A record on its own and two halves, then the 800 left in 8 calls of
    // 100 where calls of 200 took 4: 7 calls more.
    expect(run.allowance.spent).toBe(7);
    expect(run.sizes.report(LEDGER)).toMatchObject({ rows: 1000, extraCalls: 7 });
  });

  it('cuts the calls already queued to the size learnt since, never sending one known to be refused', async () => {
    // 101 queries of a trigger that takes 50 records: the second half of the
    // call of 200 went at 99, refused, before going at 50 and 49.
    const { calls, settled, run } = harness(refusesOver(50));
    await sendSplittingOnLimits(ids(300), run);
    expect(calls.map((call) => call.length)).toEqual([200, 1, 100, 50, 50, 50, 49, 50, 50]);
    expect(calls.flat().filter((id, at, all) => all.indexOf(id) === at)).toHaveLength(300);
    expect(settled.map((row) => row.id)).toEqual(ids(300));
    expect(settled.every((row) => row.answer?.success)).toBe(true);
    // Each paid once: the probe, two halves, two of the first, one more for
    // the second, and one more for the hundred after them.
    expect(run.allowance.spent).toBe(7);
    expect(run.sizes.report(LEDGER)).toMatchObject({ to: 50, rows: 300, extraCalls: 7 });
  });

  it('sends ten thousand rows a trigger takes 25 at a time, a Bulk API job’s refused or not, within what one object is allowed', async () => {
    // Cut at each size at once, and never again as their turn came, the rows
    // of a job took 700 calls, past the 500 an object is allowed, and the last
    // of them were settled refused. The size shown once, they take 400 and
    // what it took to find it.
    const rows = ids(10_000);
    for (const priced of [
      {
        pricedAs: 'job' as const,
        refusedIn: { from: 200, answers: rows.map(() => limitRefusal) },
      },
      {},
    ]) {
      const { calls, settled, run } = harness(refusesOver(25), priced);
      await sendSplittingOnLimits(rows, run);
      expect(settled).toHaveLength(10_000);
      expect(settled.filter((row) => row.answer?.success !== true)).toEqual([]);
      const refused = calls.filter((call) => call.length > 25).map((call) => call.length);
      expect(refused).toEqual('refusedIn' in priced ? [100, 50] : [200, 100, 50]);
      expect(calls.length).toBeLessThanOrEqual(406);
      expect(run.allowance.taken(LEDGER)).toBeLessThanOrEqual(OBJECT_SPLIT_CALLS);
      // Paid once each: the calls of a job's rows all, others past calls of 200.
      expect(run.allowance.taken(LEDGER)).toBe(
        'refusedIn' in priced ? calls.length : calls.length - 50,
      );
    }
  });

  it('leaves whole what the allowance does not pay to cut again', async () => {
    const { calls, settled, run } = harness(refusesOver(25), {
      allowance: new SplitAllowance(10),
    });
    await sendSplittingOnLimits(ids(200), run);
    // Of the ten, the second half finds two left where it takes three more:
    // two calls of 25, and what is past them in one, refused.
    expect(calls.map((call) => call.length)).toEqual([200, 1, 100, 50, 25, 25, 25, 25, 25, 25, 49]);
    expect(settled).toHaveLength(200);
    expect(settled.filter((row) => row.answer?.success)).toHaveLength(151);
    expect(settled.filter((row) => row.note === NOT_SPLIT)).toHaveLength(49);
    expect(run.sizes.report(LEDGER)).toMatchObject({ extraCalls: 10, notSplit: 49, spent: true });
  });

  it('leaves the calls queued whole once a record took the limit alone: those without it go through', async () => {
    for (const refusal of [limitRefusal, cpuRefusal]) {
      const { calls, run } = harness((_id, call) => (call.includes('r3') ? refusal : ok));
      await sendSplittingOnLimits(ids(41), run);
      expect(calls.map((call) => call.length)).toEqual([41, 1, 21, 11, 6, 3, 2, 1, 3, 5, 10, 19]);
      expect(run.sizes.report(LEDGER)).toMatchObject({ alone: 1 });
    }
  });

  it('cuts them still after a record that was the only one of an earlier write was refused', async () => {
    // It was taken out of no refused call: what it says is of itself alone,
    // where one of a session's changes, refused so, left the bursts after it
    // to have every second half refused first.
    const alone = harness(() => limitRefusal);
    await sendSplittingOnLimits(ids(1), alone.run);
    const { calls, run } = harness(refusesOver(50), {
      sizes: alone.run.sizes,
      allowance: alone.run.allowance,
    });
    await sendSplittingOnLimits(ids(200), run);
    expect(calls.map((call) => call.length)).toEqual([200, 1, 100, 50, 50, 50, 49]);
    expect(run.sizes.report(LEDGER)).toMatchObject({ alone: 1, to: 50 });
    expect(jobGoesByRest(run, LEDGER, 250)).toBe(true);
  });

  it('leaves another object at 200', async () => {
    const { run } = harness(refusesOver(100));
    await sendSplittingOnLimits(ids(116), run);
    const other = harness(refusesOver(150), {
      sizes: run.sizes,
      key: { objectApiName: 'Account', op: 'delete' },
    });
    await sendSplittingOnLimits(ids(150), other.run);
    expect(other.calls.map((call) => call.length)).toEqual([150]);
  });

  it('holds no more than maxSize, and does not pay for it', async () => {
    const { calls, run } = harness(() => ok, { maxSize: 50 });
    await sendSplittingOnLimits(ids(120), run);
    expect(calls.map((call) => call.length)).toEqual([50, 50, 20]);
    expect(run.allowance.spent).toBe(0);
  });

  it('hands on the part and the queue when beforeEachSend throws, and throws again', async () => {
    const cancelled = new Error('cancelled');
    let checks = 0;
    const onThrow = vi.fn();
    const { calls, settled, run } = harness(refusesOver(100), {
      beforeEachSend: () => {
        checks++;
        if (checks === 2) throw cancelled;
      },
      onThrow,
    });
    await expect(sendSplittingOnLimits(ids(116), run)).rejects.toBe(cancelled);
    expect(calls.map((call) => call.length)).toEqual([116, 1]);
    expect(settled.map((row) => row.id)).toEqual(['r0']);
    expect(onThrow).toHaveBeenCalledTimes(1);
    expect(onThrow.mock.calls[0][0]).toEqual(ids(116).slice(1));
    expect(onThrow.mock.calls[0][1]).toBe(cancelled);
  });

  it('hands on the part and the queue when a call throws', async () => {
    const onThrow = vi.fn();
    let sends = 0;
    const { run } = harness(refusesOver(100), { onThrow });
    run.send = async (part) => {
      sends++;
      if (sends === 2) throw new Error('socket hang up');
      return { answers: part.map(() => limitRefusal) };
    };
    await expect(sendSplittingOnLimits(ids(116), run)).rejects.toThrow('socket hang up');
    expect([...onThrow.mock.calls[0][0]].sort()).toEqual(ids(116).sort());
  });

  it('gives back the call that may have written and the rows held after it on stop, never sending it again', async () => {
    let sends = 0;
    const { settled, calls, run } = harness(refusesOver(100));
    const send = run.send;
    run.send = async (part) => {
      sends++;
      if (sends === 2) {
        calls.push([...part]);
        return 'stop';
      }
      return send(part);
    };
    const outcome = await sendSplittingOnLimits(ids(116), run);
    expect(outcome.stopped).toEqual({ part: ['r0'], rest: ids(116).slice(1), sent: true });
    expect(settled).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('stops unsent when beforeEachSend says so', async () => {
    const { calls, run } = harness(() => ok, { beforeEachSend: () => 'stop' });
    const outcome = await sendSplittingOnLimits(ids(450), run);
    expect(calls).toHaveLength(1);
    expect(outcome.stopped).toEqual({
      part: ids(450).slice(200, 400),
      rest: ids(450).slice(400),
      sent: false,
    });
  });

  it('calls onFirstRefusal once, the first time a limit refuses the key', async () => {
    const onFirstRefusal = vi.fn();
    const { run } = harness(refusesOver(30), { onFirstRefusal });
    await sendSplittingOnLimits(ids(116), run);
    expect(onFirstRefusal).toHaveBeenCalledTimes(1);
    expect(onFirstRefusal.mock.calls[0][0]).toMatchObject({ from: 116, to: 200 });
  });

  it('never settles a row twice, whatever the refusals', async () => {
    for (const answer of [
      (id: string, call: readonly string[]) => (call.length > 7 || id === 'r3' ? limitRefusal : ok),
      cpuHeavy(new Set(['r0', 'r1', 'r77'])),
      cpuHeavy(new Set(['r5', 'r300'])),
    ]) {
      const seen = new Map<string, number>();
      const { run } = harness(answer, {
        settle: (part, _answers, again) => {
          part.forEach((id, index) => {
            if (!again.has(index)) seen.set(id, (seen.get(id) ?? 0) + 1);
          });
        },
      });
      await sendSplittingOnLimits(ids(437), run);
      expect(seen.size).toBe(437);
      expect([...seen.values()].every((count) => count === 1)).toBe(true);
    }
  });

  it('sends nothing for no rows', async () => {
    const { calls, run } = harness(() => ok);
    expect(await sendSplittingOnLimits([], run)).toEqual({});
    expect(calls).toEqual([]);
  });
});

describe('sendSplittingOnLimits — a call refused whole for one of its rows', () => {
  const missing: Answer = { success: false, errors: ['INVALID_EMAIL_ADDRESS: no address'] };

  /** An org that refuses every row of a call for one of `faulty` in it. */
  const refusesWith =
    (...faulty: string[]) =>
    (_id: string, call: readonly string[]): Answer =>
      call.some((id) => faulty.includes(id)) ? missing : ok;
  const apart = (): Partial<SplitRun<string, Answer>> & { asked: number[] } => {
    const asked: number[] = [];
    return {
      asked,
      refusedWithOthers: (answer) => answer === missing,
      onSentApart: (calls) => asked.push(calls),
    };
  };
  const refused = ({ settled }: Harness) =>
    settled.filter(({ answer }) => answer === missing).map(({ id }) => id);

  it('sends its rows again in two, down to that one, each settled once', async () => {
    const how = apart();
    const h = harness(refusesWith('r7'), how);

    await sendSplittingOnLimits(ids(200), h.run);

    expect(refused(h)).toEqual(['r7']);
    expect(h.settled.map(({ id }) => id).sort()).toEqual(ids(200).sort());
    expect(h.calls).toHaveLength(1 + 2 * 8);
    // Told and paid: the calls more than the first.
    expect(how.asked.reduce((sum, calls) => sum + calls, 0)).toBe(16);
    expect(h.run.allowance.spent).toBe(16);
    // No limit was met: the next call goes at 200.
    expect(h.run.sizes.report(LEDGER)).toBeUndefined();
  });

  it('settles as refused what the allowance does not pay to send again', async () => {
    const h = harness(refusesWith('r0'), { ...apart(), allowance: new SplitAllowance(3) });

    await sendSplittingOnLimits(ids(8), h.run);

    // Two halves, and none after them: the one with the row at fault stays refused.
    expect(h.calls).toHaveLength(3);
    expect(refused(h)).toEqual(ids(4));
  });

  it('sends again only those refused so, and a row refused on its own no more', async () => {
    const h = harness((id, call) => (id === 'r1' ? otherRefusal : refusesWith('r0')(id, call)), {
      ...apart(),
    });

    await sendSplittingOnLimits(ids(3), h.run);

    expect(h.calls).toEqual([['r0', 'r1', 'r2'], ['r0'], ['r2']]);
    expect(refused(h)).toEqual(['r0']);
    expect(h.settled.filter(({ id }) => id === 'r1')).toEqual([{ id: 'r1', answer: otherRefusal }]);
  });

  it('leaves the refusal of every other run as the org gave it', async () => {
    const h = harness(refusesWith('r0'));

    await sendSplittingOnLimits(ids(4), h.run);

    expect(h.calls).toHaveLength(1);
    expect(refused(h)).toEqual(ids(4));
  });

  it('hands on the rows that waited to go again when a stop comes', async () => {
    const h = harness(refusesWith('r0'), { ...apart(), beforeEachSend: () => 'stop' });

    const { stopped } = await sendSplittingOnLimits(ids(4), h.run);

    expect(stopped).toEqual({ part: ['r0', 'r1'], rest: ['r2', 'r3'], sent: false });
    expect(h.settled).toEqual([]);
  });
});

describe('sendSplittingOnLimits — rows a Bulk API job’s chunk refused for a limit', () => {
  /** What the job answered each of `rows`: the limit's refusal, its chunk rolled back. */
  const refusedByAJob = (rows: readonly string[]): SplitRun<string, Answer>['refusedIn'] => ({
    from: BULK_CHUNK,
    answers: rows.map(() => limitRefusal),
    cause: limitCauseOf(limitRefusal.errors),
  });

  it('sends a record of them on its own first, then halves of a chunk, never a call of 200, every call paid', async () => {
    const onFirstRefusal = vi.fn();
    const rows = ids(300);
    const { calls, settled, run } = harness(refusesOver(100), {
      refusedIn: refusedByAJob(rows),
      onFirstRefusal,
    });
    expect(await sendSplittingOnLimits(rows, run)).toEqual({});
    expect(calls.map((call) => call.length)).toEqual([1, 100, 100, 99]);
    expect(settled).toHaveLength(300);
    expect(settled.every((row) => row.answer?.success)).toBe(true);
    // The record on its own and the three calls of 100: none stands for a call of 200.
    expect(run.allowance.spent).toBe(4);
    expect(onFirstRefusal).toHaveBeenCalledTimes(1);
    expect(run.sizes.report(LEDGER)).toMatchObject({
      from: BULK_CHUNK,
      to: BULK_CHUNK / 2,
      rows: 300,
      extraCalls: 4,
      automation: 'Ledger_Trigger',
    });
  });

  it('halves them at once, at the size a call cut the key to, when the key was cut already', async () => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, 116);
    const rows = ids(120);
    const { calls, settled, run } = harness(refusesOver(100), {
      sizes,
      refusedIn: refusedByAJob(rows),
    });
    await sendSplittingOnLimits(rows, run);
    expect(calls.map((call) => call.length)).toEqual([58, 58, 4]);
    expect(settled.every((row) => row.answer?.success)).toBe(true);
    expect(run.allowance.spent).toBe(3);
  });

  it('leaves them refused as the org refused them, sending nothing, when the allowance pays no call', async () => {
    const rows = ids(5);
    const { calls, settled, run } = harness(refusesOver(100), {
      allowance: new SplitAllowance(0),
      refusedIn: refusedByAJob(rows),
    });
    await sendSplittingOnLimits(rows, run);
    expect(calls).toEqual([]);
    expect(settled).toEqual(
      rows.map((id) => ({ id, answer: limitRefusal, note: NOT_SPLIT, held: true })),
    );
    expect(run.sizes.report(LEDGER)).toMatchObject({ notSplit: 5, spent: true });
  });

  it('leaves them refused, sending nothing, once records of the key sent on their own were refused', async () => {
    const sizes = new CallSizes();
    sizes.firstRefusal(LEDGER, 200);
    sizes.keepWhole(LEDGER);
    const rows = ids(3);
    const { calls, settled, run } = harness(refusesOver(100), {
      sizes,
      refusedIn: refusedByAJob(rows),
    });
    await sendSplittingOnLimits(rows, run);
    expect(calls).toEqual([]);
    expect(settled.map((row) => row.note)).toEqual([KEPT_WHOLE, KEPT_WHOLE, KEPT_WHOLE]);
  });
});

describe('sendSplittingOnLimits — rows priced as a Bulk API job', () => {
  /** Sizes on which a limit cut the key's calls to half a job's chunk. */
  const cutToAHundred = (): CallSizes => {
    const sizes = new CallSizes();
    sizes.refusedAt(LEDGER, BULK_CHUNK);
    return sizes;
  };

  it('pays each of their calls, where calls of 200 would have paid half of them', async () => {
    const asCalls = harness(() => ok, { sizes: cutToAHundred() });
    await sendSplittingOnLimits(ids(400), asCalls.run);
    expect(asCalls.run.allowance.spent).toBe(2);

    const asJob = harness(() => ok, { sizes: cutToAHundred(), pricedAs: 'job' });
    await sendSplittingOnLimits(ids(400), asJob.run);
    expect(asJob.calls.map((call) => call.length)).toEqual([100, 100, 100, 100]);
    expect(asJob.run.allowance.spent).toBe(4);
  });

  it('takes the calls the caller paid before asking the allowance, and pays none twice', async () => {
    const paid = { calls: 3 };
    const { calls, run } = harness(() => ok, { sizes: cutToAHundred(), pricedAs: 'job', paid });
    await sendSplittingOnLimits(ids(400), run);
    expect(calls.map((call) => call.length)).toEqual([100, 100, 100, 100]);
    expect(paid.calls).toBe(0);
    expect(run.allowance.spent).toBe(1);
  });
});
