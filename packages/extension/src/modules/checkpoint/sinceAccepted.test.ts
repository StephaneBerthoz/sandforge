import type { OrgCheckpoint } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { changedSince, type DataChangeMark } from './dataChangeMarks.js';
import {
  erasedAccepted,
  marksAfterList,
  rewindPredatesRefusal,
  unmaskAccepted,
} from './sinceAccepted.js';

const at = (hour: number): string => new Date(Date.UTC(2026, 10, 20, hour)).toISOString();

describe('what was accepted of the maskings and erasures since', () => {
  it('covers the list it was said to, and every one when no list is named', () => {
    const until14 = { acceptUnmask: true, maskedShownAt: at(14) };
    expect(unmaskAccepted(until14, { at: at(14) })).toBe(true);
    expect(unmaskAccepted(until14, { at: at(15) })).toBe(false);
    // Two offsets, one moment.
    expect(unmaskAccepted(until14, { at: '2026-11-20T15:00:00.000+01:00' })).toBe(true);
    expect(unmaskAccepted({ acceptUnmask: true }, { at: at(23) })).toBe(true);
    expect(erasedAccepted({ acceptErased: true, erasedShownAt: at(14) }, { at: at(15) })).toBe(
      false,
    );
    expect(erasedAccepted({ acceptErased: true }, { at: at(23) })).toBe(true);
  });

  it('is nothing without its own yes, whatever date comes with it', () => {
    expect(unmaskAccepted({ acceptErased: true, maskedShownAt: at(14) }, { at: at(9) })).toBe(
      false,
    );
    expect(erasedAccepted({ acceptUnmask: true, erasedShownAt: at(14) }, { at: at(9) })).toBe(
      false,
    );
  });
});

describe('rewindPredatesRefusal', () => {
  const checkpoint = {
    readFrom: at(8),
    takenAt: at(8),
    objects: [{ objectApiName: 'Contact', fields: ['Id', 'Email', 'Phone'] }],
    ignoredFields: ['Contact.Phone'],
  } as unknown as OrgCheckpoint;
  const masked = (hour: number, ...fields: string[]): DataChangeMark => ({
    kind: 'masked',
    at: at(hour),
    fields,
  });
  const erased = (hour: number, ...objects: string[]): DataChangeMark => ({
    kind: 'erased',
    at: at(hour),
    objects,
  });
  const refusalOf = (
    marks: DataChangeMark[],
    accepted: Parameters<typeof rewindPredatesRefusal>[3],
  ) =>
    rewindPredatesRefusal(
      'DEV-ED',
      marks,
      checkpoint,
      accepted,
      changedSince(marks, checkpoint),
      'No record was written.',
    );
  const refusal = (marks: DataChangeMark[], maskedShownAt?: string) =>
    refusalOf(marks, {
      acceptUnmask: true,
      ...(maskedShownAt !== undefined ? { maskedShownAt } : {}),
    });

  it('names what was masked after the list alone, a field its owner stopped comparing too', () => {
    const marks = [masked(9, 'Contact.Email'), masked(15, 'Contact.Phone', 'Lead.Email')];

    expect(refusal(marks, at(9))?.message).toMatch(
      /^DataOps masked Contact\.Phone in DEV-ED on 2026-11-20 15:00 UTC, after the list you /,
    );
    // The same beside the English sentence, for a page to word in its own language.
    expect(refusal(marks, at(9))?.reasons).toEqual([
      { code: 'maskedSince', names: ['Contact.Phone'], at: at(15), afterList: true },
    ]);
    expect(refusal(marks, at(15))).toBeUndefined();
    expect(refusal(marks)).toBeUndefined();
  });

  it('names the objects a person was erased from, and of an erasure ended after the one accepted those of that one alone', () => {
    const marks = [erased(9, 'Lead'), erased(15, 'Contact')];

    const notAccepted = refusalOf(marks, {});
    expect(notAccepted?.message).toContain('after this checkpoint was taken');
    expect(notAccepted?.message).toContain('--accept-erased');
    expect(notAccepted?.reasons).toEqual([
      { code: 'erasedSince', names: ['Contact', 'Lead'], at: at(15) },
    ]);

    const later = refusalOf(marks, { acceptErased: true, erasedShownAt: at(9) });
    expect(later?.message).toMatch(
      /^DataOps erased a person's records from DEV-ED \(Contact\) on 2026-11-20 15:00 UTC, after the list you accepted was read: /,
    );
    // Whoever ticked the box is not told to tick it, nor to give a flag.
    expect(later?.message).toContain('preview it again, then accept what the new list says');
    expect(later?.message).not.toContain('--accept-erased');
    expect(later?.reasons).toEqual([
      { code: 'erasedSince', names: ['Contact'], at: at(15), afterList: true },
    ]);
    expect(refusalOf(marks, { acceptErased: true, erasedShownAt: at(15) })).toBeUndefined();
  });

  it('tells the marks after a list by the date of the list of their kind', () => {
    const marks = [masked(9, 'Contact.Email'), masked(15, 'Contact.Phone'), erased(12, 'Lead')];
    expect(marksAfterList(marks, { maskedShownAt: at(9), erasedShownAt: at(12) })).toEqual([
      marks[1],
    ]);
    expect(marksAfterList(marks, { maskedShownAt: at(15) })).toEqual([marks[2]]);
  });
});
