import { describe, expect, it } from 'vitest';

import type { DataChangeLine, DataChangeMark } from './dataChangeMarks.js';
import { changesStanding, endedByNow } from './maskingsLeft.js';

/*
 * What an org still holds of its maskings and erasures, from the lines
 * DataOps keeps of them: begun, ended, or undone by their own restore.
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
  of: { run?: string; set?: string } = {},
): DataChangeLine => ({ kind: 'masked', at: at(minute), fields, ...of });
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

  it('leaves out a run whose own restore put every record back, begun or ended, and one that wrote none', () => {
    expect(
      changesStanding([
        masking(1, ['Contact.Email'], { run: 'run-1' }),
        masked(2, ['Contact.Email'], { run: 'run-1' }),
        masking(3, ['Lead.Email'], { run: 'run-2' }),
        unmasked(4, 'run-1'),
        unmasked(5, 'run-2'),
      ]),
    ).toEqual([]);
  });

  it('leaves out every slice of a set whose restore put all of them back, and keeps one masked after it', () => {
    expect(
      changesStanding([
        masked(1, ['Contact.Email'], { run: 'set-1', set: 'set-1' }),
        masked(2, ['Contact.Email'], { run: 'run-2', set: 'set-1' }),
        unmasked(3, 'set-1'),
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
        masked(3, ['Contact.Email'], { run: 'run-1' }),
        masked(4, ['Contact.Email'], { run: 'run-2' }),
        unmasked(5, 'run-1'),
      ]),
    ).toEqual([
      { kind: 'masked', at: at(1), fields: ['Contact.Email'] },
      erased,
      { kind: 'masked', at: at(4), fields: ['Contact.Email'] },
    ]);
  });
});
