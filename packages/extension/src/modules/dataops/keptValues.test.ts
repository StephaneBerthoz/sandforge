import { describe, expect, it } from 'vitest';

import type { RuleOnItsField } from './fieldTakes.js';
import type { MaskedWork } from './heldBySnapshot.js';
import {
  keepWithProgress,
  keptOfBatch,
  noteReadBack,
  rowSentWithout,
  takeUpKept,
  type KeptOfObject,
} from './keptValues.js';
import { progressSchema, sentValuesDigest, valueDigest } from './MaskingCheckpointStore.js';
import { noteValues } from './maskedValueWords.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** An object of a run, that where the run before stopped said `kept` of. */
function work(kept?: KeptOfObject): MaskedWork {
  const of: MaskedWork = {
    tally: {
      objectApiName: 'Contact',
      total: 0,
      masked: 0,
      nothingToMask: 0,
      refused: 0,
      unanswered: 0,
      done: false,
    },
    progress: {
      objectApiName: 'Contact',
      done: false,
      refused: [],
      ...(kept ? { keepsAValue: kept } : {}),
    },
  };
  takeUpKept(of);
  return of;
}

const passport = (ids: string[]): KeptOfObject['fields'][number] => ({
  field: 'Passport__c',
  method: 'mask',
  by: 'rule',
  kept: ids.length,
  methods: [],
  ids,
});

/** Note that the org took `id` without its passport number. */
const keeps = (of: MaskedWork, id: string): void => {
  const { ids, ...field } = passport([id]);
  const said = 'The passport of this contact is locked.';
  noteValues(of.tally, {
    values: [{ ...field, madeUp: 0, emptied: 0, said, keptIds: ids }],
    keepsIds: [id],
  });
  keepWithProgress(of);
};

describe('the records a masking wrote but for a field', () => {
  it('are kept with where the run stands: how many, by field, their Ids, and no word of the org', () => {
    const of = work();
    keeps(of, idOf(2));
    keeps(of, idOf(3));

    expect(of.progress.keepsAValue).toEqual({
      records: 2,
      fields: [passport([idOf(2), idOf(3)])],
    });
    expect(progressSchema.parse(of.progress)).toEqual(of.progress);
    expect(JSON.stringify(of.progress)).not.toContain('locked');
  });

  it('are what a resume counts from, those it leaves itself after them', () => {
    const of = work({ records: 1, fields: [passport([idOf(2)])] });
    expect(of.tally.values).toMatchObject({ keep: 1, keepBefore: 1, keepIds: [idOf(2)] });

    keeps(of, idOf(500));
    expect(of.tally.values).toMatchObject({
      keep: 2,
      keepBefore: 1,
      keepIds: [idOf(2), idOf(500)],
      // Its rule's words are known again from the first this run meets.
      fields: [{ kept: 2, said: 'The passport of this contact is locked.' }],
    });
    expect(of.progress.keepsAValue).toMatchObject({ records: 2 });
  });

  it('counts one of two fields once', () => {
    const email = { ...passport([idOf(2)]), field: 'Email' };
    const of = work({ records: 1, fields: [passport([idOf(2)]), email] });
    expect(of.tally.values).toMatchObject({ keep: 1, keepIds: [idOf(2)] });
  });

  it('names the first two thousand, and counts the others', () => {
    const of = work();
    for (let n = 1; n <= 2_001; n++) keeps(of, idOf(n));

    expect(of.progress.keepsAValue).toMatchObject({ records: 2_001, fields: [{ kept: 2_001 }] });
    expect(of.progress.keepsAValue?.fields[0].ids).toHaveLength(2_000);
    expect(progressSchema.safeParse(of.progress).success).toBe(true);
  });

  it('leaves nothing with a run that left none', () => {
    const of = work();
    keepWithProgress(of);
    expect(of.progress).not.toHaveProperty('keepsAValue');
  });
});

describe('an update of a masking', () => {
  it('says of a row that goes without a field that it keeps it, and of a call with no answer nothing more', () => {
    const of = work();
    const batch: Array<Record<string, unknown>> = [
      { Id: idOf(1), LastName: 'Ash', Passport__c: 'x1' },
      { Id: idOf(2), LastName: 'Elm', Passport__c: 'x2' },
    ];
    const kept = keptOfBatch(of, batch);
    batch[1] = { Id: idOf(2), LastName: 'Elm' };
    expect(kept.without(batch[0])).toEqual([]);
    expect(kept.without(batch[1])).toEqual(['Passport__c']);
    keeps(of, idOf(2));

    const [first, second] = kept.unanswered();

    // The resume counts it once it read it back: twice, it would be two records.
    expect(of.tally.values).toBeUndefined();
    expect(first).not.toHaveProperty('keeps');
    expect(second).toEqual({
      id: idOf(2),
      fields: ['LastName'],
      digest: sentValuesDigest({ LastName: 'Elm' }, ['LastName']),
      each: valueDigest('Elm'),
      keeps: ['Passport__c'],
    });
  });

  it('counts no more one put back since and sent again, until its answer says so', () => {
    const before = {
      records: 2,
      fields: [{ ...passport([idOf(2), idOf(3)]), untried: 2 }],
    };
    const of = work(before);
    keptOfBatch(of, [{ Id: idOf(2), Passport__c: 'x2' }]);

    expect(of.tally.values).toMatchObject({ keep: 1, keepBefore: 1, keepIds: [idOf(3)] });
    expect(of.progress.keepsAValue).toEqual({
      records: 1,
      fields: [{ ...passport([idOf(3)]), untried: 1 }],
    });

    keptOfBatch(of, [{ Id: idOf(3), Passport__c: 'x3' }]);
    keepWithProgress(of);
    expect(of.tally.values).toMatchObject({ keep: 0, fields: [] });
    expect(of.progress).not.toHaveProperty('keepsAValue');
  });
});

describe('a row a resume reads back', () => {
  const rules: RuleOnItsField[] = [
    {
      objectApiName: 'Contact',
      fieldApiName: 'Passport__c',
      method: 'mask',
      config: {},
      takes: { type: 'string', length: 20, unique: true, required: true },
    },
  ];

  it('keeps the fields the call went without, and is not one this run masked', () => {
    const of = work();
    const [sent] = rowSentWithout({ Id: idOf(2), LastName: 'Elm' }, ['Passport__c']);

    noteReadBack(of.tally, sent, rules);

    expect(of.tally.values).toEqual({
      fields: [
        {
          field: 'Passport__c',
          method: 'mask',
          by: 'format',
          madeUp: 0,
          emptied: 0,
          kept: 1,
          methods: expect.any(Array),
          keptIds: [idOf(2)],
        },
      ],
      keep: 1,
      keepIds: [idOf(2)],
      keepReadBack: 1,
    });
  });

  it('is masked whole when the call went with every field', () => {
    const of = work();
    const [sent] = rowSentWithout({ Id: idOf(1), LastName: 'Ash' }, []);
    noteReadBack(of.tally, sent, rules);
    expect(sent).not.toHaveProperty('keeps');
    expect(of.tally.values).toBeUndefined();
  });
});
