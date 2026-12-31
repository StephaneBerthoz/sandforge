import { afterEach, describe, it, expect, vi } from 'vitest';
import type { ForgeExecutionError } from '@sandforge/shared';
import {
  cloneErrorJson,
  cloneErrorLines,
  leftOutOfTheClone,
  neverSentWords,
  sayPartialClone,
  someGoneFromSource,
} from './errorLines.js';

const parent = (objectApiName: string, count: number) => ({ objectApiName, count });

describe('cloneErrorLines', () => {
  it('says each object refused with every sample kept, and what to do once under them', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account: 001000000000001';
    const lines = cloneErrorLines([
      {
        stage: 'insert',
        objectApiName: 'Contact',
        failedCount: 2,
        attemptedCount: 9,
        samples: [
          { recordSummary: 'first contact', messages: [refusal] },
          { recordSummary: 'second contact', messages: [refusal] },
        ],
      },
    ]);

    expect(lines.slice(0, -1)).toEqual([
      '',
      'errors (1 object(s)):',
      '  [insert] Contact  2/9',
      '    first contact',
      `      └ ${refusal}`,
      '    second contact',
      `      └ ${refusal}`,
    ]);
    expect(lines.at(-1)).toContain('    what to do: the account it names is a person account');
  });

  describe('of records gone from the source', () => {
    const gone = (
      objectApiName: string,
      goneFromSource: NonNullable<ForgeExecutionError['goneFromSource']>,
    ): ForgeExecutionError => ({
      stage: 'scope',
      objectApiName,
      failedCount: 0,
      attemptedCount: 0,
      samples: [{ recordSummary: '(gone)', messages: ['said below'] }],
      goneFromSource,
    });
    const reports = [
      gone('Account', { rows: 0, ids: [], startedFrom: ['001A'] }),
      gone('Contact', { rows: 212, ids: ['003A', '003B'], startedFrom: ['003C'] }),
    ];

    it('says apart those it starts from and those it was still to write, and no error', () => {
      expect(cloneErrorLines(reports)).toEqual([
        '',
        'gone from the source org since the run it takes up, not copied (2 object(s)):',
        '  Account  the clone starts from 001A',
        '  Contact  the clone starts from 003C',
        '  Contact  212 record(s): 003A, 003B (+210)',
        '  Nor is what was deleted with a record the clone starts from.',
      ]);
      expect(someGoneFromSource(reports)).toBe(true);
      expect(someGoneFromSource([{ ...reports[0], goneFromSource: undefined }])).toBe(false);
      expect(cloneErrorJson(reports[0])).toMatchObject({
        goneFromSource: { rows: 0, ids: [], startedFrom: ['001A'] },
      });
    });

    it('says them last of a partial run, refused by nobody', () => {
      expect(leftOutOfTheClone(reports)).toEqual([
        {
          objectApiName: 'Account',
          count: 0,
          lines: ['  Account: 001A, which the clone starts from, is gone from the source org'],
        },
        {
          objectApiName: 'Contact',
          count: 0,
          lines: [
            '  Contact: 003C, which the clone starts from, is gone from the source org',
            '  Contact: 212 gone from the source org before they were copied',
          ],
        },
      ]);
    });
  });

  it('says apart the rows an earlier part of the run lost, which this one counts in no error', () => {
    const earlier = (objectApiName: string, rows: number, codes: string[]) => ({
      stage: 'scope' as const,
      objectApiName,
      failedCount: 0,
      attemptedCount: 0,
      samples: [{ recordSummary: '(of an earlier part)', messages: ['said below'] }],
      refusedEarlier: { rows, codes },
    });

    const lines = cloneErrorLines([
      earlier('OrderItem', 1, ['FIELD_CUSTOM_VALIDATION_EXCEPTION']),
      earlier('Contact', 12, []),
    ]);

    expect(lines).toEqual([
      '',
      'refused or held back by an earlier part of this run, not sent again (2 object(s)):',
      '  OrderItem  1 record(s) — FIELD_CUSTOM_VALIDATION_EXCEPTION',
      '  Contact  12 record(s)',
      '  This part counts none of them. Why is in the summary the earlier part ended on.',
    ]);
  });

  it('says nothing of a run without a refusal', () => {
    expect(cloneErrorLines([])).toEqual([]);
  });

  it('tells the records no call carried to the target from those it refused', () => {
    const unsent = {
      stage: 'insert' as const,
      objectApiName: 'OrderItem',
      failedCount: 5,
      attemptedCount: 5,
      samples: [],
      notSent: 3,
      code: 'ORG_TEMPORARILY_UNREACHABLE',
    };
    const refused = { ...unsent, notSent: undefined, code: undefined };

    expect(cloneErrorLines([unsent])[2]).toBe(
      '  [insert] OrderItem  5/5 (3 of them never sent to the target)',
    );
    expect(cloneErrorLines([refused])[2]).toBe('  [insert] OrderItem  5/5');
    expect(leftOutOfTheClone([unsent])[0]?.lines[0]).toBe(
      '  OrderItem: 5 not written (3 of them never sent to the target)',
    );
    expect(neverSentWords([unsent, refused, unsent])).toBe(' (6 of them never sent to the target)');
    expect(neverSentWords([refused])).toBe('');
    expect(cloneErrorJson(unsent)).toMatchObject({
      notSent: 3,
      code: 'ORG_TEMPORARILY_UNREACHABLE',
    });
    expect(cloneErrorJson(refused)).not.toHaveProperty('notSent');
    expect(cloneErrorJson(refused)).not.toHaveProperty('code');
  });

  it('names a step of the run in words, no key of its own', () => {
    const of = (objectApiName: string) => ({
      stage: 'insert' as const,
      objectApiName,
      failedCount: 1,
      attemptedCount: 2,
      samples: [],
    });
    const lines = cloneErrorLines([
      { ...of('__expandOrphanParents__'), parentsNotCopied: [parent('Contact', 1)] },
      of('__pass2__'),
      of('__files__'),
    ]);
    expect(lines).toContain('  [insert] Contact, brought along as a missing parent  1/2');
    expect(lines).toContain('  [insert] Lookups set once every record is in  1/2');
    expect(lines.join('\n')).not.toMatch(/__\w+__/);
  });
});

describe('leftOutOfTheClone', () => {
  const report = {
    stage: 'insert' as const,
    attemptedCount: 9,
    samples: [
      { recordSummary: 'Name=Kept Out', messages: ['REQUIRED_FIELD_MISSING: [Code__c]'] },
      { recordSummary: 'Name=Again', messages: ['REQUIRED_FIELD_MISSING: [Code__c]'] },
    ],
  };

  it('says each refusal once in the words of the org, and no value of a record', () => {
    expect(leftOutOfTheClone([{ ...report, objectApiName: 'Contact', failedCount: 2 }])).toEqual([
      {
        objectApiName: 'Contact',
        count: 2,
        lines: ['  Contact: 2 not written', '      REQUIRED_FIELD_MISSING: [Code__c]'],
      },
    ]);
  });

  it('counts among the refused no record that went in: without a lookup, or as a draft', () => {
    const [lookups, drafts] = leftOutOfTheClone([
      { ...report, objectApiName: '__pass2__', failedCount: 3 },
      { ...report, objectApiName: 'Order', failedCount: 1, leftDraft: true },
    ]);
    expect(lookups).toMatchObject({ count: 0 });
    expect(lookups.lines[0]).toBe('  lookups set once every record is in: 3 left empty');
    expect(drafts).toMatchObject({ count: 0 });
    expect(drafts.lines[0]).toBe('  Order: 1 written, without their status');
  });

  it('counts the parents brought along and refused under their objects, each once', () => {
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    sayPartialClone(
      [
        { ...report, objectApiName: 'Contact', failedCount: 1 },
        {
          ...report,
          objectApiName: '__expandOrphanParents__',
          failedCount: 3,
          parentsNotCopied: [parent('Contact', 1), parent('Account', 2)],
        },
      ],
      'partial',
      0,
    );
    const said = write.mock.calls.map(([line]) => String(line)).join('');
    expect(said).toContain('4 records in 2 objects (Contact 2, Account 2) refused or held back:');
    expect(said).toContain(
      '  Contact and Account, brought along as missing parents: 3 not written\n',
    );
    expect(said).not.toMatch(/__\w+__/);
  });

  it('names an object skipped whole, and no reference data the clone only matches', () => {
    const left = leftOutOfTheClone([
      { ...report, objectApiName: 'Case', failedCount: 0, skipped: true },
      { ...report, objectApiName: 'BusinessHours', failedCount: 1, referenceData: true },
      { ...report, objectApiName: 'Task', failedCount: 0 },
    ]);
    expect(left).toEqual([
      {
        objectApiName: 'Case',
        count: 0,
        lines: [
          '  Case: left out whole, its records not counted',
          '      REQUIRED_FIELD_MISSING: [Code__c]',
        ],
      },
    ]);
  });
});

describe('leftOutOfTheClone, a run taken up', () => {
  it('counts the rows an earlier part lost, the only reason this one ends partial', () => {
    const left = leftOutOfTheClone([
      {
        stage: 'scope',
        objectApiName: 'OrderItem',
        failedCount: 0,
        attemptedCount: 0,
        samples: [{ recordSummary: '(of an earlier part)', messages: ['said below'] }],
        refusedEarlier: { rows: 2, codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] },
      },
    ]);
    expect(left).toEqual([
      {
        objectApiName: 'OrderItem',
        count: 2,
        lines: [
          '  OrderItem: 2 refused or held back by an earlier part of this run, not sent again',
          '      FIELD_CUSTOM_VALIDATION_EXCEPTION: why is in the summary that part ended on',
        ],
      },
    ]);
  });
});

describe('sayPartialClone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** What it writes on stderr for one contact refused. */
  const said = (status: 'success' | 'partial', exit: number): string => {
    const written: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const refused = {
      stage: 'insert' as const,
      objectApiName: 'Contact',
      failedCount: 1,
      attemptedCount: 9,
      samples: [{ recordSummary: 'a contact', messages: ['REQUIRED_FIELD_MISSING: [Region__c]'] }],
    };
    sayPartialClone([refused], status, exit);
    return written.join('');
  };

  it('ends stderr with what was refused, why, and the code the clone ends on', () => {
    const text = said('partial', 0);

    expect(text).toContain('Partial run: 1 record in 1 object (Contact 1) refused or held back:');
    expect(text).toContain('  Contact: 1 not written\n      REQUIRED_FIELD_MISSING: [Region__c]');
    expect(text.trimEnd().split('\n').at(-1)).toContain('Exit 0:');
    expect(said('partial', 3)).toContain('Exit 3:');
  });

  it('says nothing of a clone that did all of its work', () => {
    expect(said('success', 0)).toBe('');
  });
});
