import { describe, expect, it, vi } from 'vitest';
import {
  addKeysOf,
  keyNamesOf,
  neutralizedUpsertKeys,
  objectsReadFirst,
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

/** The fields of each object the target holds; `unread` for one it will not say. */
const TARGET: Record<string, ReturnType<typeof field>[] | 'unread'> = {
  Account: [field('Legacy_Id__c', 'string')],
  Contact: [field('Login_Email__c', 'email'), field('Badge__c', 'string')],
  Opportunity: 'unread',
};

const reading =
  (org: Record<string, ReturnType<typeof field>[] | 'unread'>) => async (objectApiName: string) => {
    const fields = org[objectApiName];
    if (fields === 'unread') throw new Error('INVALID_SESSION_ID: Session expired or invalid');
    return fields ?? [];
  };

/** The keys of `objects`, as a run that excludes and maps as `over` says reads them. */
const keysOf = (
  objects: string[],
  over: {
    excluded?: Record<string, string[]>;
    renamed?: Record<string, Record<string, string>>;
  } = {},
) =>
  upsertKeysOf(objects, {
    sourceFields: reading(SOURCE),
    targetFields: reading({ ...TARGET, Case: [], Lead: [] }),
    excluded: over.excluded ?? {},
    renamed: over.renamed ?? {},
  });

const HEAD =
  'upsert keys: --upsert matches the records of TGT by these external ids, of each object one ' +
  'every row of a page holds a value of, each value once; a page none fits is inserted';
const ASIDE = 'upsert keys set aside, by which no record of TGT is matched:';

describe('upsertKeysOf', () => {
  it('names a text key before a number, the order the writer tries them in', async () => {
    const fields = [field('A_No__c', 'double'), field('Z_Key__c', 'string')];

    const { keys } = await upsertKeysOf(['Asset'], {
      sourceFields: async () => fields,
      targetFields: async () => fields,
      excluded: {},
      renamed: {},
    });

    expect(keys.map((key) => key.field)).toEqual(['Z_Key__c', 'A_No__c']);
  });

  it('names every external id the run may set of each object it writes, those it neutralizes with their kind, in the order the writer takes them', async () => {
    const keys = await keysOf(['Account', 'Contact', 'Case']);

    expect(keys).toEqual({
      objects: ['Account', 'Contact', 'Case'],
      keys: [
        { objectApiName: 'Account', field: 'Legacy_Id__c' },
        { objectApiName: 'Contact', field: 'Badge__c' },
        { objectApiName: 'Contact', field: 'Login_Email__c', kind: 'email' },
      ],
      setAside: [],
      unread: [],
      targetUnread: [],
    });
    expect(neutralizedUpsertKeys(keys)).toEqual([
      { objectApiName: 'Contact', field: 'Login_Email__c', kind: 'email' },
    ]);
  });

  it('sets aside a key the run leaves out, one it writes under another name, and one the target holds no field of, each with why', async () => {
    const keys = await keysOf(['Account', 'Contact'], {
      excluded: { Contact: ['Badge__c'] },
      renamed: { Contact: { Login_Email__c: 'Email' } },
    });
    const bare = await upsertKeysOf(['Account'], {
      sourceFields: reading(SOURCE),
      targetFields: async () => [field('Name', 'string', { externalId: false })],
      excluded: {},
      renamed: {},
    });

    expect(keys.keys).toEqual([{ objectApiName: 'Account', field: 'Legacy_Id__c' }]);
    expect(keys.setAside).toEqual([
      { objectApiName: 'Contact', field: 'Badge__c', why: { excluded: true } },
      { objectApiName: 'Contact', field: 'Login_Email__c', why: { renamedTo: 'Email' } },
    ]);
    // A field the target holds but does not let the run set is none either.
    expect(bare.setAside).toEqual([
      { objectApiName: 'Account', field: 'Legacy_Id__c', why: { notInTarget: true } },
    ]);
    // Neither is a key the run writes neutralized.
    expect(neutralizedUpsertKeys(keys)).toEqual([]);
  });

  it('takes as a key a name --map writes another field under, its own values left out or not, and says the other one apart only when that name is no key', async () => {
    const twoKeys = async () => [field('Legacy_Id__c', 'string'), field('Other_Key__c', 'string')];
    const keysWith = (excluded: string[], targetFields = twoKeys) =>
      upsertKeysOf(['Contact'], {
        sourceFields: twoKeys,
        targetFields,
        excluded: { Contact: excluded },
        renamed: { Contact: { Legacy_Id__c: 'Other_Key__c' } },
      });

    for (const excluded of [['Other_Key__c'], []]) {
      const keys = await keysWith(excluded);
      expect(keys.keys).toEqual([
        { objectApiName: 'Contact', field: 'Other_Key__c', mappedFrom: ['Legacy_Id__c'] },
      ]);
      expect(keys.setAside).toEqual([]);
      expect(upsertKeyLines(keys, 'TGT', false)).toEqual([
        HEAD,
        '  Contact.Other_Key__c (where --map writes Legacy_Id__c)',
      ]);
    }
    // The target holding neither: matched by under neither name, every record inserted.
    const neither = await keysWith([], async () => []);
    expect(upsertKeyLines(neither, 'TGT', false)).toEqual([
      'upsert keys: none --upsert can match the records of TGT by: every record is inserted',
      ASIDE,
      '  Contact.Other_Key__c: TGT holds no such field the run may set',
      '  Contact.Legacy_Id__c: written as Other_Key__c (--map), which the run matches by under ' +
        'neither name',
    ]);
  });

  it('takes both names of two keys --map swaps, and the last ones of a chain, as the run writes one under the other', async () => {
    // The line said every record inserted, and the run matched by one of the
    // two and wrote over the records that held its value.
    const fields = async () => [
      field('A_Key__c', 'string'),
      field('B_Key__c', 'string'),
      field('C_Key__c', 'string'),
    ];
    const keysWith = (renamed: Record<string, string>) =>
      upsertKeysOf(['Contact'], {
        sourceFields: fields,
        targetFields: fields,
        excluded: { Contact: ['C_Key__c'] },
        renamed: { Contact: renamed },
      });

    const swapped = await keysWith({ A_Key__c: 'B_Key__c', B_Key__c: 'A_Key__c' });
    expect(swapped.keys).toEqual([
      { objectApiName: 'Contact', field: 'A_Key__c', mappedFrom: ['B_Key__c'] },
      { objectApiName: 'Contact', field: 'B_Key__c', mappedFrom: ['A_Key__c'] },
    ]);
    expect(swapped.setAside).toEqual([
      { objectApiName: 'Contact', field: 'C_Key__c', why: { excluded: true } },
    ]);

    const chained = await keysWith({ A_Key__c: 'B_Key__c', B_Key__c: 'C_Key__c' });
    expect(chained.keys).toEqual([
      { objectApiName: 'Contact', field: 'B_Key__c', mappedFrom: ['A_Key__c'] },
      { objectApiName: 'Contact', field: 'C_Key__c', mappedFrom: ['B_Key__c'] },
    ]);
    expect(chained.setAside).toEqual([]);
  });

  it('takes as no key a name whose own values and those --map writes there are both left out', async () => {
    const twoKeys = async () => [field('Legacy_Id__c', 'string'), field('Other_Key__c', 'string')];
    const keys = await upsertKeysOf(['Contact'], {
      sourceFields: twoKeys,
      targetFields: twoKeys,
      excluded: { Contact: ['Legacy_Id__c', 'Other_Key__c'] },
      renamed: { Contact: { Legacy_Id__c: 'Other_Key__c' } },
    });

    expect(keys.keys).toEqual([]);
    expect(keys.setAside).toEqual([
      { objectApiName: 'Contact', field: 'Legacy_Id__c', why: { excluded: true } },
      { objectApiName: 'Contact', field: 'Other_Key__c', why: { excluded: true } },
    ]);
  });

  it('says of a key the target holds as a field like any other that it is no External ID there, and what to do of it', async () => {
    const keys = await upsertKeysOf(['Account'], {
      sourceFields: reading(SOURCE),
      targetFields: async () => [field('Legacy_Id__c', 'string', { externalId: false })],
      excluded: {},
      renamed: {},
    });

    expect(keys.keys).toEqual([
      { objectApiName: 'Account', field: 'Legacy_Id__c', notExternalIdInTarget: true },
    ]);
    expect(upsertKeyLines(keys, 'TGT', false)).toEqual([
      HEAD,
      '  Account.Legacy_Id__c (not an External ID in TGT, which may refuse the records sent by ' +
        'it: make it one there, or leave it out with --exclude)',
    ]);
  });

  it('keeps an object whose fields could not be read apart, with why, rather than as one with no key', async () => {
    const keys = await keysOf(['Lead', 'Account']);

    expect(keys.unread).toEqual([
      { objectApiName: 'Lead', reason: 'INVALID_SESSION_ID: Session expired or invalid' },
    ]);
    expect(keys.keys).toEqual([{ objectApiName: 'Account', field: 'Legacy_Id__c' }]);
  });

  it('names the keys as the source describes them when the target will not say its fields, as the writer then takes them', async () => {
    const keys = await upsertKeysOf(['Opportunity'], {
      sourceFields: async () => [field('Deal_Key__c', 'string')],
      targetFields: reading(TARGET),
      excluded: {},
      renamed: {},
    });

    expect(keys.keys).toEqual([{ objectApiName: 'Opportunity', field: 'Deal_Key__c' }]);
    expect(keys.targetUnread).toEqual([
      { objectApiName: 'Opportunity', reason: 'INVALID_SESSION_ID: Session expired or invalid' },
    ]);
  });
});

describe('keyNamesOf', () => {
  it('names per object the keys the run takes, and nothing of one it takes none of', async () => {
    const keys = await keysOf(['Account', 'Contact', 'Case', 'Lead']);

    expect([...keyNamesOf(keys)]).toEqual([
      ['Account', ['Legacy_Id__c']],
      ['Contact', ['Badge__c', 'Login_Email__c']],
    ]);
    expect(keyNamesOf(undefined).size).toBe(0);
  });
});

describe('addKeysOf', () => {
  const run = {
    sourceFields: reading(SOURCE),
    targetFields: reading({ ...TARGET, Case: [], Lead: [] }),
    excluded: {},
    renamed: {},
  };
  const named = (...objects: string[]) => objects.map((objectApiName) => ({ objectApiName }));
  const toTarget = { target: 'TGT', keepContactPoints: false };

  it('reads the keys of the objects the run adds alone, once, says them, and keeps them with the first', async () => {
    const keys = await keysOf(['Account', 'Case']);
    const written = named('Account', 'Contact', 'Case', 'Lead', 'Contact');

    expect(await addKeysOf(keys, written, run, toTarget)).toEqual([
      'upsert keys of the objects the clone adds: --upsert matches the records of TGT by these ' +
        'external ids, of each object one every row of a page holds a value of, each value once; ' +
        'a page none fits is inserted',
      '  Contact.Badge__c',
      '  Contact.Login_Email__c (email, written neutralized)',
      expect.stringContaining('a key written neutralized'),
      'upsert keys of Lead: not named, its fields could not be read (INVALID_SESSION_ID: ' +
        'Session expired or invalid)',
    ]);
    expect([...keyNamesOf(keys).keys()]).toEqual(['Account', 'Contact']);
    expect(neutralizedUpsertKeys(keys)).toEqual([
      { objectApiName: 'Contact', field: 'Login_Email__c', kind: 'email' },
    ]);
    expect(keys.unread.map(({ objectApiName }) => objectApiName)).toEqual(['Lead']);

    expect(await addKeysOf(keys, written, run, toTarget)).toEqual([]);
    expect(keys.keys).toHaveLength(3);
  });

  it('says none of theirs matches when each is set aside, never that every record of the run is inserted', async () => {
    const keys = await keysOf(['Contact']);
    const excluded = { Account: ['Legacy_Id__c'] };

    const lines = await addKeysOf(keys, named('Account'), { ...run, excluded }, toTarget);

    expect(lines).toEqual([
      'upsert keys of the objects the clone adds: none --upsert can match the records of TGT ' +
        'by: every record of theirs is inserted',
      ASIDE,
      '  Account.Legacy_Id__c: left out of the records the run writes',
    ]);
  });

  it('reads and says nothing for a run that does not upsert, or adds no object', async () => {
    const sourceFields = vi.fn(run.sourceFields);
    expect(
      await addKeysOf(undefined, named('Contact'), { ...run, sourceFields }, toTarget),
    ).toEqual([]);
    const keys = await keysOf(['Case']);
    expect(await addKeysOf(keys, named('Case'), { ...run, sourceFields }, toTarget)).toEqual([]);
    expect(sourceFields).not.toHaveBeenCalled();
  });
});

describe('upsertKeyLines', () => {
  it('names the key taken as it is, object and field, and nothing more when none is neutralized', async () => {
    expect(upsertKeyLines(await keysOf(['Account']), 'TGT', false)).toEqual([
      HEAD,
      '  Account.Legacy_Id__c',
    ]);
  });

  it('says apart the keys written neutralized, and what an upsert by them misses', async () => {
    expect(upsertKeyLines(await keysOf(['Account', 'Contact']), 'TGT', false)).toEqual([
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
    expect(upsertKeyLines(await keysOf(['Contact']), 'TGT', true)).toEqual([
      HEAD,
      '  Contact.Badge__c',
      '  Contact.Login_Email__c',
    ]);
  });

  it('names under the keys only those the run takes, and the others apart with why', async () => {
    const keys = await keysOf(['Account', 'Contact'], {
      excluded: { Contact: ['Badge__c'] },
      renamed: { Contact: { Login_Email__c: 'Email' } },
    });

    expect(upsertKeyLines(keys, 'TGT', false)).toEqual([
      HEAD,
      '  Account.Legacy_Id__c',
      ASIDE,
      '  Contact.Badge__c: left out of the records the run writes',
      '  Contact.Login_Email__c: written as Email (--map), which the run matches by under neither name',
    ]);
  });

  it('says every record goes in inserted when no key is left, and why each was set aside', async () => {
    const keys = await upsertKeysOf(['Account'], {
      sourceFields: reading(SOURCE),
      targetFields: async () => [],
      excluded: {},
      renamed: {},
    });

    expect(upsertKeyLines(keys, 'TGT', false)).toEqual([
      'upsert keys: none --upsert can match the records of TGT by: every record is inserted',
      ASIDE,
      '  Account.Legacy_Id__c: TGT holds no such field the run may set',
    ]);
  });

  it('says an object whose keys could not be named, and one whose keys are named from the source alone, and why', async () => {
    const unread = await keysOf(['Lead', 'Case']);
    const targetUnread = await upsertKeysOf(['Opportunity'], {
      sourceFields: async () => [field('Deal_Key__c', 'string')],
      targetFields: reading(TARGET),
      excluded: {},
      renamed: {},
    });

    expect(upsertKeyLines(unread, 'TGT', false)).toEqual([
      'upsert keys of Lead: not named, its fields could not be read (INVALID_SESSION_ID: ' +
        'Session expired or invalid)',
    ]);
    expect(upsertKeyLines(targetUnread, 'TGT', false)).toEqual([
      HEAD,
      '  Opportunity.Deal_Key__c',
      'upsert keys of Opportunity: named as the source describes them, TGT’s fields could not ' +
        'be read (INVALID_SESSION_ID: Session expired or invalid), as the run then takes them',
    ]);
  });

  it('says nothing of a run that does not upsert, or writes no object with an external id', async () => {
    expect(upsertKeyLines(undefined, 'TGT', false)).toEqual([]);
    expect(upsertKeyLines(await keysOf(['Case']), 'TGT', false)).toEqual([]);
  });
});

describe('wouldBeWrittenLine', () => {
  it('says of what a dry run of --upsert counts both ways a row goes in, and inserted alone otherwise', () => {
    expect(wouldBeWrittenLine(3, 3)).toBe(
      'would be upserted (inserted, or updated where the target holds the value): 3 (dry run, ' +
        'nothing written)',
    );
    expect(wouldBeWrittenLine(3)).toBe('would be inserted: 3 (dry run, nothing written)');
    // It said the three upserted when one object of the run alone had a key.
    expect(wouldBeWrittenLine(3, 1)).toBe(
      'would be upserted (inserted, or updated where the target holds the value): 1, ' +
        'would be inserted: 2 (dry run, nothing written)',
    );
  });
});

describe('objectsReadFirst', () => {
  const master = { name: 'Site__c', type: 'reference', createable: true, updateable: false };
  const target = async (object: string) => {
    if (object === 'Lead') throw new Error('INVALID_SESSION_ID: Session expired or invalid');
    return {
      fields: [
        field('Ext__c', 'string', { updateable: true }),
        ...(object === 'Contact' ? [] : [master]),
      ],
    };
  };

  it('names the objects with a key and a field only an insert sets, as the target describes them', async () => {
    const objects = ['Lot__c', 'Contact', 'Lead'];
    const keys = objects.map((objectApiName) => ({ objectApiName, field: 'Ext__c' }));

    const first = await objectsReadFirst(
      { objects, keys, setAside: [], unread: [], targetUnread: [] },
      target,
    );

    // An upsert reads no row of an object whose fields the target will not say.
    expect([...first]).toEqual(['Lot__c']);
  });

  it('names none of a run that does not upsert', async () => {
    expect((await objectsReadFirst(undefined, target)).size).toBe(0);
  });
});
