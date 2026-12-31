import { describe, expect, it, vi } from 'vitest';

import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import type { UpdateAnswer } from './maskedContactPoints.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { RuleOnItsField } from './fieldTakes.js';
import { MaskedTexts, maskedBy, type MaskedAgain } from './maskedTexts.js';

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

  it('reads the rows of an org that does not tell its clock again before it writes them', async () => {
    const { org, texts, again, call, conditions, rows } = run({ clock: false });
    texts.reading();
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
      texts.held(condition, some)?.written?.([caseId(1)]);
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

  it('tells what it wrote in a call of its own, by record: its texts, and nothing of the rest', () => {
    const tookTexts = vi.fn();
    const texts = new MaskedTexts({
      rules: RULES,
      clock: new OrgClock({}),
      again: async () => [],
      tookTexts,
    });
    const rows = [1, 2].map((n) => ({
      Id: caseId(n),
      Subject: `Ada called ${n}`,
      SuppliedName: 'Ada',
    }));

    texts.held({ unmodifiedSince: ORG_BEGAN }, rows)?.written?.([caseId(2)]);
    expect(tookTexts.mock.calls).toEqual([[[{ Id: caseId(2), Subject: 'Ada called 2' }]]]);
  });

  it('says no longer that the texts alone are masked once the org may have taken the rest', async () => {
    const { texts, rows } = run();
    texts.reading();
    const errors = [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED', message: 'lost' }];
    const apart = async (some: Row[], condition?: WriteCondition): Promise<UpdateAnswer[]> => {
      texts.held(condition, some)?.written?.(some.map((row) => String(row.Id)));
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

  describe('of a record a value of which the org refused, sent again another way', () => {
    const TEXT = 'Ottoline called from +33 1 44 55 66 77, call back.';
    const rules: RuleOnItsField[] = [
      { objectApiName: 'Case', fieldApiName: 'Subject', method: 'redact', config: {} },
      { objectApiName: 'Case', fieldApiName: 'SuppliedPhone', method: 'mask', config: {} },
      { objectApiName: 'Case', fieldApiName: 'SuppliedName', method: 'fake', config: {} },
    ];

    /** A case whose text says its phone, as a run read it and masked it. */
    function masking() {
      const began = monotonicNow();
      const org = new MemoryRestoreOrg({}, { now: () => ORG_BEGAN + (monotonicNow() - began) });
      const read = {
        ...{ Id: caseId(1), Subject: TEXT, SuppliedPhone: '+33 1 44 55 66 77' },
        SuppliedName: 'Ottoline',
      };
      org.add('Case', read, LONG_AGO);
      const engine = new AnonymizationEngine(undefined, 'key');
      const texts = new MaskedTexts({
        rules,
        clock: new OrgClock(org),
        again: async (ids, asRead) =>
          org
            .all('Case')
            .filter((row) => ids.includes(row.Id))
            .map((row) => maskedBy(engine, asRead({ ...row }), rules)),
      });
      const one = maskedBy(engine, read, rules);
      texts.reading();
      texts.writing([one]);
      const { Subject, SuppliedPhone, SuppliedName } = one.masked;
      const row = (): Row => ({ Id: caseId(1), Subject, SuppliedPhone, SuppliedName });
      const call = async (rows: Row[], condition?: WriteCondition): Promise<UpdateAnswer[]> =>
        (await org.update('Case', rows, condition)) as UpdateAnswer[];
      const refused = async (rows: Row[]): Promise<UpdateAnswer[]> =>
        rows.map((of) => ({ id: String(of.Id), success: false, errors: [] }));
      /** The texts taken by a call of their own, the rest refused. */
      const textsAlone = async (rows: Row[], condition?: WriteCondition) => {
        const answers = await call(
          rows.map(({ Id, Subject: text }) => ({ Id, Subject: text })),
          condition,
        );
        if (answers.every(({ success }) => success)) {
          texts.held(condition, rows)?.written?.([caseId(1)]);
          return refused(rows);
        }
        return answers;
      };
      return { org, texts, row, call, refused, textsAlone };
    }

    it('has its text say the value it goes with then', async () => {
      const { org, texts, row, call, refused } = masking();
      await texts.send([row()], refused);

      const again: Row = { ...row(), SuppliedPhone: '+33639980001' };
      await texts.send([again], call);

      expect(again.Subject).toMatch(/ called from \+33639980001, call back\.$/);
      expect(org.all('Case')[0]).toMatchObject({ Subject: again.Subject });
    });

    it('has it say so over the text it had written there alone, as over one someone typed since', async () => {
      const { org, texts, row, call, textsAlone } = masking();
      await texts.send([row()], textsAlone);
      expect(org.all('Case')[0]!.Subject).not.toContain('44 55 66 77');

      const again: Row = { ...row(), SuppliedPhone: '+33639980001' };
      await texts.send([again], textsAlone);
      expect(org.all('Case')[0]!.Subject).toMatch(/ called from \+33639980001, call back\.$/);

      org.edit('Case', caseId(1), { Subject: 'Paid, +33 1 44 55 66 77.' }, COLLEAGUE);
      const last = { ...again, SuppliedPhone: '+33639980002' };
      await texts.send([last], call);
      expect(org.all('Case')[0]).toMatchObject({
        ...{ Subject: 'Paid, +33639980002.', SuppliedPhone: '+33639980002' },
      });
    });

    it('leaves out for good a field it took no value for, its text read again', async () => {
      const { org, texts, row, call, textsAlone } = masking();
      await texts.send([row()], textsAlone);

      const without: Record<string, unknown> = { ...row() };
      delete without.SuppliedPhone;
      const answers = await texts.send([without], call);

      expect(answers).toMatchObject([{ success: true }]);
      expect(without).not.toHaveProperty('SuppliedPhone');
      expect(org.all('Case')[0]).toMatchObject({ SuppliedPhone: '+33 1 44 55 66 77' });
      expect(org.all('Case')[0]!.Subject).not.toContain('44 55 66 77');
    });

    it('leaves a text the org refused as the value it goes with in its place', async () => {
      const { org, texts, row, call, refused } = masking();
      await texts.send([row()], refused);

      const again = { ...row(), Subject: 'made up', SuppliedPhone: '+33639980001' };
      await texts.send([again], call);

      expect(org.all('Case')[0]).toMatchObject({ Subject: 'made up' });
    });
  });
});
