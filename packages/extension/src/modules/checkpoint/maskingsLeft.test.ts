import { describe, expect, it } from 'vitest';

import type { DataChangeLine, DataChangeMark } from './dataChangeMarks.js';
import { changesStanding, endedByNow } from './maskingsLeft.js';

/*
 * What an org still holds of its maskings and erasures, from the lines
 * DataOps keeps of them: begun, ended, given back by their own restore, or
 * brought back by the restore of a backup kept while they held.
 */

const at = (minute: number): string => `2026-11-21T08:${String(minute).padStart(2, '0')}:00.000Z`;

const masking = (
  minute: number,
  fields: string[],
  of: { run?: string; set?: string },
): DataChangeLine => ({ kind: 'masking', at: at(minute), fields, ...of });
const masked = (
  minute: number,
  fields: string[],
  of: { run?: string; set?: string; rows?: Record<string, string>; whole?: string[] } = {},
): DataChangeLine => ({ kind: 'masked', at: at(minute), fields, ...of });
const restoring = (
  minute: number,
  from: number,
  what: { fields?: string[]; objects?: string[]; to?: string; set?: string },
): DataChangeLine => ({ kind: 'restoring', at: at(minute), from: at(from), ...what });
const restored = (
  minute: number,
  fields: string[],
  of: { run?: string; set?: string; rows?: Record<string, string> },
): DataChangeLine => ({ kind: 'restored', at: at(minute), fields, ...of });
const finished = (minute: number, of: string): DataChangeLine => ({
  kind: 'finished',
  at: at(minute),
  of,
});
/** The digests of the rows of an object: the same ones, and others. */
const ROWS = { Contact: '3-a1' };
const MORE = { Contact: '4-b2' };
const unmasked = (minute: number, run: string): DataChangeLine => ({
  kind: 'unmasked',
  at: at(minute),
  run,
});

describe('endedByNow', () => {
  it('takes a masking killed on its way for one that ended as it is read, and leaves the others their date', () => {
    const now = new Date(at(30));
    const ended: DataChangeMark = { kind: 'masked', at: at(1), fields: ['Contact.Email'] };
    const erased: DataChangeMark = { kind: 'erased', at: at(2), objects: ['Contact'] };

    expect(endedByNow({ ...ended, unfinished: true }, now)).toEqual({
      ...ended,
      at: at(30),
      unfinished: true,
    });
    expect(endedByNow(ended, now)).toBe(ended);
    expect(endedByNow(erased, now)).toBe(erased);
  });
});

describe('changesStanding', () => {
  it('dates a masking begun and never ended, its process killed, from when it began, and says it has no end', () => {
    expect(changesStanding([masking(1, ['Contact.Email'], { run: 'run-1' })])).toEqual([
      { kind: 'masked', at: at(1), fields: ['Contact.Email'], unfinished: true },
    ]);
  });

  it('lets the last line of a run stand for those it wrote on its way', () => {
    expect(
      changesStanding([
        masking(1, ['Contact.Email'], { run: 'run-1' }),
        masking(2, ['Lead.Email'], { run: 'run-1' }),
        masking(3, ['Case.SuppliedEmail'], { run: 'run-2' }),
        // The org refused every lead: the run masked contacts alone.
        masked(4, ['Contact.Email'], { run: 'run-1' }),
      ]),
    ).toEqual([
      { kind: 'masked', at: at(3), fields: ['Case.SuppliedEmail'], unfinished: true },
      { kind: 'masked', at: at(4), fields: ['Contact.Email'] },
    ]);
  });

  it('leaves out a run that masked no record, and one whose snapshot gave back the rows it read', () => {
    expect(
      changesStanding([
        masking(1, ['Lead.Email'], { run: 'run-1' }),
        unmasked(2, 'run-1'),
        masking(3, ['Contact.Email'], { run: 'run-2' }),
        masked(4, ['Contact.Email'], { run: 'run-2', rows: ROWS }),
        restored(5, ['contact.email', 'Contact.Title'], { run: 'run-2', rows: ROWS }),
      ]),
    ).toEqual([]);
  });

  it('keeps a run its snapshot did not give back whole: other rows, rows it does not say, fields left out', () => {
    const fields = ['Contact.Email', 'Contact.Phone', 'Lead.Email'];
    const left = (rows: Record<string, string> | undefined, put: string[]): string[] =>
      changesStanding([
        masked(1, fields, { run: 'run-1', ...(rows ? { rows } : {}) }),
        restored(2, put, { run: 'run-1', rows: { ...ROWS, Lead: '1-c3' } }),
      ]).flatMap((mark) => (mark.kind === 'masked' ? mark.fields : []));

    expect(left({ ...MORE, Lead: '1-c3' }, fields)).toEqual(['Contact.Email', 'Contact.Phone']);
    // A run stopped part way says the rows of no object it did not read whole.
    expect(left(ROWS, fields)).toEqual(['Lead.Email']);
    expect(left(undefined, fields)).toEqual(fields);
    expect(left({ ...ROWS, Lead: '1-c3' }, ['Contact.Email', 'Lead.Email'])).toEqual([
      'Contact.Phone',
    ]);
  });

  it('keeps what a resume masked once the snapshot of the run it carries on is put back', () => {
    expect(
      changesStanding([
        masked(1, ['Contact.Email'], { run: 'run-1', rows: ROWS }),
        masked(2, ['Contact.Email'], { run: 'run-2', set: 'run-1' }),
        restored(3, ['Contact.Email'], { run: 'run-1', rows: ROWS }),
      ]),
    ).toEqual([{ kind: 'masked', at: at(2), fields: ['Contact.Email'] }]);
  });

  it('leaves out every run of a set whose slices one restore put back, one killed among them, and keeps one masked after it', () => {
    expect(
      changesStanding([
        masked(1, ['Contact.Email'], { run: 'set-1', set: 'set-1' }),
        masking(2, ['Contact.Email'], { run: 'run-2', set: 'set-1' }),
        restored(3, ['Contact.Email'], { set: 'set-1' }),
        masked(4, ['Contact.Email'], { run: 'run-3', set: 'set-1' }),
      ]),
    ).toEqual([{ kind: 'masked', at: at(4), fields: ['Contact.Email'] }]);
  });

  it('keeps another masking of the same fields, an erasure, and a line of an earlier version, which names no run', () => {
    const erased: DataChangeLine = { kind: 'erased', at: at(2), objects: ['Contact'] };
    expect(
      changesStanding([
        masked(1, ['Contact.Email']),
        erased,
        masked(3, ['Contact.Email'], { run: 'run-1', rows: ROWS }),
        masked(4, ['Contact.Email'], { run: 'run-2', rows: ROWS }),
        restored(5, ['Contact.Email'], { run: 'run-1', rows: ROWS }),
      ]),
    ).toEqual([
      { kind: 'masked', at: at(1), fields: ['Contact.Email'] },
      erased,
      { kind: 'masked', at: at(4), fields: ['Contact.Email'] },
    ]);
  });

  it('keeps an erasure killed on its way from when it began, lets its last line stand for it, and leaves out one that erased nothing', () => {
    const erasing = (minute: number, run: string): DataChangeLine => ({
      kind: 'erasing',
      at: at(minute),
      objects: ['Contact', 'Lead'],
      run,
    });
    const erased: DataChangeLine = {
      kind: 'erased',
      at: at(4),
      objects: ['Contact'],
      run: 'run-2',
    };

    expect(
      changesStanding([
        erasing(1, 'run-1'),
        erasing(2, 'run-2'),
        erasing(3, 'run-3'),
        erased,
        unmasked(5, 'run-3'),
      ]),
    ).toEqual([
      { kind: 'erased', at: at(1), objects: ['Contact', 'Lead'] },
      { kind: 'erased', at: at(4), objects: ['Contact'] },
    ]);
  });

  describe('of a masking killed on its way', () => {
    const CONTACT = ['Contact.Email'];
    const killed = [
      masking(1, CONTACT, { run: 'run-1' }),
      masking(2, ['Lead.Email'], { run: 'run-1' }),
    ];

    it('ends it when a resume of it goes through, what it had left to write or not, whichever resumes were killed too', () => {
      expect(
        changesStanding([
          ...killed,
          masking(3, ['Lead.Email'], { run: 'run-2', set: 'run-1' }),
          masking(4, ['Lead.Email'], { run: 'run-3', set: 'run-1' }),
          masked(5, ['Lead.Email'], { run: 'run-3', set: 'run-1' }),
          finished(6, 'run-1'),
        ]),
      ).toEqual([
        { kind: 'masked', at: at(6), fields: CONTACT },
        { kind: 'masked', at: at(6), fields: ['Lead.Email'] },
        { kind: 'masked', at: at(6), fields: ['Lead.Email'] },
        { kind: 'masked', at: at(5), fields: ['Lead.Email'] },
      ]);
      expect(changesStanding([...killed, finished(6, 'run-9')])).toEqual(changesStanding(killed));
    });

    it('ends it when a run of its own masks every record of the object, for the fields it masks', () => {
      const ends = (fields: string[], whole: string[]): string[] =>
        changesStanding([...killed, masked(5, fields, { run: 'run-2', whole })]).flatMap((mark) =>
          mark.kind === 'masked' && mark.unfinished ? mark.fields : [],
        );

      expect(ends(['Contact.Email', 'Contact.Phone'], ['Contact'])).toEqual(['Lead.Email']);
      // Another field of it, or a part of its records: what the run killed left is as it was.
      expect(ends(['Contact.Phone'], ['Contact'])).toEqual(['Contact.Email', 'Lead.Email']);
      expect(ends(CONTACT, ['Lead'])).toEqual(['Contact.Email', 'Lead.Email']);
    });

    it('ends it when its snapshot is put back whole, without knowing which rows it masked', () => {
      expect(
        changesStanding([
          ...killed,
          masking(3, CONTACT, { run: 'run-2', set: 'run-1' }),
          restored(6, ['Contact.Email', 'Lead.Email'], { run: 'run-1', rows: ROWS }),
        ]),
      ).toEqual([
        { kind: 'masked', at: at(6), fields: CONTACT },
        { kind: 'masked', at: at(6), fields: ['Lead.Email'] },
        { kind: 'masked', at: at(6), fields: CONTACT },
      ]);
    });
  });

  describe('once values kept earlier are written back', () => {
    const FIELDS = ['Contact.Email', 'Contact.Phone'];
    /** Masked at 10, its snapshot put back at 20. */
    const undone = [
      masking(10, FIELDS, { run: 'run-1' }),
      masked(11, FIELDS, { run: 'run-1', rows: ROWS }),
      restored(20, FIELDS, { run: 'run-1', rows: ROWS }),
    ];

    it('counts again a masking that held when they were read, for the fields written, dated from then on', () => {
      expect(
        changesStanding([
          ...undone,
          restoring(30, 15, { fields: ['contact.phone', 'Lead.Email'] }),
        ]),
      ).toEqual([{ kind: 'masked', at: at(30), fields: ['Contact.Phone'] }]);
      expect(changesStanding([...undone, restoring(30, 15, { objects: ['contact'] })])).toEqual([
        { kind: 'masked', at: at(30), fields: FIELDS },
      ]);
      expect(changesStanding([...undone, restoring(30, 15, { objects: ['Lead'] })])).toEqual([]);
    });

    it('counts none of one begun after they were read, or given back before', () => {
      expect(changesStanding([...undone, restoring(30, 9, { fields: FIELDS })])).toEqual([]);
      expect(changesStanding([...undone, restoring(30, 25, { fields: FIELDS })])).toEqual([]);
    });

    it('counts one that held at any moment of the reading of a set of slices, but the set’s own', () => {
      const slices = { fields: FIELDS, to: at(12) };
      expect(changesStanding([...undone, restoring(30, 9, slices)])).toEqual([
        { kind: 'masked', at: at(30), fields: FIELDS },
      ]);

      const ofSet = [
        masked(10, FIELDS, { run: 'run-1', set: 'set-1' }),
        restored(20, FIELDS, { set: 'set-1' }),
      ];
      expect(changesStanding([...ofSet, restoring(30, 9, { ...slices, set: 'set-1' })])).toEqual(
        [],
      );
      expect(
        changesStanding([...ofSet, restoring(30, 9, { ...slices, set: 'set-2' })]),
      ).toHaveLength(1);
    });

    it('is given back by its own snapshot once more', () => {
      expect(
        changesStanding([
          ...undone,
          restoring(30, 15, { fields: FIELDS }),
          restored(40, FIELDS, { run: 'run-1', rows: ROWS }),
        ]),
      ).toEqual([]);
    });
  });
});
