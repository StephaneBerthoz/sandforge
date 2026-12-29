import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { loadRecordsLeft } from './loadRecords.js';
import {
  FrozenDatasetLoader,
  LoadConfigError,
  ReloadTakesAlongError,
  type FrozenDatasetLoaderDeps,
} from './FrozenDatasetLoader.js';
import type { FrozenDataset } from './types.js';
import type {
  FrozenDmlWriter,
  FrozenLoadConfig,
  TargetFieldDescribe,
  TargetObjectDescribe,
} from './loadTypes.js';

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

type Row = Record<string, unknown>;

/** The key prefix of each object's ids, as an org gives them. */
const PREFIX: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Project__c: 'a01',
  Pricebook2: '01s',
  Product2: '01t',
  PricebookEntry: '01u',
};

function field(overrides: Partial<TargetFieldDescribe>): TargetFieldDescribe {
  return {
    name: 'Field__c',
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    ...overrides,
  };
}

const DESCRIBES: Record<string, TargetObjectDescribe> = {
  Account: {
    name: 'Account',
    fields: [field({ name: 'Name', nillable: false, nameField: true })],
    // As an org lists what goes with an account: its contacts, not the
    // records of a custom lookup, which the org empties.
    cascadeChildren: [{ childSObject: 'Contact', field: 'AccountId' }],
  },
  Contact: {
    name: 'Contact',
    fields: [
      field({ name: 'LastName', nillable: false }),
      field({ name: 'Birthdate', type: 'date' }),
      field({ name: 'LastSeen__c', type: 'datetime' }),
      field({ name: 'IsActive__c', type: 'boolean' }),
      field({ name: 'AccountId', type: 'reference', referenceTo: ['Account'] }),
    ],
  },
  Project__c: {
    name: 'Project__c',
    fields: [
      field({ name: 'Name', nillable: false, nameField: true }),
      field({ name: 'ExternalId__c' }),
      field({ name: 'Account__c', type: 'reference', referenceTo: ['Account'] }),
    ],
  },
  Badge__c: {
    name: 'Badge__c',
    fields: [field({ name: 'Label__c', nillable: false }), field({ name: 'Rank__c' })],
  },
  Pricebook2: { name: 'Pricebook2', fields: [field({ name: 'Name' })] },
  Product2: { name: 'Product2', fields: [field({ name: 'Name', nameField: true })] },
  PricebookEntry: {
    name: 'PricebookEntry',
    fields: [
      field({ name: 'UnitPrice', type: 'currency' }),
      field({ name: 'Pricebook2Id', type: 'reference', referenceTo: ['Pricebook2'] }),
      field({ name: 'Product2Id', type: 'reference', referenceTo: ['Product2'] }),
    ],
  },
};

/**
 * A target in memory that reads SOQL as an org does (`memorySoql`), refuses a
 * reference compared to what is no id and a date compared to a quoted text,
 * and deletes as an org does: an account's contacts go with it, and a
 * custom lookup naming it is emptied. It holds its standard price book.
 */
function keyedOrg() {
  const rows = new Map<string, Row[]>([
    ['Pricebook2', [{ Id: '01sxx0000000STDAAA', Name: 'Standard Price Book', IsStandard: true }]],
  ]);
  const asked: string[] = [];
  let counter = 0;
  const rowsOf = (objectApiName: string): Row[] => {
    const list = rows.get(objectApiName) ?? [];
    rows.set(objectApiName, list);
    return list;
  };
  const remove = (objectApiName: string, id: string): void => {
    const list = rowsOf(objectApiName);
    const at = list.findIndex((row) => row.Id === id);
    if (at < 0) return;
    list.splice(at, 1);
    if (objectApiName !== 'Account') return;
    for (const contact of rowsOf('Contact').filter((row) => row.AccountId === id)) {
      remove('Contact', String(contact.Id));
    }
    for (const project of rowsOf('Project__c')) {
      if (project.Account__c === id) project.Account__c = null;
    }
  };
  const refuseAsTheOrg = (soql: string): void => {
    const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
    for (const f of DESCRIBES[object]?.fields ?? []) {
      const compared = new RegExp(`\\b${f.name} = ('[^']*'|[^ )]+)`).exec(soql)?.[1];
      if (compared === undefined) continue;
      if (f.type === 'reference' && !/^'[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?'$/.test(compared)) {
        throw new Error(`INVALID_QUERY_FILTER_OPERATOR: invalid ID field: ${compared}`);
      }
      if (f.type === 'date' && compared.startsWith("'")) {
        throw new Error(
          `INVALID_FIELD: value of filter criterion for field '${f.name}' must be of type date ` +
            'and should not be enclosed in quotes',
        );
      }
    }
  };
  const writer: FrozenDmlWriter = {
    insert: vi.fn(async (_org: string, objectApiName: string, records: Row[]) =>
      records.map((record) => {
        const id = `${PREFIX[objectApiName] ?? 'a0X'}xx${String(++counter).padStart(10, '0')}AAA`;
        rowsOf(objectApiName).push({ ...record, Id: id });
        return { id, success: true, errors: [] };
      }),
    ),
    update: vi.fn(async (_org: string, objectApiName: string, records: Row[]) =>
      records.map((record) => {
        const row = rowsOf(objectApiName).find((r) => r.Id === record.Id);
        if (!row) return { id: String(record.Id), success: false, errors: ['ENTITY_IS_DELETED'] };
        Object.assign(row, record);
        return { id: String(record.Id), success: true, errors: [] };
      }),
    ),
    delete: vi.fn(async (_org: string, objectApiName: string, ids: string[]) =>
      ids.map((id) => {
        remove(objectApiName, id);
        return { id, success: true, errors: [] };
      }),
    ),
  };
  const query = async (_org: string, soql: string): Promise<Row[]> => {
    asked.push(soql);
    refuseAsTheOrg(soql);
    const statement = parseSoql(soql);
    return selectFrom(rowsOf(statement.object), statement).map((row) =>
      Object.fromEntries((statement.columns ?? []).map((c) => [c, row[c] ?? null])),
    );
  };
  return {
    writer,
    asked,
    rows: (objectApiName: string): Row[] => rowsOf(objectApiName).map((row) => ({ ...row })),
    writes: (): number =>
      [writer.insert, writer.update, writer.delete].reduce(
        (sum, call) => sum + vi.mocked(call).mock.calls.length,
        0,
      ),
    deps(config: FrozenLoadConfig): FrozenDatasetLoaderDeps & { sasDir: string } {
      const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-reload-keys-'));
      tmpDirs.push(sasDir);
      return {
        orgAccess: {
          query: vi.fn(query),
          describe: vi.fn(async (_org: string, objectApiName: string) => {
            const described = DESCRIBES[objectApiName];
            if (!described) throw new Error(`sObject ${objectApiName} not found`);
            return described;
          }),
          picklistValues: vi.fn(async () => []),
        },
        writer,
        guard: new ProductionGuard(),
        mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
        recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => null) },
        mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
        sasGuard: new SasPathGuard(repoRoot),
        config,
        sasDir,
      };
    },
  };
}

/** A dataset of the records given per object, by referenceId. */
function ds(objects: Record<string, Record<string, Row>>): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: Object.entries(objects).map(([objectApiName, records]) => ({
      objectApiName,
      records: Object.entries(records).map(([referenceId, fields]) => ({ referenceId, fields })),
    })),
    recordTypes: {},
    personContactSidecar: [],
  };
}

/** A load of `dataset` into a fresh target, then the options to load it there again. */
async function loadedOnce(config: FrozenLoadConfig, dataset: FrozenDataset) {
  const org = keyedOrg();
  const deps = org.deps(config);
  const options = {
    orgId: '00D-target',
    orgTier: 'development' as const,
    dataset,
    sasDir: deps.sasDir,
  };
  const first = await new FrozenDatasetLoader(deps).load(options);
  expect(first.status).toBe('completed');
  return { org, deps, options };
}

describe('a Frozen reload that finds a record again but not what its lookup names', () => {
  const projects = ds({
    Account: {
      'Account-000001': { Name: 'Aster Conseil' },
      'Account-000002': { Name: 'Delta SAS' },
    },
    Project__c: {
      'Project__c-000001': { Name: 'P1', ExternalId__c: 'E-1', Account__c: 'Account-000001' },
      'Project__c-000002': { Name: 'P2', ExternalId__c: 'E-2', Account__c: 'Account-000002' },
    },
  });

  it('is refused before anything is written, in its dry run as in its run, and names the lookup', async () => {
    // Found by its external id, each project was kept while the purge
    // deleted the account it named, which the org emptied it of: the reload
    // said completed, and the verification passed.
    const { org, deps, options } = await loadedOnce(
      { identityKeys: { Project__c: ['ExternalId__c'] } },
      projects,
    );
    const before = org.writes();

    await expect(
      new FrozenDatasetLoader(deps).planLoad({ ...options, reload: true }),
    ).rejects.toBeInstanceOf(ReloadTakesAlongError);
    const outcome = await new FrozenDatasetLoader(deps).load({ ...options, reload: true }).then(
      (report) => report.status,
      (err: unknown) => err,
    );

    expect(outcome).toBeInstanceOf(ReloadTakesAlongError);
    expect((outcome as Error).message).toBe(
      'This reload finds in the target 2 record(s) whose lookup names a record its purge deletes ' +
        '— Project__c (2, Account__c to Account): the target empties such a lookup, or refuses ' +
        'the delete, and the reload does not find that record again, so they would stand without ' +
        'it. Nothing was written. Give the records they name identity keys too, so that the ' +
        'reload finds them again, or delete first, with a removal, what the load created, then ' +
        'load the dataset again.',
    );
    expect(org.writes()).toBe(before);
    expect(org.rows('Project__c').every((project) => typeof project.Account__c === 'string')).toBe(
      true,
    );
  });

  it('goes through once what the lookup names has identity keys too, the lookup kept', async () => {
    const { org, deps, options } = await loadedOnce(
      { identityKeys: { Project__c: ['ExternalId__c'] } },
      projects,
    );
    const accounts = org.rows('Account').map((account) => account.Id);
    const keyed = org.deps({ identityKeys: { Account: ['Name'], Project__c: ['ExternalId__c'] } });

    const report = await new FrozenDatasetLoader({
      ...keyed,
      mappingStore: deps.mappingStore,
    }).load({ ...options, reload: true });

    expect(report.status).toBe('completed');
    expect(org.rows('Account').map((account) => account.Id)).toEqual(accounts);
    expect(org.rows('Project__c').map((project) => project.Account__c)).toEqual(accounts);
  });
});

describe('a Frozen reload of records that share an identity key', () => {
  it("finds each again apart, keeps them all and their children under each, and still names them as the load's", async () => {
    // Matched on one account, the second was purged, both contacts went
    // under the first, and the account kept was no longer named as created.
    const dataset = ds({
      Account: {
        'Account-000001': { Name: 'Atlas Conseil' },
        'Account-000002': { Name: 'Atlas Conseil' },
      },
      Contact: {
        'Contact-000001': { LastName: 'Perrin', AccountId: 'Account-000001' },
        'Contact-000002': { LastName: 'Renard', AccountId: 'Account-000002' },
      },
    });
    const { org, deps, options } = await loadedOnce(
      { identityKeys: { Account: ['Name'] } },
      dataset,
    );
    const accounts = org.rows('Account').map((account) => account.Id);

    const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    expect(report.status).toBe('completed');
    // As many in the target as in the dataset: nothing more is written, nothing said.
    expect(report).not.toHaveProperty('keysShared');
    expect(org.rows('Account').map((account) => account.Id)).toEqual(accounts);
    expect(org.rows('Contact').map((contact) => [contact.LastName, contact.AccountId])).toEqual([
      ['Perrin', accounts[0]],
      ['Renard', accounts[1]],
    ]);
    const store = new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    });
    const last = (await store.recordedLoads()).at(-1);
    expect(loadRecordsLeft(last!).find((o) => o.objectApiName === 'Account')?.ids).toHaveLength(2);
  });

  it("inserts those the target holds fewer of, and gives none of the target's records to two", async () => {
    const twoNamed = ds({
      Account: {
        'Account-000001': { Name: 'Atlas Conseil' },
        'Account-000002': { Name: 'Atlas Conseil' },
      },
    });
    const { org, deps, options } = await loadedOnce(
      { identityKeys: { Account: ['Name'] } },
      ds({ Account: { 'Account-000001': { Name: 'Atlas Conseil' } } }),
    );
    const [kept] = org.rows('Account').map((account) => account.Id);

    const said: string[] = [];

    const plan = await new FrozenDatasetLoader(deps).planLoad({
      ...options,
      dataset: twoNamed,
      reload: true,
    });
    const report = await new FrozenDatasetLoader(deps).load({
      ...options,
      dataset: twoNamed,
      reload: true,
      onProgress: (event) => said.push(event.message),
    });

    expect(plan.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      toInsert: 1,
      reusedByKeys: 1,
    });
    // Linked to the one account before, the second is now inserted: counted
    // and said, by counts alone, in the dry run, the report and the line.
    expect(plan.keysShared).toEqual([
      {
        objectApiName: 'Account',
        count: 2,
        inserted: 1,
        note: '2 records share an identity key the target holds fewer records of: 1 would be inserted',
      },
    ]);
    expect(report.keysShared?.map(({ note }) => note)).toEqual([
      '2 records share an identity key the target holds fewer records of: 1 inserted',
    ]);
    expect(said).toContain(
      'Reference data: 1 reused — Account: 2 records share an identity key the target holds ' +
        'fewer records of: 1 inserted',
    );
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 1,
      reused: 1,
    });
    expect(org.rows('Account')).toHaveLength(2);
    expect(org.rows('Account')[0].Id).toBe(kept);
  });
});

describe('a Frozen reload keyed on a lookup or a date', () => {
  const perrin = ds({
    Account: { 'Account-000001': { Name: 'Atlas' } },
    Contact: {
      'Contact-000001': {
        LastName: 'Perrin',
        Birthdate: '1980-03-01',
        LastSeen__c: '2026-01-02T10:00:00.000+0000',
        AccountId: 'Account-000001',
      },
    },
  });

  it.each([[['AccountId', 'LastName']], [['LastName', 'Birthdate']]])(
    'finds the record again by %j, asking the org what it reads',
    async (keys) => {
      // Asked `AccountId = 'Account-000001'` and `Birthdate = '1980-03-01'`,
      // the org refused the read, and the reload stopped before its purge.
      const { org, deps, options } = await loadedOnce(
        { identityKeys: { Contact: keys, Account: ['Name'] } },
        perrin,
      );
      const [contact] = org.rows('Contact');
      org.asked.length = 0;

      const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

      const sent = org.asked.filter((soql) => soql.includes('FROM Contact WHERE (')).join('\n');
      expect(sent).not.toContain("'Account-000001'");
      expect(sent).not.toContain("Birthdate = '");
      expect(report.status).toBe('completed');
      expect(org.rows('Contact').map((row) => row.Id)).toEqual([contact.Id]);
      expect(report.perObject.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        inserted: 0,
        reused: 1,
      });
    },
  );

  it('inserts a record whose lookup key names a parent it does not find, asking nothing of it', async () => {
    const { org, deps, options } = await loadedOnce(
      { identityKeys: { Contact: ['AccountId', 'LastName'] } },
      perrin,
    );
    org.asked.length = 0;

    const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    expect(report.status).toBe('completed');
    expect(org.asked.filter((soql) => soql.includes('FROM Contact WHERE ('))).toEqual([]);
    expect(org.rows('Contact')).toHaveLength(1);
    expect(org.rows('Contact')[0].AccountId).toBe(org.rows('Account')[0].Id);
  });

  it('refuses, before it reads the object or writes anything, a key no statement compares', async () => {
    const { org, deps, options } = await loadedOnce({}, perrin);
    const before = org.writes();
    org.asked.length = 0;
    const keyed = org.deps({ identityKeys: { Account: ['Name'], Contact: ['LastSeen__c'] } });

    const outcome = await new FrozenDatasetLoader({ ...keyed, mappingStore: deps.mappingStore })
      .load({ ...options, reload: true })
      .then(
        (report) => report.status,
        (err: unknown) => err,
      );

    expect(outcome).toBeInstanceOf(LoadConfigError);
    expect((outcome as Error).message).toBe(
      'Contact.LastSeen__c cannot be an identity key: the target types it datetime, which a ' +
        'reload cannot look a record up by. Nothing was written. Key Contact on an external id ' +
        'or on text fields in identityKeys of the configuration, then load again.',
    );
    // What the panel words in the interface language.
    expect((outcome as LoadConfigError).uncomparableKey).toEqual({
      objectApiName: 'Contact',
      field: 'LastSeen__c',
      type: 'datetime',
    });
    expect(org.asked.filter((soql) => soql.includes('FROM Contact WHERE ('))).toEqual([]);
    expect(org.writes()).toBe(before);

    // The way out it names: keyed on text, the reload goes through.
    const onText = org.deps({ identityKeys: { Account: ['Name'], Contact: ['LastName'] } });
    const report = await new FrozenDatasetLoader({
      ...onText,
      mappingStore: deps.mappingStore,
    }).load({ ...options, reload: true });
    expect(report.status).toBe('completed');
  });
});

describe('a Frozen reload keyed on a lookup whose record is matched after the identity keys', () => {
  it('finds again a standard price, keyed on the price book the catalog links', async () => {
    // Asked before the standard price book was looked up, the price named a
    // book the reload had not matched: never looked up, it was deleted and
    // inserted again at every reload.
    const dataset: FrozenDataset = {
      ...ds({
        Pricebook2: { 'Pricebook2-000001': { Name: 'Standard' } },
        Product2: { 'Product2-000001': { Name: 'Rack' } },
        PricebookEntry: {
          'PricebookEntry-000001': {
            Pricebook2Id: 'Pricebook2-000001',
            Product2Id: 'Product2-000001',
            UnitPrice: 9,
          },
        },
      }),
      standardPricebook: 'Pricebook2-000001',
    };
    const { org, deps, options } = await loadedOnce(
      { identityKeys: { Product2: ['Name'], PricebookEntry: ['Pricebook2Id', 'Product2Id'] } },
      dataset,
    );
    const [price] = org.rows('PricebookEntry');

    const plan = await new FrozenDatasetLoader(deps).planLoad({ ...options, reload: true });
    const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    expect(plan.perObject.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
      toInsert: 0,
      reusedByKeys: 1,
      toPurge: 0,
    });
    expect(plan).not.toHaveProperty('keysLeftEmpty');
    expect(report.status).toBe('completed');
    expect(org.rows('PricebookEntry')).toEqual([price]);
    expect(org.writer.delete).not.toHaveBeenCalled();
  });

  it('finds again a contact keyed on an account found by the name its default gives it', async () => {
    const { org, deps, options } = await loadedOnce(
      {
        identityKeys: { Contact: ['AccountId', 'LastName'], Account: ['Name'] },
        requiredFieldDefaults: { 'Account.Name': 'Client {n}' },
      },
      ds({
        Account: { 'Account-000001': { Name: '' } },
        Contact: { 'Contact-000001': { LastName: 'Perrin', AccountId: 'Account-000001' } },
      }),
    );
    const [contact] = org.rows('Contact');

    const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    expect(report.status).toBe('completed');
    expect(org.rows('Contact')).toEqual([contact]);
  });

  it('gives back to each record the one the load before wrote for it, under a key a default fills', async () => {
    // Two badges under one label: the first of them was given the record
    // the load before had written for the second.
    const { org, deps, options } = await loadedOnce(
      {
        identityKeys: { Badge__c: ['Label__c'] },
        requiredFieldDefaults: { 'Badge__c.Label__c': 'Anonymized' },
      },
      ds({
        Badge__c: {
          'Badge__c-000001': { Rank__c: '1', Label__c: '' },
          'Badge__c-000002': { Rank__c: '2', Label__c: '' },
        },
      }),
    );
    const [first, second] = org.rows('Badge__c');
    await org.writer.delete('00D-target', 'Badge__c', [String(first.Id)]);

    await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    const [last] = await deps.mappingStore.previousLoads();
    expect(last.mapping.get('Badge__c-000002')).toBe(second.Id);
    expect(last.mapping.get('Badge__c-000001')).not.toBe(second.Id);
  });
});

describe('a Frozen reload over a load holding records the configuration deactivates', () => {
  const declared = { undeletableObjects: { Contact: 'IsActive__c' } };

  it('keeps at every reload the account a contact an earlier reload deactivated hangs from', async () => {
    // Read by the contacts it deactivates alone, the second reload deleted
    // the account the first one kept, and the org took along the contact
    // that one had deactivated.
    const dataset = ds({
      Account: { 'Account-000001': { Name: 'Atlas' } },
      Contact: { 'Contact-000001': { LastName: 'Perrin', AccountId: 'Account-000001' } },
    });
    const { org, deps, options } = await loadedOnce(declared, dataset);
    const [account] = org.rows('Account');
    const [contact] = org.rows('Contact');

    const first = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });
    const second = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    expect([first.status, second.status]).toEqual(['completed', 'completed']);
    expect(second.purge).toMatchObject({
      deleted: {},
      deactivated: { Contact: 1 },
      failures: [],
      keptUnderDeactivated: { Account: 2 },
    });
    expect(vi.mocked(org.writer.delete)).not.toHaveBeenCalled();
    expect(org.rows('Contact').find((row) => row.Id === contact.Id)).toMatchObject({
      IsActive__c: false,
      AccountId: account.Id,
    });
    expect(org.rows('Account').map((row) => row.Name)).toEqual(['Atlas', 'Atlas', 'Atlas']);
  });

  /** The load, a contact someone made under its account and deactivated, then a reload. */
  async function reloadedOverOneMadeByHand() {
    const loaded = await loadedOnce(
      declared,
      ds({
        Account: { 'Account-000001': { Name: 'Atlas' } },
        Contact: { 'Contact-000001': { LastName: 'Perrin', AccountId: 'Account-000001' } },
      }),
    );
    const { org, deps, options } = loaded;
    const [account] = org.rows('Account');
    await org.writer.insert('00D-target', 'Contact', [
      { LastName: 'Morel', AccountId: account.Id, IsActive__c: false },
    ]);
    const first = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });
    return { ...loaded, first };
  }

  it('tells the contact someone made and deactivated from the one an earlier reload did', async () => {
    // Told by its state alone, the first read as one a reload had
    // deactivated, and nothing said that it was someone's.
    const { deps, options, first } = await reloadedOverOneMadeByHand();
    const said: string[] = [];

    const plan = await new FrozenDatasetLoader(deps).planLoad({ ...options, reload: true });
    const second = await new FrozenDatasetLoader(deps).load({
      ...options,
      reload: true,
      onProgress: (event) => said.push(event.message),
    });

    const someones = { someones: { Contact: 1 }, untold: {} };
    expect(first.purge.othersUnderKept).toEqual(someones);
    expect(plan.othersUnderKept).toEqual(someones);
    expect(second.purge.othersUnderKept).toEqual(someones);
    expect(said.join('\n')).toContain(
      "of what hangs from them, written by no load of the sas, someone's: Contact (1)",
    );
  });

  it('says it cannot tell them apart in a sas whose reloads did not record what they deactivated', async () => {
    const { deps, options } = await reloadedOverOneMadeByHand();
    const file = deps.mappingStore.filePath;
    const { deactivated, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(deactivated).toMatchObject({ whole: true });
    expect(deactivated.ids).toHaveLength(1);
    fs.writeFileSync(file, JSON.stringify(older));

    const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    // Kept as before, both of them: what a reload keeps does not wait on it.
    expect(report.purge).toMatchObject({
      deleted: {},
      keptUnderDeactivated: { Account: 2 },
      othersUnderKept: { someones: {}, untold: { Contact: 2 } },
    });
  });

  it('says nothing of others when all that hangs from what it keeps is the loads’', async () => {
    const { deps, options } = await loadedOnce(
      declared,
      ds({
        Account: { 'Account-000001': { Name: 'Atlas' } },
        Contact: { 'Contact-000001': { LastName: 'Perrin', AccountId: 'Account-000001' } },
      }),
    );
    await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    expect(report.purge.keptUnderDeactivated).toEqual({ Account: 2 });
    expect(report.purge.othersUnderKept).toBeUndefined();
  });

  it('keeps an account a contact made by hand since hangs from, though the load wrote no contact under it', async () => {
    // Read by the contacts it deactivates alone, the purge deleted the
    // account, and the org took along the contact someone made under it.
    const dataset = ds({
      Account: {
        'Account-000001': { Name: 'Atlas' },
        'Account-000002': { Name: 'Delta' },
      },
      Contact: { 'Contact-000001': { LastName: 'Perrin', AccountId: 'Account-000001' } },
    });
    const { org, deps, options } = await loadedOnce(declared, dataset);
    const delta = org.rows('Account').find((row) => row.Name === 'Delta');
    const [byHand] = await org.writer.insert('00D-target', 'Contact', [
      { LastName: 'Morel', AccountId: delta?.Id },
    ]);

    const report = await new FrozenDatasetLoader(deps).load({ ...options, reload: true });

    expect(report.status).toBe('completed');
    expect(report.purge).toMatchObject({ deleted: {}, deactivated: { Contact: 1 }, failures: [] });
    expect(org.rows('Contact').find((row) => row.Id === byHand.id)).toMatchObject({
      LastName: 'Morel',
      AccountId: delta?.Id,
    });
    expect(org.rows('Account').filter((row) => row.Id === delta?.Id)).toHaveLength(1);
  });

  it('deactivates them and keeps the record they hang from, saying so, in its dry run as in its run', async () => {
    // Deleted, the account would take along the contact the configuration
    // says to deactivate, not delete.
    const dataset = ds({
      Account: { 'Account-000001': { Name: 'Atlas' } },
      Contact: { 'Contact-000001': { LastName: 'Perrin', AccountId: 'Account-000001' } },
    });
    const { org, deps, options } = await loadedOnce(
      { undeletableObjects: { Contact: 'IsActive__c' } },
      dataset,
    );
    const [account] = org.rows('Account');
    const [contact] = org.rows('Contact');
    const said: string[] = [];

    const plan = await new FrozenDatasetLoader(deps).planLoad({ ...options, reload: true });
    const report = await new FrozenDatasetLoader(deps).load({
      ...options,
      reload: true,
      onProgress: (event) => said.push(event.message),
    });

    const planned = (objectApiName: string) =>
      plan.perObject.find((o) => o.objectApiName === objectApiName);
    expect(planned('Account')).toMatchObject({ toPurge: 0 });
    expect(planned('Contact')).toMatchObject({ toDeactivate: 1 });
    // Said in the plan and the report, as what the platform keeps is: said
    // on the purge's line alone, each reload left one more copy of the
    // account, which the report and --json never named.
    expect(plan.keptUnderDeactivated).toEqual({ Account: 1 });
    expect(report.purge).toMatchObject({ deleted: {}, deactivated: { Contact: 1 }, failures: [] });
    expect(report.purge.keptUnderDeactivated).toEqual({ Account: 1 });
    expect(vi.mocked(org.writer.delete)).not.toHaveBeenCalled();
    expect(org.rows('Contact').find((row) => row.Id === contact.Id)).toMatchObject({
      IsActive__c: false,
      AccountId: account.Id,
    });
    expect(said.join('\n')).toContain(
      'kept, as records of an object it deactivates hang from them: Account (1)',
    );
  });
});
