/**
 * A Seed clone of objects whose lookups point both ways, and of an object that
 * points at itself, through the real insert order: the lookups that point
 * forward go in empty and are filled by the second pass.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNoteWords, type BaseMessage } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { BulkDataWriter } from '../../modules/sync/BulkDataWriter.js';
import type { OperationOutcome } from '../../modules/sync/DataSync.js';
import { callsOutIn } from '../../modules/sync/callsOut.js';
import {
  SEED_RUNS_DIR,
  nodeSeedRunCreations,
  type SeedRunCreations,
} from '../../modules/seed/SeedRunCreations.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/** The records written to the target org. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  limitSmallerCallsBy: vi.fn(),
  limitCost: vi.fn(),
}));
/** The updates the second pass sends the target: object, records, options. */
const targetUpdate = vi.hoisted(() => vi.fn());
const fetcher = vi.hoisted(() => ({
  fetchRecords: vi.fn(),
  countRecords: vi.fn(),
  countByRecordType: vi.fn(),
  fetchSample: vi.fn(),
  fetchColumns: vi.fn(async () => []),
  /** The describe the fetcher reads the source by: the org's own. */
  describe: vi.fn((conn: { describe: (name: string) => Promise<unknown> }, name: string) =>
    conn.describe(name),
  ),
}));

vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  // What a clone keeps of each call reads the writer's own `createdIds`.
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
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/** Fake ids: accounts and contacts of the source, and what the target gave them. */
const ACME = '001Fk00000AcMeAIAV';
const GLOBEX = '001Fk00000GlObXIAV';
const INITECH = '001Fk00000InItCIAV';
const DOE = '003Fk00000DoEjOIAV';
const SMITH = '003Fk00000SmItHIAV';
/** A contact the clone does not read. */
const ELSEWHERE_CONTACT = '003Fk00000ElSeWIAV';
/** An account the clone does not read. */
const ELSEWHERE_ACCOUNT = '001Fk00000ElSeWIAV';

/** The target's id of a record the clone wrote: its source id, marked. */
const inTarget = (sourceId: string): string => `${sourceId.slice(0, 12)}TGT`;

/** The records a read of the target names, each of the fields asked empty. */
const asTheClonesLeftThem = (soql: string): Array<{ Id: string }> =>
  [...(/WHERE Id IN \(([^)]*)\)/.exec(soql)?.[1] ?? '').matchAll(/'(\w+)'/g)].map(([, Id]) => ({
    Id,
  }));

/** A lookup as a real describe gives it: optional, and set on create and on update. */
function lookup(name: string, referenceTo: string, nillable = true) {
  return {
    name,
    type: 'reference',
    referenceTo: [referenceTo],
    nillable,
    createable: true,
    updateable: true,
  };
}

/**
 * The describes of an account whose key contact is a custom lookup, and of a
 * contact under its account: each may be left empty unless told otherwise.
 */
function orgWithAccountsAndContacts(
  required: { keyContact?: boolean; account?: boolean } = {},
  /** The record types of a contact, open to the user or not, in both orgs alike. */
  contactTypes: ReadonlyArray<{ recordTypeId: string; name: string; available: boolean }> = [],
) {
  const fields: Record<string, unknown[]> = {
    Account: [
      { name: 'Name', type: 'string', createable: true, updateable: true },
      lookup('ParentId', 'Account'),
      lookup('Key_Contact__c', 'Contact', !required.keyContact),
    ],
    Contact: [
      { name: 'LastName', type: 'string', createable: true, updateable: true },
      lookup('AccountId', 'Account', !required.account),
      lookup('ReportsToId', 'Contact'),
      ...(contactTypes.length > 0
        ? [{ name: 'RecordTypeId', type: 'reference', createable: true }]
        : []),
    ],
  };
  mockGetConn.mockResolvedValue({
    describe: vi.fn(async (name: string) => ({
      keyPrefix: name === 'Account' ? '001' : '003',
      fields: fields[name] ?? [],
      recordTypeInfos:
        name === 'Contact'
          ? contactTypes.map((type) => ({
              ...type,
              developerName: type.name,
              active: true,
              master: false,
            }))
          : [],
    })),
    query: vi.fn(async (soql: string) => ({ records: asTheClonesLeftThem(soql), done: true })),
    sobject: vi.fn((name: string) => ({
      update: (records: unknown[], options: unknown) => targetUpdate(name, records, options),
    })),
    limitInfo: undefined,
  } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
}

/**
 * How the second pass sends its updates: as Forge sends its own, duplicate
 * rules waived and the target's assignment rules off.
 */
const SENT_AS_FORGE_SENDS = {
  allowRecursive: true,
  headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true', 'Sforce-Auto-Assign': 'FALSE' },
};

/** The source rows, per object. */
function sourceRows(rows: Record<string, Array<Record<string, unknown>>>): void {
  fetcher.fetchRecords.mockImplementation(async (_conn: unknown, name: string) => rows[name] ?? []);
}

function buildMsg(type: string, payload?: unknown, id = `msg-${type}`): InboundRequest {
  return inboundRequest({
    id,
    type,
    timestamp: Date.now(),
    payload,
  } as BaseMessage);
}

/** The id a preview is asked under, which the run that follows it names. */
const PREVIEW_ID = 'msg-seed:clone:preview';

/** The run of `picked` as the page sends it: naming the preview it follows. */
function runOf(picked: Record<string, unknown>): InboundRequest {
  return buildMsg('seed:clone:execute', { ...picked, previewId: PREVIEW_ID });
}

/** Contacts and accounts, picked on the page in that order: the order is the clone's to decide. */
const ACCOUNTS_AND_CONTACTS = {
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  objects: [{ objectApiName: 'Contact' }, { objectApiName: 'Account' }],
};

function createMockDeps(): HandlerDeps {
  let idCounter = 0;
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
      // What a bare connection leaves unread of the org's automation is asked.
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/** All messages of one type posted to the webview, in emission order. */
function posted(deps: HandlerDeps, type: string): Array<BaseMessage & { payload: never }> {
  return vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map((call) => call[0] as BaseMessage & { payload: never })
    .filter((msg) => msg.type === type);
}

describe('SeedCloneHandler — the second pass', () => {
  let deps: HandlerDeps;
  let handler: SeedCloneHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
    handler = new SeedCloneHandler(deps);
    // Every record taken; the ids it gets are given by `targetGivesIds`.
    writer.insert.mockImplementation(async (_name: string, records: unknown[]) =>
      records.map(() => ({ success: true, errors: [] })),
    );
    targetUpdate.mockImplementation(async (_name: string, records: Array<{ Id: string }>) =>
      records.map((record) => ({ id: record.Id, success: true, errors: [] })),
    );
    fetcher.countRecords.mockResolvedValue(0);
    fetcher.countByRecordType.mockResolvedValue(new Map());
    fetcher.fetchSample.mockResolvedValue([]);
  });

  /**
   * Answer the preview of `picked` under the describes the orgs give now, as
   * the page asks for one before any run, which names it (`runOf`). What it
   * posted is forgotten: a test reads what its run posts.
   */
  async function previewed(picked: Record<string, unknown>): Promise<void> {
    await handler.handle(buildMsg('seed:clone:preview', picked));
    expect(posted(deps, 'seed:clone:preview:response')).toHaveLength(1);
    vi.mocked(deps.broker.postToWebview).mockClear();
  }

  /** Insert answers giving each source row its marked id, in the order read. */
  function targetGivesIds(rows: Record<string, Array<Record<string, unknown>>>): void {
    writer.insert.mockImplementation(async (name: string, records: unknown[]) =>
      records.map((_, index) => ({
        id: inTarget(String(rows[name]?.[index]?.['Id'])),
        success: true,
        errors: [],
      })),
    );
  }

  it('writes the accounts without their key contact and fills it in once the contacts are in', async () => {
    // An account's key contact against a contact's account: the preview and
    // the clone stopped on "Cycle detected among objects: Account, Contact".
    orgWithAccountsAndContacts();
    const rows = {
      Account: [{ Id: ACME, Name: 'Acme', Key_Contact__c: DOE }],
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
    };
    sourceRows(rows);
    targetGivesIds(rows);

    await previewed(ACCOUNTS_AND_CONTACTS);
    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    expect(writer.insert.mock.calls.map(([name, records]) => [name, records])).toEqual([
      ['Account', [{ Name: 'Acme' }]],
      ['Contact', [{ LastName: 'Doe', AccountId: inTarget(ACME) }]],
    ]);
    expect(targetUpdate.mock.calls).toEqual([
      ['Account', [{ Id: inTarget(ACME), Key_Contact__c: inTarget(DOE) }], SENT_AS_FORGE_SENDS],
    ]);
    const [response] = posted(deps, 'seed:clone:execute:response');
    expect(response.payload as unknown).toMatchObject({
      status: 'success',
      totalInserted: 2,
      secondPass: { owed: 1, filled: 1, samples: [] },
    });
    // Said as Forge says its own second pass.
    expect(
      posted(deps, 'operation:progress').map(
        (m) => (m.payload as { currentStep: string }).currentStep,
      ),
    ).toContain('Pass 2 (cycle FK update): 1/1 resolved');
  });

  describe('while a colleague works in the target', () => {
    const THE_COPY = '005000000000001AAA';
    const COLLEAGUE = '005000000000002AAA';
    /** The contact the colleague names, and when each account went in and was last changed. */
    const THEIR_CONTACT = '003000000000099TGT';
    const WENT_IN = '2026-12-30T10:00:00.000+0000';
    const CHANGED = '2026-12-30T10:00:20.000+0000';
    const rows = {
      Account: [
        { Id: ACME, Name: 'Acme', Key_Contact__c: DOE },
        { Id: GLOBEX, Name: 'Globex', Key_Contact__c: SMITH },
      ],
      Contact: [
        { Id: DOE, LastName: 'Doe', AccountId: ACME },
        { Id: SMITH, LastName: 'Smith', AccountId: GLOBEX },
      ],
    };

    /** The accounts of the target as it dates them, `changed` by the colleague before the second pass. */
    async function copiedOver(changed: Record<string, Record<string, unknown>>): Promise<void> {
      orgWithAccountsAndContacts();
      const connection = await mockGetConn('tgt-org', {} as never, {} as never);
      Object.assign(connection, {
        soap: { getServerTimestamp: async () => ({ timestamp: '2026-12-30T10:01:00.000Z' }) },
        query: vi.fn(async (soql: string) => ({
          records: asTheClonesLeftThem(soql).map(({ Id }) => ({
            Id,
            CreatedDate: WENT_IN,
            CreatedById: THE_COPY,
            LastModifiedDate: changed[Id] ? CHANGED : WENT_IN,
            LastModifiedById: changed[Id] ? COLLEAGUE : THE_COPY,
            ...changed[Id],
          })),
          done: true,
        })),
      });
      sourceRows(rows);
      targetGivesIds(rows);
      await previewed(ACCOUNTS_AND_CONTACTS);
      await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));
    }
    /** The update of `sent` accounts, held to the last change the target dates of them. */
    const heldTo = (sent: Array<Record<string, unknown>>, at: string) => [
      'Account',
      sent,
      {
        ...SENT_AS_FORGE_SENDS,
        headers: { ...SENT_AS_FORGE_SENDS.headers, 'If-Unmodified-Since': at },
      },
    ];

    it('leaves the key contact they gave an account, names it, and gives the other its own', async () => {
      await copiedOver({ [inTarget(ACME)]: { Key_Contact__c: THEIR_CONTACT } });

      expect(targetUpdate.mock.calls).toEqual([
        heldTo(
          [{ Id: inTarget(GLOBEX), Key_Contact__c: inTarget(SMITH) }],
          'Wed, 30 Dec 2026 10:00:00 GMT',
        ),
      ]);
      const [response] = posted(deps, 'seed:clone:execute:response');
      expect(response.payload as unknown).toMatchObject({
        status: 'success',
        // One is owed, and filled in: theirs is counted in neither.
        secondPass: { owed: 1, filled: 1, samples: [] },
        valuesSetSince: [
          {
            objectApiName: 'Account',
            field: 'Key_Contact__c',
            count: 1,
            recordIds: [inTarget(ACME)],
          },
        ],
      });
    });

    it('names it alone when the clone is stopped during its last call: no lookup is left to set', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      targetUpdate.mockImplementation(async (_name: string, records: Array<{ Id: string }>) => {
        registry.abort('msg-seed:clone:execute');
        return records.map((record) => ({ id: record.Id, success: true, errors: [] }));
      });

      await copiedOver({ [inTarget(ACME)]: { Key_Contact__c: THEIR_CONTACT } });

      const [response] = posted(deps, 'seed:clone:execute:response');
      expect(response.payload as unknown).toMatchObject({
        cancelled: true,
        secondPass: { owed: 1, filled: 1 },
        valuesSetSince: [{ field: 'Key_Contact__c', recordIds: [inTarget(ACME)] }],
      });
      expect((response.payload as { secondPass: object }).secondPass).not.toHaveProperty(
        'leftEmpty',
      );
    });

    it('gives both theirs when they changed another field, no change after the read written over', async () => {
      await copiedOver({ [inTarget(ACME)]: { Name: 'Acme France' } });

      expect(targetUpdate.mock.calls).toEqual([
        heldTo(
          [
            { Id: inTarget(ACME), Key_Contact__c: inTarget(DOE) },
            { Id: inTarget(GLOBEX), Key_Contact__c: inTarget(SMITH) },
          ],
          'Wed, 30 Dec 2026 10:00:20 GMT',
        ),
      ]);
      const [response] = posted(deps, 'seed:clone:execute:response');
      expect(response.payload as unknown).toMatchObject({
        secondPass: { owed: 2, filled: 2, samples: [] },
      });
      expect(response.payload as unknown).not.toHaveProperty('valuesSetSince');
    });
  });

  it("fills in an account's parent once it is in, and sends as read one outside the clone the target holds", async () => {
    // Written in one insert, a child named its parent's source id: refused,
    // or tied to a record the target held under that id.
    orgWithAccountsAndContacts();
    const connection = await mockGetConn('tgt-org', {} as never, {} as never);
    Object.assign(connection, {
      query: vi.fn(async (soql: string) => ({
        records: soql.includes(ELSEWHERE_ACCOUNT) ? [{ Id: ELSEWHERE_ACCOUNT }] : [],
        done: true,
      })),
    });
    const rows = {
      Account: [
        { Id: ACME, Name: 'Acme', ParentId: null },
        { Id: GLOBEX, Name: 'Globex', ParentId: ACME },
        { Id: INITECH, Name: 'Initech', ParentId: ELSEWHERE_ACCOUNT },
      ],
    };
    sourceRows(rows);
    targetGivesIds(rows);

    const accounts = { ...ACCOUNTS_AND_CONTACTS, objects: [{ objectApiName: 'Account' }] };
    await previewed(accounts);
    await handler.handle(runOf(accounts));

    expect(writer.insert).toHaveBeenCalledWith(
      'Account',
      [
        { Name: 'Acme', ParentId: null },
        { Name: 'Globex' },
        { Name: 'Initech', ParentId: ELSEWHERE_ACCOUNT },
      ],
      200,
      expect.anything(),
    );
    expect(targetUpdate.mock.calls).toEqual([
      ['Account', [{ Id: inTarget(GLOBEX), ParentId: inTarget(ACME) }], SENT_AS_FORGE_SENDS],
    ]);
    const [response] = posted(deps, 'seed:clone:execute:response');
    expect(response.payload as unknown).toMatchObject({
      secondPass: { owed: 1, filled: 1, samples: [] },
    });
  });

  it('says which lookups the second pass could not fill, and why', async () => {
    orgWithAccountsAndContacts();
    const rows = {
      Account: [
        { Id: ACME, Name: 'Acme', Key_Contact__c: DOE },
        { Id: GLOBEX, Name: 'Globex', Key_Contact__c: ELSEWHERE_CONTACT },
      ],
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
    };
    sourceRows(rows);
    targetGivesIds(rows);
    targetUpdate.mockResolvedValue([
      {
        success: false,
        errors: [
          {
            statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION',
            message: 'Value does not match filter criteria.',
            fields: ['Key_Contact__c'],
          },
        ],
      },
    ]);

    await previewed(ACCOUNTS_AND_CONTACTS);
    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    // Only what can be filled is sent.
    expect(targetUpdate.mock.calls).toEqual([
      ['Account', [{ Id: inTarget(ACME), Key_Contact__c: inTarget(DOE) }], SENT_AS_FORGE_SENDS],
    ]);
    const [response] = posted(deps, 'seed:clone:execute:response');
    expect(response.payload as unknown).toMatchObject({
      // Every record went in, but two lookups stay empty: the clone did not
      // finish what it was for, and the history and Live Ops say so.
      status: 'partial',
      totalInserted: 3,
      secondPass: {
        owed: 2,
        filled: 0,
        samples: [
          {
            record: `Id=${inTarget(ACME)} Key_Contact__c=${inTarget(DOE)}`,
            // The field the refusal named, after its code and message.
            messages: [
              'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not match filter criteria. [Key_Contact__c]',
            ],
          },
          {
            record: `Account source=${GLOBEX} target=${inTarget(GLOBEX)} Key_Contact__c=<source ${ELSEWHERE_CONTACT}>`,
            messages: [
              `Cycle FK 'Key_Contact__c' could not be resolved — referenced parent (source ${ELSEWHERE_CONTACT}) was not cloned`,
            ],
          },
        ],
      },
    });
    expect(posted(deps, 'operation:completed')[0].payload as unknown).toMatchObject({
      result: { status: 'partial' },
    });
  });

  it('names the record a lookup is left empty at, and what the target refused it with', async () => {
    // It said that a cycle could not be resolved, of a contact the same
    // result listed as refused.
    orgWithAccountsAndContacts();
    const rows = {
      Account: [{ Id: ACME, Name: 'Acme', Key_Contact__c: DOE }],
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
    };
    const refusal = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A phone is asked of a contact.';
    sourceRows(rows);
    writer.insert.mockImplementation(async (name: string) =>
      name === 'Contact'
        ? [{ success: false, errors: [refusal] }]
        : [{ id: inTarget(ACME), success: true, errors: [] }],
    );

    await previewed(ACCOUNTS_AND_CONTACTS);
    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    expect(targetUpdate).not.toHaveBeenCalled();
    const [response] = posted(deps, 'seed:clone:execute:response');
    expect(response.payload as unknown).toMatchObject({
      status: 'partial',
      secondPass: {
        owed: 1,
        filled: 0,
        samples: [
          {
            record: `Account source=${ACME} target=${inTarget(ACME)} Key_Contact__c=<source ${DOE}>`,
            messages: [
              `Lookup 'Key_Contact__c' left empty: the Contact it points at (source ${DOE}) was not written by this run.`,
              `Contact ${DOE}: ${refusal}`,
            ],
          },
        ],
      },
    });
  });

  it('names what kept a contact out with its refused account, in words the panel knows', async () => {
    orgWithAccountsAndContacts({ account: true });
    const rows = {
      Account: [
        { Id: ACME, Name: 'Acme' },
        { Id: GLOBEX, Name: 'Globex', Key_Contact__c: DOE },
      ],
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
    };
    sourceRows(rows);
    writer.insert.mockImplementation(async (name: string, records: Array<{ Name?: string }>) =>
      records.map(({ Name }) =>
        name === 'Account' && Name === 'Acme'
          ? { success: false, errors: ['DUPLICATES_DETECTED: Use one of these records?'] }
          : { id: inTarget(GLOBEX), success: true, errors: [] },
      ),
    );

    await previewed(ACCOUNTS_AND_CONTACTS);
    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    const [response] = posted(deps, 'seed:clone:execute:response');
    const { secondPass } = response.payload as {
      secondPass: { samples: Array<{ messages: string[] }> };
    };
    const [messages] = secondPass.samples.map((sample) => sample.messages);
    const named = { parent: 'Account', field: 'AccountId' };
    expect(messages.map((line) => runNoteWords(line))).toEqual([
      {
        before: '',
        words: [
          {
            key: 'runNotes.forge.lookup.notWritten',
            params: { field: 'Key_Contact__c', id: DOE, apiName: 'Contact' },
          },
        ],
        after: '',
      },
      {
        before: `Contact ${DOE}: PARENT_REFUSED: `,
        words: [
          { key: 'runNotes.parent.refused', params: named },
          { key: 'runNotes.parent.without', params: named },
        ],
        after: ' [AccountId]',
      },
    ]);
  });

  it('gives as the reason the record type that held a whole object back, whichever of its records the lookup names', async () => {
    const closed = { recordTypeId: '012Fk00000PaRtNIAV', name: 'Partner', available: false };
    const open = { recordTypeId: '012Fk00000ReTaIIAV', name: 'Retail', available: true };
    orgWithAccountsAndContacts({}, [closed, open]);
    const rows = {
      Account: [
        { Id: ACME, Name: 'Acme', Key_Contact__c: ELSEWHERE_CONTACT },
        { Id: GLOBEX, Name: 'Globex', Key_Contact__c: SMITH },
      ],
      Contact: [
        { Id: DOE, LastName: 'Doe', RecordTypeId: closed.recordTypeId },
        // The second of its type, which no error of the object names, and one of a type that is open.
        { Id: ELSEWHERE_CONTACT, LastName: 'Roe', RecordTypeId: closed.recordTypeId },
        { Id: SMITH, LastName: 'Smith', RecordTypeId: open.recordTypeId },
      ],
    };
    sourceRows(rows);
    targetGivesIds(rows);

    await previewed(ACCOUNTS_AND_CONTACTS);
    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    const [response] = posted(deps, 'seed:clone:execute:response');
    const { objectResults, secondPass } = response.payload as {
      objectResults: Array<{ objectApiName: string; errors: Array<{ message: string }> }>;
      secondPass: { samples: Array<{ messages: string[] }> };
    };
    const [held] = objectResults.find(({ objectApiName }) => objectApiName === 'Contact')!.errors;
    expect(held.message).toMatch(/^RECORD_TYPE_UNAVAILABLE: /);
    expect(secondPass.samples.map(({ messages }) => messages[1])).toEqual([
      `Contact ${ELSEWHERE_CONTACT}: ${held.message}`,
      `Contact ${SMITH}: ${held.message}`,
    ]);
  });

  it('owes nothing for a record the target already held', async () => {
    // Linked to, never written to: its key contact stays the target's.
    orgWithAccountsAndContacts();
    const rows = {
      Account: [{ Id: ACME, Name: 'Acme', Key_Contact__c: DOE }],
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
    };
    sourceRows(rows);
    writer.insert.mockImplementation(async (name: string) =>
      name === 'Account'
        ? [{ success: false, errors: ['DUPLICATE_VALUE'], existingId: '001Fk00000HeLdAIAV' }]
        : [{ id: inTarget(DOE), success: true, errors: [] }],
    );

    await previewed(ACCOUNTS_AND_CONTACTS);
    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    expect(targetUpdate).not.toHaveBeenCalled();
    const [response] = posted(deps, 'seed:clone:execute:response');
    expect(response.payload as unknown).not.toHaveProperty('secondPass');
  });

  it('fills in nothing after a cancel, and says how many lookups it left empty, and why', async () => {
    // Cancelled before its second pass, a clone said it had filled none of
    // the lookups it owed and gave no reason: it read as one whose updates
    // the target had all refused.
    const registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);
    orgWithAccountsAndContacts();
    const rows = {
      Account: [{ Id: ACME, Name: 'Acme', Key_Contact__c: DOE }],
      Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
    };
    sourceRows(rows);
    writer.insert.mockImplementation(async (name: string) => {
      if (name === 'Contact') registry.abort('msg-seed:clone:execute');
      return [{ id: inTarget(name === 'Account' ? ACME : DOE), success: true, errors: [] }];
    });

    await previewed(ACCOUNTS_AND_CONTACTS);
    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    expect(targetUpdate).not.toHaveBeenCalled();
    const [response] = posted(deps, 'seed:clone:execute:response');
    expect(response.payload as unknown).toMatchObject({
      cancelled: true,
      // Said as the pass says it when a cancel stops it partway.
      secondPass: {
        owed: 1,
        filled: 0,
        cancelledBefore: true,
        samples: [
          {
            record: 'Account: 1 lookup not sent',
            messages: ['The run was cancelled before they were filled in: they stay empty.'],
          },
        ],
        // Named by its field, for the page to say what stays empty.
        leftEmpty: [{ objectApiName: 'Account', field: 'Key_Contact__c', records: 1 }],
      },
    });
  });

  it('stops the second pass between two calls when the clone is cancelled, and says what it filled and what it left', async () => {
    // Cancelled during the pass, the clone went on filling lookups in the
    // target until the last one, and ended as a clone nobody had cancelled.
    const registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);
    orgWithAccountsAndContacts();
    /** A fake account id whose first twelve characters tell it apart. */
    const account = (n: number): string => `001Fk${String(n).padStart(7, '0')}PaReIA`;
    // Each account under the one before: 249 parents to fill, in two calls.
    const rows = {
      Account: Array.from({ length: 250 }, (_, n) => ({
        Id: account(n),
        Name: `Account ${n}`,
        ParentId: n === 0 ? null : account(n - 1),
      })),
    };
    sourceRows(rows);
    targetGivesIds(rows);
    targetUpdate.mockImplementation(async (_name: string, records: Array<{ Id: string }>) => {
      registry.abort('msg-seed:clone:execute');
      return records.map((record) => ({ id: record.Id, success: true, errors: [] }));
    });

    const accounts = { ...ACCOUNTS_AND_CONTACTS, objects: [{ objectApiName: 'Account' }] };
    await previewed(accounts);
    await handler.handle(runOf(accounts));

    expect(targetUpdate).toHaveBeenCalledTimes(1);
    const [response] = posted(deps, 'seed:clone:execute:response');
    expect(response.payload as unknown).toMatchObject({
      status: 'partial',
      cancelled: true,
      totalInserted: 250,
      secondPass: {
        owed: 249,
        filled: 200,
        samples: [
          {
            record: 'Account: 49 lookups not sent',
            messages: ['The run was cancelled before they were filled in: they stay empty.'],
          },
        ],
        leftEmpty: [{ objectApiName: 'Account', field: 'ParentId', records: 49 }],
      },
    });
    expect(posted(deps, 'operation:completed')[0].payload as unknown).toMatchObject({
      result: { aborted: true },
    });
  });

  it('stops before writing anything at a cycle of lookups that must be set at insert', async () => {
    // Previewed before the two lookups were made required: the run reads
    // both orgs again, and stops on what it finds there.
    orgWithAccountsAndContacts();
    await previewed(ACCOUNTS_AND_CONTACTS);
    orgWithAccountsAndContacts({ keyContact: true, account: true });

    await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

    expect(writer.insert).not.toHaveBeenCalled();
    expect(posted(deps, 'operation:failed')[0].payload as unknown).toMatchObject({
      error:
        'Cycle detected among objects: Account, Contact. Contact.AccountId and ' +
        'Account.Key_Contact__c must be set when the record is created, so no object of ' +
        'the cycle can be written first.',
    });
  });

  it('previews the order and the lookups the second pass fills, in the order their objects are written', async () => {
    orgWithAccountsAndContacts();
    fetcher.countRecords.mockResolvedValue(2);
    fetcher.fetchSample.mockResolvedValue([]);

    await handler.handle(buildMsg('seed:clone:preview', ACCOUNTS_AND_CONTACTS));

    expect(posted(deps, 'seed:clone:error')).toEqual([]);
    const [response] = posted(deps, 'seed:clone:preview:response');
    expect(response.payload as unknown).toMatchObject({
      insertOrder: ['Account', 'Contact'],
      filledAfterInsert: [
        { objectApiName: 'Account', field: 'ParentId', referenceTo: 'Account' },
        { objectApiName: 'Account', field: 'Key_Contact__c', referenceTo: 'Contact' },
        { objectApiName: 'Contact', field: 'ReportsToId', referenceTo: 'Contact' },
      ],
    });
  });

  it('lists as a dependency only a lookup the clone writes', async () => {
    // A feed item names its best comment through a lookup the platform sets
    // itself: the clone never writes it, and it is not what orders the feed.
    mockGetConn.mockResolvedValue({
      describe: vi.fn(async (name: string) => ({
        fields:
          name === 'FeedComment'
            ? [
                {
                  name: 'FeedItemId',
                  type: 'reference',
                  referenceTo: ['FeedItem'],
                  nillable: false,
                  createable: true,
                },
              ]
            : [
                {
                  name: 'BestCommentId',
                  type: 'reference',
                  referenceTo: ['FeedComment'],
                  nillable: true,
                  createable: false,
                },
              ],
      })),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    fetcher.countRecords.mockResolvedValue(3);
    fetcher.fetchSample.mockResolvedValue([]);

    await handler.handle(
      buildMsg('seed:clone:preview', {
        ...ACCOUNTS_AND_CONTACTS,
        objects: [{ objectApiName: 'FeedItem' }, { objectApiName: 'FeedComment' }],
      }),
    );

    const [response] = posted(deps, 'seed:clone:preview:response');
    expect(response.payload as unknown).toMatchObject({
      insertOrder: ['FeedItem', 'FeedComment'],
      objects: [
        { objectApiName: 'FeedItem', relationships: [] },
        {
          objectApiName: 'FeedComment',
          relationships: [{ field: 'FeedItemId', referenceTo: 'FeedItem' }],
        },
      ],
    });
  });

  describe('a source and a target that describe the objects differently', () => {
    const NAME = { name: 'Name', type: 'string', createable: true, updateable: true };
    const LAST_NAME = { name: 'LastName', type: 'string', createable: true, updateable: true };

    /** A describe per object, or what the org answers when it has no such object. */
    type Describes = Record<string, unknown[] | Error>;

    /** Each org's connection answers with its own describes. */
    function twoOrgs(source: Describes, target: Describes): void {
      const connectionTo = (describes: Describes) => ({
        describe: vi.fn(async (name: string) => {
          const fields = describes[name] ?? [];
          if (fields instanceof Error) throw fields;
          return { keyPrefix: null, fields, recordTypeInfos: [] };
        }),
        sobject: vi.fn((name: string) => ({
          update: (records: unknown[], options: unknown) => targetUpdate(name, records, options),
        })),
        limitInfo: undefined,
      });
      const byOrg = new Map([
        [ACCOUNTS_AND_CONTACTS.sourceOrgId, connectionTo(source)],
        [ACCOUNTS_AND_CONTACTS.targetOrgId, connectionTo(target)],
      ]);
      mockGetConn.mockImplementation(
        async (orgId: string) =>
          byOrg.get(orgId) as unknown as Awaited<ReturnType<typeof getJsforceConnection>>,
      );
    }

    beforeEach(() => {
      fetcher.countRecords.mockResolvedValue(2);
      fetcher.fetchSample.mockResolvedValue([]);
    });

    it('previews the order, the dependencies and the second pass from the describe the run reads, and names the lookup only the source has', async () => {
      // A key contact the target was never given: read from the source's
      // describe, the preview put the accounts in a cycle with the contacts
      // and promised a second pass for it, and the run, which reads the
      // target's, left the field out of every record.
      twoOrgs(
        {
          Account: [NAME, lookup('ParentId', 'Account'), lookup('Key_Contact__c', 'Contact')],
          Contact: [LAST_NAME, lookup('AccountId', 'Account'), lookup('ReportsToId', 'Contact')],
        },
        {
          Account: [NAME, lookup('ParentId', 'Account')],
          Contact: [LAST_NAME, lookup('AccountId', 'Account'), lookup('ReportsToId', 'Contact')],
        },
      );

      await handler.handle(buildMsg('seed:clone:preview', ACCOUNTS_AND_CONTACTS));

      expect(posted(deps, 'seed:clone:error')).toEqual([]);
      const [response] = posted(deps, 'seed:clone:preview:response');
      expect(response.payload as unknown).toMatchObject({
        insertOrder: ['Account', 'Contact'],
        objects: [
          {
            objectApiName: 'Contact',
            relationships: [
              { field: 'AccountId', referenceTo: 'Account' },
              { field: 'ReportsToId', referenceTo: 'Contact' },
            ],
          },
          {
            objectApiName: 'Account',
            relationships: [{ field: 'ParentId', referenceTo: 'Account' }],
          },
        ],
        filledAfterInsert: [
          { objectApiName: 'Account', field: 'ParentId', referenceTo: 'Account' },
          { objectApiName: 'Contact', field: 'ReportsToId', referenceTo: 'Contact' },
        ],
        sourceOnlyLookups: [
          { objectApiName: 'Account', field: 'Key_Contact__c', referenceTo: 'Contact' },
        ],
      });
    });

    it('writes the objects in the order its preview showed when a lookup only the source has would have ordered them', async () => {
      // An invoice's account, deployed to the source alone: the preview put
      // the accounts first, and the run wrote the invoices first, as picked.
      const INVOICE = 'a01Fk00000InVoIIAV';
      const PICKED = {
        ...ACCOUNTS_AND_CONTACTS,
        objects: [{ objectApiName: 'Invoice__c' }, { objectApiName: 'Account' }],
      };
      twoOrgs(
        { Invoice__c: [NAME, lookup('Account__c', 'Account')], Account: [NAME] },
        { Invoice__c: [NAME], Account: [NAME] },
      );
      sourceRows({
        Invoice__c: [{ Id: INVOICE, Name: 'First invoice', Account__c: ACME }],
        Account: [{ Id: ACME, Name: 'Acme' }],
      });

      await handler.handle(buildMsg('seed:clone:preview', PICKED));
      await handler.handle(runOf(PICKED));

      const written = writer.insert.mock.calls.map(([name]) => name);
      expect(written).toEqual(['Invoice__c', 'Account']);
      const [preview] = posted(deps, 'seed:clone:preview:response');
      expect(preview.payload as unknown).toMatchObject({
        insertOrder: written,
        objects: [
          { objectApiName: 'Invoice__c', relationships: [] },
          { objectApiName: 'Account', relationships: [] },
        ],
        sourceOnlyLookups: [
          { objectApiName: 'Invoice__c', field: 'Account__c', referenceTo: 'Account' },
        ],
      });
      // The run leaves it out, as the preview said.
      const [response] = posted(deps, 'seed:clone:execute:response');
      expect(response.payload as unknown).toMatchObject({
        objectResults: [{ objectApiName: 'Invoice__c', fieldsNotInTarget: ['Account__c'] }, {}],
      });
    });

    it('says which object the target cannot describe, where the run would stop before writing anything', async () => {
      // Previewed from the source alone, an object the target lacks read as
      // ready to clone, and the run stopped on the target's answer, which
      // names no object.
      twoOrgs(
        { Invoice__c: [NAME], Account: [NAME] },
        {
          Invoice__c: new Error('NOT_FOUND: The requested resource does not exist'),
          Account: [NAME],
        },
      );

      await handler.handle(
        buildMsg('seed:clone:preview', {
          ...ACCOUNTS_AND_CONTACTS,
          objects: [{ objectApiName: 'Account' }, { objectApiName: 'Invoice__c' }],
        }),
      );

      // Said with the platform's NOT_FOUND alone, the preview of every object
      // failed with no way on: the page now says to untick it, or to deploy it.
      expect(posted(deps, 'seed:clone:preview:response')).toEqual([]);
      expect(posted(deps, 'seed:clone:error')[0].payload as unknown).toMatchObject({
        code: 'OBJECT_NOT_IN_TARGET',
        objectApiName: 'Invoice__c',
        message:
          'Invoice__c is not in the target org, or the user SandForge connects as there may not ' +
          'see it (NOT_FOUND: The requested resource does not exist): untick it to clone the ' +
          'others, or deploy it to the target first (Compare, Deploy from Diff) and give that ' +
          'user access to it.',
      });
    });

    it('names every object the target cannot describe in one refusal, not the first alone', async () => {
      // The preview stopped at the first: unticked or deployed, the next one
      // was refused the same way, one preview at a time, and its admin was
      // handed the objects one by one.
      const NOT_FOUND = new Error('NOT_FOUND: The requested resource does not exist');
      twoOrgs(
        { Invoice__c: [NAME], Account: [NAME], Receipt__c: [NAME] },
        { Invoice__c: NOT_FOUND, Account: [NAME], Receipt__c: NOT_FOUND },
      );

      await handler.handle(
        buildMsg('seed:clone:preview', {
          ...ACCOUNTS_AND_CONTACTS,
          objects: [
            { objectApiName: 'Invoice__c' },
            { objectApiName: 'Account' },
            { objectApiName: 'Receipt__c' },
          ],
        }),
      );

      expect(posted(deps, 'seed:clone:preview:response')).toEqual([]);
      expect(posted(deps, 'seed:clone:error')[0].payload as unknown).toMatchObject({
        code: 'OBJECT_NOT_IN_TARGET',
        objectApiName: 'Invoice__c',
        objectApiNames: ['Invoice__c', 'Receipt__c'],
        message:
          'Invoice__c and Receipt__c are not in the target org, or the user SandForge connects ' +
          'as there may not see them (NOT_FOUND: The requested resource does not exist): untick ' +
          'them to clone the others, or deploy them to the target first (Compare, Deploy from ' +
          'Diff) and give that user access to them.',
      });
    });

    it('orders the preview and the run by the lookups both orgs have: one only the target has orders nothing', async () => {
      // An invoice's account and the invoice it follows, deployed to the
      // target alone: the source has no value for either, and the target's
      // describe put the accounts first all the same, and the preview promised
      // a second pass for the previous invoice that the run never made.
      const INVOICE = 'a01Fk00000InVoIIAV';
      const PICKED = {
        ...ACCOUNTS_AND_CONTACTS,
        objects: [{ objectApiName: 'Invoice__c' }, { objectApiName: 'Account' }],
      };
      twoOrgs(
        { Invoice__c: [NAME], Account: [NAME] },
        {
          Invoice__c: [
            NAME,
            lookup('Account__c', 'Account'),
            lookup('Previous_Invoice__c', 'Invoice__c'),
          ],
          Account: [NAME],
        },
      );
      sourceRows({
        Invoice__c: [{ Id: INVOICE, Name: 'First invoice' }],
        Account: [{ Id: ACME, Name: 'Acme' }],
      });

      await handler.handle(buildMsg('seed:clone:preview', PICKED));
      await handler.handle(runOf(PICKED));

      const written = writer.insert.mock.calls.map(([name]) => name);
      expect(written).toEqual(['Invoice__c', 'Account']);
      const [preview] = posted(deps, 'seed:clone:preview:response');
      expect(preview.payload as unknown).toMatchObject({
        insertOrder: written,
        objects: [
          { objectApiName: 'Invoice__c', relationships: [] },
          { objectApiName: 'Account', relationships: [] },
        ],
      });
      expect(preview.payload).not.toHaveProperty('filledAfterInsert');
      expect(posted(deps, 'seed:clone:execute:response')[0].payload).not.toHaveProperty(
        'secondPass',
      );
    });

    it('orders by a lookup at an object only where both orgs let it name that object', async () => {
      // A task's what can name an invoice in the target alone: no task read
      // names one, and the tasks need not wait for the invoices.
      const PICKED = {
        ...ACCOUNTS_AND_CONTACTS,
        objects: [
          { objectApiName: 'Task' },
          { objectApiName: 'Account' },
          { objectApiName: 'Invoice__c' },
        ],
      };
      const what = (referenceTo: string[]) => ({ ...lookup('WhatId', 'Account'), referenceTo });
      twoOrgs(
        { Task: [what(['Account'])], Invoice__c: [NAME], Account: [NAME] },
        { Task: [what(['Account', 'Invoice__c'])], Invoice__c: [NAME], Account: [NAME] },
      );

      await handler.handle(buildMsg('seed:clone:preview', PICKED));

      const [preview] = posted(deps, 'seed:clone:preview:response');
      expect(preview.payload as unknown).toMatchObject({
        insertOrder: ['Account', 'Task', 'Invoice__c'],
        objects: [
          { objectApiName: 'Task', relationships: [{ field: 'WhatId', referenceTo: 'Account' }] },
          { objectApiName: 'Account', relationships: [] },
          { objectApiName: 'Invoice__c', relationships: [] },
        ],
      });
    });

    it('names the object the target cannot describe when the run stops on it, before writing anything', async () => {
      // The preview named it; the run stopped on the org's answer alone,
      // which names none. Previewed while the target still had the object:
      // the run describes both orgs again.
      const PICKED = {
        ...ACCOUNTS_AND_CONTACTS,
        objects: [{ objectApiName: 'Account' }, { objectApiName: 'Invoice__c' }],
      };
      twoOrgs({ Invoice__c: [NAME], Account: [NAME] }, { Invoice__c: [NAME], Account: [NAME] });
      await previewed(PICKED);
      twoOrgs(
        { Invoice__c: [NAME], Account: [NAME] },
        {
          Invoice__c: new Error('NOT_FOUND: The requested resource does not exist'),
          Account: [NAME],
        },
      );
      sourceRows({ Account: [{ Id: ACME, Name: 'Acme' }] });

      await handler.handle(runOf(PICKED));

      expect(writer.insert).not.toHaveBeenCalled();
      expect(posted(deps, 'operation:failed')[0].payload as unknown).toMatchObject({
        error:
          'Invoice__c is not in the target org, or the user SandForge connects as there may not ' +
          'see it (NOT_FOUND: The requested resource does not exist): untick it to clone the ' +
          'others, or deploy it to the target first (Compare, Deploy from Diff) and give that ' +
          'user access to it.',
        code: 'CLONE_FAILED',
      });
    });

    it('names the object the source cannot describe, in the preview and in the run, before writing anything', async () => {
      // The order goes by what the source's describe says is read: without
      // it, the run cannot tell which lookups order its objects.
      const PICKED = {
        ...ACCOUNTS_AND_CONTACTS,
        objects: [{ objectApiName: 'Account' }, { objectApiName: 'Invoice__c' }],
      };
      // A run follows a preview that was answered: the one made while the
      // source still had the object. Previewed again, and run, once it no
      // longer has it.
      twoOrgs({ Invoice__c: [NAME], Account: [NAME] }, { Invoice__c: [NAME], Account: [NAME] });
      await previewed(PICKED);
      twoOrgs(
        {
          Invoice__c: new Error("INVALID_TYPE: sObject type 'Invoice__c' is not supported."),
          Account: [NAME],
        },
        { Invoice__c: [NAME], Account: [NAME] },
      );
      sourceRows({ Account: [{ Id: ACME, Name: 'Acme' }] });

      await handler.handle(buildMsg('seed:clone:preview', PICKED, 'msg-preview-again'));
      await handler.handle(runOf(PICKED));

      const said =
        "Invoice__c could not be described in the source org: INVALID_TYPE: sObject type 'Invoice__c' is not supported.";
      expect(posted(deps, 'seed:clone:preview:response')).toEqual([]);
      expect(posted(deps, 'seed:clone:error')[0].payload as unknown).toMatchObject({
        message: said,
      });
      expect(writer.insert).not.toHaveBeenCalled();
      expect(posted(deps, 'operation:failed')[0].payload as unknown).toMatchObject({
        error: said,
      });
    });

    it('names no lookup when both orgs have the same', async () => {
      orgWithAccountsAndContacts({ account: true });

      await handler.handle(buildMsg('seed:clone:preview', ACCOUNTS_AND_CONTACTS));

      const [response] = posted(deps, 'seed:clone:preview:response');
      expect(response.payload).not.toHaveProperty('sourceOnlyLookups');
      // A lookup the target requires, which the source has too, is read.
      expect(response.payload).not.toHaveProperty('targetOnlyRequiredLookups');
    });

    it('names in the preview a lookup the target requires and the source does not have, whose records the target will refuse', async () => {
      // A contact's region, required in the target and never deployed to the
      // source: the clone reads no value for it, and the target refused every
      // contact, "REQUIRED_FIELD_MISSING", after a preview that said nothing.
      twoOrgs(
        {
          Account: [NAME],
          Contact: [LAST_NAME, lookup('AccountId', 'Account')],
        },
        {
          Account: [NAME, lookup('Region__c', 'Region__c')],
          Contact: [
            LAST_NAME,
            lookup('AccountId', 'Account'),
            lookup('Region__c', 'Region__c', false),
            // Required, and set by the platform when the record is created.
            { ...lookup('OwnerId', 'User', false), defaultedOnCreate: true },
            // Required, and no record is created with it.
            { ...lookup('MasterRecordId', 'Contact', false), createable: false },
          ],
        },
      );

      await handler.handle(buildMsg('seed:clone:preview', ACCOUNTS_AND_CONTACTS));

      expect(posted(deps, 'seed:clone:error')).toEqual([]);
      const [response] = posted(deps, 'seed:clone:preview:response');
      expect(
        (response.payload as { targetOnlyRequiredLookups?: unknown }).targetOnlyRequiredLookups,
      ).toEqual([{ objectApiName: 'Contact', field: 'Region__c', referenceTo: 'Region__c' }]);
    });

    it('names no lookup the target requires when either describe lists no field', async () => {
      // A describe that lists no field says nothing of what its org lacks.
      twoOrgs(
        { Account: [NAME], Contact: [] },
        { Account: [NAME], Contact: [LAST_NAME, lookup('Region__c', 'Region__c', false)] },
      );

      await handler.handle(buildMsg('seed:clone:preview', ACCOUNTS_AND_CONTACTS));

      const [response] = posted(deps, 'seed:clone:preview:response');
      expect(response.payload).not.toHaveProperty('targetOnlyRequiredLookups');
    });

    it('previews nothing without a target, before reading either org', async () => {
      // The order is the target's to give, as the run reads it: a preview
      // that fell back to the source's would show what no run does.
      await handler.handle(
        buildMsg('seed:clone:preview', { ...ACCOUNTS_AND_CONTACTS, targetOrgId: '' }),
      );

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(posted(deps, 'seed:clone:preview:response')).toEqual([]);
      expect(posted(deps, 'seed:clone:error')[0].payload as unknown).toMatchObject({
        code: 'INVALID_PAYLOAD',
      });
    });
  });

  describe('with the emails and their tasks', () => {
    /** Fake ids: an account outside the clone, which the target holds, a case, three emails and their tasks. */
    const ACCOUNT = '001Fk00000AcCtAIAV';
    const CASE = '500Fk00000CaSeAIAV';
    const ON_THE_CASE = '02sFk00000OnCaAIAV';
    const ON_THE_CASE_TASK = '00TFk00000OnCaAIAV';
    const ANSWER_ON_THE_CASE = '02sFk00000AnCaAIAV';
    const ANSWER_ON_THE_CASE_TASK = '00TFk00000AnCaAIAV';
    const OFFER = '02sFk00000OfFeAIAV';
    const OFFER_TASK = '00TFk00000OfFeAIAV';
    /** The task the platform wrote with the offer's email, in the target. */
    const PLATFORM_TASK = '00TFk00000PlAtFIAV';

    /**
     * Target describes as a real org gives them — an email names the email it
     * answers through a lookup an update can set, its case and its task
     * through lookups it cannot — and a target that answers as the platform
     * does: the task it wrote with the first email written, the offer's.
     */
    function targetWithEmailsThatAnswerEachOther(): void {
      const field = (name: string) => ({ name, type: 'string', createable: true });
      const fields: Record<string, unknown[]> = {
        Case: [field('Subject')],
        EmailMessage: [
          field('Subject'),
          { ...lookup('ParentId', 'Case'), updateable: false },
          { ...lookup('RelatedToId', 'Account'), referenceTo: ['Account', 'Case'] },
          { ...lookup('ActivityId', 'Task'), updateable: false },
          lookup('ReplyToEmailMessageId', 'EmailMessage'),
        ],
        Task: [
          field('Subject'),
          { ...lookup('WhatId', 'Account'), referenceTo: ['Account', 'Case'] },
        ],
      };
      mockGetConn.mockResolvedValue({
        describe: vi.fn(async (name: string) => ({
          keyPrefix: { Case: '500', Task: '00T', EmailMessage: '02s' }[name] ?? null,
          fields: fields[name] ?? [],
          recordTypeInfos: [],
        })),
        query: vi.fn(async (soql: string) => ({
          records:
            soql.startsWith('SELECT Id, ActivityId FROM EmailMessage') &&
            soql.includes(inTarget(OFFER))
              ? [{ Id: inTarget(OFFER), ActivityId: PLATFORM_TASK }]
              : / FROM Task WHERE Id IN /.test(soql)
                ? [{ Id: PLATFORM_TASK, Subject: 'Email: The offer', WhatId: ACCOUNT }]
                : / FROM Account WHERE Id IN /.test(soql)
                  ? [{ Id: ACCOUNT }]
                  : [],
        })),
        sobject: vi.fn((name: string) => ({
          update: (records: unknown[], options: unknown) => targetUpdate(name, records, options),
        })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    }

    it('previews as dependencies the lookups the order reads: not the task the platform fills for an email, and a what at each object it can name', async () => {
      // A real preview listed the email's task among the email's dependencies,
      // though the emails go in before the tasks and the platform fills it;
      // and a task's what, which names an account or a case, at the account
      // alone.
      targetWithEmailsThatAnswerEachOther();
      fetcher.countRecords.mockResolvedValue(1);
      fetcher.fetchSample.mockResolvedValue([]);

      await handler.handle(
        buildMsg('seed:clone:preview', {
          ...ACCOUNTS_AND_CONTACTS,
          objects: [
            { objectApiName: 'Task' },
            { objectApiName: 'EmailMessage' },
            { objectApiName: 'Case' },
            { objectApiName: 'Account' },
          ],
        }),
      );

      const [response] = posted(deps, 'seed:clone:preview:response');
      expect(response.payload as unknown).toMatchObject({
        // Nothing orders the case and the account: they go as they were picked.
        insertOrder: ['Case', 'Account', 'EmailMessage', 'Task'],
        objects: [
          {
            objectApiName: 'Task',
            relationships: [
              { field: 'WhatId', referenceTo: 'Account' },
              { field: 'WhatId', referenceTo: 'Case' },
            ],
          },
          {
            objectApiName: 'EmailMessage',
            relationships: [
              { field: 'ParentId', referenceTo: 'Case' },
              { field: 'RelatedToId', referenceTo: 'Account' },
              { field: 'RelatedToId', referenceTo: 'Case' },
              { field: 'ReplyToEmailMessageId', referenceTo: 'EmailMessage' },
            ],
          },
          { objectApiName: 'Case', relationships: [] },
          { objectApiName: 'Account', relationships: [] },
        ],
      });
    });

    it('fills in after the tasks the lookups at an email that waited for its task', async () => {
      // An email on a case waits for the task it names, and goes in after the
      // tasks: a lookup at it, from an email written before or beside it, is
      // at a record the clone writes, filled in once it is in.
      targetWithEmailsThatAnswerEachOther();
      const rows = {
        Case: [{ Id: CASE, Subject: 'Broken' }],
        EmailMessage: [
          {
            Id: ON_THE_CASE,
            Subject: 'It is broken',
            ParentId: CASE,
            ActivityId: ON_THE_CASE_TASK,
          },
          {
            Id: ANSWER_ON_THE_CASE,
            Subject: 'Still broken',
            ParentId: CASE,
            ActivityId: ANSWER_ON_THE_CASE_TASK,
            ReplyToEmailMessageId: ON_THE_CASE,
          },
          {
            Id: OFFER,
            Subject: 'The offer',
            RelatedToId: ACCOUNT,
            ActivityId: OFFER_TASK,
            ReplyToEmailMessageId: ON_THE_CASE,
          },
        ],
        Task: [
          { Id: ON_THE_CASE_TASK, Subject: 'Email: It is broken', WhatId: CASE },
          { Id: ANSWER_ON_THE_CASE_TASK, Subject: 'Email: Still broken', WhatId: CASE },
          { Id: OFFER_TASK, Subject: 'Email: The offer', WhatId: ACCOUNT },
        ],
      };
      sourceRows(rows);
      // Each record written gets its source id, marked: read from the rows
      // the insert is handed, by their subject.
      const idOf = new Map(
        Object.values(rows)
          .flat()
          .map((row) => [row.Subject, inTarget(row.Id)]),
      );
      writer.insert.mockImplementation(async (_name: string, records: Array<{ Subject: string }>) =>
        records.map((record) => ({ id: idOf.get(record.Subject), success: true, errors: [] })),
      );

      const picked = {
        ...ACCOUNTS_AND_CONTACTS,
        objects: [
          { objectApiName: 'Task' },
          { objectApiName: 'EmailMessage' },
          { objectApiName: 'Case' },
        ],
      };
      await previewed(picked);
      await handler.handle(runOf(picked));

      expect(writer.insert.mock.calls.map(([name, records]) => [name, records])).toEqual([
        ['Case', [{ Subject: 'Broken' }]],
        // The offer goes without the task the platform writes with it, and
        // without the email it answers, which waits for its own task.
        ['EmailMessage', [{ Subject: 'The offer', RelatedToId: ACCOUNT }]],
        // The offer's task is the one the platform wrote: linked, not sent.
        [
          'Task',
          [
            { Subject: 'Email: It is broken', WhatId: inTarget(CASE) },
            { Subject: 'Email: Still broken', WhatId: inTarget(CASE) },
          ],
        ],
        [
          'EmailMessage',
          [
            {
              Subject: 'It is broken',
              ParentId: inTarget(CASE),
              ActivityId: inTarget(ON_THE_CASE_TASK),
            },
            {
              Subject: 'Still broken',
              ParentId: inTarget(CASE),
              ActivityId: inTarget(ANSWER_ON_THE_CASE_TASK),
            },
          ],
        ],
      ]);
      expect(targetUpdate.mock.calls).toEqual([
        [
          'EmailMessage',
          [
            { Id: inTarget(OFFER), ReplyToEmailMessageId: inTarget(ON_THE_CASE) },
            { Id: inTarget(ANSWER_ON_THE_CASE), ReplyToEmailMessageId: inTarget(ON_THE_CASE) },
          ],
          SENT_AS_FORGE_SENDS,
        ],
      ]);
      const [response] = posted(deps, 'seed:clone:execute:response');
      expect(response.payload as unknown).toMatchObject({
        status: 'success',
        totalInserted: 6,
        totalLinked: 1,
        secondPass: { owed: 2, filled: 2, samples: [] },
        objectResults: [
          { objectApiName: 'Case', insertedCount: 1 },
          { objectApiName: 'EmailMessage', sourceCount: 3, insertedCount: 3 },
          { objectApiName: 'Task', sourceCount: 3, insertedCount: 2, linkedCount: 1 },
        ],
      });
    });
  });

  describe('what a clone created, kept for its removal', () => {
    const RUN_ID = 'msg-seed:clone:execute';
    let storage: string;
    let runs: SeedRunCreations;

    /** Each insert told to the calls hook the run handed the (mocked) writer, as the writer tells it. */
    function insertsTellTheRun(): void {
      const answer = writer.insert.getMockImplementation();
      writer.insert.mockImplementation(async (name: string, records: unknown[]) => {
        const calls = vi.mocked(BulkDataWriter).mock.calls.at(-1)?.[0].calls;
        await calls?.sending(name, 'insert', records.length);
        const outcomes = (await answer?.(name, records)) as OperationOutcome[];
        calls?.answered(name, 'insert', outcomes);
        return outcomes;
      });
    }

    beforeEach(() => {
      storage = mkdtempSync(join(tmpdir(), 'sandforge-clone-runs-'));
      runs = nodeSeedRunCreations(storage);
      handler.setRunCreations(runs);
    });
    afterEach(() => {
      rmSync(storage, { recursive: true, force: true });
    });

    it('keeps what the clone created in the target as each call answers, named a clone of its source, and answers with the id it is kept under', async () => {
      orgWithAccountsAndContacts();
      const rows = {
        Account: [{ Id: ACME, Name: 'Acme', Key_Contact__c: DOE }],
        Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
      };
      sourceRows(rows);
      targetGivesIds(rows);
      insertsTellTheRun();

      await previewed(ACCOUNTS_AND_CONTACTS);
      await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

      const [response] = posted(deps, 'seed:clone:execute:response');
      expect(response.payload as unknown).toMatchObject({ status: 'success', runId: RUN_ID });
      expect(handler.isRunning(RUN_ID)).toBe(false);
      const kept = await nodeSeedRunCreations(storage).get(RUN_ID);
      expect(kept).toMatchObject({
        origin: 'clone',
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        end: { status: 'success' },
        created: [
          { objectApiName: 'Account', ids: [inTarget(ACME)] },
          { objectApiName: 'Contact', ids: [inTarget(DOE)] },
        ],
      });
      // The account the second pass wrote to again is the run's last write,
      // so a removal reads the date the pass left on it as the clone's.
      const lines = readFileSync(
        join(storage, SEED_RUNS_DIR, `${RUN_ID.replace(/[^A-Za-z0-9_-]/g, '_')}.ndjson`),
        'utf8',
      )
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(lines.at(-2)).toMatchObject({ object: 'Account', created: [inTarget(ACME)] });
      expect(lines.at(-1)).toHaveProperty('end');
    });

    it('keeps who had changed an account before the second pass writes to it, which its removal then keeps', async () => {
      orgWithAccountsAndContacts();
      const rows = {
        Account: [{ Id: ACME, Name: 'Acme', Key_Contact__c: DOE }],
        Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
      };
      sourceRows(rows);
      targetGivesIds(rows);
      insertsTellTheRun();
      // A colleague corrected its phone a minute after the clone made it.
      const [RUN_USER, COLLEAGUE] = ['005000000000001AAA', '005000000000002AAA'];
      const changed = new Date(Date.now() - 60_000).toISOString();
      Object.assign(await mockGetConn('tgt-org', {} as never, {} as never), {
        query: vi.fn(async (soql: string) => ({
          records: asTheClonesLeftThem(soql).map((row) => ({
            ...row,
            CreatedDate: new Date(Date.now() - 120_000).toISOString(),
            CreatedById: RUN_USER,
            LastModifiedDate: changed,
            LastModifiedById: COLLEAGUE,
          })),
          done: true,
        })),
      });

      await previewed(ACCOUNTS_AND_CONTACTS);
      await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

      expect(targetUpdate).toHaveBeenCalledTimes(1);
      expect((await nodeSeedRunCreations(storage).get(RUN_ID))?.changedBefore).toEqual([
        {
          objectApiName: 'Account',
          records: 0,
          by: [],
          before: [{ id: inTarget(ACME), at: changed, by: COLLEAGUE }],
        },
      ]);
    });

    it('notes the update of the second pass while it is out, for a rewind of the org to wait for', async () => {
      orgWithAccountsAndContacts();
      const rows = {
        Account: [{ Id: ACME, Name: 'Acme', Key_Contact__c: DOE }],
        Contact: [{ Id: DOE, LastName: 'Doe', AccountId: ACME }],
      };
      sourceRows(rows);
      targetGivesIds(rows);
      insertsTellTheRun();
      let seen: unknown[] = [];
      let kept: unknown;
      targetUpdate.mockImplementation(async () => {
        seen = callsOutIn('tgt-org');
        kept = (await runs.get(RUN_ID))?.updatesOpen;
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      });

      await previewed(ACCOUNTS_AND_CONTACTS);
      await handler.handle(runOf(ACCOUNTS_AND_CONTACTS));

      const update = { by: 'seed', doing: 'update', objectApiName: 'Account', rows: 1 };
      expect(seen).toEqual([expect.objectContaining(update)]);
      // For its removal, the clone's own file says what the call sends each record, never a value.
      expect(kept).toEqual([
        {
          objectApiName: 'Account',
          ids: [inTarget(ACME)],
          at: expect.any(String),
          sent: [
            {
              fields: ['Key_Contact__c'],
              records: [[inTarget(ACME), expect.stringMatching(/^[0-9a-f]{16}$/)]],
            },
          ],
        },
      ]);
      // No answer says what the org did of it: the org may run it still.
      expect(callsOutIn('tgt-org')).toEqual([expect.objectContaining(update)]);
    });

    it('keeps none of the records the clone linked to, the target holding them before', async () => {
      orgWithAccountsAndContacts();
      const held = '001Fk00000HeLdXIAV';
      const rows = {
        Account: [
          { Id: ACME, Name: 'Acme' },
          { Id: GLOBEX, Name: 'Globex' },
        ],
      };
      sourceRows(rows);
      writer.insert.mockImplementation(async () => [
        { id: inTarget(ACME), success: true, errors: [] },
        { success: false, errors: ['DUPLICATE_VALUE: duplicate value found'], existingId: held },
      ]);
      insertsTellTheRun();

      const accounts = { ...ACCOUNTS_AND_CONTACTS, objects: [{ objectApiName: 'Account' }] };
      await previewed(accounts);
      await handler.handle(runOf(accounts));

      const [response] = posted(deps, 'seed:clone:execute:response');
      expect(response.payload as unknown).toMatchObject({ totalLinked: 1, runId: RUN_ID });
      expect((await runs.get(RUN_ID))?.created).toEqual([
        { objectApiName: 'Account', ids: [inTarget(ACME)] },
      ]);
    });
  });
});
