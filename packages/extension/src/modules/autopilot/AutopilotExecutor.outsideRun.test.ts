import { describe, it, expect, vi } from 'vitest';
import type { ApiName, AutopilotEdge, AutopilotPlanScope, ExecutionPlan } from '@sandforge/shared';
import {
  AutopilotExecutor,
  PARENT_NOT_WRITTEN,
  PARENT_OUTSIDE_RUN,
  PARENT_WRITTEN_AFTER,
  type AutopilotExecutorDeps,
  type InsertFn,
  type QueryFn,
  type UpdateFn,
} from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';
import { realDescribe, writeRefusal } from '../../test/realDescribes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A lookup at a record the run never read. Run for real between two orgs, a
 * plan of five accounts and five opportunities wrote three opportunities whose
 * accounts were past the first five by Id: each went in with its AccountId
 * empty, the second pass had nothing to fill it with, and neither the result
 * nor the summary said so (`leftEmpty: []`).
 */

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** Eight accounts in the order of their ids; a run cut to five copies the first five. */
const ACCOUNTS = Array.from({ length: 8 }, (_, i) => ({ Id: id('001', i + 1), Name: `A${i + 1}` }));

/** Five opportunities: two of accounts the run copies, three of accounts past them. */
const OPPORTUNITIES = [1, 2, 6, 7, 8].map((account, i) => ({
  Id: id('006', i + 1),
  Name: `O${i + 1}`,
  AccountId: id('001', account),
}));

const ACCOUNT_ID: AutopilotEdge = {
  from: 'Account' as ApiName,
  to: 'Opportunity' as ApiName,
  fieldApiName: 'AccountId',
  relationshipType: 'lookup',
  required: false,
};

/** Accounts in wave one, opportunities in wave two, with the scope a scan gave them. */
function planOf(scope?: Partial<AutopilotPlanScope>): ExecutionPlan {
  return {
    waves: [
      { order: 0, objects: ['Account' as ApiName], dependsOn: [] },
      { order: 1, objects: ['Opportunity' as ApiName], dependsOn: [0] },
    ],
    totalRecords: 10,
    estimatedDurationSec: 1,
    estimatedApiCalls: 2,
    complianceFramework: 'none',
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {
        fake: 0,
        mask: 0,
        hash: 0,
        nullify: 0,
        redact: 0,
        shuffle: 0,
        truncate: 0,
        preserve_format: 0,
        age_band: 0,
        generalize: 0,
        constant: 0,
      },
      objectsWithPii: [],
    },
    cycleResolutions: [],
    ...(scope
      ? {
          scope: {
            maxDepth: 5,
            maxObjects: 50,
            selected: ['Account', 'Opportunity'] as ApiName[],
            parents: [],
            leftEmpty: [],
            standardNeeded: [],
            ...scope,
          },
        }
      : {}),
  };
}

/** A source holding `rows`, read a page at a time after the last id read, as the org reads it. */
function sourceOf(rows: Record<string, Record<string, unknown>[]>): QueryFn {
  return vi.fn(async (objectApiName: string, afterId: string | undefined, limit: number) => {
    const list = rows[objectApiName] ?? [];
    const start = afterId === undefined ? 0 : list.findIndex((row) => row['Id'] === afterId) + 1;
    return list.slice(start, start + limit).map((row) => ({ ...row }));
  });
}

/**
 * A target that writes every record it is sent, and refuses an update that
 * names a record it does not hold, as the org does
 * (`INVALID_CROSS_REFERENCE_KEY`): a second pass that sent the source's id
 * would be refused, never filled.
 */
function targetOf() {
  const held = new Set<string>();
  let next = 0;
  const insert = vi.fn<InsertFn>(async (objectApiName, records) =>
    records.map(() => {
      const newId = `${objectApiName === 'Account' ? '001' : '006'}T${String(++next).padStart(11, '0')}AAA`;
      held.add(newId);
      return { id: newId, success: true, errors: [] };
    }),
  );
  const update = vi.fn<UpdateFn>(async (_objectApiName, records) =>
    records.map((record) => {
      const named = Object.entries(record).find(
        ([field, value]) => field !== 'Id' && typeof value === 'string' && !held.has(value),
      );
      return named
        ? {
            id: '',
            success: false,
            errors: [`INVALID_CROSS_REFERENCE_KEY: invalid cross reference id`],
            errorDetails: [
              {
                statusCode: 'INVALID_CROSS_REFERENCE_KEY',
                message: 'invalid cross reference id',
                fields: [named[0]],
              },
            ],
          }
        : { id: String(record['Id']), success: true, errors: [] };
    }),
  );
  return { insert, update };
}

/** The run's dependencies over `rows`, the opportunity's lookup described as the org describes it. */
function depsOf(rows: Record<string, Record<string, unknown>[]>): AutopilotExecutorDeps {
  const { insert, update } = targetOf();
  return {
    query: sourceOf(rows),
    insert,
    update,
    anonymizer: { anonymize: (records: unknown[]) => records } as unknown as SmartAnonymizer,
    remapper: new RecordIdRemapper(),
    batchSize: 200,
    describeLookups: async (objectApiName) =>
      objectApiName === 'Opportunity'
        ? [{ name: 'AccountId', referenceTo: ['Account'], createable: true, updateable: true }]
        : [],
  };
}

describe('AutopilotExecutor — a lookup at a record outside what the run read', () => {
  it('says three AccountId left empty when the accounts they name are past the first five copied, with why and what to do', async () => {
    const rows = { Account: ACCOUNTS, Opportunity: OPPORTUNITIES };
    const deps = depsOf(rows);

    const result = await new AutopilotExecutor(deps).execute(
      planOf({ cutShort: [{ objectApiName: 'Account' as ApiName, copied: 5, total: 8 }] }),
      [ACCOUNT_ID],
      [],
      new Map([
        ['Account', 5],
        ['Opportunity', 5],
      ]),
    );

    expect(result.totalSuccess).toBe(10);
    expect(result.lookups).toEqual({
      Opportunity: {
        filled: 0,
        refusals: [
          {
            statusCode: PARENT_OUTSIDE_RUN,
            fields: ['AccountId'],
            count: 3,
            message:
              'the Account record its AccountId names is not among the Account records this ' +
              'run read, and this record keeps its AccountId empty: the run copied the first 5 ' +
              'Account records by Id; copy more of them per object to take it in.',
          },
        ],
        leftEmpty: 3,
      },
    });
    // Written without the link it was read with: partial, as any lookup left empty.
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('leaves the target as the run found it past its writes: no update sent for a lookup nothing can fill', async () => {
    const rows = { Account: ACCOUNTS, Opportunity: OPPORTUNITIES };
    const deps = depsOf(rows);

    await new AutopilotExecutor(deps).execute(
      planOf({ cutShort: [{ objectApiName: 'Account' as ApiName, copied: 5, total: 8 }] }),
      [ACCOUNT_ID],
      [],
      new Map([
        ['Account', 5],
        ['Opportunity', 5],
      ]),
    );

    expect(deps.update).not.toHaveBeenCalled();
  });

  it('says nothing more when every account the opportunities name is among those copied', async () => {
    const rows = { Account: ACCOUNTS, Opportunity: OPPORTUNITIES.slice(0, 2) };

    const result = await new AutopilotExecutor(depsOf(rows)).execute(
      planOf({ cutShort: [{ objectApiName: 'Account' as ApiName, copied: 5, total: 8 }] }),
      [ACCOUNT_ID],
      [],
      new Map([
        ['Account', 5],
        ['Opportunity', 2],
      ]),
    );

    expect(result.lookups).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('says nothing again of a lookup at an account a fit cut: the plan named it, and the run did as planned', async () => {
    const rows = { Account: ACCOUNTS.slice(0, 5), Opportunity: OPPORTUNITIES };

    const result = await new AutopilotExecutor(depsOf(rows)).execute(
      planOf({
        fitted: { objects: [] } as unknown as NonNullable<AutopilotPlanScope['fitted']>,
      }),
      [ACCOUNT_ID],
      [],
      new Map([
        ['Account', 5],
        ['Opportunity', 5],
      ]),
      undefined,
      new Map(),
      {
        fit: {
          holds: [],
          kept: new Map([['Account' as ApiName, ACCOUNTS.slice(0, 5).map((row) => row.Id)]]),
        },
      },
    );

    expect(result.lookups).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('says a lookup at an account the fit kept and the source no longer holds, and nothing of one the fit cut', async () => {
    // Judged by the object, every lookup at a fitted object was taken for one
    // the plan named: an account kept, then gone from the source, left its
    // opportunity without it, the run a success.
    const kept = ACCOUNTS.slice(0, 5).map((row) => row.Id);
    const opportunities = [
      { Id: id('006', 1), Name: 'O1', AccountId: id('001', 1) },
      { Id: id('006', 2), Name: 'O2', AccountId: id('001', 5) },
      { Id: id('006', 3), Name: 'O3', AccountId: id('001', 7) },
    ];
    const deps = depsOf({});
    // The fifth account kept is gone from the source: a read by id answers four.
    const source: Record<string, Array<Record<string, unknown>>> = {
      Account: ACCOUNTS.slice(0, 4),
      Opportunity: opportunities,
    };
    deps.queryByIds = async (objectApiName, ids) =>
      (source[objectApiName] ?? [])
        .filter((row) => ids.includes(String(row['Id'])))
        .map((row) => ({ ...row }));

    const result = await new AutopilotExecutor(deps).execute(
      planOf({ fitted: { objects: [] } as unknown as NonNullable<AutopilotPlanScope['fitted']> }),
      [ACCOUNT_ID],
      [],
      new Map([
        ['Account', 5],
        ['Opportunity', 3],
      ]),
      undefined,
      new Map([
        ['Account', kept],
        ['Opportunity', opportunities.map((row) => row.Id)],
      ]),
      {
        fit: {
          holds: [],
          kept: new Map([
            ['Account' as ApiName, kept],
            ['Opportunity' as ApiName, opportunities.map((row) => row.Id)],
          ]),
        },
      },
    );

    expect(result.lookups).toEqual({
      Opportunity: {
        filled: 0,
        refusals: [
          {
            statusCode: PARENT_OUTSIDE_RUN,
            fields: ['AccountId'],
            count: 1,
            message:
              'the Account record its AccountId names is not among the Account records this ' +
              'run read, and this record keeps its AccountId empty: the source no longer holds ' +
              'it, took it in after the run read Account, or hides it from the user it is read as.',
          },
        ],
        leftEmpty: 1,
      },
    });
  });

  it('says the plan read no further when the accounts are read by id', async () => {
    const rows = { Account: ACCOUNTS.slice(0, 2), Opportunity: OPPORTUNITIES };
    const deps = depsOf(rows);
    deps.queryByIds = async (_objectApiName, ids) =>
      ACCOUNTS.filter((row) => ids.includes(row.Id)).map((row) => ({ ...row }));

    const result = await new AutopilotExecutor(deps).execute(
      planOf({ selected: ['Opportunity' as ApiName] }),
      [ACCOUNT_ID],
      [],
      new Map([
        ['Account', 2],
        ['Opportunity', 5],
      ]),
      undefined,
      new Map([['Account', ACCOUNTS.slice(0, 2).map((row) => row.Id)]]),
    );

    expect(result.lookups?.['Opportunity']?.refusals[0]).toMatchObject({
      statusCode: PARENT_OUTSIDE_RUN,
      count: 3,
      message:
        'the Account record its AccountId names is not among the Account records this run ' +
        'read, and this record keeps its AccountId empty: the plan reads by id only the ' +
        'Account records named by those it copies, within its depth, as the source held them ' +
        'then; plan again, with a greater depth if the depth left it out.',
    });
  });

  it('says the source no longer holds it, or hides it, when the accounts were read whole', async () => {
    const rows = { Account: ACCOUNTS.slice(0, 5), Opportunity: OPPORTUNITIES };

    const result = await new AutopilotExecutor(depsOf(rows)).execute(
      planOf({}),
      [ACCOUNT_ID],
      [],
      new Map([
        ['Account', 5],
        ['Opportunity', 5],
      ]),
    );

    expect(result.lookups?.['Opportunity']?.refusals[0]?.message).toBe(
      'the Account record its AccountId names is not among the Account records this run read, ' +
        'and this record keeps its AccountId empty: the source no longer holds it, took it in ' +
        'after the run read Account, or hides it from the user it is read as.',
    );
  });

  it('says a lookup the stop kept from its parent as left by the stop, never as outside the run', async () => {
    // A child account read before its parent owes it its ParentId; the stop
    // comes after the child's batch, before the parent is read. What the stop
    // left is said as the stop's (`lookupsLeftEmpty`), not as a record the
    // run never read.
    const accounts = [
      { Id: id('001', 1), Name: 'Child', ParentId: id('001', 2) },
      { Id: id('001', 2), Name: 'Parent', ParentId: null },
    ];
    const deps = depsOf({ Account: accounts });
    const stop = new AbortController();
    const insert = deps.insert;
    deps.insert = vi.fn<InsertFn>(async (objectApiName, records) => {
      const outcomes = await insert(objectApiName, records);
      stop.abort();
      return outcomes;
    });

    const result = await new AutopilotExecutor({ ...deps, batchSize: 1 }).execute(
      planOf({}),
      [{ ...ACCOUNT_ID, to: 'Account' as ApiName, fieldApiName: 'ParentId' }],
      [],
      new Map([
        ['Account', 2],
        ['Opportunity', 0],
      ]),
      stop.signal,
    );

    expect(result.stopped).toBe(true);
    expect(result.objectOutcomes?.['Account']).toMatchObject({
      written: 1,
      notSent: 1,
      lookupsLeftEmpty: 1,
      lookupsLeftByField: [{ field: 'ParentId', records: 1 }],
    });
    expect(JSON.stringify(result.lookups ?? {})).not.toContain(PARENT_OUTSIDE_RUN);
  });

  it('says a lookup at a record it read and left to the platform, which the record went in without', async () => {
    // A tracked change is the platform's: read, and never sent. A record
    // naming it is not outside what the run read; it went in without it all
    // the same, and nothing counted it.
    const posts = [
      { Id: id('0D5', 1), Type: 'TrackedChange', ParentId: null },
      { Id: id('0D5', 2), Type: 'TextPost', ParentId: null },
    ];
    const notes = [{ Id: id('a01', 1), Name: 'N1', Post__c: id('0D5', 1) }];
    const deps = depsOf({ FeedItem: posts, Note__c: notes });
    deps.describeLookups = async (objectApiName) =>
      objectApiName === 'Note__c'
        ? [{ name: 'Post__c', referenceTo: ['FeedItem'], createable: true, updateable: true }]
        : [];
    const plan: ExecutionPlan = {
      ...planOf({}),
      waves: [
        { order: 0, objects: ['FeedItem' as ApiName], dependsOn: [] },
        { order: 1, objects: ['Note__c' as ApiName], dependsOn: [0] },
      ],
    };

    const result = await new AutopilotExecutor(deps).execute(
      plan,
      [
        {
          from: 'FeedItem' as ApiName,
          to: 'Note__c' as ApiName,
          fieldApiName: 'Post__c',
          relationshipType: 'lookup',
          required: false,
        },
      ],
      [],
      new Map([
        ['FeedItem', 2],
        ['Note__c', 1],
      ]),
    );

    expect(result.objectOutcomes?.['FeedItem']?.leftToThePlatform).toHaveLength(1);
    expect(result.objectOutcomes?.['Note__c']?.written).toBe(1);
    expect(result.lookups).toEqual({
      Note__c: {
        filled: 0,
        refusals: [
          {
            statusCode: PARENT_NOT_WRITTEN,
            fields: ['Post__c'],
            count: 1,
            message:
              'the FeedItem record its Post__c names was not written: it is a tracked change, ' +
              'which the platform writes itself, and this record keeps its Post__c empty.',
          },
        ],
        leftEmpty: 1,
      },
    });
    expect(JSON.stringify(result.lookups)).not.toContain(PARENT_OUTSIDE_RUN);
  });
});

describe('AutopilotExecutor — a lookup the second pass cannot set', () => {
  /** The flags of Opportunity's fields, as a real org describes them. */
  const OPPORTUNITY = realDescribe('Opportunity');

  /** Opportunity.ContactId as the org describes it: set on a new record, never changed. */
  const CONTACT_ID = {
    name: 'ContactId',
    referenceTo: ['Contact'],
    createable: OPPORTUNITY?.fields['ContactId']?.includes('create') ?? false,
    updateable: OPPORTUNITY?.fields['ContactId']?.includes('update') ?? false,
  };

  const CONTACT_EDGE: AutopilotEdge = {
    from: 'Contact' as ApiName,
    to: 'Opportunity' as ApiName,
    fieldApiName: 'ContactId',
    relationshipType: 'lookup',
    required: false,
  };

  /** Opportunities in wave one, the contacts they name in wave two: a cycle's order. */
  function contactsAfter(): ExecutionPlan {
    return {
      ...planOf({}),
      waves: [
        { order: 0, objects: ['Opportunity' as ApiName], dependsOn: [] },
        { order: 1, objects: ['Contact' as ApiName], dependsOn: [0] },
      ],
    };
  }

  const rows = {
    Opportunity: [
      { Id: id('006', 1), Name: 'O1', ContactId: id('003', 1) },
      { Id: id('006', 2), Name: 'O2', ContactId: null },
    ],
    Contact: [{ Id: id('003', 1), LastName: 'C1' }],
  };

  /**
   * The run's dependencies over the rows above, the target refusing an update
   * of a field its user may not change, in the org's words: a second pass that
   * sent it would be refused, never filled.
   */
  function depsAsTheOrg(): AutopilotExecutorDeps & { update: ReturnType<typeof vi.fn> } {
    const deps = depsOf(rows);
    const update = vi.fn<UpdateFn>(async (objectApiName, records) =>
      records.map((record) => {
        const refusal = writeRefusal(objectApiName, 'update', record);
        return refusal
          ? {
              id: '',
              success: false,
              errors: [`${refusal.errorCode}: ${refusal.message}`],
              errorDetails: [
                {
                  statusCode: refusal.errorCode,
                  message: refusal.message,
                  fields: [...refusal.fields],
                },
              ],
            }
          : { id: String(record['Id']), success: true, errors: [] };
      }),
    );
    return {
      ...deps,
      update,
      describeLookups: async (objectApiName) =>
        objectApiName === 'Opportunity' ? [CONTACT_ID] : [],
    };
  }

  it('reads ContactId as the org describes it: set on a new opportunity, never changed', () => {
    expect(CONTACT_ID).toMatchObject({ createable: true, updateable: false });
  });

  it('says a lookup at a record written after it, which the target lets its user set on a new record only', async () => {
    // Emptied at the insert, never owed: the opportunity went in without its
    // contact, the contact followed, and nothing said the link was lost.
    const deps = depsAsTheOrg();

    const result = await new AutopilotExecutor(deps).execute(
      contactsAfter(),
      [CONTACT_EDGE],
      [],
      new Map([
        ['Opportunity', 2],
        ['Contact', 1],
      ]),
    );

    expect(result.objectOutcomes?.['Contact']?.written).toBe(1);
    expect(result.lookups).toEqual({
      Opportunity: {
        filled: 0,
        refusals: [
          {
            statusCode: PARENT_WRITTEN_AFTER,
            fields: ['ContactId'],
            count: 1,
            message:
              'the Contact record its ContactId names had no copy in the target yet when this ' +
              'record went in, and the target lets the user the run writes as set ContactId on ' +
              'a new record only: this record keeps its ContactId empty. The same plan run again ' +
              'writes them in the same order: once its Contact is there, delete this record in ' +
              'the target and create it again with its ContactId set, by hand or with a data ' +
              'loader, or leave its ContactId empty.',
          },
        ],
        leftEmpty: 1,
      },
    });
    // No update the org would refuse is sent for it: the way through the
    // message gives is no update either.
    expect(deps.update).not.toHaveBeenCalled();
    expect(result.lookups?.['Opportunity']?.refusals[0]?.message).not.toMatch(
      /set (it|the lookup|ContactId) in the target/,
    );
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('says every lookup a record went in without when the run has no update to send', async () => {
    // Every dependency but the update.
    const deps = Object.fromEntries(
      Object.entries(depsAsTheOrg()).filter(([name]) => name !== 'update'),
    ) as unknown as AutopilotExecutorDeps;

    const result = await new AutopilotExecutor(deps).execute(
      contactsAfter(),
      [CONTACT_EDGE],
      [],
      new Map([
        ['Opportunity', 2],
        ['Contact', 1],
      ]),
    );

    expect(result.lookups?.['Opportunity']?.refusals).toEqual([
      {
        statusCode: PARENT_WRITTEN_AFTER,
        fields: ['ContactId'],
        count: 1,
        message:
          'the Contact record its ContactId names had no copy in the target yet when this ' +
          'record went in, and this run sets no lookup once a record is in: this record keeps ' +
          'its ContactId empty. The same plan run again writes them in the same order: once its ' +
          'Contact is there, delete this record in the target and create it again with its ' +
          'ContactId set, by hand or with a data loader, or leave its ContactId empty.',
      },
    ]);
    expect(result.lookups?.['Opportunity']?.leftEmpty).toBe(1);
  });

  it('says why when the record it names never came, as of a lookup the second pass could set', async () => {
    // The contact is past the one the run copies: the reason is where it went.
    const deps = depsAsTheOrg();

    const result = await new AutopilotExecutor(deps).execute(
      {
        ...contactsAfter(),
        scope: {
          ...(planOf({}).scope as AutopilotPlanScope),
          selected: ['Opportunity', 'Contact'] as ApiName[],
          cutShort: [{ objectApiName: 'Contact' as ApiName, copied: 0, total: 1 }],
        },
      },
      [CONTACT_EDGE],
      [],
      new Map([
        ['Opportunity', 2],
        ['Contact', 0],
      ]),
    );

    expect(result.lookups?.['Opportunity']?.refusals).toEqual([
      expect.objectContaining({ statusCode: PARENT_OUTSIDE_RUN, fields: ['ContactId'], count: 1 }),
    ]);
  });

  it('says it once a stop came after the record it names was in: the stop did not leave it empty', async () => {
    const deps = depsAsTheOrg();
    const stop = new AbortController();
    const insert = deps.insert;
    deps.insert = vi.fn<InsertFn>(async (objectApiName, records) => {
      const outcomes = await insert(objectApiName, records);
      if (objectApiName === 'Contact') stop.abort();
      return outcomes;
    });

    const result = await new AutopilotExecutor(deps).execute(
      contactsAfter(),
      [CONTACT_EDGE],
      [],
      new Map([
        ['Opportunity', 2],
        ['Contact', 1],
      ]),
      stop.signal,
    );

    // Every record in, and nothing left to send: the stop cut nothing.
    expect(result.stopped).toBeUndefined();
    expect(result.objectOutcomes?.['Opportunity']).not.toHaveProperty('lookupsLeftEmpty');
    expect(result.lookups?.['Opportunity']?.refusals).toEqual([
      expect.objectContaining({ statusCode: PARENT_WRITTEN_AFTER, count: 1 }),
    ]);
  });

  it('says it, not as the stop’s, when the stop kept the record it names from the target', async () => {
    // Stopped once the opportunities were in, the contacts never read: no
    // second pass would have set a lookup set on a new record only, and the
    // summary said "the stop came before the second pass filled it".
    const deps = depsAsTheOrg();
    const stop = new AbortController();
    const insert = deps.insert;
    deps.insert = vi.fn<InsertFn>(async (objectApiName, records) => {
      const outcomes = await insert(objectApiName, records);
      if (objectApiName === 'Opportunity') stop.abort();
      return outcomes;
    });

    const result = await new AutopilotExecutor(deps).execute(
      contactsAfter(),
      [CONTACT_EDGE],
      [],
      new Map([
        ['Opportunity', 2],
        ['Contact', 1],
      ]),
      stop.signal,
    );

    expect(result.stopped).toBe(true);
    expect(result.stoppedObjects).toContain('Contact');
    expect(result.objectOutcomes?.['Opportunity']).not.toHaveProperty('lookupsLeftEmpty');
    expect(result.lookups?.['Opportunity']?.refusals).toEqual([
      expect.objectContaining({
        statusCode: PARENT_WRITTEN_AFTER,
        fields: ['ContactId'],
        count: 1,
      }),
    ]);
    expect(JSON.stringify(result.lookups)).not.toContain(PARENT_OUTSIDE_RUN);
  });

  it.each([
    ['in the target', 'Contact'],
    ['kept from it by the stop too', 'Note__c'],
  ])(
    'names the object of the record a lookup to two objects names, that record %s',
    async (_where, stoppedAfter) => {
      // The accounts, listed first, were kept from the target by the stop: the
      // run said the lookup named an account, and to wait for one.
      const deps = depsOf({
        Note__c: [{ Id: id('a01', 1), Name: 'N1', About__c: id('003', 1) }],
        Contact: [{ Id: id('003', 1), LastName: 'C1' }],
        Account: [{ Id: id('001', 1), Name: 'A1' }],
      });
      deps.describeLookups = async (objectApiName) =>
        objectApiName === 'Note__c'
          ? [
              {
                name: 'About__c',
                referenceTo: ['Account', 'Contact'],
                createable: true,
                updateable: false,
              },
            ]
          : [];
      deps.describeKeyPrefix = async (objectApiName) =>
        objectApiName === 'Account' ? '001' : objectApiName === 'Contact' ? '003' : 'a01';
      const stop = new AbortController();
      const insert = deps.insert;
      deps.insert = vi.fn<InsertFn>(async (objectApiName, records) => {
        const outcomes = await insert(objectApiName, records);
        if (objectApiName === stoppedAfter) stop.abort();
        return outcomes;
      });

      const result = await new AutopilotExecutor(deps).execute(
        {
          ...planOf({}),
          waves: [
            { order: 0, objects: ['Note__c' as ApiName], dependsOn: [] },
            { order: 1, objects: ['Contact' as ApiName], dependsOn: [0] },
            { order: 2, objects: ['Account' as ApiName], dependsOn: [0] },
          ],
        },
        (['Account', 'Contact'] as ApiName[]).map((from) => ({
          from,
          to: 'Note__c' as ApiName,
          fieldApiName: 'About__c',
          relationshipType: 'lookup' as const,
          required: false,
        })),
        [],
        new Map([
          ['Note__c', 1],
          ['Contact', 1],
          ['Account', 1],
        ]),
        stop.signal,
      );

      expect(result.stopped).toBe(true);
      expect(result.stoppedObjects).toContain('Account');
      expect(result.lookups?.['Note__c']?.refusals).toEqual([
        expect.objectContaining({
          statusCode: PARENT_WRITTEN_AFTER,
          fields: ['About__c'],
          message: expect.stringContaining('the Contact record its About__c names'),
        }),
      ]);
    },
  );

  it('keeps two hundred thousand of them owed from wave to wave, and says them all', async () => {
    // Each kept owed was handed back in one call's arguments: past some
    // 125 000, the run threw RangeError once its first wave was written.
    const N = 200_000;
    const many = {
      Opportunity: Array.from({ length: N }, (_, i) => ({
        Id: id('006', i + 1),
        Name: 'O',
        ContactId: id('003', 1),
      })),
      Contact: [{ Id: id('003', 1), LastName: 'C1' }],
    };
    const at = new Map(many.Opportunity.map((row, i) => [row.Id, i]));
    const deps: AutopilotExecutorDeps = {
      ...depsAsTheOrg(),
      // Read after the last id, as the org reads a page: in one step per page.
      query: async (objectApiName, afterId, limit) => {
        const list: Record<string, unknown>[] = many[objectApiName as keyof typeof many] ?? [];
        const start = afterId === undefined ? 0 : (at.get(afterId) ?? -1) + 1;
        return list.slice(start, start + limit).map((row) => ({ ...row }));
      },
    };

    const result = await new AutopilotExecutor(deps).execute(
      contactsAfter(),
      [CONTACT_EDGE],
      [],
      new Map([
        ['Opportunity', N],
        ['Contact', 1],
      ]),
    );

    expect(result.totalSuccess).toBe(N + 1);
    expect(result.lookups?.['Opportunity']?.refusals).toEqual([
      expect.objectContaining({ statusCode: PARENT_WRITTEN_AFTER, count: N }),
    ]);
    expect(result.lookups?.['Opportunity']?.leftEmpty).toBe(N);
  }, 180_000);
});
