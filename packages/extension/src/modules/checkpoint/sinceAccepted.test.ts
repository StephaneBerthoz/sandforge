import type { OrgCheckpoint } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import type { DataChangeMark } from './dataChangeMarks.js';
import { erasedAccepted, maskedAfterListRefusal, unmaskAccepted } from './sinceAccepted.js';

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

describe('maskedAfterListRefusal', () => {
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
  const refusal = (marks: DataChangeMark[], maskedShownAt?: string) =>
    maskedAfterListRefusal(
      'DEV-ED',
      marks,
      checkpoint,
      { acceptUnmask: true, ...(maskedShownAt !== undefined ? { maskedShownAt } : {}) },
      'No record was written.',
    );

  it('names what was masked after the list alone, a field its owner stopped comparing too', () => {
    const marks = [masked(9, 'Contact.Email'), masked(15, 'Contact.Phone', 'Lead.Email')];

    expect(refusal(marks, at(9))?.message).toMatch(
      /^DataOps masked Contact\.Phone in DEV-ED on 2026-11-20 15:00 UTC, after the list you /,
    );
    expect(refusal(marks, at(15))).toBeUndefined();
    expect(refusal(marks)).toBeUndefined();
  });
});
