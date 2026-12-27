import { describe, expect, it } from 'vitest';
import type { RewindDiff, RewindDiffObject, RewindRecreatedObject } from '@sandforge/shared';

import { madeUpLines, remadeRequiredLines } from './remadeRequiredLines.js';

const AT = '2026-10-21T09:30:00.000Z';

const diffOf = (
  toRecreateRequired: RewindDiffObject['toRecreateRequired'],
  maskedSince?: RewindDiff['maskedSince'],
): Pick<RewindDiff, 'objects' | 'maskedSince'> => ({
  objects: [{ objectApiName: 'Contact', toRecreate: 3, toRecreateRequired } as RewindDiffObject],
  ...(maskedSince ? { maskedSince } : {}),
});

describe('remadeRequiredLines', () => {
  it('counts the records made with a made-up value, with --accept-unmask the other way', () => {
    expect(
      remadeRequiredLines(diffOf({ madeUp: { count: 2, fields: ['LastName'] } }), 'Before UAT'),
    ).toEqual([
      '  of them, Contact 2 made with a made-up value in LastName: Salesforce makes no such ' +
        'record without it, and DataOps masked it since the checkpoint; the org stays masked. ' +
        'rewind --accept-unmask writes what the checkpoint holds instead, which unmasks the org',
    ]);
  });

  it('says the flag alone does not write a field its owner stopped comparing', () => {
    const [line] = remadeRequiredLines(
      diffOf(
        { madeUp: { count: 1, fields: ['LastName'] } },
        { fields: [], notCompared: ['Contact.LastName'], at: AT },
      ),
      'Before UAT',
    );
    expect(line).toMatch(
      /, once you untick LastName in Stop comparing fields… of 'Before UAT' in the Checkpoint panel, where you chose not to compare it$/,
    );
  });

  it('says what Salesforce will refuse, why the field is left out, and each step that has the record made', () => {
    const refused = (fields: string[], masked?: string[]): string =>
      remadeRequiredLines(
        diffOf({ refused: { count: 1, fields, ...(masked ? { masked } : {}) } }),
        'Before UAT',
      )[0];

    expect(refused(['Level__c'], ['Level__c'])).toBe(
      '  of them, Contact 1 Salesforce will refuse: it makes no such record without Level__c, ' +
        'which the rewind leaves out (masked by DataOps since the checkpoint). To have them ' +
        'made: give --accept-unmask, which unmasks the org',
    );
    expect(refused(['LastName'])).toBe(
      '  of them, Contact 1 Salesforce will refuse: it makes no such record without LastName, ' +
        'which the rewind leaves out (not compared, you chose). To have them made: untick ' +
        "LastName in Stop comparing fields… of 'Before UAT' in the Checkpoint panel",
    );
    expect(refused(['LastName', 'Level__c'], ['Level__c'])).toMatch(
      /To have them made: untick LastName in .* panel, then give --accept-unmask, which unmasks the org$/,
    );
  });

  it('says nothing of an object whose records all go as the checkpoint holds them', () => {
    expect(remadeRequiredLines(diffOf(undefined), 'Before UAT')).toEqual([]);
  });
});

describe('madeUpLines', () => {
  const made = (madeUp?: string[]): RewindRecreatedObject[] => [
    {
      objectApiName: 'Contact',
      planned: 1,
      created: 1,
      refused: 0,
      reasons: [],
      ...(madeUp ? { madeUp } : {}),
    },
  ];

  it('names the field and what the next rewind is to be given to write what the checkpoint holds', () => {
    expect(madeUpLines(made(['LastName']), { name: 'Before UAT', ignoredFields: [] })).toEqual([
      '  made again with a made-up value in Contact.LastName, which Salesforce requires and ' +
        'DataOps masked since the checkpoint: to write what it held before the masking, rewind ' +
        'again with --accept-unmask, which unmasks the org',
    ]);
    expect(
      madeUpLines(made(['LastName']), {
        name: 'Before UAT',
        ignoredFields: ['contact.lastname'],
      })[0],
    ).toContain(
      "untick Contact.LastName in Stop comparing fields… of 'Before UAT' in the Checkpoint " +
        'panel, then rewind again with --accept-unmask',
    );
  });

  it('says nothing of records made as the checkpoint holds them', () => {
    expect(madeUpLines(made(), { name: 'Before UAT', ignoredFields: [] })).toEqual([]);
  });
});
