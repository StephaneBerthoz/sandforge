import { describe, expect, it } from 'vitest';

import {
  noteTextsCut,
  TextsCutOfRecords,
  TextsCutShort,
  textsCutCoverage,
  textsCutLines,
  textsCutNamed,
  textsCutSentence,
  type CutTally,
} from './textsCut.js';

describe('TextsCutShort', () => {
  it('counts the texts of each field that lost their end, under its source name', () => {
    const cut = new TextsCutShort();
    const ofCase = cut.of('Case', { Notes__c: 'Remarks__c' });
    ofCase('Subject');
    ofCase('Remarks__c');
    ofCase('Remarks__c');
    cut.of('Lead')('Description');

    expect(cut.report()).toEqual({
      textsCut: { Case: { Notes__c: 2, Subject: 1 }, Lead: { Description: 1 } },
    });
  });

  it('says nothing when none was cut', () => {
    const cut = new TextsCutShort();
    cut.of('Case');

    expect(cut.report()).toEqual({});
  });
});

describe('textsCutLines', () => {
  it('names each field with its records and why, and says of a dry run what it would do', () => {
    const cut = { Case: { Subject: 1 }, Lead: { Description: 2 } };

    expect(textsCutNamed(cut)).toEqual([
      'Case.Subject (1 record(s))',
      'Lead.Description (2 record(s))',
    ]);
    expect(textsCutLines(cut, false)).toEqual([
      'text cut to the length of its field, its end left out: Case.Subject (1 record(s)), ' +
        'Lead.Description (2 record(s)): an org refuses a longer one, and a made-up address or ' +
        'number can be longer than the one it replaces; --json counts them under textsCut',
    ]);
    expect(textsCutLines(cut, true)[0]).toMatch(
      /^text that would be cut to the length of its field, /,
    );
    expect(textsCutLines({}, false)).toEqual([]);
    expect(textsCutLines(undefined, false)).toEqual([]);
  });
});

describe('textsCutCoverage', () => {
  it('lists them by object and field for the manifest of a dataset, and nothing when none was', () => {
    const cut = new TextsCutShort();
    cut.of('Case')('Subject');
    cut.of('Case')('Subject');
    cut.of('Lead')('Description');

    expect(textsCutCoverage(cut)).toEqual({
      textsCut: [
        { field: 'Case.Subject', values: 2 },
        { field: 'Lead.Description', values: 1 },
      ],
    });
    expect(textsCutCoverage(new TextsCutShort())).toEqual({});
  });
});

describe('noteTextsCut', () => {
  const ids = ['500000000000001AAA', '500000000000002AAA', '500000000000003AAA'];

  it('counts those of the records the org took, and none of one it refused', () => {
    const cut = new TextsCutOfRecords();
    for (const id of ids.slice(0, 2)) cut.note(id, 'Subject');
    cut.note(ids[0]!, 'Notes__c');
    const tally: CutTally = {};
    const sent = ids.map((Id) => ({ Id }));

    noteTextsCut(tally, cut, sent, [{ success: true }, { success: false }, { success: true }]);

    expect(tally.textsCut).toEqual({ Subject: 1, Notes__c: 1 });
    // Counted once: sent again, the record is said again only if it is read again.
    noteTextsCut(tally, cut, sent, [{ success: true }, { success: true }, { success: true }]);
    expect(tally.textsCut).toEqual({ Subject: 1, Notes__c: 1 });
  });

  it('forgets those of a record read again', () => {
    const cut = new TextsCutOfRecords();
    cut.note(ids[0]!, 'Subject');
    cut.reading(ids[0]!);

    expect(cut.answered(ids[0]!)).toEqual([]);
  });
});

describe('textsCutSentence', () => {
  it('names each field with its records and why, and says nothing when none was cut', () => {
    expect(
      textsCutSentence([
        { objectApiName: 'Case', textsCut: { Subject: 2 } },
        { objectApiName: 'Contact' },
      ]),
    ).toBe(
      ' Cut to the length of their field, their end left out: Case.Subject (2 record(s)). An org ' +
        'refuses a longer text, and a made-up address or number can be longer than the one it ' +
        'replaces.',
    );
    expect(textsCutSentence([{ objectApiName: 'Contact' }])).toBe('');
  });
});
