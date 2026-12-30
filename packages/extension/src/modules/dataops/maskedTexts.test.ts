import { describe, expect, it, vi } from 'vitest';

import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import type { UpdateAnswer } from './maskedContactPoints.js';
import { MaskedTexts, type MaskedAgain } from './maskedTexts.js';

/** What the org's clock says first. */
const ORG_BEGAN = Date.parse('2026-11-05T09:00:00.500Z');
const LONG_AGO = '2020-01-01T00:00:00.000Z';
const caseId = (n: number): string => `500${String(n).padStart(12, '0')}AAA`;
const COLLEAGUE = '005000000000077AAA';
const RULES = [
  { fieldApiName: 'Subject', method: 'redact' },
  { fieldApiName: 'SuppliedName', method: 'fake' },
];

type Row = Record<string, unknown>;
/** A case as the run masks it: the name out of its subject, and another over the one supplied. */
const masked = (row: Row): Row => ({
  ...row,
  Subject: String(row.Subject ?? '').replace('Ottoline', 'Ada'),
  SuppliedName: 'Ada',
});

/** An org of two cases, and what a run that read them sends it. */
function run(options: { stopped?: () => boolean; clock?: boolean } = {}) {
  const began = monotonicNow();
  const org = new MemoryRestoreOrg({}, { now: () => ORG_BEGAN + (monotonicNow() - began) });
  for (const n of [1, 2]) {
    org.add(
      'Case',
      { Id: caseId(n), Subject: 'Ottoline called', SuppliedName: 'Ottoline' },
      LONG_AGO,
    );
  }
  const again = vi.fn(async (ids: readonly string[]): Promise<MaskedAgain[] | undefined> =>
    options.stopped?.()
      ? undefined
      : org
          .all('Case')
          .filter((row) => ids.includes(row.Id))
          .map((row) => ({ held: { ...row }, masked: masked(row), rules: RULES })),
  );
  const conditions: Array<number | undefined> = [];
  const call = vi.fn(async (rows: Row[], condition?: WriteCondition): Promise<UpdateAnswer[]> => {
    conditions.push(condition?.unmodifiedSince);
    return (await org.update('Case', rows, condition)) as UpdateAnswer[];
  });
  const texts = new MaskedTexts({
    rules: RULES,
    clock: new OrgClock(options.clock === false ? {} : org),
    again,
  });
  const rows = (): Row[] =>
    org.all('Case').map((row) => {
      const { Subject, SuppliedName } = masked(row);
      return { Id: row.Id, Subject, SuppliedName };
    });
  return { org, texts, again, call, conditions, rows };
}

describe('MaskedTexts', () => {
  it('holds an update that sends a redacted text to the second before its read, and costs no other call', async () => {
    const { org, texts, again, call, conditions, rows } = run();
    texts.reading();

    const answers = await texts.send(rows(), call);

    expect(answers.map(({ success }) => success)).toEqual([true, true]);
    expect(conditions).toEqual([Date.parse('2026-11-05T08:59:59.000Z')]);
    expect(again).not.toHaveBeenCalled();
    expect(org.all('Case')[0]).toMatchObject({ Subject: 'Ada called', SuppliedName: 'Ada' });
  });

  it('masks again a text someone reworked since, from what it says now, the others written', async () => {
    const { org, texts, again, call, rows } = run();
    texts.reading();
    const sent = rows();
    org.edit('Case', caseId(1), { Subject: 'Ottoline paid', SuppliedName: 'Typed' }, COLLEAGUE);

    const answers = await texts.send(sent, call);

    expect(answers.map(({ success }) => success)).toEqual([true, true]);
    expect(org.all('Case').map((row) => [row.Subject, row.SuppliedName])).toEqual([
      ['Ada paid', 'Ada'],
      ['Ada called', 'Ada'],
    ]);
    expect(again.mock.calls.every(([ids]) => ids.length === 1 && ids[0] === caseId(1))).toBe(true);
    // What the caller keeps of the row is what went.
    expect(sent[0]).toEqual({ Id: caseId(1), Subject: 'Ada paid', SuppliedName: 'Ada' });
  });

  it('empties no text someone cleared, and gives a value to a field filled in since', async () => {
    const { org, texts, call } = run();
    texts.reading();
    const sent = [{ Id: caseId(1), Subject: 'Ada called' }];
    org.edit('Case', caseId(1), { Subject: null, SuppliedName: 'Typed' }, COLLEAGUE);

    await texts.send(sent, call);

    expect(sent[0]).toEqual({ Id: caseId(1), Subject: null, SuppliedName: 'Ada' });
    expect(org.all('Case')[0]).toMatchObject({ Subject: null, SuppliedName: 'Ada' });
  });

  it('holds the rows of a snapshot to the clock read before it', async () => {
    const { org, texts, call, conditions, rows } = run();
    texts.readAt('2026-11-03T10:00:07.250Z');
    const sent = rows();
    org.edit('Case', caseId(2), { Subject: 'Ottoline paid' }, COLLEAGUE);

    await texts.send(sent, call);

    expect(conditions[0]).toBe(Date.parse('2026-11-03T10:00:06.000Z'));
    expect(org.all('Case').map((row) => row.Subject)).toEqual(['Ada called', 'Ada paid']);
  });

  it.each([
    ['of a snapshot with no date', true, (texts: MaskedTexts) => texts.readAt(undefined)],
    ['of an org that does not tell its clock', false, (texts: MaskedTexts) => texts.reading()],
  ])('reads the rows %s again before it writes them', async (_what, clock, read) => {
    const { org, texts, again, call, conditions, rows } = run({ clock });
    read(texts);
    const sent = rows();
    org.touch('Case', caseId(1), LONG_AGO);
    Object.assign(org.all('Case')[0]!, { Subject: 'Ottoline paid' });

    await texts.send(sent, call);

    expect(again).toHaveBeenCalledTimes(1);
    expect(conditions).toEqual([Date.parse(LONG_AGO)]);
    expect(org.all('Case')[0]!.Subject).toBe('Ada paid');
  });

  it('sends an update of no redacted text as it is, held to nothing', async () => {
    const { org, texts, again, call, conditions } = run();
    texts.reading();
    org.edit('Case', caseId(1), { SuppliedName: 'Typed' }, COLLEAGUE);

    await texts.send([{ Id: caseId(1), SuppliedName: 'Ada' }], call);

    expect(conditions).toEqual([undefined]);
    expect(again).not.toHaveBeenCalled();
    expect(org.all('Case')[0]!.SuppliedName).toBe('Ada');
  });

  it('leaves a text changed since as it is, refused, once the run is stopped', async () => {
    const { org, texts, call, rows } = run({ stopped: () => true });
    texts.reading();
    const sent = rows();
    org.edit('Case', caseId(1), { Subject: 'Ottoline paid' }, COLLEAGUE);

    const answers = await texts.send(sent, call);

    expect(answers[0]).toMatchObject({
      success: false,
      errors: [{ message: expect.stringMatching(/the run stopped before it was masked again/) }],
    });
    expect(answers[1]).toMatchObject({ success: true });
    expect(org.all('Case')[0]!.Subject).toBe('Ottoline paid');
  });

  it('leaves one the org’s automation changes each time, saying so', async () => {
    const { org, texts, call, rows } = run();
    texts.reading();
    const always = async (some: Row[], condition?: WriteCondition): Promise<UpdateAnswer[]> => {
      await new Promise((done) => setImmediate(done));
      org.edit('Case', caseId(1), { Priority: 'High' }, COLLEAGUE);
      return call(some, condition);
    };

    const answers = await texts.send(rows(), always);

    expect(answers[0]).toMatchObject({
      success: false,
      errors: [{ message: expect.stringMatching(/automation changed it again each time/) }],
    });
  });

  it('knows the records whose texts alone the org took, until it takes the rest', async () => {
    const { texts, rows } = run();
    texts.reading();
    let takes = false;
    const apart = async (some: Row[], condition?: WriteCondition): Promise<UpdateAnswer[]> => {
      texts.held(condition)?.written?.([caseId(1)]);
      return some.map((row) => ({
        id: String(row.Id),
        success: takes || row.Id !== caseId(1),
        errors: [],
      }));
    };

    await texts.send(rows(), apart);
    expect([1, 2].map((n) => texts.holdsTextsAlone(caseId(n)))).toEqual([true, false]);

    takes = true;
    await texts.send(rows(), apart);
    expect(texts.holdsTextsAlone(caseId(1))).toBe(false);
  });

  it('says no longer that the texts alone are masked once the org may have taken the rest', async () => {
    const { texts, rows } = run();
    texts.reading();
    const errors = [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED', message: 'lost' }];
    const apart = async (some: Row[], condition?: WriteCondition): Promise<UpdateAnswer[]> => {
      texts.held(condition)?.written?.(some.map((row) => String(row.Id)));
      return some.map((row) => ({ id: String(row.Id), success: false, errors }));
    };

    await texts.send(rows(), apart);
    expect([1, 2].map((n) => texts.holdsTextsAlone(caseId(n)))).toEqual([false, false]);
  });

  it('throws what a call threw that may have written, or answered nothing', async () => {
    const { texts, rows } = run();
    texts.reading();
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

    await expect(texts.send(rows(), async () => Promise.reject(lost))).rejects.toBe(lost);
  });
});
