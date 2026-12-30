import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ChangesAhead } from '../../core/removal/changesAhead.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { readCountingContract } from './CountingContract.js';
import {
  FrozenDatasetLoader,
  FrozenLoadCancelledError,
  FrozenLoadFailedError,
  ReloadTakesAlongError,
  type FrozenDatasetLoaderDeps,
  type FrozenLoadOptions,
} from './FrozenDatasetLoader.js';
import { loadCreatedRecords, loadRecordsInfo, loadToRemove } from './loadRecords.js';
import type { FrozenDataset, PersonContactLink } from './types.js';
import type {
  FrozenDmlWriter,
  FrozenLoadConfig,
  FrozenLoadProgressEvent,
  TargetObjectDescribe,
} from './loadTypes.js';

/*
 * A dataset with person accounts. The platform writes a person account's
 * contact itself as it takes the account, and links the two by the account's
 * PersonContactId, which no insert and no update sets: the load never sends
 * the contact's row, and maps it onto the contact the platform wrote, so that
 * what points at it is written against that one.
 */

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-person-accounts-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** DML call log entry, for order and payload assertions. */
interface DmlCall {
  op: 'insert' | 'update' | 'delete';
  objectApiName: string;
  payload: Array<Record<string, unknown>> | string[];
}

/** Key prefixes of the ids the writer answers with. */
const KEY_PREFIX: Record<string, string> = {
  Abc__c: 'a00',
  Account: '001',
  Branch__c: 'a01',
  Case: '500',
  Contact: '003',
};

/**
 * Writer whose inserts answer with record ids — fifteen letters and digits,
 * the only ids a removal takes — numbered in the order written, refusing the
 * insert of each record whose `Name`, or a contact's `LastName`, is in
 * `refused`.
 */
function makeWriter(calls: DmlCall[], refused: readonly string[] = []): FrozenDmlWriter {
  let counter = 0;
  return {
    insert: vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'insert', objectApiName, payload: records });
        return records.map((record) =>
          refused.includes(String(record.Name ?? record.LastName))
            ? {
                success: false,
                errors: [
                  `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${String(record.Name ?? record.LastName)}`,
                ],
              }
            : {
                id: `${KEY_PREFIX[objectApiName]}${String(++counter).padStart(12, '0')}`,
                success: true,
                errors: [],
              },
        );
      },
    ),
    update: vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'update', objectApiName, payload: records });
        return records.map((r) => ({ id: String(r.Id), success: true, errors: [] }));
      },
    ),
    delete: vi.fn(async (_org: string, objectApiName: string, recordIds: string[]) => {
      calls.push({ op: 'delete', objectApiName, payload: recordIds });
      return recordIds.map((id) => ({ id, success: true, errors: [] }));
    }),
  };
}

/** The target's describe of each object: every field the dataset holds, createable and nillable. */
function describeFromDataset(dataset: FrozenDataset): Record<string, TargetObjectDescribe> {
  const describes: Record<string, TargetObjectDescribe> = {};
  for (const objectData of dataset.objects) {
    const names = new Set(objectData.records.flatMap((record) => Object.keys(record.fields)));
    describes[objectData.objectApiName] = {
      name: objectData.objectApiName,
      fields: [...names].map((name) => ({
        name,
        type: 'string',
        createable: true,
        nillable: true,
        defaultedOnCreate: false,
      })),
    };
  }
  return describes;
}

type Query = (orgId: string, soql: string) => Promise<Array<Record<string, unknown>>>;

interface MakeDepsOptions {
  dataset: FrozenDataset;
  describes?: Record<string, TargetObjectDescribe>;
  writer?: FrozenDmlWriter;
  queryImpl?: Query;
  config?: FrozenLoadConfig;
  /** The target's record types by DeveloperName; absent, every one resolves. */
  recordTypes?: Record<string, string | null>;
}

function makeDeps(options: MakeDepsOptions): FrozenDatasetLoaderDeps & { sasDir: string } {
  const sasDir = makeTmpDir();
  const describes = options.describes ?? describeFromDataset(options.dataset);
  return {
    orgAccess: {
      query: vi.fn(options.queryImpl ?? (async () => [])),
      describe: vi.fn(async (_org: string, objectApiName: string) => {
        const describe = describes[objectApiName];
        if (!describe) throw new Error(`sObject ${objectApiName} not found`);
        return describe;
      }),
      picklistValues: vi.fn(async () => []),
    },
    writer: options.writer ?? makeWriter([]),
    guard: new ProductionGuard(),
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: {
      resolveByDeveloperName: vi.fn(async (_org: string, _object: string, developerName: string) =>
        options.recordTypes && developerName in options.recordTypes
          ? (options.recordTypes[developerName] ?? null)
          : '012000000000001',
      ),
    },
    mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
    config: options.config,
    sasGuard: new SasPathGuard(repoRoot),
    sasDir,
  };
}

function makeOptions(
  deps: FrozenDatasetLoaderDeps & { sasDir: string },
  dataset: FrozenDataset,
  overrides?: Partial<FrozenLoadOptions>,
): FrozenLoadOptions {
  return {
    orgId: '00D-target',
    orgTier: 'development',
    dataset,
    sasDir: deps.sasDir,
    ...overrides,
  };
}

/** The person account the writer inserts first, by its id. */
const PERSON = '001000000000001';
/** The contact the platform wrote with it. */
const PLATFORM_CONTACT = '003PLATFORM0001';

const PERSON_RECORD_TYPE = { name: 'Person Account', developerName: 'PersonAccount' };

const link = (n: number): PersonContactLink => ({
  accountReferenceId: `Account-00000${n}`,
  contactReferenceId: `Contact-00000${n}`,
});

/**
 * A person account and its contact; a business account and its contact; and
 * a case on the person account, naming its contact.
 */
function personAccountDataset(): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Account',
        records: [
          {
            referenceId: 'Account-000001',
            fields: {
              Name: 'Jane Doe',
              LastName: 'Doe',
              RecordTypeId: 'Person Account',
              PersonContactId: 'Contact-000001',
            },
          },
          { referenceId: 'Account-000002', fields: { Name: 'Anon Account', PersonContactId: '' } },
        ],
      },
      {
        objectApiName: 'Contact',
        records: [
          {
            referenceId: 'Contact-000001',
            fields: { LastName: 'Doe', AccountId: 'Account-000001' },
          },
          {
            referenceId: 'Contact-000002',
            fields: { LastName: 'Roe', AccountId: 'Account-000002' },
          },
        ],
      },
      {
        objectApiName: 'Case',
        records: [
          {
            referenceId: 'Case-000001',
            fields: { Subject: 'Broken', AccountId: 'Account-000001', ContactId: 'Contact-000001' },
          },
        ],
      },
    ],
    recordTypes: { Account: [PERSON_RECORD_TYPE] },
    personContactSidecar: [link(1)],
  };
}

/**
 * The target's answer to the read of what the platform wrote with each
 * account: the contact of each account `written` names, and none of any
 * other account asked — a business account's.
 */
function platformContacts(written: Readonly<Record<string, string>>): Query {
  return async (_org, soql) => {
    if (!soql.includes('PersonContactId FROM Account')) return [];
    return [...soql.matchAll(/'([^']+)'/g)].map(([, id]) => ({
      Id: id,
      PersonContactId: written[id] ?? null,
    }));
  };
}

/** The records the writer was sent for one object's inserts. */
function insertedOf(
  calls: readonly DmlCall[],
  objectApiName: string,
): Array<Record<string, unknown>> {
  return calls
    .filter((c) => c.op === 'insert' && c.objectApiName === objectApiName)
    .flatMap((c) => c.payload as Array<Record<string, unknown>>);
}

/** The status and words of the line that ended an object's turn, or a phase. */
function endOf(
  progress: readonly FrozenLoadProgressEvent[],
  phase: FrozenLoadProgressEvent['phase'],
  objectName?: string,
): Array<[string, string]> {
  return progress
    .filter((e) => e.phase === phase && e.status !== 'started' && e.objectName === objectName)
    .map((e) => [e.status, e.message]);
}

/** The loads the sas records, the last first, as a removal and a reload read them. */
const recordedLoads = (sasDir: string) =>
  new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).recordedLoads();

describe('FrozenDatasetLoader, person accounts', () => {
  it("never sends a person account's contact, and writes what points at it against the one the platform wrote with the account", async () => {
    const dataset = personAccountDataset();
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: platformContacts({ [PERSON]: PLATFORM_CONTACT }),
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual([
      'insert:Account',
      'insert:Contact',
      'insert:Case',
    ]);
    expect(insertedOf(calls, 'Account')[0]).not.toHaveProperty('PersonContactId');
    expect(insertedOf(calls, 'Contact').map((c) => c.LastName)).toEqual(['Roe']);
    expect(insertedOf(calls, 'Case')[0]).toMatchObject({
      AccountId: PERSON,
      ContactId: PLATFORM_CONTACT,
    });
    expect(report.personContact).toEqual({ restored: 1, sent: [], unresolved: [] });
    expect(report.perObject.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      fromFiles: 2,
      inserted: 1,
      reused: 1,
      failed: [],
    });
    expect(report.pass2).toEqual({ resolved: 0, unresolved: [] });
    expect(report.status).toBe('completed');
    expect(endOf(progress, 'insert', 'Contact')).toEqual([
      [
        'done',
        'Contact: 1 inserted, 1 reused, 0 duplicates skipped, 0 failed, 1 linked to the contact ' +
          'the platform wrote with its person account',
      ],
    ]);
    expect(endOf(progress, 'personcontact')).toEqual([
      [
        'done',
        'Person contacts: 1 linked to the contact the platform wrote with their account, ' +
          '0 sent as contacts of their own, 0 not linked',
      ],
    ]);
  });

  it('expects the contact it linked among the contacts in the target, and leaves it to its account in a removal', async () => {
    const dataset = personAccountDataset();
    const deps = makeDeps({
      dataset,
      writer: makeWriter([]),
      queryImpl: platformContacts({ [PERSON]: PLATFORM_CONTACT }),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const [load] = await recordedLoads(deps.sasDir);
    expect(load.mapping.get('Contact-000001')).toBe(PLATFORM_CONTACT);
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Contact).toMatchObject({ fromFiles: 2, excluded: 0, expected: 2 });
    // Never among what the load created: the platform deletes it with its
    // account, and refuses it deleted on its own.
    expect(loadCreatedRecords(load)).toEqual([
      { objectApiName: 'Case', ids: ['500000000000004'] },
      { objectApiName: 'Contact', ids: ['003000000000003'] },
      { objectApiName: 'Account', ids: ['001000000000002', PERSON] },
    ]);
    // Nor among the linked records a removal says it leaves in the org.
    expect(loadRecordsInfo(load).linked).toBe(0);
  });

  it('sends the contact of an account the target holds as a business account as a contact of that account, created by the load, and says why, and never one whose account it did not write', async () => {
    // Linked to nothing, such a contact was left out, and every lookup at it
    // with it; a business account takes a contact as it takes any.
    const person = (n: number, recordType: string) => ({
      referenceId: `Account-00000${n}`,
      fields: {
        Name: `P${n}`,
        LastName: `P${n}`,
        RecordTypeId: recordType,
        PersonContactId: `Contact-00000${n}`,
      },
    });
    const contact = (n: number) => ({
      referenceId: `Contact-00000${n}`,
      fields: { LastName: `P${n}`, AccountId: `Account-00000${n}` },
    });
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [person(1, 'Person Account'), person(2, 'Person Account'), person(3, 'Gone')],
        },
        { objectApiName: 'Contact', records: [contact(1), contact(2), contact(3)] },
      ],
      recordTypes: { Account: [PERSON_RECORD_TYPE, { name: 'Gone', developerName: 'Gone' }] },
      personContactSidecar: [link(1), link(2), link(3)],
    };
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      // The first account is refused; the platform writes no contact with the others.
      writer: makeWriter(calls, ['P1']),
      queryImpl: platformContacts({}),
      recordTypes: { Gone: null },
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    // The second and third accounts are business accounts in the target: each
    // takes its contact, on it.
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual([
      'insert:Account',
      'insert:Contact',
    ]);
    expect(insertedOf(calls, 'Contact')).toEqual([
      { LastName: 'P2', AccountId: '001000000000001' },
      { LastName: 'P3', AccountId: '001000000000002' },
    ]);
    const businessAccount =
      'the target holds the account as a business account, which takes the contact as one of its own';
    expect(report.personContact).toEqual({
      restored: 0,
      sent: [
        { ...link(2), detail: `${businessAccount}: its record type there is no person account's` },
        {
          ...link(3),
          detail: `${businessAccount}: RecordType Gone not found in target org — RecordTypeId dropped`,
        },
      ],
      unresolved: [
        {
          ...link(1),
          cause: 'record-not-loaded',
          detail: 'person account was not loaded (see perObject failures/skips)',
        },
      ],
    });
    expect(report.perObject.find((o) => o.objectApiName === 'Contact')).toEqual({
      objectApiName: 'Contact',
      fromFiles: 3,
      inserted: 2,
      reused: 0,
      skippedDuplicates: [],
      failed: [
        {
          objectApiName: 'Contact',
          referenceId: 'Contact-000001',
          errors: [
            "Not written: a person account's contact goes in with its account, which the load did not write",
          ],
        },
      ],
    });
    expect(report.status).toBe('completed-with-errors');
    // Sent, they are expected; the one never sent was refused nothing: an
    // exclusion of its own.
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Contact).toEqual({
      fromFiles: 3,
      exclusionReasons: { 'person-contact-not-sent': 1 },
      excluded: 1,
      added: 0,
      expected: 2,
    });
    // Created by the load as any contact is, so a removal takes them on their own.
    const [load] = await recordedLoads(deps.sasDir);
    expect(loadCreatedRecords(load)).toEqual([
      { objectApiName: 'Contact', ids: ['003000000000004', '003000000000003'] },
      { objectApiName: 'Account', ids: ['001000000000002', '001000000000001'] },
    ]);
    expect(load.personContacts).toBeUndefined();
    expect(endOf(progress, 'insert', 'Contact')).toEqual([
      [
        'error',
        'Contact: 2 inserted, 0 reused, 0 duplicates skipped, 1 failed, 2 sent as contacts of ' +
          'their own: the target holds their account as a business account, 1 not written: a ' +
          "person account's contact goes in with its account",
      ],
    ]);
    expect(endOf(progress, 'personcontact')).toEqual([
      [
        'error',
        'Person contacts: 0 linked to the contact the platform wrote with their account, ' +
          '2 sent as contacts of their own, 1 not linked',
      ],
    ]);
  });

  it('asks a target without person accounts nothing of them, and sends each contact as one of its account', async () => {
    const dataset = personAccountDataset();
    const describes = describeFromDataset(dataset);
    // Only an org with person accounts describes the account's lookup at its contact.
    describes.Account.fields = describes.Account.fields.filter((f) => f.name !== 'PersonContactId');
    const queries: string[] = [];
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) => {
        queries.push(soql);
        return [];
      },
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(queries.filter((soql) => soql.includes('PersonContactId'))).toEqual([]);
    expect(report.personContact).toEqual({
      restored: 0,
      sent: [
        {
          ...link(1),
          detail:
            'the target org has no person accounts: it holds the account as a business account, ' +
            'which takes the contact as one of its own',
        },
      ],
      unresolved: [],
    });
    // The contact goes on its account, and the case points at it.
    expect(insertedOf(calls, 'Contact')).toEqual([
      { LastName: 'Doe', AccountId: PERSON },
      { LastName: 'Roe', AccountId: '001000000000002' },
    ]);
    expect(insertedOf(calls, 'Case')[0].ContactId).toBe('003000000000003');
    expect(report.pass2).toEqual({ resolved: 0, unresolved: [] });
    expect(report.status).toBe('completed');
  });

  it('puts a contact it sends as one of its own on its account, though its row kept no lookup at it', async () => {
    // The configuration left the contact's lookup at its account out of the
    // extraction: the sidecar alone says whose it is.
    const dataset = personAccountDataset();
    dataset.objects[1].records[0].fields = { LastName: 'Doe' };
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls), queryImpl: platformContacts({}) });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'Contact')).toEqual([
      { LastName: 'Doe', AccountId: PERSON },
      { LastName: 'Roe', AccountId: '001000000000002' },
    ]);
    expect(report.personContact.sent.map((s) => s.contactReferenceId)).toEqual(['Contact-000001']);
  });

  it('says a contact it sent as one of its own and the target refused is in the target neither way', async () => {
    const dataset = personAccountDataset();
    // A last name of its own: the person account goes in by its last name,
    // its name being the platform's, and is not the one refused.
    dataset.objects[1].records[0].fields = { LastName: 'Doe-contact', AccountId: 'Account-000001' };
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls, ['Doe-contact']),
      queryImpl: platformContacts({}),
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    // Its line counts the refusal, and sends nothing of its own.
    expect(endOf(progress, 'insert', 'Contact')).toEqual([
      ['error', 'Contact: 1 inserted, 0 reused, 0 duplicates skipped, 1 failed'],
    ]);

    expect(report.personContact).toEqual({
      restored: 0,
      sent: [],
      unresolved: [
        {
          ...link(1),
          cause: 'target-not-loaded',
          detail: 'contact Contact-000001 was not loaded (skipped, failed or excluded)',
        },
      ],
    });
    // Counted once, as the target's refusal.
    expect(report.perObject.find((o) => o.objectApiName === 'Contact')?.failed).toEqual([
      {
        objectApiName: 'Contact',
        referenceId: 'Contact-000001',
        errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Doe-contact'],
      },
    ]);
    expect(report.status).toBe('completed-with-errors');
  });

  it('counts as linked the contacts the platform wrote when the target takes no contact from the load, and says the others are in it neither way', async () => {
    // The contact object is left out, for the running user may not insert
    // one: the contacts the platform wrote with the person accounts are in
    // the target all the same.
    const dataset = personAccountDataset();
    dataset.objects[0].records.push({
      referenceId: 'Account-000003',
      fields: {
        Name: 'P3',
        LastName: 'P3',
        RecordTypeId: 'Person Account',
        PersonContactId: 'Contact-000003',
      },
    });
    dataset.objects[1].records.push({
      referenceId: 'Contact-000003',
      fields: { LastName: 'P3', AccountId: 'Account-000003' },
    });
    dataset.personContactSidecar.push(link(3));
    const describes = describeFromDataset(dataset);
    describes.Contact.createable = false;
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter(calls),
      // The first person account got its contact; the third went in as a business account.
      queryImpl: platformContacts({ [PERSON]: PLATFORM_CONTACT }),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(calls.some((c) => c.objectApiName === 'Contact')).toBe(false);
    const contacts = report.perObject.find((o) => o.objectApiName === 'Contact');
    expect(contacts).toMatchObject({ fromFiles: 3, inserted: 0, reused: 1 });
    expect(contacts?.failed.map((f) => f.referenceId)).toEqual([
      'Contact-000002',
      'Contact-000003',
    ]);
    expect(report.personContact).toEqual({
      restored: 1,
      sent: [],
      unresolved: [
        {
          ...link(3),
          cause: 'target-not-loaded',
          detail: 'contact Contact-000003 was not loaded (skipped, failed or excluded)',
        },
      ],
    });
    // The case still points at the contact the platform wrote.
    expect(insertedOf(calls, 'Case')[0].ContactId).toBe(PLATFORM_CONTACT);
  });

  it('writes the accounts before the contacts, though the other objects make the contacts ready first', async () => {
    // The contact object's turn links the person accounts' contacts: before
    // the accounts' turn, it would find none of them in the target. The
    // contact here keeps no lookup at its account — the configuration left it
    // out of the extraction — and only the sidecar says whose it is.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            {
              referenceId: 'Account-000001',
              fields: {
                Name: 'Jane Doe',
                Branch__c: 'Branch__c-000001',
                PersonContactId: 'Contact-000001',
              },
            },
          ],
        },
        {
          objectApiName: 'Branch__c',
          records: [{ referenceId: 'Branch__c-000001', fields: { Name: 'North' } }],
        },
        {
          objectApiName: 'Contact',
          records: [{ referenceId: 'Contact-000001', fields: { LastName: 'Doe' } }],
        },
      ],
      recordTypes: {},
      personContactSidecar: [link(1)],
    };
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      // The branch goes first: the account is the second record written.
      queryImpl: platformContacts({ '001000000000002': PLATFORM_CONTACT }),
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(
      progress
        .filter((e) => e.phase === 'insert' && e.status !== 'started')
        .map((e) => e.objectName),
    ).toEqual(['Branch__c', 'Account', 'Contact']);
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual([
      'insert:Branch__c',
      'insert:Account',
    ]);
    expect(report.personContact).toEqual({ restored: 1, sent: [], unresolved: [] });
  });

  it('writes the accounts before the contacts inside a cycle, though a lookup the accounts require puts another object first', async () => {
    // Inside a cycle, what a required lookup points at goes first, and the
    // rest by name: the contacts, needing nothing there, went before the
    // accounts, which waited for their desk.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            {
              referenceId: 'Account-000001',
              fields: {
                Name: 'Jane Doe',
                Desk__c: 'Desk__c-000001',
                PersonContactId: 'Contact-000001',
              },
            },
          ],
        },
        {
          objectApiName: 'Contact',
          records: [
            {
              referenceId: 'Contact-000001',
              fields: { LastName: 'Doe', AccountId: 'Account-000001' },
            },
            {
              referenceId: 'Contact-000002',
              fields: { LastName: 'Roe', AccountId: 'Account-000001' },
            },
          ],
        },
        {
          objectApiName: 'Desk__c',
          records: [
            {
              referenceId: 'Desk__c-000001',
              fields: { Name: 'North', Owner__c: 'Contact-000002' },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [link(1)],
    };
    const describes = describeFromDataset(dataset);
    describes.Account.fields = describes.Account.fields.map((f) =>
      f.name === 'Desk__c' ? { ...f, nillable: false, referenceTo: ['Desk__c'] } : f,
    );
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter([]),
      // The desk goes first: the account is the second record written.
      queryImpl: platformContacts({ '001000000000002': PLATFORM_CONTACT }),
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(
      progress
        .filter((e) => e.phase === 'insert' && e.status !== 'started')
        .map((e) => e.objectName),
    ).toEqual(['Desk__c', 'Account', 'Contact']);
    expect(report.personContact).toEqual({ restored: 1, sent: [], unresolved: [] });
  });

  it("orders nothing by an account's lookup at its contact: what the accounts need goes in after them, not around a cycle", async () => {
    // Taken for a dependency, the lookup put the accounts and the contacts in
    // one cycle with what lay between them, written by name: a record that
    // needed an account went before it, and waited for the second pass.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Abc__c',
          records: [
            {
              referenceId: 'Abc__c-000001',
              fields: { Name: 'Desk', Account__c: 'Account-000001' },
            },
          ],
        },
        {
          objectApiName: 'Account',
          records: [
            {
              referenceId: 'Account-000001',
              fields: { Name: 'Jane Doe', PersonContactId: 'Contact-000001' },
            },
          ],
        },
        {
          objectApiName: 'Contact',
          records: [
            {
              referenceId: 'Contact-000001',
              fields: { LastName: 'Doe', AccountId: 'Account-000001' },
            },
            {
              referenceId: 'Contact-000002',
              fields: { LastName: 'Roe', Desk__c: 'Abc__c-000001' },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [link(1)],
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: platformContacts({ [PERSON]: PLATFORM_CONTACT }),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual([
      'insert:Account',
      'insert:Abc__c',
      'insert:Contact',
    ]);
    expect(insertedOf(calls, 'Abc__c')[0].Account__c).toBe(PERSON);
    expect(report.pass2).toEqual({ resolved: 0, unresolved: [] });
  });

  it('links the contact of a person account a reload finds by its identity keys', async () => {
    const dataset = personAccountDataset();
    dataset.objects[0].records[0].fields.ExternalId__c = 'P-1';
    const found = '001EXISTING0001';
    const contactOfFound = '003EXISTING0001';
    const calls: DmlCall[] = [];
    const contacts = platformContacts({ [found]: contactOfFound });
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      config: { identityKeys: { Account: ['ExternalId__c'] } },
      queryImpl: async (org, soql) =>
        soql.startsWith('SELECT Id, ExternalId__c FROM Account')
          ? [{ Id: found, ExternalId__c: 'P-1' }]
          : contacts(org, soql),
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true }),
    );

    expect(insertedOf(calls, 'Account').map((a) => a.Name)).toEqual(['Anon Account']);
    expect(insertedOf(calls, 'Case')[0]).toMatchObject({
      AccountId: found,
      ContactId: contactOfFound,
    });
    expect(report.personContact).toEqual({ restored: 1, sent: [], unresolved: [] });
  });

  it("never sends a contact the dataset flags a person account's though the sidecar names none, and says when the dataset does not hold its account", async () => {
    const dataset = personAccountDataset();
    dataset.personContactSidecar = [];
    const contacts = dataset.objects[1].records;
    contacts[0].fields.IsPersonAccount = true;
    contacts.push({
      referenceId: 'Contact-000003',
      fields: { LastName: 'Poe', IsPersonAccount: 'true', AccountId: '' },
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: platformContacts({ [PERSON]: PLATFORM_CONTACT }),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'Contact').map((c) => c.LastName)).toEqual(['Roe']);
    expect(insertedOf(calls, 'Case')[0].ContactId).toBe(PLATFORM_CONTACT);
    expect(report.personContact).toEqual({
      restored: 1,
      sent: [],
      unresolved: [
        {
          accountReferenceId: '',
          contactReferenceId: 'Contact-000003',
          cause: 'record-not-loaded',
          detail: 'its person account is not in the dataset',
        },
      ],
    });
    expect(report.perObject.find((o) => o.objectApiName === 'Contact')?.failed).toEqual([
      {
        objectApiName: 'Contact',
        referenceId: 'Contact-000003',
        errors: [
          "Not written: a person account's contact goes in with its account, which the dataset does not hold",
        ],
      },
    ]);
  });

  it("fails on the contact object's turn when the contacts the platform wrote cannot be read, keeping what it wrote", async () => {
    const dataset = personAccountDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter([]),
      queryImpl: async (_org, soql) => {
        if (soql.includes('PersonContactId FROM Account')) {
          throw new Error('INVALID_SESSION_ID: Session expired or invalid');
        }
        return [];
      },
    });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect((error as Error).message).toContain('created 2 record(s) (Account: 2)');
    expect(endOf(progress, 'insert', 'Contact')).toEqual([
      [
        'error',
        'Contact: 0 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 not inserted: the load ' +
          'failed — INVALID_SESSION_ID: Session expired or invalid',
      ],
    ]);
    const load = loadToRemove(await recordedLoads(deps.sasDir));
    expect(load && loadCreatedRecords(load)).toEqual([
      { objectApiName: 'Account', ids: ['001000000000002', PERSON] },
    ]);
    expect(fs.existsSync(path.join(deps.sasDir, 'counting-contract.00D-target.json'))).toBe(false);
  });

  it("stops before the contacts when the cancel comes as the person accounts' contacts are read, and writes no contract", async () => {
    const dataset = personAccountDataset();
    const stop = new AbortController();
    const calls: DmlCall[] = [];
    const contacts = platformContacts({ [PERSON]: PLATFORM_CONTACT });
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: async (org, soql) => {
        if (soql.includes('PersonContactId FROM Account')) stop.abort();
        return contacts(org, soql);
      },
    });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { signal: stop.signal }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['insert:Account']);
    expect(
      (error as FrozenLoadCancelledError).written.perObject.find(
        (o) => o.objectApiName === 'Contact',
      ),
    ).toMatchObject({ inserted: 0, reused: 1, notInserted: 1 });
    expect(fs.existsSync(path.join(deps.sasDir, 'counting-contract.00D-target.json'))).toBe(false);
    // The mapping kept says the contact goes with its account.
    const [load] = await recordedLoads(deps.sasDir);
    expect(load.personContacts).toEqual({ 'Contact-000001': 'Account-000001' });
    expect(loadRecordsInfo(load).linked).toBe(0);
  });
});

describe('FrozenDatasetLoader, a reload that deactivates contacts, over person accounts', () => {
  /** A contact as a reload's plan reads those under the accounts it would delete. */
  interface TargetContact {
    Id: string;
    AccountId: string;
    LastName?: string;
    IsActive__c: boolean;
    IsPersonAccount?: boolean;
  }

  /** What a second reload's account is written with: the contact of the first load's is {@link PLATFORM_CONTACT}. */
  const RELOADED_CONTACT = '003PLATFORM0002';

  /** The user the load writes as, and the date of all it writes until a test says otherwise. */
  const USER = '005000000000001AAA';
  const LOADED = '2026-11-03T09:00:00.000+0000';

  /** The case on the person account, naming its contact, under a key of its own. */
  const CASE = {
    referenceId: 'Case-000001',
    fields: { Subject: 'Broken', Ext__c: 'C-1', ContactId: 'Contact-000001' },
  };

  /**
   * A dataset of one person account loaded, with a case naming its contact
   * when `withCase`, on a target whose contacts the configuration
   * deactivates: `contacts` are those the target holds after it, the one the
   * platform wrote with the account first, as it writes one with each. The
   * contact's describe names `IsPersonAccount` when `flagged`, as an org with
   * person accounts does.
   */
  async function loadedPerson(
    options: { flagged?: boolean; withCase?: boolean; config?: FrozenLoadConfig } = {},
  ) {
    const dataset = personAccountDataset();
    dataset.objects = [
      { objectApiName: 'Account', records: [dataset.objects[0].records[0]] },
      { objectApiName: 'Contact', records: [dataset.objects[1].records[0]] },
      ...(options.withCase ? [{ objectApiName: 'Case', records: [CASE] }] : []),
    ];
    const describes = describeFromDataset(dataset);
    describes.Account.cascadeChildren = [{ childSObject: 'Contact', field: 'AccountId' }];
    const field = { type: 'boolean', createable: true, nillable: false, defaultedOnCreate: true };
    describes.Contact.fields.push({ ...field, name: 'IsActive__c' });
    if (options.flagged) describes.Contact.fields.push({ ...field, name: 'IsPersonAccount' });
    for (const lookup of describes.Case?.fields.filter(({ name }) => name === 'ContactId') ?? []) {
      Object.assign(lookup, { type: 'reference', referenceTo: ['Contact'] });
    }
    const contacts: TargetContact[] = [];
    const rows: Record<string, Array<Record<string, unknown>>> = {
      Account: [],
      Contact: contacts as unknown as Array<Record<string, unknown>>,
      Case: [],
    };
    const writer = makeWriter([]);
    const { insert, update } = writer;
    writer.insert = vi.fn<FrozenDmlWriter['insert']>(async (org, objectApiName, records) => {
      const outcomes = await insert(org, objectApiName, records);
      outcomes.forEach(({ id: Id, success }, index) => {
        if (!success || Id === undefined) return;
        const row: Record<string, unknown> = {
          ...records[index],
          Id,
          CreatedDate: LOADED,
          LastModifiedDate: LOADED,
          SystemModstamp: LOADED,
          LastModifiedById: USER,
        };
        rows[objectApiName].push(row);
        if (objectApiName !== 'Account') return;
        row.PersonContactId = `003PLATFORM000${rows.Account.length}`;
        contacts.push({
          Id: String(row.PersonContactId),
          AccountId: Id,
          LastName: String(row.LastName),
          IsActive__c: true,
          IsPersonAccount: true,
        });
      });
      return outcomes;
    });
    writer.update = vi.fn<FrozenDmlWriter['update']>(async (org, objectApiName, records) => {
      for (const { Id, IsActive__c } of objectApiName === 'Contact' ? records : []) {
        const held = contacts.find((contact) => contact.Id === Id);
        if (held && typeof IsActive__c === 'boolean') held.IsActive__c = IsActive__c;
      }
      return update(org, objectApiName, records);
    });
    const deps = makeDeps({
      dataset,
      describes,
      writer,
      config: { undeletableObjects: { Contact: 'IsActive__c' }, ...options.config },
      queryImpl: async (_org, soql) => {
        const statement = parseSoql(soql);
        return selectFrom(rows[statement.object] ?? [], statement).map((row) =>
          Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name] ?? null])),
        );
      },
    });
    deps.orgAccess.userId = async () => USER;
    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));
    return { deps, contacts, rows, reload: makeOptions(deps, dataset, { reload: true }) };
  }

  it('never says someone wrote the contact the platform wrote with an account a load created, at its first reload nor at the next', async () => {
    const { deps, reload } = await loadedPerson();

    const plan = await new FrozenDatasetLoader(deps).planLoad(reload);
    const first = await new FrozenDatasetLoader(deps).load(reload);
    const second = await new FrozenDatasetLoader(deps).load(reload);

    expect(plan.keptUnderDeactivated).toEqual({ Account: 1 });
    expect(plan.othersUnderKept).toBeUndefined();
    expect(first.purge).toMatchObject({ deleted: {}, keptUnderDeactivated: { Account: 1 } });
    expect(first.purge.othersUnderKept).toBeUndefined();
    expect(second.purge.othersUnderKept).toBeUndefined();
  });

  it.each([[false], [true]])(
    'deactivates that contact with the others, and counts it, once (told by the contact itself: %s)',
    async (flagged) => {
      const { deps, reload } = await loadedPerson({ flagged });
      const updated = vi.mocked(deps.writer.update);

      const plan = await new FrozenDatasetLoader(deps).planLoad(reload);
      const first = await new FrozenDatasetLoader(deps).load(reload);
      await new FrozenDatasetLoader(deps).load(reload);

      expect(plan.perObject.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        toPurge: 0,
        toDeactivate: 1,
      });
      expect(first.purge.deactivated).toEqual({ Contact: 1 });
      const sent = updated.mock.calls.flatMap(([, , records]) => records);
      expect(sent.filter(({ Id }) => Id === PLATFORM_CONTACT)).toEqual([
        { Id: PLATFORM_CONTACT, IsActive__c: false },
      ]);
      const { keys } = (await deps.mappingStore.deactivatedByReloads?.()) ?? {};
      expect(keys).toContain(PLATFORM_CONTACT);
    },
  );

  it.each([[false], [true]])(
    'deactivates it though a key of the contacts finds it, its account written again with a contact of its own (told by the contact itself: %s)',
    async (flagged) => {
      // Found by its key, it was left active beside the one the platform
      // writes with the new account: two customers of one name.
      const { deps, contacts, reload } = await loadedPerson({
        flagged,
        config: { identityKeys: { Contact: ['LastName'] } },
      });

      const plan = await new FrozenDatasetLoader(deps).planLoad(reload);
      const report = await new FrozenDatasetLoader(deps).load(reload);

      expect(plan.personContacts).toBe(1);
      expect(plan.perObject.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        reusedByKeys: 0,
        toInsert: 0,
        toDeactivate: 1,
      });
      expect(report.status).toBe('completed');
      expect(report.purge.deactivated).toEqual({ Contact: 1 });
      expect(report.purge.othersUnderKept).toBeUndefined();
      expect(contacts.map(({ Id, IsActive__c }) => [Id, IsActive__c])).toEqual([
        [PLATFORM_CONTACT, false],
        [RELOADED_CONTACT, true],
      ]);
      const [last] = await recordedLoads(deps.sasDir);
      expect(last.mapping.get('Contact-000001')).toBe(RELOADED_CONTACT);
    },
  );

  it('names no contact it deactivated as the one of an account the target then refuses', async () => {
    const { deps, contacts, reload } = await loadedPerson({
      withCase: true,
      config: { identityKeys: { Contact: ['LastName'] } },
    });
    const insert = vi.mocked(deps.writer.insert);
    const taken = insert.getMockImplementation() as FrozenDmlWriter['insert'];
    insert.mockImplementation(async (org, objectApiName, records) =>
      objectApiName === 'Account'
        ? records.map(() => ({ success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] }))
        : taken(org, objectApiName, records),
    );
    insert.mockClear();

    const report = await new FrozenDatasetLoader(deps).load(reload);

    expect(contacts.map(({ IsActive__c }) => IsActive__c)).toEqual([false]);
    expect(report.personContact.restored).toBe(0);
    const [last] = await recordedLoads(deps.sasDir);
    expect(last.mapping.has('Contact-000001')).toBe(false);
    const cases = insert.mock.calls.flatMap(([, name, records]) =>
      name === 'Case' ? records : [],
    );
    expect(cases.map(({ ContactId }) => ContactId ?? null)).not.toContain(PLATFORM_CONTACT);
  });

  describe('the date the purge leaves on the account', () => {
    /** Date the account of the first load, as `by` changing it does. */
    const date = (rows: Record<string, Array<Record<string, unknown>>>, at: string, by = USER) =>
      Object.assign(rows.Account[0], { LastModifiedDate: at, LastModifiedById: by });
    const SWEPT = '2026-11-03T09:10:01.000+0000';
    const AFTER = '2026-11-03T09:10:09.000+0000';
    /** What the first load, replaced, keeps of the dates of its records. */
    const kept = async (sasDir: string) => (await recordedLoads(sasDir)).at(-1)?.removalStamps;

    it.each([
      ['before its first delete alone', undefined, SWEPT],
      ['after its last one too', AFTER, AFTER],
    ])(
      'is kept with its load though its sweep moved it %s, the account counting what it deleted',
      async (_when, last, left) => {
        const { deps, rows, reload } = await loadedPerson();
        const purgeSweep = {
          first: async () => date(rows, SWEPT),
          afterPurge: async () => last && date(rows, last),
        };

        const report = await new FrozenDatasetLoader(deps).load({ ...reload, purgeSweep });

        expect(report.purge.deactivated).toEqual({ Contact: 1 });
        expect(await kept(deps.sasDir)).toEqual({ [PERSON]: left });
      },
    );

    it('is kept when the purge stops once its sweep moved it', async () => {
      const { deps, contacts, rows, reload } = await loadedPerson();
      const stop = new AbortController();
      const first = async () => {
        date(rows, SWEPT);
        stop.abort();
      };

      const load = new FrozenDatasetLoader(deps).load({
        ...reload,
        signal: stop.signal,
        purgeSweep: { first, afterPurge: async () => undefined },
      });

      await expect(load).rejects.toBeInstanceOf(FrozenLoadCancelledError);
      expect(contacts[0].IsActive__c).toBe(true);
      expect(await kept(deps.sasDir)).toEqual({ [PERSON]: SWEPT });
    });

    it('is not kept when someone changed the account before the purge, or since it began', async () => {
      const someone = '005000000000077AAA';
      const before = await loadedPerson();
      date(before.rows, '2026-11-03T09:05:00.000+0000', someone);
      const during = await loadedPerson();
      const sweep = (rows: typeof before.rows, by: string) => ({
        first: async () => date(rows, SWEPT, by),
        afterPurge: async () => undefined,
      });

      await new FrozenDatasetLoader(before.deps).load({
        ...before.reload,
        purgeSweep: sweep(before.rows, USER),
      });
      await new FrozenDatasetLoader(during.deps).load({
        ...during.reload,
        purgeSweep: sweep(during.rows, someone),
      });

      expect(await kept(before.deps.sasDir)).toEqual({});
      expect(await kept(during.deps.sasDir)).toEqual({});
    });

    it('is not kept when someone changed the account before a write of the purge that signed it again', async () => {
      const { deps, rows, reload } = await loadedPerson();
      const ahead = new ChangesAhead();
      const seen = new Set<string>();
      const dating: Array<[string, Record<string, number>]> = [];
      const update = deps.writer.update;
      deps.writer.update = vi.fn<FrozenDmlWriter['update']>(async (...sent) => {
        // One record to the org, which signs both when either is written.
        if (sent[1] === 'Contact') date(rows, AFTER);
        return update(...sent);
      });

      const report = await new FrozenDatasetLoader({
        ...deps,
        look: {
          ahead,
          staying: async () => new Map(),
          seenChanged: async () => seen,
          beforeWriting: async (objectApiName) => {
            dating.push([objectApiName, Object.fromEntries(ahead.toGo())]);
            if (rows.Account[0].LastModifiedById !== USER) seen.add(PERSON.slice(0, 15));
          },
        },
      }).load({
        ...reload,
        purgeSweep: {
          first: async () => date(rows, SWEPT, '005000000000077AAA'),
          afterPurge: async () => undefined,
        },
      });

      expect(report.purge.deactivated).toEqual({ Contact: 1 });
      // Not deleted, the account is among what is read before the contact is written.
      expect(dating).toEqual([['Contact', { Account: 1 }]]);
      expect(ahead.toGo()).toEqual(new Map());
      expect(rows.Account[0]).toMatchObject({ LastModifiedDate: AFTER, LastModifiedById: USER });
      expect(await kept(deps.sasDir)).toEqual({});
    });
  });

  it('leaves the contact a key finds with its account, both found again', async () => {
    const { deps, contacts, reload } = await loadedPerson({
      config: { identityKeys: { Account: ['LastName'], Contact: ['LastName'] } },
    });

    const report = await new FrozenDatasetLoader(deps).load(reload);

    expect(report.purge).toMatchObject({ deleted: {}, deactivated: {} });
    expect(contacts.map(({ Id, IsActive__c }) => [Id, IsActive__c])).toEqual([
      [PLATFORM_CONTACT, true],
    ]);
  });

  it.each([
    ['deactivates', { identityKeys: { Case: ['Ext__c'] } }],
    // A key of the contacts finds the contact, never the account it goes with.
    ['deactivates', { identityKeys: { Case: ['Ext__c'], Contact: ['LastName'] } }],
    ['deletes', { identityKeys: { Case: ['Ext__c'] }, undeletableObjects: {} }],
  ] satisfies Array<[string, FrozenLoadConfig]>)(
    'refuses, nothing written, over a case it finds that names the contact it %s, and says to key the accounts (%j)',
    async (does, config) => {
      const { deps, reload } = await loadedPerson({ withCase: true, config });
      const wrote = () =>
        [deps.writer.insert, deps.writer.update, deps.writer.delete].map(
          (call) => vi.mocked(call).mock.calls.length,
        );
      const before = wrote();

      const planned = new FrozenDatasetLoader(deps).planLoad(reload);
      await expect(planned).rejects.toBeInstanceOf(ReloadTakesAlongError);
      const refused = await new FrozenDatasetLoader(deps).load(reload).catch((err: Error) => err);

      expect(refused).toBeInstanceOf(ReloadTakesAlongError);
      const { message } = refused as Error;
      expect(message).toContain(
        `whose lookup names a record its purge ${does} — Case (1, ContactId to Contact)`,
      );
      expect(message).toContain("for a person account's contact, give them to Account");
      expect(wrote()).toEqual(before);
    },
  );

  it('goes through once the accounts have identity keys, as that refusal says: account, contact and case found again', async () => {
    const { deps, contacts, rows, reload } = await loadedPerson({
      withCase: true,
      config: { identityKeys: { Account: ['LastName'], Case: ['Ext__c'] } },
    });

    const report = await new FrozenDatasetLoader(deps).load(reload);

    expect(report.status).toBe('completed');
    expect(report.purge).toMatchObject({ deleted: {}, deactivated: {} });
    expect(rows.Account).toHaveLength(1);
    expect(contacts.map(({ Id, IsActive__c }) => [Id, IsActive__c])).toEqual([
      [PLATFORM_CONTACT, true],
    ]);
    expect(rows.Case.map(({ ContactId }) => ContactId)).toEqual([PLATFORM_CONTACT]);
  });

  it('leaves one a reload deactivated and someone brought back, and counts it as someone’s', async () => {
    const { deps, contacts, reload } = await loadedPerson({ flagged: true });
    await new FrozenDatasetLoader(deps).load(reload);
    contacts[0].IsActive__c = true;

    const second = await new FrozenDatasetLoader(deps).load(reload);

    expect(second.purge.othersUnderKept).toEqual({ someones: { Contact: 1 }, untold: {} });
    expect(contacts[0].IsActive__c).toBe(true);
  });

  it('counts the one someone made by hand under that account beside it', async () => {
    const { deps, contacts, reload } = await loadedPerson();
    contacts.push({ Id: '003BYHAND000001', AccountId: PERSON, IsActive__c: true });

    const plan = await new FrozenDatasetLoader(deps).planLoad(reload);

    expect(plan.keptUnderDeactivated).toEqual({ Account: 1 });
    expect(plan.othersUnderKept).toEqual({ someones: { Contact: 1 }, untold: {} });
  });

  it('counts one the reload matches by an identity key and no load created', async () => {
    // The reload links it, as a load before would have: it was someone's
    // before either, and hangs from the account the reload keeps.
    const { deps, contacts, reload } = await loadedPerson({
      config: { identityKeys: { Contact: ['Email'] } },
    });
    const byHand = '003BYHAND000001';
    contacts.push({ Id: byHand, AccountId: PERSON, IsActive__c: true });
    const dataset = structuredClone(reload.dataset);
    dataset.objects[1].records.push({
      referenceId: 'Contact-000002',
      fields: { LastName: 'Roe', AccountId: 'Account-000001', Email: 'roe@example.com' },
    });
    const query = vi.mocked(deps.orgAccess.query).getMockImplementation() as Query;
    vi.mocked(deps.orgAccess.query).mockImplementation(async (org, soql) =>
      soql.startsWith('SELECT Id, Email FROM Contact')
        ? [{ Id: byHand, Email: 'roe@example.com' }]
        : query(org, soql),
    );

    const plan = await new FrozenDatasetLoader(deps).planLoad({ ...reload, dataset });

    expect(plan.othersUnderKept).toEqual({ someones: { Contact: 1 }, untold: {} });
  });

  it('tells the contact of an account written by a load that was killed before it could name it', async () => {
    // Such a load names the account alone, its journal holding what the
    // target answered it created: the contact says itself whose it is.
    const { deps, contacts, reload } = await loadedPerson({ flagged: true });
    const file = deps.mappingStore.filePath;
    const { personContacts, ...sas } = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(personContacts).toEqual({ 'Contact-000001': 'Account-000001' });
    delete sas.mapping['Contact-000001'];
    fs.writeFileSync(file, JSON.stringify(sas));

    const plan = await new FrozenDatasetLoader(deps).planLoad(reload);
    contacts.push({
      Id: '003BYHAND000001',
      AccountId: PERSON,
      IsActive__c: true,
      IsPersonAccount: false,
    });
    const withAnother = await new FrozenDatasetLoader(deps).planLoad(reload);

    expect(plan.keptUnderDeactivated).toEqual({ Account: 1 });
    expect(plan.othersUnderKept).toBeUndefined();
    expect(withAnother.othersUnderKept).toEqual({ someones: { Contact: 1 }, untold: {} });
  });
});

describe('FrozenDatasetLoader, the name of an account of either kind', () => {
  /**
   * A business account and a person account as a dataset of an org with
   * person accounts holds them: the rules cleared every name and the flag
   * that tells them apart; the business account holds no last name, the
   * person account one the rules cleared or made up.
   */
  function accountsOfBothKinds(person: Record<string, unknown> = {}): FrozenDataset {
    return {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            {
              referenceId: 'Account-000001',
              fields: { Name: '', FirstName: null, LastName: null, IsPersonAccount: '' },
            },
            {
              referenceId: 'Account-000002',
              fields: {
                Name: '',
                FirstName: 'Ada',
                LastName: 'Example',
                IsPersonAccount: '',
                ...person,
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
  }

  /**
   * The accounts of an org with person accounts, as its describe gives them:
   * neither the name nor the last name required, the flag not createable.
   */
  const PERSON_ACCOUNT_TARGET: Record<string, TargetObjectDescribe> = {
    Account: {
      name: 'Account',
      fields: [
        {
          name: 'Name',
          type: 'string',
          createable: true,
          nillable: true,
          defaultedOnCreate: false,
        },
        {
          name: 'FirstName',
          type: 'string',
          createable: true,
          nillable: true,
          defaultedOnCreate: false,
        },
        {
          name: 'LastName',
          type: 'string',
          createable: true,
          nillable: true,
          defaultedOnCreate: false,
        },
        {
          name: 'IsPersonAccount',
          type: 'boolean',
          createable: false,
          nillable: false,
          defaultedOnCreate: true,
        },
        {
          name: 'PersonContactId',
          type: 'reference',
          referenceTo: ['Contact'],
          createable: false,
          nillable: true,
          defaultedOnCreate: false,
        },
      ],
    },
  };

  it("gives a business account whose name the rules cleared the declared default, and a person account none, its name being the platform's", async () => {
    // Run into an org with person accounts, the describe called no name
    // required, the declared default was ignored, and every business account
    // was refused "REQUIRED_FIELD_MISSING: Required fields are missing: [Name]".
    const dataset = accountsOfBothKinds();
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes: PERSON_ACCOUNT_TARGET,
      writer: makeWriter(calls),
      config: { requiredFieldDefaults: { 'Account.Name': 'Frozen account' } },
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'Account')).toEqual([
      { Name: 'Frozen account' },
      { FirstName: 'Ada', LastName: 'Example' },
    ]);
    expect(report.requiredDefaults).toEqual([
      { objectApiName: 'Account', field: 'Name', value: 'Frozen account', affectedRecords: 1 },
    ]);
    expect(report.status).toBe('completed');
  });

  it('counts in the preview only the business accounts a default for the name fills', async () => {
    const dataset = accountsOfBothKinds();
    const deps = makeDeps({
      dataset,
      describes: PERSON_ACCOUNT_TARGET,
      writer: makeWriter([]),
      config: { requiredFieldDefaults: { 'Account.Name': 'Frozen account' } },
    });

    const plan = await new FrozenDatasetLoader(deps).planLoad(makeOptions(deps, dataset));

    expect(plan.requiredDefaults).toEqual([
      { objectApiName: 'Account', field: 'Name', affectedRecords: 1 },
    ]);
  });

  it("asks a default for a business account's name and a person account's last name the rules cleared, writing nothing", async () => {
    const dataset = accountsOfBothKinds({ LastName: '' });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes: PERSON_ACCOUNT_TARGET,
      writer: makeWriter(calls),
    });

    await expect(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset))).rejects.toThrow(
      /requiredFieldDefaults\["Account\.Name"\]: a string for this required field of a business account[\s\S]*requiredFieldDefaults\["Account\.LastName"\]: a string for this required field of a person account/,
    );
    expect(calls).toEqual([]);
  });

  it("gives a person account's last name its default, and a business account none", async () => {
    const dataset = accountsOfBothKinds({ LastName: '' });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes: PERSON_ACCOUNT_TARGET,
      writer: makeWriter(calls),
      config: {
        requiredFieldDefaults: { 'Account.Name': 'Frozen account', 'Account.LastName': 'Frozen' },
      },
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'Account')).toEqual([
      { Name: 'Frozen account' },
      { FirstName: 'Ada', LastName: 'Frozen' },
    ]);
  });

  describe('a target that requires a field of contacts, which it shows on an account too', () => {
    const describes: Record<string, TargetObjectDescribe> = {
      Account: {
        ...PERSON_ACCOUNT_TARGET.Account,
        fields: [
          ...PERSON_ACCOUNT_TARGET.Account.fields,
          {
            name: 'Birth_Date__pc',
            type: 'date',
            createable: true,
            nillable: false,
            defaultedOnCreate: false,
          },
        ],
      },
    };

    it('asks no default for it of a dataset of companies, and loads them', async () => {
      const dataset = accountsOfBothKinds();
      const [accounts] = dataset.objects;
      accounts.records = [{ ...accounts.records[0], fields: { Name: 'Example Company' } }];
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, describes, writer: makeWriter(calls) });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(report.status).toBe('completed');
      expect(insertedOf(calls, 'Account')).toEqual([{ Name: 'Example Company' }]);
    });

    it('asks one of the person accounts, and gives it to them alone', async () => {
      const dataset = accountsOfBothKinds();
      dataset.objects[0].records[0].fields.Name = 'Example Company';
      const calls: DmlCall[] = [];
      const undeclared = makeDeps({ dataset, describes, writer: makeWriter(calls) });
      await expect(
        new FrozenDatasetLoader(undeclared).load(makeOptions(undeclared, dataset)),
      ).rejects.toThrow(
        /requiredFieldDefaults\["Account\.Birth_Date__pc"\][^;]*of a person account/,
      );
      expect(calls).toEqual([]);

      const declared = makeDeps({
        dataset,
        describes,
        writer: makeWriter(calls),
        config: { requiredFieldDefaults: { 'Account.Birth_Date__pc': '1990-01-01' } },
      });
      await new FrozenDatasetLoader(declared).load(makeOptions(declared, dataset));

      expect(insertedOf(calls, 'Account')).toEqual([
        { Name: 'Example Company' },
        { FirstName: 'Ada', LastName: 'Example', Birth_Date__pc: '1990-01-01' },
      ]);
    });
  });

  it('sends a person account without the name a rule made up for it, and a business account with it', async () => {
    const dataset = accountsOfBothKinds({ Name: 'Made Up Name' });
    dataset.objects[0].records[0].fields.Name = 'Made Up Company';
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, describes: PERSON_ACCOUNT_TARGET, writer: makeWriter(calls) });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'Account')).toEqual([
      { Name: 'Made Up Company' },
      { FirstName: 'Ada', LastName: 'Example' },
    ]);
  });
});
