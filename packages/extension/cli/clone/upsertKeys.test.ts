import { describe, expect, it } from 'vitest';
import {
  neutralizedUpsertKeys,
  upsertKeyLines,
  upsertKeysOf,
  wouldBeWrittenLine,
} from './upsertKeys.js';

/** A field as the source describes it. */
const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  externalId: true,
  createable: true,
  ...over,
});

/** The fields of each object, as the source describes them; `unread` for one it will not. */
const SOURCE: Record<string, ReturnType<typeof field>[] | 'unread'> = {
  Account: [
    field('Name', 'string', { externalId: false }),
    field('Legacy_Id__c', 'string'),
    field('Computed_Key__c', 'string', { createable: false }),
  ],
  Contact: [field('Login_Email__c', 'email'), field('Badge__c', 'string')],
  Case: [field('Subject', 'string', { externalId: false })],
  Lead: 'unread',
};

const fieldsOf = async (objectApiName: string) => {
  const fields = SOURCE[objectApiName];
  if (fields === 'unread') throw new Error('INVALID_SESSION_ID: Session expired or invalid');
  return fields ?? [];
};

const HEAD =
  'upsert keys: --upsert matches the records of TGT by these external ids, of each object one ' +
  'every row of a page holds a value of, each value once; a page none fits is inserted';

describe('upsertKeysOf', () => {
  it('names every external id the run may set of each object it writes, those it neutralizes with their kind, in the order the writer takes them', async () => {
    const keys = await upsertKeysOf(['Account', 'Contact', 'Case'], fieldsOf);

    expect(keys).toEqual({
      keys: [
        { objectApiName: 'Account', field: 'Legacy_Id__c' },
        { objectApiName: 'Contact', field: 'Badge__c' },
        { objectApiName: 'Contact', field: 'Login_Email__c', kind: 'email' },
      ],
      unread: [],
    });
    expect(neutralizedUpsertKeys(keys)).toEqual([
      { objectApiName: 'Contact', field: 'Login_Email__c', kind: 'email' },
    ]);
  });

  it('keeps an object whose fields could not be read apart, with why, rather than as one with no key', async () => {
    const keys = await upsertKeysOf(['Lead', 'Account'], fieldsOf);

    expect(keys.unread).toEqual([
      { objectApiName: 'Lead', reason: 'INVALID_SESSION_ID: Session expired or invalid' },
    ]);
    expect(keys.keys).toEqual([{ objectApiName: 'Account', field: 'Legacy_Id__c' }]);
  });
});

describe('upsertKeyLines', () => {
  it('names the key taken as it is, object and field, and nothing more when none is neutralized', async () => {
    const keys = await upsertKeysOf(['Account'], fieldsOf);

    expect(upsertKeyLines(keys, 'TGT', false)).toEqual([HEAD, '  Account.Legacy_Id__c']);
  });

  it('says apart the keys written neutralized, and what an upsert by them misses', async () => {
    const keys = await upsertKeysOf(['Account', 'Contact'], fieldsOf);

    expect(upsertKeyLines(keys, 'TGT', false)).toEqual([
      HEAD,
      '  Account.Legacy_Id__c',
      '  Contact.Badge__c',
      '  Contact.Login_Email__c (email, written neutralized)',
      '  a key written neutralized (emails under .invalid, phone numbers in a fictional range) ' +
        'matches no record of TGT holding the real address or number, and the run creates ' +
        'another beside it; one an earlier run wrote neutralized is matched. ' +
        '--keep-contact-points matches the real ones',
    ]);
  });

  it('names a contact point as any other key under --keep-contact-points, which writes it as read', async () => {
    const keys = await upsertKeysOf(['Contact'], fieldsOf);

    expect(upsertKeyLines(keys, 'TGT', true)).toEqual([
      HEAD,
      '  Contact.Badge__c',
      '  Contact.Login_Email__c',
    ]);
  });

  it('says an object whose keys could not be named, and why', async () => {
    const keys = await upsertKeysOf(['Lead', 'Case'], fieldsOf);

    expect(upsertKeyLines(keys, 'TGT', false)).toEqual([
      HEAD,
      '  Lead: its fields could not be read (INVALID_SESSION_ID: Session expired or invalid), so ' +
        'the keys it may be matched by are not named',
    ]);
  });

  it('says nothing of a run that does not upsert, or writes no object with an external id', async () => {
    expect(upsertKeyLines(undefined, 'TGT', false)).toEqual([]);
    expect(upsertKeyLines(await upsertKeysOf(['Case'], fieldsOf), 'TGT', false)).toEqual([]);
  });
});

describe('wouldBeWrittenLine', () => {
  it('says of what a dry run of --upsert counts both ways a row goes in, and inserted alone otherwise', () => {
    expect(wouldBeWrittenLine(3, true)).toBe(
      'would be upserted (inserted, or updated where the target holds the value): 3 (dry run, ' +
        'nothing written)',
    );
    expect(wouldBeWrittenLine(3, false)).toBe('would be inserted: 3 (dry run, nothing written)');
  });
});
