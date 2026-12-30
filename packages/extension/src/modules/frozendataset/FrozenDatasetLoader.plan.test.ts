import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { STANDARD_PRICEBOOK_SOQL, picklistValuesRewritten } from '@sandforge/shared';
import { cpuTimer } from '../../test/cpuTime.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import {
  FrozenDatasetLoader,
  LoadConfigError,
  LoadRecordsExceededError,
  loadPlanRecords,
  loadRecordsRefusal,
  type FrozenDatasetLoaderDeps,
  type FrozenLoadOptions,
} from './FrozenDatasetLoader.js';
import { LoadGuardError } from './LoadGuards.js';
import { buildFrozenManifest, type ManifestCoverage } from './manifest.js';
import type { FrozenDataset } from './types.js';
import type {
  FrozenDmlWriter,
  FrozenLoadConfig,
  TargetFieldDescribe,
  TargetObjectDescribe,
} from './loadTypes.js';

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-plan-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** DML call log entry. */
interface DmlCall {
  op: 'insert' | 'update' | 'delete';
  objectApiName: string;
  payload: unknown;
}

/** Writer mock: every DML succeeds, with ids of its own. */
function makeWriter(calls: DmlCall[]): FrozenDmlWriter {
  let counter = 0;
  return {
    insert: vi.fn(async (_org: string, objectApiName: string, records: unknown[]) => {
      calls.push({ op: 'insert', objectApiName, payload: records });
      return records.map(() => ({
        id: `REAL-${objectApiName}-${++counter}`,
        success: true,
        errors: [],
      }));
    }),
    update: vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'update', objectApiName, payload: records });
        return records.map((r) => ({ id: String(r.Id), success: true, errors: [] }));
      },
    ),
    delete: vi.fn(async (_org: string, objectApiName: string, ids: string[]) => {
      calls.push({ op: 'delete', objectApiName, payload: ids });
      return ids.map((id) => ({ id, success: true, errors: [] }));
    }),
  };
}

/** A writer any call to which fails the test: a preview writes nothing. */
function refusingWriter(): FrozenDmlWriter {
  const refuse = async (): Promise<never> => {
    throw new Error('a preview wrote to the target');
  };
  return { insert: vi.fn(refuse), update: vi.fn(refuse), delete: vi.fn(refuse) };
}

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

/**
 * A dataset and a target that exercise every count of a plan: two accounts,
 * one of which a reload finds by its key, and a required field the dataset
 * leaves empty; two contacts, one with a field the target lacks, one with a
 * picklist value it refuses, both without a required owner; the standard
 * price book, which the catalog links; an error log the target takes no
 * insert of. Before it, a load created a contact and a service resource,
 * which a reload purges — the resource, undeletable, deactivated.
 */
function scenario(): {
  dataset: FrozenDataset;
  describes: Record<string, TargetObjectDescribe>;
  config: FrozenLoadConfig;
  query: (orgId: string, soql: string) => Promise<Array<Record<string, unknown>>>;
} {
  const dataset: FrozenDataset = {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Pricebook2',
        records: [{ referenceId: 'Pricebook2-000001', fields: { Name: 'Standard' } }],
      },
      {
        objectApiName: 'Account',
        records: [
          { referenceId: 'Account-000001', fields: { Name: 'Kept', ExternalId__c: 'ACC-1' } },
          { referenceId: 'Account-000002', fields: { Name: 'New', ExternalId__c: 'ACC-2' } },
        ],
      },
      {
        objectApiName: 'Contact',
        records: [
          {
            referenceId: 'Contact-000001',
            fields: { LastName: 'One', AccountId: 'Account-000001', Level__c: 'Z' },
          },
          {
            referenceId: 'Contact-000002',
            fields: { LastName: 'Two', AccountId: 'Account-000002' },
          },
        ],
      },
      {
        objectApiName: 'ErrorLog__c',
        records: [{ referenceId: 'ErrorLog__c-000001', fields: { Message__c: 'failed' } }],
      },
    ],
    recordTypes: {},
    personContactSidecar: [],
    standardPricebook: 'Pricebook2-000001',
  };
  const describes: Record<string, TargetObjectDescribe> = {};
  for (const objectData of dataset.objects) {
    const names = new Set(objectData.records.flatMap((r) => Object.keys(r.fields)));
    describes[objectData.objectApiName] = {
      name: objectData.objectApiName,
      fields: [...names].map((name) => field({ name })),
    };
  }
  describes.Account.fields.push(field({ name: 'Rating__c', nillable: false }));
  describes.Contact.fields = describes.Contact.fields.map((f) =>
    f.name === 'Level__c'
      ? {
          ...f,
          type: 'picklist',
          restrictedPicklist: true,
          picklistValues: [{ value: 'A', active: true }],
        }
      : f,
  );
  describes.Contact.fields.push(
    field({ name: 'Owner__c', type: 'reference', nillable: false, referenceTo: ['Owner__c'] }),
  );
  describes.ErrorLog__c.createable = false;
  // Described before the target's lack of it is written into the record.
  (dataset.objects[2].records[1].fields as Record<string, unknown>).GhostField__c = 'boo';
  return {
    dataset,
    describes,
    config: {
      identityKeys: { Account: ['ExternalId__c'] },
      undeletableObjects: { ServiceResource: 'IsActive' },
      requiredFieldDefaults: { 'Account.Rating__c': 'Warm' },
      requiredLookupPlaceholders: { 'Contact.Owner__c': { name: 'SANDFORGE-OWNER' } },
    },
    query: async (_org, soql) => {
      if (soql === STANDARD_PRICEBOOK_SOQL) return [{ Id: '01sXX0000000STDAAA' }];
      if (soql.startsWith('SELECT Id, ExternalId__c FROM Account')) {
        return [{ Id: '001XX0000000OWNAAA', ExternalId__c: 'ACC-1' }];
      }
      return [];
    },
  };
}

/** What a load before this one created: a service resource, and a contact unless told `contacts`. */
async function earlierLoad(
  sasDir: string,
  contacts: ReadonlyMap<string, string> = new Map([['Contact-000009', '003XX0000000OLDAAA']]),
): Promise<void> {
  await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
    new Map([...contacts, ['ServiceResource-000009', '0HnXX0000000OLDAAA']]),
    {
      created: [
        { objectApiName: 'Contact', referenceIds: [...contacts.keys()] },
        { objectApiName: 'ServiceResource', referenceIds: ['ServiceResource-000009'] },
      ],
      startedAt: new Date('2026-10-01T10:00:00.000Z'),
      writtenBetween: { first: '2026-10-01T10:00:01.000Z', last: '2026-10-01T10:00:09.000Z' },
    },
  );
}

function makeDeps(
  writer: FrozenDmlWriter,
  sasDir: string,
  s: ReturnType<typeof scenario>,
): FrozenDatasetLoaderDeps {
  return {
    orgAccess: {
      query: vi.fn(s.query),
      describe: vi.fn(async (_org: string, objectApiName: string) => {
        const describe = s.describes[objectApiName];
        if (!describe) throw new Error(`sObject ${objectApiName} not found`);
        return describe;
      }),
      picklistValues: vi.fn(async () => []),
    },
    writer,
    guard: new ProductionGuard(),
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => '012RT-RESOLVED') },
    mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
    config: s.config,
    sasGuard: new SasPathGuard(repoRoot),
  };
}

function options(
  dataset: FrozenDataset,
  sasDir: string,
  overrides?: Partial<FrozenLoadOptions>,
): FrozenLoadOptions {
  return { orgId: '00D-target', orgTier: 'development', dataset, sasDir, ...overrides };
}

describe('FrozenDatasetLoader — preview of a load', () => {
  it('reads the target and writes nothing, not even to the sas', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();
    await earlierLoad(sasDir);
    const before = fs
      .readdirSync(sasDir)
      .map((name) => [name, fs.readFileSync(path.join(sasDir, name), 'utf8')]);
    const writer = refusingWriter();
    const deps = makeDeps(writer, sasDir, s);

    const plan = await new FrozenDatasetLoader(deps).planLoad(
      options(s.dataset, sasDir, { reload: true }),
    );

    expect(writer.insert).not.toHaveBeenCalled();
    expect(writer.update).not.toHaveBeenCalled();
    expect(writer.delete).not.toHaveBeenCalled();
    // Neither the mapping nor a counting contract written: the sas is as it was.
    expect(
      fs
        .readdirSync(sasDir)
        .map((name) => [name, fs.readFileSync(path.join(sasDir, name), 'utf8')]),
    ).toEqual(before);
    expect(plan.orgId).toBe('00D-target');
    expect(plan.mode).toEqual({ pilot: false, reload: true });
  });

  it('counts the picklist values of the records it writes, none of one it links to a record the target holds', async () => {
    const s = scenario();
    const accounts = s.dataset.objects.find((o) => o.objectApiName === 'Account')?.records ?? [];
    // The first is found by its key on a reload, and keeps what the target holds.
    for (const account of accounts) account.fields.Tier__c = 'Of the source alone';
    s.describes.Account.fields.push(
      field({
        name: 'Tier__c',
        type: 'picklist',
        nillable: false,
        restrictedPicklist: true,
        picklistValues: [{ value: 'Listed', active: true }],
      }),
    );
    const sasDir = makeTmpDir();
    await earlierLoad(sasDir);
    const calls: DmlCall[] = [];

    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir, { reload: true }),
    );
    const report = await new FrozenDatasetLoader(makeDeps(makeWriter(calls), sasDir, s)).load(
      options(s.dataset, sasDir, { reload: true }),
    );

    const said = {
      objectApiName: 'Account',
      field: 'Tier__c',
      scope: 'global',
      records: 1,
      replacedWith: 'Listed',
    };
    expect(plan.picklistValuesRewritten).toContainEqual(said);
    expect(plan.perObject.find((o) => o.objectApiName === 'Account')?.picklistsRewritten).toBe(1);
    expect(picklistValuesRewritten(report.alignment.adjustments)).toContainEqual(said);
    expect(
      calls.filter((c) => c.op === 'insert' && c.objectApiName === 'Account').map((c) => c.payload),
    ).toEqual([[expect.objectContaining({ Name: 'New', Tier__c: 'Listed' })]]);
  });

  it('counts per object what the load that follows does, on the same dataset and target', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();
    await earlierLoad(sasDir);

    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir, { reload: true }),
    );
    const calls: DmlCall[] = [];
    const report = await new FrozenDatasetLoader(makeDeps(makeWriter(calls), sasDir, s)).load(
      options(s.dataset, sasDir, { reload: true }),
    );

    const byName = [...plan.perObject].sort((a, b) =>
      a.objectApiName.localeCompare(b.objectApiName),
    );
    expect(byName).toEqual([
      {
        objectApiName: 'Account',
        fromFiles: 2,
        toInsert: 1,
        reusedByKeys: 1,
        reusedFromCatalog: 0,
        fieldsDropped: 0,
        picklistsRewritten: 0,
        notSent: 0,
        toPurge: 0,
        toDeactivate: 0,
      },
      {
        objectApiName: 'Contact',
        fromFiles: 2,
        toInsert: 2,
        reusedByKeys: 0,
        reusedFromCatalog: 0,
        fieldsDropped: 1,
        picklistsRewritten: 1,
        notSent: 0,
        toPurge: 1,
        toDeactivate: 0,
      },
      {
        objectApiName: 'ErrorLog__c',
        fromFiles: 1,
        toInsert: 0,
        reusedByKeys: 0,
        reusedFromCatalog: 0,
        fieldsDropped: 0,
        picklistsRewritten: 0,
        notSent: 1,
        toPurge: 0,
        toDeactivate: 0,
      },
      {
        objectApiName: 'Pricebook2',
        fromFiles: 1,
        toInsert: 0,
        reusedByKeys: 0,
        reusedFromCatalog: 1,
        fieldsDropped: 0,
        picklistsRewritten: 0,
        notSent: 0,
        toPurge: 0,
        toDeactivate: 0,
      },
      {
        objectApiName: 'ServiceResource',
        fromFiles: 0,
        toInsert: 0,
        reusedByKeys: 0,
        reusedFromCatalog: 0,
        fieldsDropped: 0,
        picklistsRewritten: 0,
        notSent: 0,
        toPurge: 0,
        toDeactivate: 1,
      },
    ]);
    // In the order the load writes them, parents first; what only the purge reaches last.
    expect(plan.perObject.map((o) => o.objectApiName)).toEqual([
      ...report.perObject.map((o) => o.objectApiName),
      'ServiceResource',
    ]);
    // The load counted the same, object by object.
    for (const planned of plan.perObject) {
      const loaded = report.perObject.find((o) => o.objectApiName === planned.objectApiName);
      expect(loaded?.inserted ?? 0, planned.objectApiName).toBe(planned.toInsert);
      expect(loaded?.reused ?? 0, planned.objectApiName).toBe(
        planned.reusedByKeys + planned.reusedFromCatalog,
      );
      expect(loaded?.failed.length ?? 0, planned.objectApiName).toBe(planned.notSent);
      expect(report.purge.deleted[planned.objectApiName] ?? 0).toBe(planned.toPurge);
      expect(report.purge.deactivated[planned.objectApiName] ?? 0).toBe(planned.toDeactivate);
    }
    expect(plan.removals).toEqual(report.alignment.removals);
    expect(plan.perObject.reduce((sum, o) => sum + o.picklistsRewritten, 0)).toBe(
      report.alignment.adjustments.length,
    );
    expect(plan.picklistValuesRewritten).toEqual([
      { objectApiName: 'Contact', field: 'Level__c', scope: 'global', records: 1 },
    ]);
    expect(plan.picklistValuesRewritten).toEqual(
      picklistValuesRewritten(report.alignment.adjustments),
    );
    expect(plan.excludedObjects).toEqual(report.alignment.excludedObjects);
    expect(plan.placeholders).toEqual(
      report.placeholders.map(({ placeholderId: _id, ...placeholder }) => placeholder),
    );
    expect(plan.requiredDefaults).toEqual(
      report.requiredDefaults.map(({ value: _value, ...fill }) => fill),
    );
    expect(plan.placeholders).toEqual([
      {
        objectApiName: 'Contact',
        field: 'Owner__c',
        placeholderObjectApiName: 'Owner__c',
        placeholderName: 'SANDFORGE-OWNER',
        affectedRecords: 2,
      },
    ]);
    expect(plan.requiredDefaults).toEqual([
      { objectApiName: 'Account', field: 'Rating__c', affectedRecords: 1 },
    ]);
    expect(plan.earlierLoads).toBe(1);
  });

  it('purges nothing on a pilot, as its load does not', async () => {
    const s = scenario();
    s.config.rootObjectApiName = 'Account';
    const sasDir = makeTmpDir();
    await earlierLoad(sasDir);

    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir, { reload: true, pilot: {} }),
    );

    expect(plan.mode).toEqual({ pilot: true, reload: true });
    expect(plan.perObject.map((o) => o.toPurge + o.toDeactivate)).not.toContain(1);
    expect(plan.perObject.map((o) => o.objectApiName)).not.toContain('ServiceResource');
  });

  it('plans the purge of a hundred thousand records of an object in linear time', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();
    await earlierLoad(
      sasDir,
      new Map(
        Array.from({ length: 100_000 }, (_, n) => [
          `Contact-old-${n}`,
          `003XX${String(n).padStart(10, '0')}AAA`,
        ]),
      ),
    );

    const worked = cpuTimer();
    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir, { reload: true }),
    );
    const took = worked();

    expect(plan.perObject.find((o) => o.objectApiName === 'Contact')?.toPurge).toBe(100_000);
    // Copied at each record it takes, the list alone took a minute at this count.
    expect(took).toBeLessThan(10_000);
  });

  it('is refused as the load would be by an entry guard, before reading anything else', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();
    const deps = makeDeps(refusingWriter(), sasDir, s);

    await expect(
      new FrozenDatasetLoader(deps).planLoad(options(s.dataset, sasDir, { orgTier: 'production' })),
    ).rejects.toThrow(LoadGuardError);
    expect(deps.orgAccess.describe).not.toHaveBeenCalled();
  });

  it('lists every required field the configuration leaves uncovered, as the load would', async () => {
    const s = scenario();
    s.config.requiredFieldDefaults = {};
    const sasDir = makeTmpDir();

    await expect(
      new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
        options(s.dataset, sasDir),
      ),
    ).rejects.toThrow(LoadConfigError);
  });

  it('counts the contacts of person accounts apart from those it would insert', async () => {
    const s = scenario();
    s.dataset.personContactSidecar = [
      { accountReferenceId: 'Account-000002', contactReferenceId: 'Contact-000002' },
    ];
    s.describes.Account.fields.push(field({ name: 'PersonContactId', type: 'reference' }));
    const sasDir = makeTmpDir();

    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir),
    );

    expect(plan.personContacts).toBe(1);
    expect(plan.perObject.find((o) => o.objectApiName === 'Contact')?.toInsert).toBe(1);
  });
});

describe('FrozenDatasetLoader — the validation rules a preview cannot evaluate', () => {
  it("lists the target's active rules on each object it would insert records of, with the field each names", async () => {
    // Run on a client sandbox, three loads in a row were each refused by the
    // next rule of the accounts: listed beside the plan, all show at once.
    const s = scenario();
    const sasDir = makeTmpDir();
    const readValidationRules = vi.fn(async (_names: readonly string[]) => [
      {
        objectApiName: 'Account',
        name: 'Trap_Country_Required',
        message: 'A country is required.',
        field: 'BillingCountry',
      },
      { objectApiName: 'Account', name: 'Trap_Industry_Required', message: 'Pick an industry.' },
      { objectApiName: 'Contact', name: 'Trap_Email_Required', message: 'An email is required.' },
    ]);

    const plan = await new FrozenDatasetLoader({
      ...makeDeps(refusingWriter(), sasDir, s),
      readValidationRules,
    }).planLoad(options(s.dataset, sasDir));

    // Asked of what it inserts only: not the price book it links, nor the
    // error log the target takes no insert of — and of the object its
    // placeholder goes in.
    expect(readValidationRules).toHaveBeenCalledWith(['Account', 'Contact', 'Owner__c']);
    const rulesOf = (objectApiName: string) =>
      plan.perObject.find((o) => o.objectApiName === objectApiName)?.validationRules;
    expect(rulesOf('Account')).toEqual([
      {
        name: 'Trap_Country_Required',
        message: 'A country is required.',
        field: 'BillingCountry',
      },
      { name: 'Trap_Industry_Required', message: 'Pick an industry.' },
    ]);
    expect(rulesOf('Contact')).toEqual([
      { name: 'Trap_Email_Required', message: 'An email is required.' },
    ]);
    expect(rulesOf('Pricebook2')).toBeUndefined();
    expect(plan).not.toHaveProperty('validationRulesUnread');
  });

  it('leaves out a rule that refuses only a change of a record, and names it apart', async () => {
    // Run on a large client sandbox, the preview listed fourteen rules of the
    // invoices as what might refuse their inserts, most of them ISCHANGED and
    // PRIORVALUE guards: no insert meets them.
    const s = scenario();
    const sasDir = makeTmpDir();

    const plan = await new FrozenDatasetLoader({
      ...makeDeps(refusingWriter(), sasDir, s),
      readValidationRules: vi.fn(async () => [
        { objectApiName: 'Account', name: 'Country_Required', message: 'A country is required.' },
        {
          objectApiName: 'Account',
          name: 'NoChangeFromStatusApproved',
          message: 'An approved account cannot change.',
          onChangeOnly: true as const,
        },
        {
          objectApiName: 'Contact',
          name: 'Locked_Once_Sent',
          message: 'Locked.',
          onChangeOnly: true as const,
        },
      ]),
    }).planLoad(options(s.dataset, sasDir));

    const account = plan.perObject.find((o) => o.objectApiName === 'Account');
    const contact = plan.perObject.find((o) => o.objectApiName === 'Contact');
    expect(account?.validationRules).toEqual([
      { name: 'Country_Required', message: 'A country is required.' },
    ]);
    expect(account?.validationRulesOnChange).toEqual(['NoChangeFromStatusApproved']);
    expect(contact).not.toHaveProperty('validationRules');
    expect(contact?.validationRulesOnChange).toEqual(['Locked_Once_Sent']);
    // The flag stays this side of the bridge.
    expect(JSON.stringify(plan)).not.toContain('onChangeOnly');
  });

  it('lists the rules of an object that receives only a placeholder with the placeholder', async () => {
    // A placeholder goes in with its name alone, and one refused stops the
    // load: its object's rules were not listed, as no record of the dataset
    // is inserted into it.
    const s = scenario();
    const sasDir = makeTmpDir();

    const rules = [
      { objectApiName: 'Owner__c', name: 'Code_Required', message: 'A code is required.' },
      {
        objectApiName: 'Owner__c',
        name: 'Code_Locked',
        message: 'The code cannot change.',
        onChangeOnly: true as const,
      },
      { objectApiName: 'Contact', name: 'Trap_Email_Required', message: 'An email is required.' },
    ];

    const plan = await new FrozenDatasetLoader({
      ...makeDeps(refusingWriter(), sasDir, s),
      // The target lists the rules of the objects it is asked about.
      readValidationRules: vi.fn(async (names: readonly string[]) =>
        rules.filter((rule) => names.includes(rule.objectApiName)),
      ),
    }).planLoad(options(s.dataset, sasDir));

    expect(plan.placeholders).toEqual([
      expect.objectContaining({
        placeholderObjectApiName: 'Owner__c',
        validationRules: [{ name: 'Code_Required', message: 'A code is required.' }],
      }),
    ]);
    expect(plan.perObject.map((o) => o.objectApiName)).not.toContain('Owner__c');
  });

  it('lists the rules of a placeholder object it inserts records of once, with the object', async () => {
    const s = scenario();
    // The contacts' required owner is an account here: the placeholder goes
    // in beside the accounts the load inserts.
    s.describes.Contact.fields = s.describes.Contact.fields.map((f) =>
      f.name === 'Owner__c' ? { ...f, referenceTo: ['Account'] } : f,
    );
    const sasDir = makeTmpDir();

    const plan = await new FrozenDatasetLoader({
      ...makeDeps(refusingWriter(), sasDir, s),
      readValidationRules: vi.fn(async () => [
        { objectApiName: 'Account', name: 'Country_Required', message: 'A country is required.' },
      ]),
    }).planLoad(options(s.dataset, sasDir));

    expect(plan.placeholders.map((p) => p.placeholderObjectApiName)).toEqual(['Account']);
    expect(plan.placeholders[0]).not.toHaveProperty('validationRules');
    expect(
      plan.perObject
        .find((o) => o.objectApiName === 'Account')
        ?.validationRules?.map((r) => r.name),
    ).toEqual(['Country_Required']);
  });

  it('says why the target would not list them, and answers the plan all the same', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();

    const plan = await new FrozenDatasetLoader({
      ...makeDeps(refusingWriter(), sasDir, s),
      readValidationRules: vi.fn(async () => {
        throw new Error('INSUFFICIENT_ACCESS: the Tooling API is not open to this user');
      }),
    }).planLoad(options(s.dataset, sasDir));

    expect(plan.validationRulesUnread).toBe(
      'INSUFFICIENT_ACCESS: the Tooling API is not open to this user',
    );
    expect(plan.perObject.some((o) => o.validationRules !== undefined)).toBe(false);
    expect(plan.perObject.find((o) => o.objectApiName === 'Account')?.toInsert).toBe(2);
  });

  it('reads none on a load, whose writes the rules judge', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();
    const readValidationRules = vi.fn(async () => []);

    await new FrozenDatasetLoader({
      ...makeDeps(makeWriter([]), sasDir, s),
      readValidationRules,
    }).load(options(s.dataset, sasDir));

    expect(readValidationRules).not.toHaveBeenCalled();
  });
});

describe('FrozenDatasetLoader — a dataset that does not say it left out what it read masked', () => {
  const COVERAGE: ManifestCoverage = {
    objects: 4,
    truncated: false,
    maxNodes: 50,
    unboundedObjects: [],
    filesLeftOut: [],
  };

  /** A manifest of the source, its coverage as given. */
  function manifestWith(coverage: ManifestCoverage) {
    return buildFrozenManifest({
      version: '1.0.0',
      source: { orgId: '00D-source', decisionDate: '2026-01-15T00:00:00.000Z' },
      saltFingerprint: 'abcdef012345',
      rulesVersion: '1.0.0',
      volumetry: { budgetMax: 2500, measured: {}, measuredAt: '2026-01-15T00:00:00.000Z' },
      nonReidentification: {
        passed: true,
        checks: [],
        author: 'tester',
        checkedAt: '2026-01-15T00:00:00.000Z',
      },
      author: 'tester',
      coverage,
    });
  }

  /** The scenario, its contacts holding a field the target encrypts, as a user without View Encrypted Data read it. */
  function withMasks(): ReturnType<typeof scenario> {
    const s = scenario();
    const contacts = s.dataset.objects.find((o) => o.objectApiName === 'Contact');
    for (const record of contacts?.records ?? []) {
      (record.fields as Record<string, unknown>).SSN__c = '***-**-1234';
    }
    s.describes.Contact.fields.push(field({ name: 'SSN__c', type: 'encryptedstring' }));
    return s;
  }

  /** What the load sent of the contacts' encrypted field. */
  async function sentSsn(overrides: Partial<FrozenLoadOptions>): Promise<unknown[]> {
    const s = withMasks();
    const sasDir = makeTmpDir();
    const calls: DmlCall[] = [];
    await new FrozenDatasetLoader(makeDeps(makeWriter(calls), sasDir, s)).load(
      options(s.dataset, sasDir, overrides),
    );
    return calls
      .filter((call) => call.op === 'insert' && call.objectApiName === 'Contact')
      .flatMap((call) => (call.payload as Array<Record<string, unknown>>).map((r) => r.SSN__c));
  }

  it('leaves out the fields the target encrypts when its manifest names no encrypted field left out, saying so in its preview, and writes them once told to', async () => {
    const s = withMasks();
    const sasDir = makeTmpDir();
    const before = manifestWith(COVERAGE);

    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir, { manifest: before }),
    );

    expect(plan.removals).toContainEqual({
      objectApiName: 'Contact',
      field: 'SSN__c',
      reason: 'may-hold-masks',
      affectedRecords: 2,
    });
    expect(await sentSsn({ manifest: before })).toEqual([undefined, undefined]);
    expect(await sentSsn({ manifest: before, writeEncrypted: true })).toEqual([
      '***-**-1234',
      '***-**-1234',
    ]);
  });

  it('writes them as held from a dataset whose manifest says its extraction left out what it read masked, naming none or some', async () => {
    for (const encryptedNotKept of [[], ['Contact.Other__c']]) {
      const s = withMasks();
      const manifest = manifestWith({ ...COVERAGE, encryptedNotKept });
      const plan = await new FrozenDatasetLoader(
        makeDeps(refusingWriter(), makeTmpDir(), s),
      ).planLoad(options(s.dataset, makeTmpDir(), { manifest }));

      expect(plan.removals.some((r) => r.reason === 'may-hold-masks')).toBe(false);
      expect(await sentSsn({ manifest })).toEqual(['***-**-1234', '***-**-1234']);
    }
  });
});

describe('FrozenDatasetLoader — the records a load may insert', () => {
  it('counts what a load would insert as its preview counts it', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();
    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir, { reload: true }),
    );
    // One account, the other found by its key on a reload, and two contacts.
    expect(loadPlanRecords(plan)).toBe(3);
    expect(loadRecordsRefusal(3, 3)).toBeUndefined();
    expect(loadRecordsRefusal(3, undefined)).toBeUndefined();
    // Two numbers compared: which of them is wrong, or whether something changed, is not known.
    expect(loadRecordsRefusal(4, 3)).toBe(
      'This load would insert 4 record(s), more than the 3 it may: nothing was written. Its dry ' +
        'run counts them per object: to load them all, give a bound that holds them (--max-total).',
    );
  });

  it('refuses a reload past the records it may insert before its purge and its first write, the mapping left as it was', async () => {
    // A load held to the count its preview gave writes nothing more than was
    // previewed: a dataset or a target that changed since is said, not loaded.
    const s = scenario();
    const sasDir = makeTmpDir();
    await earlierLoad(sasDir);
    const mappingBefore = fs
      .readdirSync(sasDir)
      .map((name) => [name, fs.readFileSync(path.join(sasDir, name), 'utf8')]);
    const calls: DmlCall[] = [];

    await expect(
      new FrozenDatasetLoader(makeDeps(makeWriter(calls), sasDir, s)).load(
        options(s.dataset, sasDir, { reload: true, maxRecords: 2 }),
      ),
    ).rejects.toThrow(LoadRecordsExceededError);

    expect(calls).toEqual([]);
    expect(
      fs
        .readdirSync(sasDir)
        .map((name) => [name, fs.readFileSync(path.join(sasDir, name), 'utf8')]),
    ).toEqual(mappingBefore);
  });

  it('loads what it was previewed with when held to that count', async () => {
    const s = scenario();
    const sasDir = makeTmpDir();
    const calls: DmlCall[] = [];

    // Not a reload: both accounts go in, and both contacts.
    const report = await new FrozenDatasetLoader(makeDeps(makeWriter(calls), sasDir, s)).load(
      options(s.dataset, sasDir, { maxRecords: 4 }),
    );

    expect(report.perObject.reduce((sum, o) => sum + o.inserted, 0)).toBe(4);
  });
});

describe('FrozenDatasetLoader — the lookup filters a preview cannot check', () => {
  /*
   * Run on the trap org, a dry run said 76 records to insert and the load
   * wrote 70: the lookup filter of the contacts' preferred account ("The
   * preferred account must be a Customer") refused six, whose root account
   * was not one. The dry run named the validation rules it cannot evaluate,
   * and nothing of that filter, which the target's describe gives.
   */
  function filtered(): ReturnType<typeof scenario> {
    const contact = (n: number, preferred?: string) => ({
      referenceId: `Contact-00000${n}`,
      fields: {
        LastName: `C${n}`,
        AccountId: 'Account-000001',
        ...(preferred ? { Preferred_Account__c: preferred } : {}),
      },
    });
    return {
      dataset: {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Account',
            records: [{ referenceId: 'Account-000001', fields: { Name: 'Prospect' } }],
          },
          {
            objectApiName: 'Contact',
            records: [contact(1, 'Account-000001'), contact(2, 'Account-000001'), contact(3)],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      },
      describes: {
        Account: { name: 'Account', fields: [field({ name: 'Name', nillable: false })] },
        Contact: {
          name: 'Contact',
          fields: [
            field({ name: 'LastName', nillable: false }),
            field({ name: 'AccountId', type: 'reference', referenceTo: ['Account'] }),
            field({
              name: 'Preferred_Account__c',
              type: 'reference',
              referenceTo: ['Account'],
              lookupFilter: { optional: false },
            }),
          ],
        },
      },
      config: {},
      query: async () => [],
    };
  }

  it('names each filtered lookup the records it would insert hold, with how many hold it', async () => {
    const s = filtered();
    const sasDir = makeTmpDir();

    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir),
    );

    expect(plan.perObject.find((o) => o.objectApiName === 'Contact')?.lookupFilters).toEqual([
      { field: 'Preferred_Account__c', referenceTo: ['Account'], records: 2 },
    ]);
    expect(plan.perObject.find((o) => o.objectApiName === 'Account')).not.toHaveProperty(
      'lookupFilters',
    );
  });

  it('names none when no record it would insert holds the lookup', async () => {
    const s = filtered();
    for (const record of s.dataset.objects[1].records) delete record.fields.Preferred_Account__c;
    const sasDir = makeTmpDir();

    const plan = await new FrozenDatasetLoader(makeDeps(refusingWriter(), sasDir, s)).planLoad(
      options(s.dataset, sasDir),
    );

    expect(plan.perObject.find((o) => o.objectApiName === 'Contact')).not.toHaveProperty(
      'lookupFilters',
    );
  });
});
