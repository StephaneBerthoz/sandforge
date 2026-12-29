import { describe, expect, it } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { SlicedOrg, type SlicedOrgOptions } from '../../test/slicedOrg.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { orgSession, type WriteCounts } from './RecordRemoval.js';
import { prepareErasure, runErasure } from './SubjectErasure.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const passportOf = (n: number): string => `P${String(n).padStart(8, '0')}`;

/** `count` contacts, each with a passport number of its own. */
function contacts(count: number, options: SlicedOrgOptions): SlicedOrg {
  return new SlicedOrg(
    Array.from({ length: count }, (_, i) => ({
      Id: idOf(i + 1),
      LastName: `Doe${i + 1}`,
      Email: `person${i + 1}@real-company.com`,
      Passport__c: passportOf(i + 1),
    })),
    {
      types: { Email: 'email', Passport__c: 'string' },
      ...options,
    },
  );
}

/** Erase every contact of `org` in place, as a person's request does. */
async function erase(org: SlicedOrg): Promise<WriteCounts> {
  const session = orgSession(org.connection as never, 'test');
  const prepared = await prepareErasure(session, new PIIDetector(), 'anonymize', [
    { objectApiName: 'Contact', ids: org.rows.map((row) => row.Id) },
  ]);
  const [done] = await runErasure(
    session,
    new AnonymizationEngine(undefined, 'key'),
    prepared,
    undefined,
    undefined,
    'key',
  );
  return done.counts;
}

const updates = (org: SlicedOrg): number =>
  org.journal.filter((call) => call.kind === 'update').length;

describe('an erasure over a field the org holds unique', () => {
  it('gives each of 200 records, sent in one call, a value of its own that fits where the field may not be empty', async () => {
    const org = contacts(200, {
      facts: { Passport__c: { length: 20, unique: true, nillable: false } },
    });

    expect(await erase(org)).toEqual({ done: 200, failed: 0, errors: [] });

    const held = org.rows.map((row) => String(row.Passport__c));
    expect(new Set(held.map((value) => value.toLowerCase())).size).toBe(200);
    for (const [index, value] of held.entries()) {
      expect(value).not.toBe(passportOf(index + 1));
      expect(value.length).toBeLessThanOrEqual(20);
    }
    expect(updates(org)).toBe(1);
  });

  it('empties it on every record where it may be empty', async () => {
    const org = contacts(200, { facts: { Passport__c: { length: 20, unique: true } } });

    expect(await erase(org)).toMatchObject({ done: 200, failed: 0 });
    expect(org.rows.every((row) => row.Passport__c === null)).toBe(true);
  });
});

describe('an erasure the org refuses for the value of one field', () => {
  const refusedOnPassport = {
    message: 'A passport number starts with P and counts nine characters',
    fields: ['Passport__c'],
  };

  it('writes the field another way, so that nothing of the person stays', async () => {
    const org = contacts(3, {
      facts: { Passport__c: { length: 20 } },
      refuses: ({ Passport__c: value }) =>
        value === undefined || /^P\d{8}$/.test(String(value)) ? undefined : refusedOnPassport,
    });

    expect(await erase(org)).toEqual({ done: 3, failed: 0, errors: [] });
    for (const [index, row] of org.rows.entries()) {
      expect(row.Passport__c).toMatch(/^P\d{8}$/);
      expect(row.Passport__c).not.toBe(passportOf(index + 1));
      expect(row.Email).toMatch(/@example\.invalid$/);
    }
  });

  it('erases the rest of a record whose field the org takes no other value of, and counts it as refused, by its Id', async () => {
    const org = contacts(2, {
      refuses: ({ Id, Passport__c: value }) =>
        Id === idOf(1) && value !== undefined ? refusedOnPassport : undefined,
    });

    const counts = await erase(org);

    expect(counts).toMatchObject({ done: 1, failed: 1 });
    expect(counts.errors).toHaveLength(1);
    expect(counts.errors[0].message).toContain(
      `${idOf(1)} still holds its Passport__c: the org took no other value there.`,
    );
    expect(org.row(idOf(1))).toMatchObject({ Passport__c: passportOf(1) });
    expect(org.row(idOf(1))?.Email).toMatch(/@example\.invalid$/);
    expect(org.row(idOf(1))?.LastName).not.toBe('Doe1');
  });

  it('leaves a record refused for another reason as the org refused it', async () => {
    const org = contacts(2, {
      refuses: ({ Id }) =>
        Id === idOf(1) ? { statusCode: 'UNABLE_TO_LOCK_ROW', message: 'locked' } : undefined,
    });

    expect(await erase(org)).toMatchObject({
      done: 1,
      failed: 1,
      errors: [{ message: expect.stringContaining('UNABLE_TO_LOCK_ROW') }],
    });
    expect(updates(org)).toBe(1);
  });
});
