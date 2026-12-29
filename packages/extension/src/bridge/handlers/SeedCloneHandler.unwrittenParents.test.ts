/**
 * A copy of records from another org whose records name others that did not
 * go in: refused by the target, left out, or never read. The target answers as
 * an org does, and may hold the source's own ids, as a sandbox made from the
 * source does: a lookup sent as the source holds it then ties the copy to a
 * record of the target's, and nothing refuses it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/** The records written to the target org. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  limitSmallerCallsBy: vi.fn(),
  limitCost: vi.fn(),
}));
const fetcher = vi.hoisted(() => ({
  fetchRecords: vi.fn(),
  countRecords: vi.fn(),
  fetchSample: vi.fn(),
  /** The describe the fetcher reads the source by: the org's own. */
  describe: vi.fn((conn: { describe: (name: string) => Promise<unknown> }, name: string) =>
    conn.describe(name),
  ),
}));

vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));
vi.mock('../../modules/seed/CloneRecordFetcher.js', () => ({
  CloneRecordFetcher: vi.fn().mockImplementation(function () {
    return fetcher;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

type Row = Record<string, unknown>;

/** Fake ids of the source. */
const ACME = '001Fk00000AcMeAIAV';
const GLOBEX = '001Fk00000GlObXIAV';
/** An account no copy of these tests reads. */
const ELSEWHERE = '001Fk00000ElSeWIAV';
const DOE = '003Fk00000DoEjOIAV';
const ROE = '003Fk00000RoEjAIAV';
const DEAL = '006Fk00000DeAlAIAV';
const CASE = '500Fk00000CaSeAIAV';
const ROLE = '00KFk00000RoLeAIAV';
const CALL = '00TFk00000CaLlAIAV';
const VISIT = '00TFk00000ViSiTIAV';
const MEETING = '00UFk00000MeEtAIAV';
const INVITEE = '0REFk00000InViTIAV';

/** The target's id of a record the copy wrote: its source id, marked. */
const inTarget = (sourceId: string): string => `${sourceId.slice(0, 12)}TGT`;

function lookup(name: string, referenceTo: string[], nillable = true) {
  return { name, type: 'reference', referenceTo, nillable, createable: true, updateable: true };
}
const text = (name: string) => ({ name, type: 'string', createable: true, updateable: true });

/** What the describes of both orgs say: key prefix, fields, and what a delete takes along. */
const DESCRIBES: Record<
  string,
  { keyPrefix: string; fields: unknown[]; childRelationships?: unknown[] }
> = {
  Account: {
    keyPrefix: '001',
    fields: [text('Name'), lookup('ParentId', ['Account'])],
    childRelationships: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Case', field: 'AccountId', cascadeDelete: false },
    ],
  },
  Contact: {
    keyPrefix: '003',
    fields: [
      text('LastName'),
      lookup('AccountId', ['Account']),
      lookup('Broker__c', ['Account']),
      lookup('OwnerId', ['User']),
    ],
    childRelationships: [
      { childSObject: 'Task', field: 'WhoId', cascadeDelete: true },
      { childSObject: 'Case', field: 'ContactId', cascadeDelete: false },
    ],
  },
  Opportunity: {
    keyPrefix: '006',
    fields: [text('Name'), lookup('AccountId', ['Account'])],
    childRelationships: [
      { childSObject: 'OpportunityContactRole', field: 'OpportunityId', cascadeDelete: true },
    ],
  },
  OpportunityContactRole: {
    keyPrefix: '00K',
    fields: [
      text('Role'),
      lookup('OpportunityId', ['Opportunity'], false),
      lookup('ContactId', ['Contact'], false),
    ],
  },
  Case: {
    keyPrefix: '500',
    fields: [text('Subject'), lookup('AccountId', ['Account']), lookup('ContactId', ['Contact'])],
  },
  Task: {
    keyPrefix: '00T',
    fields: [
      text('Subject'),
      lookup('WhoId', ['Contact', 'Lead']),
      lookup('WhatId', ['Account', 'Opportunity', 'Case']),
    ],
  },
  Event: {
    keyPrefix: '00U',
    fields: [text('Subject'), lookup('WhatId', ['Account', 'Opportunity', 'Case'])],
  },
  EventRelation: {
    keyPrefix: '0RE',
    fields: [
      lookup('EventId', ['Event'], false),
      lookup('RelationId', ['Contact', 'Lead', 'User'], false),
    ],
  },
};

/** The target: what it holds, which records it refuses, and what it was asked. */
interface Target {
  /** The ids it holds before the copy, by object: the source's own for a sandbox made from it. */
  holds: Record<string, string[]>;
  /** The records it refuses, by a value of theirs, with the refusal. */
  refuses: Record<string, string>;
  /** Rows a statement answers beside the ids held, by object. */
  rows: Record<string, Row[]>;
  soql: string[];
}
let target: Target;

const DUPLICATE = 'DUPLICATES_DETECTED: Use one of these records?';

/** Both orgs: the describes above, and a target answering reads by the ids it holds. */
function orgs(): void {
  mockGetConn.mockResolvedValue({
    describe: vi.fn(async (name: string) => ({
      name,
      recordTypeInfos: [],
      childRelationships: [],
      ...DESCRIBES[name],
    })),
    describeGlobal: vi.fn(async () => ({
      sobjects: Object.entries({ ...DESCRIBES, User: { keyPrefix: '005' } }).map(
        ([name, { keyPrefix }]) => ({ name, keyPrefix }),
      ),
    })),
    query: vi.fn(async (soql: string) => {
      target.soql.push(soql);
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      const asked = new Set([...soql.matchAll(/'([^']+)'/g)].map(([, id]) => id));
      const held = (target.holds[object] ?? []).filter((id) => asked.has(id));
      return {
        records: [...held.map((Id) => ({ Id })), ...(target.rows[object] ?? [])],
        done: true,
      };
    }),
    sobject: vi.fn(() => ({ update: vi.fn(async () => []) })),
    limitInfo: undefined,
  } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
}
const mockGetConn = vi.mocked(getJsforceConnection);

/** The rows sent to the target, by object. */
let sent: Record<string, Row[]>;

/**
 * An insert as an org answers it: a record is refused for the value the test
 * says, or for a lookup at a record the org holds under no such id.
 */
function targetTakes(source: Record<string, Row[]>): void {
  const created = new Set<string>();
  writer.insert.mockImplementation(async (name: string, records: Row[]) =>
    records.map((record) => {
      (sent[name] ??= []).push({ ...record });
      const why = Object.entries(target.refuses).find(([value]) =>
        Object.values(record).includes(value),
      )?.[1];
      if (why) return { success: false, errors: [why] };
      const lookups = (DESCRIBES[name].fields as Array<{ name: string; type: string }>).filter(
        ({ type }) => type === 'reference',
      );
      for (const field of lookups) {
        const id = record[field.name];
        if (typeof id !== 'string') continue;
        if (created.has(id) || Object.values(target.holds).some((ids) => ids.includes(id)))
          continue;
        return {
          success: false,
          errors: [
            'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: insufficient access rights on ' +
              `cross-reference id: ${id}`,
          ],
        };
      }
      const label = ['Name', 'LastName', 'Subject', 'Role'].find((f) => f in record);
      const read = source[name].find((row) =>
        label ? row[label] === record[label] : row['Id'] === INVITEE,
      );
      const id = inTarget(String(read?.['Id']));
      created.add(id);
      return { id, success: true, errors: [], created: true };
    }),
  );
}

function deps(): HandlerDeps {
  let ids = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn().mockReturnValue(undefined),
      set: vi.fn(),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++ids),
  };
}

const message = (type: string, payload: unknown): InboundRequest =>
  inboundRequest({ id: `msg-${type}`, type, timestamp: 0, payload } as BaseMessage);

/** Preview, then copy the objects of `source`, each read as it is given, and answer the results. */
async function copyOf(
  source: Record<string, Row[]>,
  read: (name: string) => Promise<Row[]> = async (name) => source[name] ?? [],
): Promise<CloneExecutionResult> {
  fetcher.fetchRecords.mockImplementation((_conn: unknown, name: string) => read(name));
  targetTakes(source);
  const orgsAsked = deps();
  const handler = new SeedCloneHandler(orgsAsked);
  const picked = {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objects: Object.keys(source).map((objectApiName) => ({ objectApiName })),
  };
  await handler.handle(message('seed:clone:preview', picked));
  target.soql = [];
  await handler.handle(
    message('seed:clone:execute', { ...picked, previewId: 'msg-seed:clone:preview' }),
  );
  const answers = vi
    .mocked(orgsAsked.broker.postToWebview)
    .mock.calls.map(([posted]) => posted as unknown as { type: string; payload: unknown });
  const answer = answers.find(({ type }) => type === 'seed:clone:execute:response');
  if (!answer) throw new Error(JSON.stringify(answers.at(-1)));
  return answer.payload as CloneExecutionResult;
}

const ofObject = (result: CloneExecutionResult, name: string) =>
  result.objectResults.find(({ objectApiName }) => objectApiName === name);

describe('SeedCloneHandler — a record whose parent did not go in', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sent = {};
    target = { holds: {}, refuses: {}, rows: {}, soql: [] };
    fetcher.countRecords.mockResolvedValue(1);
    fetcher.fetchSample.mockResolvedValue([]);
    writer.update.mockImplementation(async (_name: string, records: Row[]) =>
      records.map(({ Id }) => ({ id: Id, success: true, errors: [] })),
    );
    orgs();
  });

  const ACCOUNTS = [
    { Id: ACME, Name: 'Acme' },
    { Id: GLOBEX, Name: 'Globex' },
  ];

  it('does not send the contacts of an account the target refused, and says whose they were', async () => {
    // Sent with the account's id as the source holds it, both were refused for
    // rights on a record the target never had: "cross-reference id: 001…".
    target.refuses = { Acme: DUPLICATE };

    const result = await copyOf({
      Account: ACCOUNTS,
      Contact: [
        { Id: DOE, LastName: 'Doe', AccountId: ACME },
        { Id: ROE, LastName: 'Roe', AccountId: GLOBEX },
      ],
    });

    expect(sent['Contact']).toEqual([{ LastName: 'Roe', AccountId: inTarget(GLOBEX) }]);
    expect(ofObject(result, 'Contact')).toMatchObject({
      sourceCount: 2,
      insertedCount: 1,
      failedCount: 1,
      errors: [
        {
          sourceId: DOE,
          message: expect.stringMatching(
            /^PARENT_REFUSED: the Account record its AccountId names was refused in this run/,
          ),
          parent: { objectApiName: 'Account', field: 'AccountId', sourceId: ACME, why: 'refused' },
        },
      ],
    });
    expect(result).toMatchObject({ status: 'partial', totalInserted: 2, totalFailed: 2 });
  });

  it("never puts a contact under the target's own account of the same id", async () => {
    // A sandbox made from the source holds the account under the source's id:
    // the contact went in under it, and nothing said so.
    target.refuses = { Acme: DUPLICATE };
    target.holds = { Account: [ACME, GLOBEX] };

    const result = await copyOf({
      Account: ACCOUNTS,
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
    });

    expect(sent['Contact']).toBeUndefined();
    expect(ofObject(result, 'Contact')).toMatchObject({ insertedCount: 0, failedCount: 1 });
  });

  it('holds back in turn what hangs from a record it held back', async () => {
    target.refuses = { Acme: DUPLICATE };
    target.holds = { Account: [ACME], Opportunity: [DEAL], Contact: [DOE] };

    const result = await copyOf({
      Account: ACCOUNTS,
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: GLOBEX }],
      Opportunity: [{ Id: DEAL, Name: 'Deal', AccountId: ACME }],
      OpportunityContactRole: [{ Id: ROLE, Role: 'Buyer', OpportunityId: DEAL, ContactId: DOE }],
    });

    expect(sent['Opportunity']).toBeUndefined();
    expect(sent['OpportunityContactRole']).toBeUndefined();
    expect(ofObject(result, 'OpportunityContactRole')?.errors).toEqual([
      expect.objectContaining({
        sourceId: ROLE,
        parent: {
          objectApiName: 'Opportunity',
          field: 'OpportunityId',
          sourceId: DEAL,
          why: 'refused',
        },
      }),
    ]);
  });

  it('writes a lookup the record may go without empty, and counts it', async () => {
    target.refuses = { Doe: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: no Doe' };
    target.holds = { Contact: [DOE] };

    const result = await copyOf({
      Account: [ACCOUNTS[1]],
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: GLOBEX }],
      Case: [{ Id: CASE, Subject: 'Broken', AccountId: GLOBEX, ContactId: DOE }],
    });

    expect(sent['Case']).toEqual([{ Subject: 'Broken', AccountId: inTarget(GLOBEX) }]);
    expect(ofObject(result, 'Case')).toMatchObject({
      insertedCount: 1,
      lookupsLeftEmpty: [{ field: 'ContactId', records: 1, why: 'notWritten' }],
    });
  });

  it('holds back the records of an object the copy could not read, and names it', async () => {
    target.holds = { Account: [ACME] };

    const result = await copyOf(
      { Account: ACCOUNTS, Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }] },
      async (name) => {
        if (name === 'Account') throw new Error('QUERY_TIMEOUT: too long');
        return [{ Id: DOE, LastName: 'Doe', AccountId: ACME }];
      },
    );

    expect(sent['Contact']).toBeUndefined();
    expect(ofObject(result, 'Contact')?.errors).toEqual([
      {
        sourceId: DOE,
        message: expect.stringMatching(/^PARENT_NOT_WRITTEN: .*could not read Account/),
        parent: { objectApiName: 'Account', field: 'AccountId', sourceId: ACME, why: 'unread' },
      },
    ]);
  });

  describe('a record outside the copy', () => {
    it('does not send a contact whose account the target does not hold, and says what to add', async () => {
      const result = await copyOf({
        Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ELSEWHERE }],
      });

      expect(sent['Contact']).toBeUndefined();
      expect(ofObject(result, 'Contact')?.errors).toEqual([
        {
          sourceId: DOE,
          message: expect.stringMatching(/^PARENT_OUTSIDE_RUN: /),
          parent: {
            objectApiName: 'Account',
            field: 'AccountId',
            sourceId: ELSEWHERE,
            why: 'outside',
          },
        },
      ]);
    });

    it('leaves a lookup the record may go without empty when the target does not hold it', async () => {
      target.holds = { Account: [GLOBEX] };

      const result = await copyOf({
        Contact: [{ Id: DOE, LastName: 'Doe', AccountId: GLOBEX, Broker__c: ELSEWHERE }],
      });

      expect(sent['Contact']).toEqual([{ LastName: 'Doe', AccountId: GLOBEX }]);
      expect(ofObject(result, 'Contact')).toMatchObject({
        insertedCount: 1,
        lookupsLeftEmpty: [{ field: 'Broker__c', records: 1, why: 'notInTarget' }],
        lookupsUnderSameId: [{ field: 'AccountId', records: 1 }],
      });
      // Each id asked once, of its object.
      expect(target.soql.filter((soql) => soql.includes('FROM Account'))).toHaveLength(1);
    });

    it('says the records it tied to one the target holds under the same id', async () => {
      target.holds = { Account: [ELSEWHERE] };

      const result = await copyOf({
        Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ELSEWHERE }],
      });

      expect(sent['Contact']).toEqual([{ LastName: 'Doe', AccountId: ELSEWHERE }]);
      const contacts = ofObject(result, 'Contact');
      expect(contacts?.lookupsUnderSameId).toEqual([{ field: 'AccountId', records: 1 }]);
      expect(contacts?.lookupsLeftEmpty).toBeUndefined();
      expect(result.status).toBe('success');
    });

    it('asks of the object the id is of for a lookup that may name several', async () => {
      target.holds = { Opportunity: [DEAL] };

      const result = await copyOf({
        Task: [
          { Id: CALL, Subject: 'Call', WhatId: DEAL, WhoId: DOE },
          { Id: VISIT, Subject: 'Visit', WhatId: null, WhoId: ROE },
        ],
      });

      // The call stays with its opportunity; the visit had its contact alone.
      expect(sent['Task']).toEqual([{ Subject: 'Call', WhatId: DEAL }]);
      expect(ofObject(result, 'Task')).toMatchObject({
        insertedCount: 1,
        failedCount: 1,
        lookupsLeftEmpty: [{ field: 'WhoId', records: 1, why: 'notInTarget' }],
        lookupsUnderSameId: [{ field: 'WhatId', records: 1 }],
        errors: [{ sourceId: VISIT, parent: { objectApiName: 'Contact', field: 'WhoId' } }],
      });
      expect(target.soql.some((soql) => soql.includes('FROM Account'))).toBe(false);
    });

    it('sends the lookup as read when the target will not say what it holds', async () => {
      const connection = await mockGetConn('tgt-org', {} as never, {} as never);
      vi.mocked(
        (connection as unknown as { query: () => Promise<unknown> }).query,
      ).mockRejectedValue(new Error('INVALID_TYPE: Account is not supported'));

      const result = await copyOf({
        Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ELSEWHERE }],
      });

      expect(sent['Contact']).toEqual([{ LastName: 'Doe', AccountId: ELSEWHERE }]);
      expect(ofObject(result, 'Contact')?.errors[0].message).toContain('INSUFFICIENT_ACCESS');
    });
  });

  it('says on the preview which objects name records it does not read', async () => {
    const posted = deps();
    const handler = new SeedCloneHandler(posted);
    await handler.handle(
      message('seed:clone:preview', {
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        objects: [{ objectApiName: 'Account' }, { objectApiName: 'Case' }],
      }),
    );

    // The case names a contact, the accounts one another.
    expect(posted.broker.postToWebview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'seed:clone:preview:response',
        payload: expect.objectContaining({ namesOthers: ['Case'] }),
      }),
    );
  });

  it("never takes the target's own relation for that of an event it did not write", async () => {
    // Asked by the source's ids, a sandbox made from it answered with its own
    // relation, which the copy linked and gave the source's answer.
    target.refuses = { Meeting: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: no meeting' };
    target.holds = { Event: [MEETING], Contact: [DOE] };
    target.rows = {
      EventRelation: [{ Id: '0REFk00000OwNeDIAV', EventId: MEETING, RelationId: DOE }],
    };

    const result = await copyOf({
      Event: [{ Id: MEETING, Subject: 'Meeting' }],
      EventRelation: [{ Id: INVITEE, EventId: MEETING, RelationId: DOE }],
    });

    expect(ofObject(result, 'EventRelation')).toMatchObject({
      insertedCount: 0,
      linkedCount: 0,
      failedCount: 1,
    });
    expect(writer.update).not.toHaveBeenCalled();
  });
});
