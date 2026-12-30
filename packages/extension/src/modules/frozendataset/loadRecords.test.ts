import { describe, expect, it } from 'vitest';

import {
  loadAsked,
  loadCreatedRecords,
  loadForItsCall,
  loadRecordsInfo,
  loadRecordsKept,
  loadRecordsLeft,
  loadsSweptWith,
  loadToRemove,
  writtenWithLoads,
} from './loadRecords.js';
import type { RecordedLoad } from './SasReferenceIdMappingStore.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/**
 * A load that matched the standard price book, inserted an account and two
 * contacts, created a placeholder account and inserted a price.
 */
function recordedLoad(overrides: Partial<RecordedLoad> = {}): RecordedLoad {
  return {
    orgId: 'org-dev',
    mapping: new Map([
      ['Pricebook2-000001', id('01s', 1)],
      ['placeholder:Account:Contact.AccountId', id('001', 9)],
      ['Account-000001', id('001', 1)],
      ['Contact-000001', id('003', 1)],
      ['Contact-000002', id('003', 2)],
      ['PricebookEntry-000001', id('01u', 1)],
    ]),
    created: [
      { objectApiName: 'Account', referenceIds: ['placeholder:Account:Contact.AccountId'] },
      { objectApiName: 'Account', referenceIds: ['Account-000001'] },
      { objectApiName: 'Contact', referenceIds: ['Contact-000001', 'Contact-000002'] },
      { objectApiName: 'PricebookEntry', referenceIds: ['PricebookEntry-000001'] },
    ],
    startedAt: '2026-09-24T10:00:00.000Z',
    endedAt: '2026-09-24T10:02:00.000Z',
    removalStamps: {},
    removalSpans: [],
    ...overrides,
  };
}

describe('loadCreatedRecords', () => {
  it('takes what the load created, the object it wrote last first, and never the book it matched', () => {
    expect(loadCreatedRecords(recordedLoad())).toEqual([
      { objectApiName: 'PricebookEntry', ids: [id('01u', 1)] },
      { objectApiName: 'Contact', ids: [id('003', 2), id('003', 1)] },
      // The placeholder and the account, one object taken once.
      { objectApiName: 'Account', ids: [id('001', 1), id('001', 9)] },
    ]);
  });

  it('leaves a record a linked key names, whatever key lists it as created', () => {
    const load = recordedLoad();
    // A selling model the target held, reached by a second key that claims it.
    const mapping = new Map(load.mapping);
    mapping.set('ProductSellingModel-000001', id('0jP', 1));
    mapping.set('ProductSellingModel-000002', id('0jP', 1));

    const plan = loadCreatedRecords({
      mapping,
      created: [
        ...(load.created ?? []),
        { objectApiName: 'ProductSellingModel', referenceIds: ['ProductSellingModel-000002'] },
      ],
    });

    expect(plan.map((o) => o.objectApiName)).not.toContain('ProductSellingModel');
  });

  it('leaves out what the file cannot be trusted with: an id that is no record id, an object no query can name', () => {
    const plan = loadCreatedRecords({
      mapping: new Map([
        ['Account-000001', 'not-an-id'],
        ['Contact-000001', id('003', 1)],
        ['Weird-000001', id('a00', 1)],
      ]),
      created: [
        { objectApiName: 'Account', referenceIds: ['Account-000001'] },
        { objectApiName: 'Contact', referenceIds: ['Contact-000001', 'Contact-000404'] },
        { objectApiName: 'Bad Name; DELETE', referenceIds: ['Weird-000001'] },
      ],
    });

    expect(plan).toEqual([{ objectApiName: 'Contact', ids: [id('003', 1)] }]);
  });

  it('takes nothing from a mapping written before loads kept what they created', () => {
    expect(loadCreatedRecords(recordedLoad({ created: undefined }))).toEqual([]);
  });
});

describe('writtenWithLoads', () => {
  const key = (n: number): string => id('003', n).slice(0, 15);

  it('names what the platform wrote with a record a load created, whatever that goes with, and nothing the load linked', () => {
    const load = recordedLoad();
    const mapping = new Map(load.mapping);
    // The contact written with the account the load inserted, and its direct
    // relation; an account the load found, the contact written with it, and
    // a contact found by its keys.
    mapping.set('Contact-000003', id('003', 3));
    mapping.set('AccountContactRelation-000003', id('07k', 3));
    mapping.set('Account-000002', id('001', 2));
    mapping.set('Contact-000004', id('003', 4));
    mapping.set('Contact-000005', id('003', 5));

    const written = writtenWithLoads([
      {
        mapping,
        created: load.created,
        personContacts: { 'Contact-000003': 'Account-000001', 'Contact-000004': 'Account-000002' },
        withTheirRecord: { 'AccountContactRelation-000003': 'Contact-000003' },
      },
    ]);

    expect([...written].sort()).toEqual([key(3), id('07k', 3).slice(0, 15)].sort());
  });

  it('names every record of a mapping that cannot say what its load created', () => {
    const mapping = new Map([['Contact-000001', id('003', 1)]]);

    expect([...writtenWithLoads([{ mapping }, { mapping: new Map(), created: [] }])]).toEqual([
      key(1),
    ]);
  });
});

describe('loadRecordsInfo', () => {
  it("counts no person account's contact as kept when it goes with an account the load created, and one whose account it linked as linked", () => {
    const load = recordedLoad();
    const mapping = new Map(load.mapping);
    // The contact the platform wrote with the account the load inserted.
    mapping.set('Contact-000003', id('003', 3));
    // An account a reload found by its keys, and the contact written with it.
    mapping.set('Account-000002', id('001', 2));
    mapping.set('Contact-000004', id('003', 4));
    const withContacts = {
      ...load,
      mapping,
      personContacts: { 'Contact-000003': 'Account-000001', 'Contact-000004': 'Account-000002' },
    };

    // The book, the account found and its contact stay; the inserted
    // account's contact goes with it.
    expect(loadRecordsInfo(withContacts).linked).toBe(3);
    // And no removal names either contact.
    expect(loadCreatedRecords(withContacts)).toEqual(loadCreatedRecords(load));
  });

  it('counts as kept neither the direct relation of a contact the load created nor the task the platform wrote with its email, and one of a contact it linked as linked', () => {
    /** A record's key, as an extraction writes it: its object, then its number on six digits. */
    const ref = (objectApiName: string, n = 1): string =>
      `${objectApiName}-${String(n).padStart(6, '0')}`;
    const TASK_KEY = ref('Task');
    const load = recordedLoad();
    const mapping = new Map(load.mapping);
    // The direct relation the platform wrote with an inserted contact, and
    // the task it wrote with an inserted email.
    mapping.set('EmailMessage-000001', id('02s', 1));
    mapping.set('AccountContactRelation-000001', id('07k', 1));
    mapping.set(TASK_KEY, id('00T', 1));
    // A contact a reload found by its keys, and its direct relation.
    mapping.set('Contact-000009', id('003', 9));
    mapping.set('AccountContactRelation-000009', id('07k', 9));
    // A person account's contact, linked, and its direct relation: both go
    // with the account the load created.
    mapping.set('Contact-000003', id('003', 3));
    mapping.set('AccountContactRelation-000003', id('07k', 3));
    const withTheirRecords: RecordedLoad = {
      ...load,
      mapping,
      created: [
        ...(load.created ?? []),
        { objectApiName: 'EmailMessage', referenceIds: ['EmailMessage-000001'] },
      ],
      personContacts: { 'Contact-000003': 'Account-000001' },
      withTheirRecord: {
        'AccountContactRelation-000001': 'Contact-000001',
        [TASK_KEY]: 'EmailMessage-000001',
        'AccountContactRelation-000009': 'Contact-000009',
        'AccountContactRelation-000003': 'Contact-000003',
      },
    };

    // The book, the contact found and its relation stay; the rest goes with
    // what the load created.
    expect(loadRecordsInfo(withTheirRecords).linked).toBe(3);
    // And no removal names any of them.
    expect(loadCreatedRecords(withTheirRecords).flatMap(({ ids }) => ids)).toEqual([
      id('02s', 1),
      ...loadCreatedRecords(load).flatMap(({ ids }) => ids),
    ]);
  });

  it('counts per object what a removal takes, and the linked records it leaves', () => {
    expect(loadRecordsInfo(recordedLoad())).toEqual({
      orgId: 'org-dev',
      loadedAt: '2026-09-24T10:02:00.000Z',
      created: [
        { objectApiName: 'PricebookEntry', count: 1 },
        { objectApiName: 'Contact', count: 2 },
        { objectApiName: 'Account', count: 2 },
      ],
      linked: 1,
      recorded: true,
    });
  });

  it('says a mapping written before loads kept what they created cannot tell', () => {
    expect(loadRecordsInfo(recordedLoad({ created: undefined }))).toMatchObject({
      created: [],
      linked: 0,
      recorded: false,
    });
  });

  it('counts what a removal left, with its mark, and nothing once one took all', () => {
    const partial = {
      removedAt: '2026-09-24T11:00:00.000Z',
      deleted: 3,
      alreadyGone: 0,
      kept: 2,
      refused: 0,
    };
    // The mapping forgot what went: the placeholder account and a contact stay.
    const left = recordedLoad({
      removal: partial,
      created: [
        { objectApiName: 'Account', referenceIds: ['placeholder:Account:Contact.AccountId'] },
        { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
      ],
    });

    expect(loadRecordsInfo(left)).toMatchObject({
      created: [
        { objectApiName: 'Contact', count: 1 },
        { objectApiName: 'Account', count: 1 },
      ],
      removed: partial,
    });
    expect(loadRecordsInfo({ ...left, removal: { ...partial, kept: 0 } }).created).toEqual([]);
  });

  it('carries the mark of a removal', () => {
    const removal = {
      removedAt: '2026-09-24T11:00:00.000Z',
      deleted: 5,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };

    expect(loadRecordsInfo(recordedLoad({ removal })).removed).toEqual(removal);
  });

  it('says a load is one before the last', () => {
    expect(loadRecordsInfo(recordedLoad({ earlier: true })).earlier).toBe(true);
    expect(loadRecordsInfo(recordedLoad())).not.toHaveProperty('earlier');
  });
});

describe('loadsSweptWith', () => {
  const removal = {
    removedAt: '2026-09-24T11:00:00.000Z',
    deleted: 5,
    alreadyGone: 0,
    kept: 0,
    refused: 0,
  };

  it('names the other loads whose records all went, as a reload’s purge or a removal left them', () => {
    const last = recordedLoad();
    const keptForItsSweep = recordedLoad({
      endedAt: '2026-09-23T10:02:00.000Z',
      created: [],
      earlier: true,
    });
    const removed = recordedLoad({ endedAt: '2026-09-22T10:02:00.000Z', removal, earlier: true });

    expect(loadsSweptWith([last, keptForItsSweep, removed], last)).toEqual([
      keptForItsSweep,
      removed,
    ]);
  });

  it('leaves out the load removed, one whose records are still to take, and one that does not say what it created', () => {
    const last = recordedLoad({ created: [] });
    const withRecords = recordedLoad({ endedAt: '2026-09-23T10:02:00.000Z', earlier: true });
    const unrecorded = recordedLoad({
      endedAt: '2026-09-22T10:02:00.000Z',
      created: undefined,
      earlier: true,
    });

    expect(loadsSweptWith([last, withRecords, unrecorded], withRecords)).toEqual([last]);
    expect(loadsSweptWith([last], last)).toEqual([]);
  });

  it('leaves out a load a removal took back whole that names no record and keeps no window: nothing dates its sweep', () => {
    const last = recordedLoad();
    // Killed, and dated by its records alone, which its removal deleted.
    const undatable = recordedLoad({
      endedAt: '2026-09-22T10:02:00.000Z',
      mapping: new Map(),
      created: [],
      removal,
      earlier: true,
    });
    const dated = recordedLoad({
      endedAt: '2026-09-21T10:02:00.000Z',
      mapping: new Map(),
      created: [],
      writtenBetween: { first: '2026-09-21T10:00:01.000Z', last: '2026-09-21T10:01:59.000Z' },
      removal,
      earlier: true,
    });

    expect(loadsSweptWith([last, undatable, dated], last)).toEqual([dated]);
  });

  it('still names one a reload kept for what its sweep left, undated: no removal took it back', () => {
    const last = recordedLoad();
    const keptForItsSweep = recordedLoad({
      endedAt: '2026-09-21T10:02:00.000Z',
      mapping: new Map(),
      created: [],
      earlier: true,
    });

    expect(loadsSweptWith([last, keptForItsSweep], last)).toEqual([keptForItsSweep]);
  });
});

describe('loadToRemove', () => {
  const removal = {
    removedAt: '2026-09-24T11:00:00.000Z',
    deleted: 5,
    alreadyGone: 0,
    kept: 0,
    refused: 0,
  };
  const earlierLoad = recordedLoad({ endedAt: '2026-09-23T10:02:00.000Z', earlier: true });

  it('takes the last load while its records are still to take', () => {
    expect(loadToRemove([recordedLoad(), earlierLoad])?.endedAt).toBe('2026-09-24T10:02:00.000Z');
  });

  it('takes the load before it once the last one was removed, or created nothing', () => {
    expect(loadToRemove([recordedLoad({ removal }), earlierLoad])).toBe(earlierLoad);
    expect(loadToRemove([recordedLoad({ created: [] }), earlierLoad])).toBe(earlierLoad);
  });

  it('takes the last load again while a removal of it left records in the org', () => {
    // Its orders kept for the files the org linked to them since, and what
    // hangs from them: the load before it waits until those went.
    const last = recordedLoad({ removal: { ...removal, kept: 2 } });

    expect(loadToRemove([last, earlierLoad])).toBe(last);
  });

  it('never offers a load that does not say what it created, and falls back to the last one', () => {
    const last = recordedLoad({ removal });
    expect(loadToRemove([last, recordedLoad({ created: undefined, earlier: true })])).toBe(last);
  });

  it('has no load before the first one', () => {
    expect(loadToRemove([])).toBeUndefined();
  });
});

describe('loadRecordsLeft', () => {
  const removal = {
    removedAt: '2026-09-24T11:00:00.000Z',
    deleted: 3,
    alreadyGone: 0,
    kept: 0,
    refused: 0,
  };

  it('takes what the mapping still says the load created while a removal left some, or none ran', () => {
    expect(loadRecordsLeft(recordedLoad())).toEqual(loadCreatedRecords(recordedLoad()));
    expect(loadRecordsLeft(recordedLoad({ removal: { ...removal, refused: 1 } }))).toEqual(
      loadCreatedRecords(recordedLoad()),
    );
  });

  it('takes nothing once a removal left none of the records in the org', () => {
    expect(loadRecordsLeft(recordedLoad({ removal }))).toEqual([]);
  });
});

describe('the business hours a load created, which the platform never deletes', () => {
  /** The load of `recordedLoad`, which also inserted business hours. */
  function withBusinessHours(overrides: Partial<RecordedLoad> = {}): RecordedLoad {
    const load = recordedLoad();
    return {
      ...load,
      mapping: new Map([...load.mapping, ['BusinessHours-000001', id('01m', 1)]]),
      created: [
        { objectApiName: 'BusinessHours', referenceIds: ['BusinessHours-000001'] },
        ...(load.created ?? []),
      ],
      ...overrides,
    };
  }

  it('are never in what a removal takes', () => {
    // Sent, they were refused: the removal ended partial, and the load was
    // offered for removal again and again.
    expect(loadRecordsLeft(withBusinessHours()).map((o) => o.objectApiName)).toEqual([
      'PricebookEntry',
      'Contact',
      'Account',
    ]);
  });

  it("are still the load's own records for the sweep, which must not take them for the automation's", () => {
    expect(loadCreatedRecords(withBusinessHours()).map((o) => o.objectApiName)).toContain(
      'BusinessHours',
    );
  });

  it('are counted apart as kept, before a removal and after one took the rest', () => {
    const removal = {
      removedAt: '2026-09-24T11:00:00.000Z',
      deleted: 5,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };

    expect(loadRecordsInfo(withBusinessHours())).toMatchObject({
      created: [
        { objectApiName: 'PricebookEntry', count: 1 },
        { objectApiName: 'Contact', count: 2 },
        { objectApiName: 'Account', count: 2 },
      ],
      keptByThePlatform: [{ objectApiName: 'BusinessHours', count: 1 }],
    });
    expect(loadRecordsInfo(withBusinessHours({ removal }))).toMatchObject({
      created: [],
      keptByThePlatform: [{ objectApiName: 'BusinessHours', count: 1 }],
    });
    expect(loadRecordsKept(recordedLoad())).toEqual([]);
  });

  it('leave a load whose other records a removal took no longer offered for removal', () => {
    const removal = {
      removedAt: '2026-09-24T11:00:00.000Z',
      deleted: 5,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };
    const earlier = recordedLoad({ endedAt: '2026-09-23T10:02:00.000Z', earlier: true });

    expect(loadToRemove([withBusinessHours({ removal }), earlier])).toBe(earlier);
  });
});

describe('a load a call alone is left of', () => {
  const CALL = { objectApiName: 'Contact', rows: 3, at: '2026-09-25T10:00:05.000Z' };
  const removal = {
    removedAt: '2026-09-25T11:00:00.000Z',
    deleted: 5,
    alreadyGone: 0,
    kept: 0,
    refused: 0,
  };
  const withRecords = recordedLoad();
  /** Killed as its very first call went. */
  const alone = recordedLoad({
    mapping: new Map(),
    created: [],
    startedAt: '2026-09-25T10:00:00.000Z',
    endedAt: CALL.at,
    inFlight: CALL,
    callsAlone: true,
  });
  /** Taken back whole while the org ran its call. */
  const takenBack = recordedLoad({ endedAt: '2026-09-25T09:00:00.000Z', inFlight: CALL, removal });

  it('is shown beside the load before it, whose records a removal takes next', () => {
    // Its call kept every load of the sas refused, and no card said it.
    expect(loadToRemove([alone, withRecords])).toBe(withRecords);
    expect(loadForItsCall([alone, withRecords])).toBe(alone);
    expect(loadForItsCall([takenBack, withRecords])).toBe(takenBack);
  });

  it('is the one a removal takes next when no other named a record', () => {
    expect(loadToRemove([alone])).toBe(alone);
    expect(loadForItsCall([alone])).toBeUndefined();
  });

  it('is none once its call is settled, nor a load whose records are still to take', () => {
    const settledCall = { ...CALL, settlement: { by: 'sweep' as const, settledAt: CALL.at } };
    const settled = recordedLoad({ ...takenBack, inFlight: settledCall });
    expect(loadForItsCall([settled, withRecords])).toBeUndefined();
    const older = recordedLoad({ endedAt: '2026-09-20T10:00:00.000Z', inFlight: CALL });
    expect(loadForItsCall([withRecords, older])).toBeUndefined();
  });

  it('is what a removal asked of it by its date is of, and no other date picks it', () => {
    const loads = [alone, withRecords];
    expect(loadAsked(loads, alone.endedAt)).toBe(alone);
    expect(loadAsked(loads, withRecords.endedAt)).toBe(withRecords);
    expect(loadAsked(loads, '2026-01-01T00:00:00.000Z')).toBe(withRecords);
    // A load named by its date whose records are still to take waits its turn.
    const older = recordedLoad({ endedAt: '2026-09-20T10:00:00.000Z', inFlight: CALL });
    expect(loadAsked([withRecords, older], older.endedAt)).toBe(withRecords);
  });

  it('is swept with no other load: its own removal lists what its call wrote', () => {
    expect(loadsSweptWith([alone, withRecords], withRecords)).toEqual([]);
  });
});
