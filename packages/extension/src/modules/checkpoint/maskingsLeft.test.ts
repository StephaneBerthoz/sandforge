import { describe, expect, it } from 'vitest';

import type { DataChangeLine, DataChangeMark } from './dataChangeMarks.js';
import { changesStanding, endedAfterRead, endedByNow, fieldsLeftOf } from './maskingsLeft.js';

/*
 * What an org still holds of its maskings and erasures, from the lines
 * DataOps keeps of them: begun, ended, given back by their own restore, or
 * brought back by the restore of a backup kept while they held.
 */

const at = (minute: number): string => `2026-11-21T08:${String(minute).padStart(2, '0')}:00.000Z`;

const masking = (
  minute: number,
  fields: string[],
  of: { run?: string; set?: string; copied?: true },
): DataChangeLine => ({ kind: 'masking', at: at(minute), fields, ...of });
const masked = (
  minute: number,
  fields: string[],
  of: {
    run?: string;
    set?: string;
    copied?: true;
    rows?: Record<string, string>;
    whole?: string[];
  } = {},
): DataChangeLine => ({ kind: 'masked', at: at(minute), fields, ...of });
const restoring = (
  minute: number,
  from: number,
  what: { fields?: string[]; objects?: string[]; to?: string; rewind?: string; undoes?: string },
): DataChangeLine => ({ kind: 'restoring', at: at(minute), from: at(from), ...what });
const restored = (
  minute: number,
  fields: string[],
  of: { run?: string; set?: string; rows?: Record<string, string>; began?: string },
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
const undoneWhole = (minute: number, undoes: string): DataChangeLine => ({
  kind: 'undone',
  at: at(minute),
  undoes,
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

describe('fieldsLeftOf', () => {
  it('names what a run, or those that went on with it, still masks, nothing once it is lifted, and tells one never kept', () => {
    const lines = [
      masked(1, ['Contact.Email', 'Lead.Email'], { run: 'run-1', copied: true }),
      masked(2, ['Contact.Email'], { run: 'run-2', set: 'run-1', copied: true }),
      masked(3, ['Case.SuppliedEmail'], { run: 'run-3' }),
    ];

    expect(fieldsLeftOf(lines, 'run-1')).toEqual(['Contact.Email', 'Lead.Email']);
    expect(
      fieldsLeftOf([...lines, restored(4, ['Contact.Email'], { run: 'run-1' })], 'run-1'),
    ).toEqual(['Lead.Email']);
    const back = restored(4, ['Contact.Email', 'Lead.Email'], { run: 'run-1' });
    expect(fieldsLeftOf([...lines, back], 'run-1')).toEqual([]);
    expect(fieldsLeftOf(lines, 'run-9')).toBeUndefined();
  });
});

describe('changesStanding', () => {
  it('dates a masking begun and never ended, its process killed, from when it began, and says it has no end', () => {
    expect(changesStanding([masking(1, ['Contact.Email'], { run: 'run-1' })])).toEqual([
      { kind: 'masked', at: at(1), began: at(1), fields: ['Contact.Email'], unfinished: true },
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
      { kind: 'masked', at: at(3), began: at(3), fields: ['Case.SuppliedEmail'], unfinished: true },
      { kind: 'masked', at: at(4), began: at(1), fields: ['Contact.Email'] },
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

  it('leaves out a run stopped or killed, and those that went on with it, once the one snapshot they masked from is put back', () => {
    const fields = ['Contact.Email', 'Lead.Email'];
    const back = restored(6, fields, { run: 'run-1', rows: { ...ROWS, Lead: '1-c3' } });
    const lines = [
      // Stopped as it masked the contacts: it read neither object to its end.
      masked(1, ['Contact.Email'], { run: 'run-1', copied: true }),
      // Killed, then gone on with once more, to its end.
      masking(2, ['Lead.Email'], { run: 'run-2', set: 'run-1', copied: true }),
      masked(3, ['Lead.Email'], { run: 'run-3', set: 'run-1', copied: true }),
      finished(4, 'run-1'),
    ];

    expect(changesStanding([...lines, back])).toEqual([]);
    // One field its restore left out stays masked, and another run's snapshot gives back nothing.
    expect(
      changesStanding([...lines, restored(6, ['Contact.Email'], { run: 'run-1' })]).map(
        ({ at: when }) => when,
      ),
    ).toEqual([at(4), at(3)]);
    expect(changesStanding([...lines, restored(6, fields, { run: 'run-9' })])).toHaveLength(3);
  });

  it('holds a masking put back a part at a time to have held whole until the first part went back', () => {
    const [mark] = changesStanding([
      masked(1, ['Contact.Email'], { run: 'set-1', set: 'set-1' }),
      restoring(10, 0, { fields: ['Contact.Email'] }),
      restoring(20, 0, { fields: ['Contact.Email'] }),
      restored(25, ['Contact.Email'], { set: 'set-1', began: at(20) }),
      // A backup kept between the two parts brings the masked values back.
      restoring(30, 15, { fields: ['Contact.Email'] }),
    ]);

    expect(mark).toEqual({
      kind: 'masked',
      at: at(30),
      began: at(30),
      fields: ['Contact.Email'],
      heldBefore: [{ from: at(1), to: at(10) }],
    });
    // Read before the first part, it held the masked values whole; between the two, some of each.
    expect(endedAfterRead(mark, { from: at(5) })).toBe(false);
    expect(endedAfterRead(mark, { from: at(15) })).toBe(true);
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
        { kind: 'masked', at: at(6), began: at(1), fields: CONTACT },
        { kind: 'masked', at: at(6), began: at(2), fields: ['Lead.Email'] },
        { kind: 'masked', at: at(6), began: at(3), fields: ['Lead.Email'] },
        { kind: 'masked', at: at(5), began: at(4), fields: ['Lead.Email'] },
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
        { kind: 'masked', at: at(6), began: at(1), fields: CONTACT },
        { kind: 'masked', at: at(6), began: at(2), fields: ['Lead.Email'] },
        { kind: 'masked', at: at(6), began: at(3), fields: CONTACT },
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

    /** When it held, whole: from its end to its restore's first write, or to its end where none is said. */
    const heldBefore = [{ from: at(11), to: at(20) }];

    it('counts again a masking that held when they were read, for the fields written, dated from then on, with when it held before', () => {
      expect(
        changesStanding([
          ...undone,
          restoring(30, 15, { fields: ['contact.phone', 'Lead.Email'] }),
        ]),
      ).toEqual([
        { kind: 'masked', at: at(30), began: at(30), fields: ['Contact.Phone'], heldBefore },
      ]);
      expect(changesStanding([...undone, restoring(30, 15, { objects: ['contact'] })])).toEqual([
        { kind: 'masked', at: at(30), began: at(30), fields: FIELDS, heldBefore },
      ]);
      expect(changesStanding([...undone, restoring(30, 15, { objects: ['Lead'] })])).toEqual([]);
    });

    it('counts none of one begun after they were read, or given back before', () => {
      expect(changesStanding([...undone, restoring(30, 9, { fields: FIELDS })])).toEqual([]);
      expect(changesStanding([...undone, restoring(30, 25, { fields: FIELDS })])).toEqual([]);
    });

    it('counts one that held at any moment of the reading of a set of slices, the set’s own too: a slice read once another was masked', () => {
      const slices = { fields: FIELDS, to: at(12) };
      expect(changesStanding([...undone, restoring(30, 9, slices)])).toHaveLength(1);

      const ofSet = [
        masked(10, FIELDS, { run: 'run-1', set: 'set-1' }),
        restored(20, FIELDS, { set: 'set-1' }),
      ];
      expect(changesStanding(ofSet)).toEqual([]);
      const one = [...ofSet, restoring(30, 9, slices)];
      expect(changesStanding(one)).toMatchObject([{ at: at(30), fields: FIELDS }]);
      // The set put back whole, one object after the other, leaves nothing of it.
      expect(
        changesStanding([
          ...one,
          restoring(40, 9, { ...slices, fields: ['Contact.Email'] }),
          restoring(41, 9, { ...slices, fields: ['Contact.Phone'] }),
          restored(42, FIELDS, { set: 'set-1' }),
        ]),
      ).toEqual([]);
    });

    it('is given back by its own snapshot once more, and brought back again by what was read while it held, the second time too', () => {
      const twice = [
        ...undone,
        restoring(30, 15, { fields: FIELDS }),
        restored(40, FIELDS, { run: 'run-1', rows: ROWS, began: at(38) }),
      ];
      expect(changesStanding(twice)).toEqual([]);
      const again = [...heldBefore, { from: at(30), to: at(38) }];
      for (const readAt of [15, 35]) {
        expect(changesStanding([...twice, restoring(50, readAt, { fields: FIELDS })])).toEqual([
          { kind: 'masked', at: at(50), began: at(50), fields: FIELDS, heldBefore: again },
        ]);
      }
      expect(changesStanding([...twice, restoring(50, 25, { fields: FIELDS })])).toEqual([]);
    });

    it('counts it once, from the first time it was brought back, for what is written back while it holds', () => {
      const brought = [...undone, restoring(30, 15, { fields: ['Contact.Email'] })];
      expect(changesStanding([...brought, restoring(40, 15, { fields: FIELDS })])).toEqual([
        { kind: 'masked', at: at(30), began: at(30), fields: ['Contact.Email'], heldBefore },
        { kind: 'masked', at: at(40), began: at(40), fields: ['Contact.Phone'], heldBefore },
      ]);
    });

    it('brings a masking of a person account back by its contact, and that of a contact by its account: one value under two names', () => {
      const of = (fields: string[], what: { fields?: string[]; objects?: string[] }): string[] =>
        changesStanding([
          masked(10, fields, { run: 'run-1', rows: { Account: '1-a1', Contact: '1-b2' } }),
          restored(20, fields, { run: 'run-1', rows: { Account: '1-a1', Contact: '1-b2' } }),
          restoring(30, 15, what),
        ]).flatMap((mark) => (mark.kind === 'masked' ? mark.fields : []));

      const person = ['Account.PersonEmail', 'Account.LastName', 'Account.Segment__pc'];
      expect(
        of(person, { fields: ['Contact.Email', 'Contact.LastName', 'Contact.Segment__c'] }),
      ).toEqual(person);
      expect(of(['Contact.Email', 'Contact.Title'], { fields: ['Account.PersonEmail'] })).toEqual([
        'Contact.Email',
      ]);
      // What only the account holds, and what only another contact field does.
      expect(
        of(['Account.BillingCity', 'Account.PersonEmail'], { fields: ['Contact.Title'] }),
      ).toEqual([]);
    });

    describe('for what was read of the org since', () => {
      const RW = 'rw-1';
      /** Masked at 10 and 11, given back from 18 to 20, brought back at 30 by a rewind. */
      const brought = [
        ...undone.slice(0, 2),
        restored(20, FIELDS, { run: 'run-1', rows: ROWS, began: at(18) }),
        restoring(30, 15, { objects: ['Contact'], rewind: RW }),
      ];
      const countsFor = (
        lines: DataChangeLine[],
        read: { from: number; to?: number; rewindId?: string },
      ): boolean =>
        changesStanding(lines).some((mark) =>
          endedAfterRead(mark, {
            from: at(read.from),
            ...(read.to !== undefined ? { to: at(read.to) } : {}),
            ...(read.rewindId !== undefined ? { rewindId: read.rewindId } : {}),
          }),
        );

      it('counts against what was read before the masking, or once it was given back, never what was read whole while it held', () => {
        expect(countsFor(brought, { from: 9 })).toBe(true);
        expect(countsFor(brought, { from: 10, to: 12 })).toBe(true);
        expect(countsFor(brought, { from: 11, to: 12 })).toBe(false);
        expect(countsFor(brought, { from: 15 })).toBe(false);
        // Read as its restore wrote, and once it had: values from before are among them.
        expect(countsFor(brought, { from: 17, to: 19 })).toBe(true);
        expect(countsFor(brought, { from: 25 })).toBe(true);
        expect(countsFor(brought, { from: 31 })).toBe(false);
      });

      it('does not count against the undo of the rewind that brought it back, and does against that of another', () => {
        expect(countsFor(brought, { from: 29, rewindId: RW })).toBe(false);
        expect(countsFor(brought, { from: 29, rewindId: 'rw-0' })).toBe(true);
        // Masked anew since: the undo would bring back values from before that.
        const anew = [...brought, masked(35, FIELDS, { run: 'run-2' })];
        expect(countsFor(anew, { from: 29, rewindId: RW })).toBe(true);
      });

      it('counts it anew once that rewind was undone and another brings it back, against what was read between the two', () => {
        const again = [
          ...brought,
          restoring(33, 30, { objects: ['Contact'], to: at(31), undoes: RW }),
          restoring(40, 15, { objects: ['Contact'], rewind: 'rw-2' }),
        ];
        expect(countsFor(again, { from: 36 })).toBe(true);
        expect(countsFor(again, { from: 32 })).toBe(false);
        expect(countsFor(again, { from: 15 })).toBe(false);
        expect(countsFor(again, { from: 39, rewindId: 'rw-2' })).toBe(false);
      });

      it('counts it no more once the undo of that rewind took everything back, its first pass or a later one, and until then does', () => {
        const undoing = (minute: number) =>
          restoring(minute, 30, { objects: ['Contact'], to: at(31), undoes: RW });

        expect(changesStanding([...brought, undoing(33), undoneWhole(34, RW)])).toEqual([]);
        expect(
          changesStanding([...brought, undoing(33), undoing(36), undoneWhole(37, RW)]),
        ).toEqual([]);
        expect(changesStanding([...brought, undoing(33)])).toMatchObject([{ broughtBackBy: RW }]);
        expect(changesStanding([...brought, undoing(33), undoneWhole(34, 'rw-0')])).toMatchObject([
          { broughtBackBy: RW },
        ]);
      });

      it('keeps a masking made since that rewind once it is undone, and one its undo itself brings back', () => {
        const undoing = restoring(33, 30, { objects: ['Contact'], to: at(31), undoes: RW });
        const since = masked(32, FIELDS, { run: 'run-2' });
        expect(changesStanding([...brought, since, undoing, undoneWhole(34, RW)])).toMatchObject([
          { at: at(32) },
        ]);
        // It held as the rewind ran, and was given back before the undo.
        const rows = { Contact: '3-a1' };
        const held = [
          masked(5, FIELDS, { run: 'run-3', rows }),
          restoring(30, 2, { objects: ['Contact'], rewind: RW }),
          { kind: 'restored', at: at(32), fields: FIELDS, run: 'run-3', rows } as const,
        ];
        expect(changesStanding([...held, undoing, undoneWhole(34, RW)])).toMatchObject([
          { at: at(33) },
        ]);
      });

      describe('and written back since by something else than that rewind', () => {
        const undoneSince = [
          restoring(33, 30, { objects: ['Contact'], to: at(31), undoes: RW }),
          undoneWhole(34, RW),
        ];
        /** As a restore of a backup read at `from` writes it at 32. */
        const again = (from: number) => restoring(32, from, { fields: ['Contact.Email'] });

        it('stays once that rewind is undone, for the fields written, a backup read as it first held or as the rewind had it hold', () => {
          for (const from of [15, 31]) {
            expect(changesStanding([...brought, again(from), ...undoneSince])).toEqual([
              {
                kind: 'masked',
                at: at(32),
                began: at(32),
                fields: ['Contact.Email'],
                heldBefore: [
                  { from: at(11), to: at(18) },
                  { from: at(30), to: at(32) },
                ],
              },
            ]);
          }
          // Read once given back, the backup holds the values from before.
          expect(changesStanding([...brought, again(25), ...undoneSince])).toEqual([]);
        });

        it('is counted against the undo of that rewind, and not against what was read while it held', () => {
          const lines = [...brought, again(15)];
          expect(countsFor(lines, { from: 29, rewindId: RW })).toBe(true);
          expect(countsFor(lines, { from: 25 })).toBe(true);
          expect(countsFor(lines, { from: 31 })).toBe(false);
        });

        it('counts once whatever writes it back after, and no more once its own snapshot is put back', () => {
          const twice = [...brought, again(15), restoring(33, 15, { fields: FIELDS })];
          expect(changesStanding([...twice, undoneWhole(34, RW)])).toMatchObject([
            { at: at(32), fields: ['Contact.Email'] },
            { at: at(33), fields: ['Contact.Phone'] },
          ]);
          expect(
            changesStanding([...twice, restored(40, FIELDS, { run: 'run-1', rows: ROWS })]),
          ).toEqual([]);
        });

        it('stays for one rewind when the other is undone, both having brought it back', () => {
          const both = [...brought, restoring(32, 15, { objects: ['Contact'], rewind: 'rw-2' })];
          for (const [undoes, left] of [
            ['rw-2', RW],
            [RW, 'rw-2'],
          ] as const) {
            const undoing = restoring(33, 30, { objects: ['Contact'], to: at(31), undoes });
            expect(changesStanding([...both, undoing, undoneWhole(34, undoes)])).toMatchObject([
              { fields: FIELDS, broughtBackBy: left },
            ]);
          }
        });
      });

      it('counts it anew once values read while that undo was still writing are written back', () => {
        const over = [
          ...brought,
          restoring(33, 30, { objects: ['Contact'], to: at(31), undoes: RW }),
          restoring(36, 30, { objects: ['Contact'], to: at(31), undoes: RW }),
          undoneWhole(38, RW),
        ];
        for (const from of [34, 37]) {
          const again = [...over, restoring(40, from, { objects: ['Contact'], rewind: 'rw-2' })];
          expect(changesStanding(again)).toMatchObject([{ at: at(40), broughtBackBy: 'rw-2' }]);
          // Half given back when it was read, it says nothing of what it holds.
          expect(countsFor(again, { from })).toBe(true);
        }
        const after = [...over, restoring(40, 39, { objects: ['Contact'], rewind: 'rw-2' })];
        expect(changesStanding(after)).toEqual([]);
      });

      it('counts an erasure, and a masking never given back, by when it ended alone, and every one against what has no date', () => {
        const erased: DataChangeLine = { kind: 'erased', at: at(5), objects: ['Contact'] };
        for (const line of [erased, masked(5, FIELDS)]) {
          expect(countsFor([line], { from: 4 })).toBe(true);
          expect(countsFor([line], { from: 5 })).toBe(false);
          expect(changesStanding([line]).every((mark) => endedAfterRead(mark, { from: '' }))).toBe(
            true,
          );
        }
      });
    });
  });
});
