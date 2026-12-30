import type { Connection } from 'jsforce';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard, type OperationRequest } from '../../core/precheck/ProductionGuard.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import type { SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
import { BulkDataWriter } from '../sync/BulkDataWriter.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { createBulkDmlWriter } from './BulkDmlWriterAdapter.js';
import { duplicateRuleOrg } from '../../test/duplicateRuleOrg.js';
import { REFUSALS, REFUSED_VALUES } from '../../test/refusesInTurn.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { readCountingContract } from './CountingContract.js';
import {
  FrozenDatasetLoader,
  FrozenLoadCancelledError,
  FrozenLoadFailedError,
  type FrozenDatasetLoaderDeps,
  type FrozenLoadOptions,
} from './FrozenDatasetLoader.js';
import type { FrozenDataset } from './types.js';
import type {
  FrozenDmlWriter,
  FrozenLoadConfig,
  FrozenLoadProgressEvent,
  TargetFieldDescribe,
  TargetObjectDescribe,
} from './loadTypes.js';

/*
 * A record the target refuses on fields it names — a validation rule of its
 * own, or a restricted picklist refusing the record's value — is written
 * again without them, as Forge writes one. A real trial showed why the
 * picklist matters: a record type never given values of a restricted picklist
 * takes none of them, while the UI API the alignment reads answers the field's
 * whole value set for it, so nothing before the write catches it. Refused, the
 * record failed, and what hung from it with it.
 */

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** One call the load made to the target: what it inserted, and of which object. */
interface Sent {
  objectApiName: string;
  rows: Array<Record<string, unknown>>;
}

/** Key prefixes of the ids the target answers with. */
const PREFIX: Record<string, string> = {
  Account: '001',
  Contact: '003',
  PricebookEntry: '01u',
  Pricebook2: '01s',
  Product2: '01t',
};

/** The record type the dataset's accounts go in with, as the target resolves it. */
const RECORD_TYPE_ID = '012000000000001';

/** A restricted picklist refusing `value` of `field`, as the platform words it. */
const picklistRefusal = (value: string, field = 'Tier__c'): SaveErrorDetail => ({
  statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
  message: `bad value for restricted picklist field: ${value}`,
  fields: [field],
});

/** A validation rule refusing the record on `field`. */
const ruleRefusal = (field: string, message = 'Phone must be written +33…'): SaveErrorDetail => ({
  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  message,
  fields: [field],
});

/** What a refusal's first error reads as, in the outcome's `errors`. */
const asText = (detail: SaveErrorDetail): string =>
  `${detail.statusCode}: ${detail.message} [${detail.fields.join(', ')}]`;

/**
 * A target taking every record but those `refuses` answers errors for, as the
 * load's writer hands them on: the first error as text, every error with the
 * fields it named. Its ids are numbered in the order it takes records.
 */
function targetWriter(
  sent: Sent[],
  refuses: (objectApiName: string, row: Record<string, unknown>) => SaveErrorDetail[] | undefined,
): FrozenDmlWriter {
  let counter = 0;
  return {
    insert: vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        sent.push({ objectApiName, rows: records.map((r) => ({ ...r })) });
        return records.map((row): OperationOutcome => {
          const refused = refuses(objectApiName, row);
          if (refused) {
            return { success: false, errors: [asText(refused[0])], errorDetails: refused };
          }
          return {
            id: `${PREFIX[objectApiName] ?? 'a00'}${String(++counter).padStart(12, '0')}`,
            success: true,
            errors: [],
          };
        });
      },
    ),
    update: vi.fn(async (_org: string, _object: string, records: Array<Record<string, unknown>>) =>
      records.map((r) => ({ id: String(r.Id), success: true, errors: [] })),
    ),
    delete: vi.fn(async (_org: string, _object: string, ids: string[]) =>
      ids.map((id) => ({ id, success: true, errors: [] })),
    ),
  };
}

/**
 * A target whose record type for the accounts was never given values of
 * `Tier__c`: it refuses every value of it, which its describe lists as active
 * and its UI API says the record type takes.
 */
const tiersRefused = (objectApiName: string, row: Record<string, unknown>) =>
  objectApiName === 'Account' && typeof row.Tier__c === 'string'
    ? [picklistRefusal(row.Tier__c)]
    : undefined;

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

/** The accounts' restricted picklist: Gold and Silver active, Bronze retired. */
const TIER = field({
  name: 'Tier__c',
  type: 'picklist',
  restrictedPicklist: true,
  picklistValues: [
    { value: 'Gold', active: true },
    { value: 'Silver', active: true },
    { value: 'Bronze', active: false },
  ],
});

/** The target's describe of the accounts and their contacts. */
function describes(): Record<string, TargetObjectDescribe> {
  return {
    Account: {
      name: 'Account',
      fields: [
        field({ name: 'Name', nillable: false }),
        field({ name: 'RecordTypeId', type: 'reference', referenceTo: ['RecordType'] }),
        field({ name: 'Phone', type: 'phone' }),
        TIER,
      ],
    },
    Contact: {
      name: 'Contact',
      fields: [
        field({ name: 'LastName', nillable: false }),
        field({ name: 'AccountId', type: 'reference', referenceTo: ['Account'] }),
      ],
    },
  };
}

/** Two accounts of one record type — the first holding a tier, the second none — and a contact of the first. */
function accounts(tier = 'Gold'): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Account',
        records: [
          {
            referenceId: 'Account-000001',
            fields: { Name: 'Anon One', RecordTypeId: 'Retail', Tier__c: tier, Phone: '0100' },
          },
          { referenceId: 'Account-000002', fields: { Name: 'Anon Two', RecordTypeId: 'Retail' } },
        ],
      },
      {
        objectApiName: 'Contact',
        records: [
          {
            referenceId: 'Contact-000001',
            fields: { LastName: 'Anon', AccountId: 'Account-000001' },
          },
        ],
      },
    ],
    recordTypes: { Account: [{ name: 'Retail', developerName: 'Retail' }] },
    personContactSidecar: [],
  };
}

interface MakeDepsOptions {
  dataset: FrozenDataset;
  writer: FrozenDmlWriter;
  config?: FrozenLoadConfig;
  guard?: ProductionGuard;
  describes?: Record<string, TargetObjectDescribe>;
  queryImpl?: (orgId: string, soql: string) => Promise<Array<Record<string, unknown>>>;
}

function makeDeps(options: MakeDepsOptions): FrozenDatasetLoaderDeps & { sasDir: string } {
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-refusals-test-'));
  tmpDirs.push(sasDir);
  const all = options.describes ?? describes();
  return {
    orgAccess: {
      query: vi.fn(options.queryImpl ?? (async () => [])),
      describe: vi.fn(async (_org: string, objectApiName: string) => {
        const describe = all[objectApiName];
        if (!describe) throw new Error(`sObject ${objectApiName} not found`);
        return describe;
      }),
      // The UI API answers the field's whole value set for the record type,
      // which takes none of them.
      picklistValues: vi.fn(async () => ['Gold', 'Silver']),
    },
    writer: options.writer,
    guard: options.guard ?? new ProductionGuard(),
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => RECORD_TYPE_ID) },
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

/** The rows of each call that inserted `objectApiName`, in order. */
const callsOf = (sent: readonly Sent[], objectApiName: string) =>
  sent.filter((call) => call.objectApiName === objectApiName).map((call) => call.rows);

/** The lines that end `objectApiName`, as the load said them. */
const endsOf = (progress: readonly FrozenLoadProgressEvent[], objectApiName: string) =>
  progress
    .filter((e) => e.objectName === objectApiName && e.status !== 'started')
    .map((e) => [e.status, e.message]);

/** What a load ended with, thrown or returned. */
const failureOf = (load: Promise<unknown>): Promise<unknown> => load.catch((e: unknown) => e);

const GOLD_REFUSED =
  'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Gold';

/**
 * A product priced in the standard book, and a price per entry of `custom` in
 * a custom one, each of a product of its own — and the target's describe of each object, every field
 * createable — with a standard price book the target holds.
 */
function prices(
  standard: number,
  custom: number[],
): { dataset: FrozenDataset; describes: Record<string, TargetObjectDescribe> } {
  const entry = (n: number, book: string, unitPrice: number, product = 1) => ({
    referenceId: `PricebookEntry-00000${n}`,
    fields: { Pricebook2Id: book, Product2Id: `Product2-00000${product}`, UnitPrice: unitPrice },
  });
  const dataset: FrozenDataset = {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Pricebook2',
        records: [
          { referenceId: 'Pricebook2-000001', fields: { Name: 'Resellers' } },
          { referenceId: 'Pricebook2-000002', fields: { Name: 'Standard' } },
        ],
      },
      {
        objectApiName: 'Product2',
        records: (custom.length === 0 ? [0] : custom).map((_, i) => ({
          referenceId: `Product2-00000${i + 1}`,
          fields: { Name: `Product ${i + 1}` },
        })),
      },
      {
        objectApiName: 'PricebookEntry',
        records: [
          entry(1, 'Pricebook2-000002', standard),
          ...custom.map((unitPrice, i) => entry(i + 2, 'Pricebook2-000001', unitPrice, i + 1)),
        ],
      },
    ],
    recordTypes: {},
    personContactSidecar: [],
    standardPricebook: 'Pricebook2-000002',
  };
  return {
    dataset,
    describes: Object.fromEntries(
      dataset.objects.map((o) => [
        o.objectApiName,
        {
          name: o.objectApiName,
          fields: [...new Set(o.records.flatMap((r) => Object.keys(r.fields)))].map((name) =>
            field({ name }),
          ),
        },
      ]),
    ),
  };
}

/** The target's standard price book, as the load looks it up. */
const standardBook = async (_org: string, soql: string) =>
  soql.includes('IsStandard = true') ? [{ Id: '01s000000000STD' }] : [];

/** A rule refusing a price of nothing on its unit price. */
const nilPriceRefused = (objectApiName: string, row: Record<string, unknown>) =>
  objectApiName === 'PricebookEntry' && row.UnitPrice === 0
    ? [ruleRefusal('UnitPrice', 'A price cannot be nil')]
    : undefined;

const NIL_PRICE_REFUSED = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A price cannot be nil';

describe('FrozenDatasetLoader — a record the target refused on fields it named', () => {
  it('writes again without its field a record a restricted picklist refused the value of, and its contact names it', async () => {
    const dataset = accounts();
    const sent: Sent[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset, writer: targetWriter(sent, tiersRefused) });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(callsOf(sent, 'Account')).toEqual([
      [
        { Name: 'Anon One', RecordTypeId: RECORD_TYPE_ID, Tier__c: 'Gold', Phone: '0100' },
        { Name: 'Anon Two', RecordTypeId: RECORD_TYPE_ID },
      ],
      [{ Name: 'Anon One', RecordTypeId: RECORD_TYPE_ID, Phone: '0100' }],
    ]);
    // In the target, the account its contact hangs from: written against it.
    expect(callsOf(sent, 'Contact')).toEqual([
      [{ LastName: 'Anon', AccountId: '001000000000002' }],
    ]);
    expect(report.status).toBe('completed');
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toEqual({
      objectApiName: 'Account',
      fromFiles: 2,
      inserted: 2,
      reused: 0,
      skippedDuplicates: [],
      failed: [],
      writtenWithoutFields: {
        rows: 1,
        fields: [
          { field: 'Tier__c', refusedBy: 'restricted-picklist', reason: GOLD_REFUSED, rows: 1 },
        ],
      },
    });
    expect(endsOf(progress, 'Account')).toEqual([
      [
        'done',
        'Account: 2 inserted, 0 reused, 0 duplicates skipped, 0 failed, 1 written without ' +
          `Tier__c: a restricted picklist of the target refused its value, ${GOLD_REFUSED}`,
      ],
    ]);
    // Mapped and created by the load, as any record it inserted: a removal
    // takes it, a reload finds it.
    const store = new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    });
    expect((await store.load()).get('Account-000001')).toBe('001000000000002');
    expect((await store.recordedLoads())[0].created).toContainEqual({
      objectApiName: 'Account',
      referenceIds: ['Account-000002', 'Account-000001'],
    });
    // Expected in the org as any record it inserted, and named under the
    // field it went without, for the verification.
    expect(
      readCountingContract(new SasPathGuard(repoRoot), report.contractPath).objects.Account,
    ).toEqual({
      fromFiles: 2,
      exclusionReasons: {},
      excluded: 0,
      added: 0,
      expected: 2,
      writtenWithout: { Tier__c: ['Account-000001'] },
    });
  });

  it('writes a record refused for a price, an address and two lists, one a write, without each, and its children with it', async () => {
    const refusals = [REFUSALS.price, REFUSALS.address, REFUSALS.list, REFUSALS.sender];
    const dataset = accounts();
    dataset.objects[0].records[0].fields = { Name: 'Anon One', ...REFUSED_VALUES };
    const all = describes();
    all.Account.fields.push(
      field({ name: 'Email', type: 'email' }),
      field({ name: 'Sender__c', type: 'string' }),
      field({ name: 'Price__c', type: 'currency' }),
    );
    const sent: Sent[] = [];
    const deps = makeDeps({
      dataset,
      describes: all,
      writer: targetWriter(sent, (objectApiName, row) => {
        const refused = refusals.find(({ fields }) => fields.some((name) => name in row));
        return objectApiName === 'Account' && row.Name === 'Anon One' && refused
          ? [{ ...refused, fields: [...refused.fields] }]
          : undefined;
      }),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(callsOf(sent, 'Account').at(-1)).toEqual([{ Name: 'Anon One' }]);
    const account = report.perObject.find((o) => o.objectApiName === 'Account');
    expect(account).toMatchObject({ inserted: 2, failed: [] });
    expect(account?.writtenWithoutFields?.fields.map((left) => left.field)).toEqual([
      'Price__c',
      'Email',
      'Tier__c',
      'Sender__c',
    ]);
    expect(report.perObject.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      inserted: 1,
      failed: [],
    });
  });

  it('writes again without its field a record a validation rule refused on it', async () => {
    const dataset = accounts();
    const sent: Sent[] = [];
    const deps = makeDeps({
      dataset,
      writer: targetWriter(sent, (objectApiName, row) =>
        objectApiName === 'Account' && row.Phone !== undefined ? [ruleRefusal('Phone')] : undefined,
      ),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(callsOf(sent, 'Account')[1]).toEqual([
      { Name: 'Anon One', RecordTypeId: RECORD_TYPE_ID, Tier__c: 'Gold' },
    ]);
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 2,
      failed: [],
      writtenWithoutFields: {
        rows: 1,
        fields: [
          {
            field: 'Phone',
            refusedBy: 'validation-rule',
            reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33…',
            rows: 1,
          },
        ],
      },
    });
  });

  describe('for an address or a number the dataset holds unreachable', () => {
    const RULE = {
      object: 'Account',
      name: 'No_Invalid',
      message: 'This address cannot be used',
      formula: 'CONTAINS(Contact_Email__c, ".invalid")',
    };
    const ADDRESS = 'user-0a1b2c3d@example.invalid';
    const NUMBER = '+33639981234';

    /** Load two accounts, the first holding an address and a number, into an org that holds `formula`. */
    async function load(
      refuses: (row: Record<string, unknown>) => SaveErrorDetail | undefined,
      { formula = RULE.formula, required = false, more = {} as Record<string, unknown> } = {},
    ) {
      const org = new ValidationRulesOrg([{ ...RULE, formula }]);
      const dataset = accounts();
      dataset.objects[0].records[0].fields = {
        Name: 'Anon One',
        Contact_Email__c: ADDRESS,
        Phone: NUMBER,
        ...more,
      };
      dataset.objects[0].records[1].fields = { Name: 'Anon Two', Contact_Email__c: ADDRESS_TAKEN };
      const all = describes();
      all.Account.fields.push(
        field({ name: 'Contact_Email__c', type: 'email', nillable: !required }),
      );
      const sent: Sent[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        describes: all,
        writer: targetWriter(sent, (objectApiName, row) => {
          const refused = objectApiName === 'Account' ? refuses(row) : undefined;
          return refused && [refused];
        }),
      });
      const report = await new FrozenDatasetLoader({ ...deps, refusalReads: org.reads() }).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      );
      return {
        calls: callsOf(sent, 'Account'),
        account: report.perObject.find((o) => o.objectApiName === 'Account'),
        contact: report.perObject.find((o) => o.objectApiName === 'Contact'),
        progress,
        org,
      };
    }
    /** The second account's, which every rule here takes. */
    const ADDRESS_TAKEN = 'someone@example.com';
    const unnamed = (): SaveErrorDetail => ({ ...ruleRefusal('', RULE.message), fields: [] });

    it('writes it without an address the target does not take for one, its number as it was', async () => {
      const address = 'someone@expressl&t.net';
      const { calls, account } = await load(
        (row) =>
          row.Contact_Email__c === address
            ? {
                statusCode: 'INVALID_EMAIL_ADDRESS',
                message: `Contact Email: invalid email address: ${address}`,
                fields: ['Contact_Email__c'],
              }
            : undefined,
        { more: { Contact_Email__c: address } },
      );

      expect(calls[1]).toEqual([{ Name: 'Anon One', Phone: NUMBER }]);
      expect(account).toMatchObject({
        inserted: 2,
        failed: [],
        writtenWithoutFields: {
          rows: 1,
          fields: [
            {
              field: 'Contact_Email__c',
              refusedBy: 'invalid-email',
              reason: 'INVALID_EMAIL_ADDRESS: Contact Email: invalid email address: <value>',
              rows: 1,
            },
          ],
        },
      });
    });

    it('writes it under .test, its number as it was, for a rule at the top of the page that reads the address', async () => {
      const { calls, account, contact, progress, org } = await load((row) =>
        String(row.Contact_Email__c).endsWith('.invalid') ? unnamed() : undefined,
      );

      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual([
        { Name: 'Anon One', Contact_Email__c: 'user-0a1b2c3d@example.test', Phone: NUMBER },
      ]);
      expect(account).toMatchObject({
        inserted: 2,
        failed: [],
        writtenWithoutFields: {
          rows: 1,
          otherFormOnly: 1,
          fields: [
            {
              field: 'Contact_Email__c',
              refusedBy: 'validation-rule',
              reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE.message}`,
              rows: 1,
              otherForm: true,
            },
          ],
        },
      });
      expect(contact).toMatchObject({ inserted: 1, failed: [] });
      expect(endsOf(progress, 'Account')[0][1]).toContain(
        '1 written with another form of Contact_Email__c that reaches no one: a validation rule ' +
          'of the target refused it',
      );
      expect(org.asked).toHaveLength(2);
    });

    it('writes it under .test though a picklist had it sent again first, without its tier', async () => {
      const { calls, account } = await load(
        (row) =>
          row.Tier__c !== undefined
            ? picklistRefusal('Gold')
            : String(row.Contact_Email__c).endsWith('.invalid')
              ? unnamed()
              : undefined,
        { more: { Tier__c: 'Gold' } },
      );

      expect(calls.slice(1)).toEqual([
        [{ Name: 'Anon One', Contact_Email__c: ADDRESS, Phone: NUMBER }],
        [{ Name: 'Anon One', Contact_Email__c: 'user-0a1b2c3d@example.test', Phone: NUMBER }],
      ]);
      expect(account).toMatchObject({ inserted: 2, failed: [] });
      expect(account?.writtenWithoutFields?.fields).toMatchObject([
        { field: 'Tier__c', refusedBy: 'restricted-picklist' },
        { field: 'Contact_Email__c', refusedBy: 'validation-rule', otherForm: true },
      ]);
      // It lacks its tier, and no address or number.
      expect(account?.writtenWithoutFields).not.toHaveProperty('otherFormOnly');
      expect(account?.writtenWithoutFields?.fields[0]).not.toHaveProperty('contactPoint');
    });

    it('writes it in each layout of its number a rule on the field refuses, then without it', async () => {
      const { calls, account } = await load((row) =>
        row.Phone === undefined
          ? undefined
          : row.Name === 'Anon One'
            ? ruleRefusal('Phone')
            : undefined,
      );

      const phones = calls.slice(1).map(([row]) => row.Phone);
      expect(new Set(phones).size).toBe(phones.length);
      expect(phones.slice(0, -1).every((phone) => typeof phone === 'string')).toBe(true);
      expect(phones.at(-1)).toBeUndefined();
      expect(phones.length).toBeGreaterThan(2);
      expect(account).toMatchObject({ inserted: 2, failed: [] });
      expect(account?.writtenWithoutFields?.fields).toHaveLength(1);
      expect(account?.writtenWithoutFields?.fields[0]).not.toHaveProperty('otherForm');
      expect(account?.writtenWithoutFields).toMatchObject({ fields: [{ contactPoint: true }] });
      expect(account?.writtenWithoutFields).not.toHaveProperty('otherFormOnly');
    });

    it('sends it once for a rule that reads neither, and says so', async () => {
      const { calls, account } = await load(
        (row) => (row.Name === 'Anon One' ? unnamed() : undefined),
        { formula: 'ISBLANK(Industry)' },
      );

      expect(calls).toHaveLength(1);
      expect(account?.failed[0].errors[0]).toContain(
        'Validation rule No_Invalid of the target refused the row without naming a field, and ' +
          'reads none of the addresses and phone numbers the run wrote unreachable in it',
      );
    });

    it('never goes without an address the target requires, and says it was sent again', async () => {
      const { calls, account } = await load(
        (row) => (row.Name === 'Anon One' ? unnamed() : undefined),
        { required: true },
      );

      expect(calls).toHaveLength(2);
      const errors = account?.failed[0].errors.join('\n');
      expect(errors).toContain('and the target requires Contact_Email__c.');
      expect(errors).toContain(
        'Sent again with another form of Contact_Email__c that reaches no one after the first refusal',
      );
    });
  });

  it('writes the value a declared picklist rule gives in place of the one the target refused', async () => {
    const dataset = accounts();
    const sent: Sent[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      // This record type takes Silver alone.
      writer: targetWriter(sent, (objectApiName, row) =>
        objectApiName === 'Account' && row.Tier__c === 'Gold'
          ? [picklistRefusal('Gold')]
          : undefined,
      ),
      config: { picklistRules: { 'Account.Tier__c': { action: 'replace', value: 'Silver' } } },
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(callsOf(sent, 'Account')[1]).toEqual([
      { Name: 'Anon One', RecordTypeId: RECORD_TYPE_ID, Tier__c: 'Silver', Phone: '0100' },
    ]);
    expect(
      report.perObject.find((o) => o.objectApiName === 'Account')?.writtenWithoutFields,
    ).toEqual({
      rows: 1,
      fields: [
        {
          field: 'Tier__c',
          refusedBy: 'restricted-picklist',
          reason: GOLD_REFUSED,
          rows: 1,
          replacedWith: 'Silver',
        },
      ],
    });
    expect(endsOf(progress, 'Account')[0][1]).toBe(
      'Account: 2 inserted, 0 reused, 0 duplicates skipped, 0 failed, 1 written with Tier__c ' +
        `set to "Silver": a restricted picklist of the target refused its value, ${GOLD_REFUSED}`,
    );
    // The field holds a value: nothing for the verification to pass over.
    expect(
      readCountingContract(new SasPathGuard(repoRoot), report.contractPath).objects.Account,
    ).not.toHaveProperty('writtenWithout');
  });

  it('leaves the field out when the declared rule would send again the value the target refused', async () => {
    // The alignment replaced a retired tier by the rule's value, which the
    // record type refuses as it refuses every tier.
    const dataset = accounts('Bronze');
    const sent: Sent[] = [];
    const deps = makeDeps({
      dataset,
      writer: targetWriter(sent, tiersRefused),
      config: { picklistRules: { 'Account.Tier__c': { action: 'replace', value: 'Silver' } } },
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(callsOf(sent, 'Account')).toEqual([
      [
        { Name: 'Anon One', RecordTypeId: RECORD_TYPE_ID, Tier__c: 'Silver', Phone: '0100' },
        { Name: 'Anon Two', RecordTypeId: RECORD_TYPE_ID },
      ],
      [{ Name: 'Anon One', RecordTypeId: RECORD_TYPE_ID, Phone: '0100' }],
    ]);
    expect(report.alignment.adjustments).toEqual([
      expect.objectContaining({ field: 'Tier__c', value: 'Bronze', scope: 'global' }),
    ]);
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 2,
      failed: [],
      writtenWithoutFields: { rows: 1, fields: [expect.objectContaining({ field: 'Tier__c' })] },
    });
    expect(
      report.perObject.find((o) => o.objectApiName === 'Account')?.writtenWithoutFields?.fields[0],
    ).not.toHaveProperty('replacedWith');
  });

  it('sends no record again whose refusal holds another error, and lists it as failed', async () => {
    const dataset = accounts();
    const sent: Sent[] = [];
    const deps = makeDeps({
      dataset,
      writer: targetWriter(sent, (objectApiName, row) =>
        objectApiName === 'Account' && row.Tier__c
          ? [
              picklistRefusal('Gold'),
              {
                statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
                message: 'trigger',
                fields: [],
              },
            ]
          : undefined,
      ),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(callsOf(sent, 'Account')).toHaveLength(1);
    expect(report.status).toBe('completed-with-errors');
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 1,
      failed: [{ referenceId: 'Account-000001', errors: [`${GOLD_REFUSED} [Tier__c]`] }],
    });
    expect(
      report.perObject.find((o) => o.objectApiName === 'Account')?.writtenWithoutFields,
    ).toBeUndefined();
  });

  it('lists as failed, with its first and last refusals, a record the target goes on refusing without what it named', async () => {
    const dataset = accounts();
    const sent: Sent[] = [];
    const deps = makeDeps({
      dataset,
      // The picklist is checked before the rules run: the rule's refusal
      // comes once the tier is gone, and again without the phone it names.
      writer: targetWriter(sent, (objectApiName, row) => {
        if (objectApiName !== 'Account' || row.Name !== 'Anon One') return undefined;
        return row.Tier__c ? [picklistRefusal('Gold')] : [ruleRefusal('Phone')];
      }),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(callsOf(sent, 'Account')).toHaveLength(3);
    expect(report.status).toBe('completed-with-errors');
    expect(report.perObject.find((o) => o.objectApiName === 'Account')?.failed).toEqual([
      {
        objectApiName: 'Account',
        referenceId: 'Account-000001',
        errors: [
          'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33… [Phone]',
          `Sent again without Tier__c, Phone after the first refusal: ${GOLD_REFUSED} [Tier__c]`,
        ],
      },
    ]);
    expect(
      readCountingContract(new SasPathGuard(repoRoot), report.contractPath).objects.Account,
    ).toMatchObject({ expected: 1, exclusionReasons: { 'dml-failed': 1 } });
  });

  it('skips and lists a record the target refused again as a duplicate', async () => {
    const dataset = accounts();
    const sent: Sent[] = [];
    const deps = makeDeps({
      dataset,
      writer: targetWriter(sent, (objectApiName, row) => {
        if (objectApiName !== 'Account' || row.Name !== 'Anon One') return undefined;
        return row.Tier__c
          ? [picklistRefusal('Gold')]
          : [
              {
                statusCode: 'DUPLICATES_DETECTED',
                message: 'Use one of these records?',
                fields: [],
              },
            ];
      }),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 1,
      failed: [],
      skippedDuplicates: [
        {
          referenceId: 'Account-000001',
          errors: [
            'DUPLICATES_DETECTED: Use one of these records? []',
            `Sent again without Tier__c after the first refusal: ${GOLD_REFUSED} [Tier__c]`,
          ],
        },
      ],
    });
  });

  it('carries the fields a refusal named through the writer a load writes with', async () => {
    // The writer kept the first error's text alone, its fields only as words
    // in it: no record was ever written again.
    const dataset = accounts();
    const sent: Sent[] = [];
    let counter = 0;
    const sobject = (objectApiName: string) => ({
      create: async (rows: Array<Record<string, unknown>>) => {
        sent.push({ objectApiName, rows: rows.map((r) => ({ ...r })) });
        return rows.map((row) =>
          objectApiName === 'Account' && row.Tier__c
            ? {
                success: false,
                errors: [
                  {
                    statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
                    message: `bad value for restricted picklist field: ${String(row.Tier__c)}`,
                    fields: ['Tier__c'],
                  },
                ],
              }
            : {
                success: true,
                id: `${PREFIX[objectApiName]}${String(++counter).padStart(12, '0')}`,
              },
        );
      },
    });
    const writer = createBulkDmlWriter(
      new BulkDataWriter({
        connection: { sobject } as unknown as Connection,
        bulkExecutor: new BulkApiExecutor(200),
        bulkManager: new BulkApiManager(),
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        onProgress: () => undefined,
        log: () => undefined,
      }),
    );
    const deps = makeDeps({ dataset, writer });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(callsOf(sent, 'Account')[1]).toEqual([
      { Name: 'Anon One', RecordTypeId: RECORD_TYPE_ID, Phone: '0100' },
    ]);
    expect(report.status).toBe('completed');
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 2,
      failed: [],
      writtenWithoutFields: { rows: 1 },
    });
  });

  describe('of more accounts than a REST call takes, which go as a Bulk API job', () => {
    /** 205 accounts, three of them twins of the target's under its duplicate rule. */
    function manyAccounts(): FrozenDataset {
      return {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Account',
            records: Array.from({ length: 205 }, (_, i) => ({
              referenceId: `Account-${String(i + 1).padStart(6, '0')}`,
              fields: { Name: i % 100 === 0 ? `Twin ${i}` : `Anon ${i}` },
            })),
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      };
    }

    /** The load's writer over `org`, as the panel builds it. */
    const loadWriter = (org: ReturnType<typeof duplicateRuleOrg>) =>
      createBulkDmlWriter(
        new BulkDataWriter({
          connection: org.connection as unknown as Connection,
          bulkExecutor: new BulkApiExecutor(200),
          bulkManager: new BulkApiManager(),
          retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
          onProgress: () => undefined,
          log: () => undefined,
        }),
      );

    it("inserts the rows an Alert duplicate rule refused in the job, which the writer's second try saved, as no duplicates skipped", async () => {
      // A Bulk API job carries no header: the twins were refused and counted
      // as duplicates skipped, which a load of fewer rows saved.
      const dataset = manyAccounts();
      const org = duplicateRuleOrg();
      const deps = makeDeps({ dataset, writer: loadWriter(org) });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
        inserted: 205,
        failed: [],
        skippedDuplicates: [],
      });
      expect(org.rest.map((call) => call.rows.length)).toEqual([3]);
    });

    it('still skips as duplicates the rows a Block rule refuses on the second try too', async () => {
      const dataset = manyAccounts();
      const deps = makeDeps({ dataset, writer: loadWriter(duplicateRuleOrg({ blocks: true })) });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      const accountsLoaded = report.perObject.find((o) => o.objectApiName === 'Account');
      expect(accountsLoaded?.inserted).toBe(202);
      expect(accountsLoaded?.skippedDuplicates.map((s) => s.referenceId)).toEqual([
        'Account-000001',
        'Account-000101',
        'Account-000201',
      ]);
    });
  });

  describe('when the write sending it again does not go through', () => {
    /** Production Guard refusing the second insert of the accounts alone. */
    function guardRefusingTheSecondAccountWrite(): ProductionGuard {
      const guard = new ProductionGuard();
      const judge = guard.check.bind(guard);
      let accountWrites = 0;
      vi.spyOn(guard, 'check').mockImplementation((request: OperationRequest) =>
        request.objectName === 'Account' && ++accountWrites === 2
          ? {
              allowed: false,
              requiresConfirmation: false,
              blockedReason: 'not on this org',
              warnings: [],
              impactSummary: '',
            }
          : judge(request),
      );
      return guard;
    }

    it('fails the load on a Production Guard refusal, counting what the first write put in and the record refused', async () => {
      const dataset = accounts();
      const sent: Sent[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: targetWriter(sent, tiersRefused),
        guard: guardRefusingTheSecondAccountWrite(),
      });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(callsOf(sent, 'Account')).toHaveLength(1);
      expect(callsOf(sent, 'Contact')).toEqual([]);
      const why = 'Production guard refused insert on Account: not on this org';
      expect((error as FrozenLoadFailedError).written.perObject).toEqual([
        {
          objectApiName: 'Account',
          fromFiles: 2,
          inserted: 1,
          reused: 0,
          skippedDuplicates: [],
          failed: [
            {
              objectApiName: 'Account',
              referenceId: 'Account-000001',
              errors: [`${GOLD_REFUSED} [Tier__c]`, `Not written again without Tier__c: ${why}`],
            },
          ],
        },
      ]);
      expect(endsOf(progress, 'Account')).toEqual([
        ['error', `Account: 1 inserted, 0 reused, 0 duplicates skipped, 1 failed — ${why}`],
      ]);
      // What it created is named for a removal.
      const store = new SasReferenceIdMappingStore(deps.sasDir, {
        guard: new SasPathGuard(repoRoot),
      });
      expect((await store.recordedLoads())[0].created).toEqual([
        { objectApiName: 'Account', referenceIds: ['Account-000002'] },
      ]);
    });

    it('sends no record again after a cancel that came during the first write, nor asks the guard', async () => {
      const dataset = accounts();
      const sent: Sent[] = [];
      const stop = new AbortController();
      const writer = targetWriter(sent, tiersRefused);
      const insert = writer.insert;
      writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
        if (args[1] === 'Account') stop.abort();
        return insert(...args);
      });
      const guard = new ProductionGuard();
      const check = vi.spyOn(guard, 'check');
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({ dataset, writer, guard });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(callsOf(sent, 'Account')).toHaveLength(1);
      expect(check.mock.calls.filter(([request]) => request.objectName === 'Account')).toHaveLength(
        1,
      );
      expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
        expect.objectContaining({
          objectApiName: 'Account',
          inserted: 1,
          failed: [
            {
              objectApiName: 'Account',
              referenceId: 'Account-000001',
              errors: [
                `${GOLD_REFUSED} [Tier__c]`,
                'Not written again without Tier__c: the load was cancelled first',
              ],
            },
          ],
        }),
      ]);
      expect(endsOf(progress, 'Account')).toEqual([
        ['error', 'Account: 1 inserted, 0 reused, 0 duplicates skipped, 1 failed'],
      ]);
    });

    it('counts the standard prices and the custom ones the first write put in when the write sending one again throws', async () => {
      const { dataset, describes: all } = prices(10, [9, 0]);
      const sent: Sent[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = targetWriter(sent, nilPriceRefused);
      const insert = writer.insert;
      let writes = 0;
      writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
        if (args[1] === 'PricebookEntry' && ++writes === 3) {
          throw new Error('UNKNOWN_EXCEPTION: An unexpected error occurred');
        }
        return insert(...args);
      });
      const deps = makeDeps({ dataset, writer, describes: all, queryImpl: standardBook });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      const why = 'UNKNOWN_EXCEPTION: An unexpected error occurred';
      expect((error as FrozenLoadFailedError).written.perObject).toContainEqual({
        objectApiName: 'PricebookEntry',
        fromFiles: 3,
        inserted: 2,
        reused: 0,
        skippedDuplicates: [],
        failed: [
          {
            objectApiName: 'PricebookEntry',
            referenceId: 'PricebookEntry-000003',
            errors: [
              `${NIL_PRICE_REFUSED} [UnitPrice]`,
              `Not written again without UnitPrice: ${why}`,
            ],
          },
        ],
      });
      expect(endsOf(progress, 'PricebookEntry')).toEqual([
        ['error', `PricebookEntry: 2 inserted, 0 reused, 0 duplicates skipped, 1 failed — ${why}`],
      ]);
    });

    it('says what the standard prices went in without when the custom ones throw', async () => {
      const { dataset, describes: all } = prices(0, [9]);
      const sent: Sent[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = targetWriter(sent, nilPriceRefused);
      const insert = writer.insert;
      let writes = 0;
      writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
        // The standard price, written again without its price, then the custom one.
        if (args[1] === 'PricebookEntry' && ++writes === 3) {
          throw new Error('UNKNOWN_EXCEPTION: An unexpected error occurred');
        }
        return insert(...args);
      });
      const deps = makeDeps({ dataset, writer, describes: all, queryImpl: standardBook });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      const writtenWithoutFields = {
        rows: 1,
        fields: [
          { field: 'UnitPrice', refusedBy: 'validation-rule', reason: NIL_PRICE_REFUSED, rows: 1 },
        ],
      };
      expect((error as FrozenLoadFailedError).written.perObject).toContainEqual(
        expect.objectContaining({
          objectApiName: 'PricebookEntry',
          inserted: 1,
          notInserted: 1,
          writtenWithoutFields,
        }),
      );
      expect(endsOf(progress, 'PricebookEntry')).toEqual([
        [
          'error',
          'PricebookEntry: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 1 not inserted: ' +
            'the load failed, 1 written without UnitPrice: a validation rule of the target ' +
            `refused it, ${NIL_PRICE_REFUSED} — UNKNOWN_EXCEPTION: An unexpected error occurred`,
        ],
      ]);
    });
  });

  it('counts together what the standard and the custom prices went in without', async () => {
    const { dataset, describes: all } = prices(0, [0, 9]);
    const sent: Sent[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      writer: targetWriter(sent, nilPriceRefused),
      describes: all,
      queryImpl: standardBook,
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(callsOf(sent, 'PricebookEntry')).toHaveLength(4);
    expect(report.perObject.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
      inserted: 3,
      failed: [],
      writtenWithoutFields: {
        rows: 2,
        fields: [
          { field: 'UnitPrice', refusedBy: 'validation-rule', reason: NIL_PRICE_REFUSED, rows: 2 },
        ],
      },
    });
    expect(endsOf(progress, 'PricebookEntry')[0][1]).toBe(
      'PricebookEntry: 3 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 written without ' +
        `UnitPrice: a validation rule of the target refused it, ${NIL_PRICE_REFUSED}`,
    );
    expect(
      readCountingContract(new SasPathGuard(repoRoot), report.contractPath).objects.PricebookEntry
        ?.writtenWithout,
    ).toEqual({ UnitPrice: ['PricebookEntry-000001', 'PricebookEntry-000002'] });
  });

  it('writes without the field a record whose replacing value the target refused too', async () => {
    // A record type that takes none of the field's values refuses the rule's
    // value as it refused the record's own.
    const dataset = accounts();
    const sent: Sent[] = [];
    const deps = makeDeps({
      dataset,
      writer: targetWriter(sent, tiersRefused),
      config: { picklistRules: { 'Account.Tier__c': { action: 'replace', value: 'Silver' } } },
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(callsOf(sent, 'Account')).toHaveLength(3);
    expect(callsOf(sent, 'Account').at(-1)?.[0]).not.toHaveProperty('Tier__c');
    const account = report.perObject.find((o) => o.objectApiName === 'Account');
    expect(account).toMatchObject({ inserted: 2, failed: [] });
    expect(account?.writtenWithoutFields?.fields).toEqual([
      {
        field: 'Tier__c',
        refusedBy: 'restricted-picklist',
        reason:
          'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Silver',
        rows: 1,
      },
    ]);
  });
});

describe('FrozenDatasetLoader — the records the target refused for a record lock', () => {
  it('says per object the records its writer sent again for a lock, each judged by its last answer', async () => {
    // The writer sent them again on their own (`BulkDataWriter.locksAgain`)
    // and said it in the log alone: a load that met the lock and wrote every
    // record read as one that never met it.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            { referenceId: 'Account-000001', fields: { Name: 'Anon One', Tier__c: 'Gold' } },
            { referenceId: 'Account-000002', fields: { Name: 'Anon Two' } },
            { referenceId: 'Account-000003', fields: { Name: 'Anon Three' } },
            { referenceId: 'Account-000004', fields: { Name: 'Anon Four' } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    // Each first send meets the lock but the fourth account's; the third
    // meets it every time. Sent again, the first is refused on its tier, and
    // goes in once the load writes it without it.
    const sends = new Map<string, number>();
    let counter = 0;
    const sobject = (objectApiName: string) => ({
      create: async (rows: Array<Record<string, unknown>>) =>
        rows.map((row) => {
          const name = String(row.Name);
          const n = (sends.get(name) ?? 0) + 1;
          sends.set(name, n);
          if (name === 'Anon Three' || (n === 1 && name !== 'Anon Four')) {
            return {
              success: false,
              errors: [
                {
                  statusCode: 'UNABLE_TO_LOCK_ROW',
                  message: 'unable to obtain exclusive access to this record',
                  fields: [],
                },
              ],
            };
          }
          if (typeof row.Tier__c === 'string') {
            return { success: false, errors: [picklistRefusal(row.Tier__c)] };
          }
          return {
            success: true,
            id: `${PREFIX[objectApiName]}${String(++counter).padStart(12, '0')}`,
          };
        }),
    });
    const writer = createBulkDmlWriter(
      new BulkDataWriter({
        connection: { sobject } as unknown as Connection,
        bulkExecutor: new BulkApiExecutor(200),
        bulkManager: new BulkApiManager(),
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        onProgress: () => undefined,
        log: () => undefined,
        wait: async () => undefined,
      }),
    );
    const deps = makeDeps({ dataset, writer });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    // The third went four times, the lock holding it each time.
    expect(sends.get('Anon Three')).toBe(4);
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 3,
      failed: [expect.objectContaining({ referenceId: 'Account-000003' })],
      writtenWithoutFields: { rows: 1 },
      sentAgainForALock: { rows: 3, written: 2, stillLocked: 1 },
    });
  });

  it('says nothing of a lock no record met', async () => {
    const dataset = accounts();
    const deps = makeDeps({ dataset, writer: targetWriter([], () => undefined) });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    for (const object of report.perObject) expect(object).not.toHaveProperty('sentAgainForALock');
    expect(report).not.toHaveProperty('sentAgainForALock');
  });
});

describe('FrozenDatasetLoader — the updates and the purge deletes the target refused for a record lock', () => {
  /** The target's refusal of a row it could not lock a record for, as a REST call answers it. */
  const LOCKED = {
    success: false,
    errors: [
      {
        statusCode: 'UNABLE_TO_LOCK_ROW',
        message: 'unable to obtain exclusive access to this record',
        fields: [],
      },
    ],
  };

  /** The load's own writer over a connection answering through `sobject`, sending again at once. */
  const writerOver = (sobject: (objectApiName: string) => unknown): FrozenDmlWriter =>
    createBulkDmlWriter(
      new BulkDataWriter({
        connection: { sobject } as unknown as Connection,
        bulkExecutor: new BulkApiExecutor(200),
        bulkManager: new BulkApiManager(),
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        onProgress: () => undefined,
        log: () => undefined,
        wait: async () => undefined,
      }),
    );

  /** Every field of the dataset's records, createable and nillable, as the target describes them. */
  const echoDescribes = (dataset: FrozenDataset): Record<string, TargetObjectDescribe> =>
    Object.fromEntries(
      dataset.objects.map((o) => [
        o.objectApiName,
        {
          name: o.objectApiName,
          fields: [...new Set(o.records.flatMap((r) => Object.keys(r.fields)))].map((name) =>
            field({ name }),
          ),
        },
      ]),
    );

  /** A sas holding the mapping of an earlier load, which created `ids`, by referenceId. */
  async function earlierLoad(ids: Record<string, string>): Promise<string> {
    const sas = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-refusals-test-'));
    tmpDirs.push(sas);
    const byObject = new Map<string, string[]>();
    for (const referenceId of Object.keys(ids)) {
      const objectApiName = referenceId.split('-')[0];
      byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), referenceId]);
    }
    await new SasReferenceIdMappingStore(sas, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map(Object.entries(ids)),
      {
        created: [...byObject].map(([objectApiName, referenceIds]) => ({
          objectApiName,
          referenceIds,
        })),
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
    return sas;
  }

  /** The ids a read of the target by `Id IN (…)` asks for that `held` still holds. */
  const heldOf =
    (held: ReadonlySet<string>) =>
    async (_org: string, soql: string): Promise<Array<Record<string, unknown>>> => {
      const match = /FROM \w+ WHERE Id IN \((.*?)\)$/.exec(soql);
      if (!match) return [];
      return match[1]
        .split(', ')
        .map((quoted) => quoted.slice(1, -1))
        .filter((id) => held.has(id))
        .map((id) => ({ Id: id }));
    };

  it('says per object the updates its writer sent again for a lock: the links of pass 2, the statuses set aside', async () => {
    // Sent again on their own (`BulkDataWriter.locksAgain`), they were said in
    // the writer's log alone: the report counted the inserts' only, and a
    // load whose updates met the lock read as one that never met it.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'ObjA__c',
          records: [
            { referenceId: 'ObjA__c-000001', fields: { Name: 'A', B__c: 'ObjB__c-000001' } },
          ],
        },
        {
          objectApiName: 'ObjB__c',
          records: [
            { referenceId: 'ObjB__c-000001', fields: { Name: 'B', A__c: 'ObjA__c-000001' } },
          ],
        },
        {
          objectApiName: 'Order',
          records: [{ referenceId: 'Order-000001', fields: { Status: 'ST002' } }],
        },
        {
          objectApiName: 'OrderItem',
          records: [
            { referenceId: 'OrderItem-000001', fields: { OrderId: 'Order-000001', Quantity: 2 } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    // The link of pass 2 meets the lock once, the order's status at every send.
    const updates = new Map<string, number>();
    let counter = 0;
    const sobject = (objectApiName: string) => ({
      create: async (rows: Array<Record<string, unknown>>) =>
        rows.map(() => ({
          success: true,
          id: `a0${objectApiName.length}${String(++counter).padStart(12, '0')}`,
        })),
      update: async (rows: Array<Record<string, unknown>>) =>
        rows.map((row) => {
          const n = (updates.get(String(row.Id)) ?? 0) + 1;
          updates.set(String(row.Id), n);
          if (objectApiName === 'Order' || n === 1) return LOCKED;
          return { success: true, id: row.Id };
        }),
    });
    const deps = makeDeps({
      dataset,
      writer: writerOver(sobject),
      describes: echoDescribes(dataset),
      queryImpl: async (_org, soql) =>
        soql.includes('FROM OrderStatus')
          ? [
              { ApiName: 'ST002', StatusCode: 'Activated' },
              { ApiName: 'ST001', StatusCode: 'Draft' },
            ]
          : [],
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(report.pass2).toEqual({ resolved: 1, unresolved: [] });
    expect(report.statuses.refused).toEqual([
      expect.objectContaining({ objectApiName: 'Order', referenceId: 'Order-000001' }),
    ]);
    expect(report.sentAgainForALock).toEqual([
      { objectApiName: 'ObjA__c', write: 'update', rows: 1, written: 1, stillLocked: 0 },
      { objectApiName: 'Order', write: 'update', rows: 1, written: 0, stillLocked: 1 },
    ]);
    // Their inserts met no lock.
    for (const object of report.perObject) expect(object).not.toHaveProperty('sentAgainForALock');
  });

  it("says per object the records of a reload's purge its writer sent again for a lock, each by the purge's last word on it", async () => {
    // A record the lock held through its first delete is sent once more when
    // the rest has gone (`purgeAgain`): what it came to is that answer's.
    const ids = {
      'Account-000001': '001000000000001AAA',
      'Account-000002': '001000000000002AAA',
      'Contact-000001': '003000000000001AAA',
    };
    const sas = await earlierLoad(ids);
    /** What the target holds of what the earlier load created. */
    const held = new Set<string>(Object.values(ids));
    const deletes = new Map<string, number>();
    let counter = 0;
    const sobject = (objectApiName: string) => ({
      create: async (rows: Array<Record<string, unknown>>) =>
        rows.map(() => ({
          success: true,
          id: `${PREFIX[objectApiName]}${String(++counter).padStart(12, '0')}`,
        })),
      destroy: async (batch: string[]) =>
        batch.map((id) => {
          const n = (deletes.get(id) ?? 0) + 1;
          deletes.set(id, n);
          // The contact meets the lock once; the first account through its
          // first delete and its three sends again; the second at every send.
          const locked =
            id === ids['Account-000002'] ||
            (id === ids['Account-000001'] && n <= 4) ||
            (id === ids['Contact-000001'] && n === 1);
          if (locked) return LOCKED;
          held.delete(id);
          return { success: true, id };
        }),
    });
    const dataset = accounts();
    const deps = makeDeps({ dataset, writer: writerOver(sobject), queryImpl: heldOf(held) });
    deps.mappingStore = new SasReferenceIdMappingStore(sas, { guard: new SasPathGuard(repoRoot) });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true, sasDir: sas }),
    );

    expect(deletes.get(ids['Account-000001'])).toBe(5);
    expect(report.purge.deleted).toEqual({ Contact: 1, Account: 1 });
    expect(report.purge.failures).toEqual([
      expect.objectContaining({ objectApiName: 'Account', recordId: ids['Account-000002'] }),
    ]);
    expect(report.sentAgainForALock).toEqual([
      { objectApiName: 'Contact', write: 'delete', rows: 1, written: 1, stillLocked: 0 },
      { objectApiName: 'Account', write: 'delete', rows: 2, written: 1, stillLocked: 1 },
    ]);
  });

  it("counts as updates the deactivations of a reload's purge the writer sent again for a lock", async () => {
    // What the target lets no one delete, the purge deactivates: an update.
    const earlier = '001000000000001AAA';
    const sas = await earlierLoad({ 'Account-000001': earlier });
    const writer = targetWriter([], () => undefined);
    writer.update = vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
      rows.map((row): OperationOutcome => ({
        id: String(row.Id),
        success: true,
        errors: [],
        lockResends: 2,
      })),
    );
    const dataset = accounts();
    const deps = makeDeps({
      dataset,
      writer,
      config: { undeletableObjects: { Account: 'IsActive__c' } },
      queryImpl: heldOf(new Set([earlier])),
    });
    deps.mappingStore = new SasReferenceIdMappingStore(sas, { guard: new SasPathGuard(repoRoot) });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true, sasDir: sas }),
    );

    expect(report.purge.deactivated).toEqual({ Account: 1 });
    expect(report.sentAgainForALock).toEqual([
      { objectApiName: 'Account', write: 'update', rows: 1, written: 1, stillLocked: 0 },
    ]);
  });

  /** The contacts' required lookup to an account the dataset leaves empty, a placeholder declared for it. */
  const PLACEHOLDER_NAME = 'TECH_PLACEHOLDER';
  const withRequiredLookup = (): Record<string, TargetObjectDescribe> => {
    const all = describes();
    all.Contact.fields.push(
      field({
        name: 'Required_Lookup__c',
        type: 'reference',
        nillable: false,
        referenceTo: ['Account'],
      }),
    );
    return all;
  };
  const placeholderDeclared: FrozenLoadConfig = {
    requiredLookupPlaceholders: { 'Contact.Required_Lookup__c': { name: PLACEHOLDER_NAME } },
  };
  /** Whether a call inserts the placeholder alone. */
  const isPlaceholder = (rows: Array<Record<string, unknown>>): boolean =>
    rows.length === 1 && rows[0].Name === PLACEHOLDER_NAME;

  it('says the placeholder its writer sent again for a lock, which has no object’s result to be said on', async () => {
    // Inserted on its own, before the records that point at it, a placeholder
    // the lock held once went again and in: counted nowhere, the load that
    // met the lock read as one that never met it.
    let placeholderSends = 0;
    let counter = 0;
    const sobject = (objectApiName: string) => ({
      create: async (rows: Array<Record<string, unknown>>) => {
        if (isPlaceholder(rows) && ++placeholderSends === 1) return [LOCKED];
        return rows.map(() => ({
          success: true,
          id: `${PREFIX[objectApiName]}${String(++counter).padStart(12, '0')}`,
        }));
      },
    });
    const dataset = accounts();
    const deps = makeDeps({
      dataset,
      writer: writerOver(sobject),
      describes: withRequiredLookup(),
      config: placeholderDeclared,
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(placeholderSends).toBe(2);
    expect(report.placeholders).toEqual([
      expect.objectContaining({ placeholderObjectApiName: 'Account', affectedRecords: 1 }),
    ]);
    expect(report.sentAgainForALock).toEqual([
      { objectApiName: 'Account', write: 'placeholder', rows: 1, written: 1, stillLocked: 0 },
    ]);
  });

  it('stops on a placeholder the lock still held after its last send, saying to load again rather than to fix the target', async () => {
    let counter = 0;
    const sobject = (objectApiName: string) => ({
      create: async (rows: Array<Record<string, unknown>>) =>
        isPlaceholder(rows)
          ? [LOCKED]
          : rows.map(() => ({
              success: true,
              id: `${PREFIX[objectApiName]}${String(++counter).padStart(12, '0')}`,
            })),
    });
    const dataset = accounts();
    const deps = makeDeps({
      dataset,
      writer: writerOver(sobject),
      describes: withRequiredLookup(),
      config: placeholderDeclared,
    });

    const failure = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    const message = (failure as Error).message;
    expect(message).toContain(
      'Placeholder insert failed for required lookup Contact.Required_Lookup__c',
    );
    expect(message).toContain('the target still could not lock a record the write needed');
    expect(message).toContain('Load again once what holds the record lets go of it.');
    expect(message).not.toContain('Fix the target org configuration');
  });

  it('says, in the error of a load a cancel stopped, the updates its writer sent again for a lock before it', async () => {
    // A load stopped part way has no report: what met the lock before the
    // cancel was in the writer's log alone.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'ObjA__c',
          records: [
            { referenceId: 'ObjA__c-000001', fields: { Name: 'A', B__c: 'ObjB__c-000001' } },
          ],
        },
        {
          objectApiName: 'ObjB__c',
          records: [
            { referenceId: 'ObjB__c-000001', fields: { Name: 'B', A__c: 'ObjA__c-000001' } },
          ],
        },
        {
          objectApiName: 'Order',
          records: [{ referenceId: 'Order-000001', fields: { Status: 'ST002' } }],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const abort = new AbortController();
    let linkSends = 0;
    let counter = 0;
    const sobject = (objectApiName: string) => ({
      create: async (rows: Array<Record<string, unknown>>) =>
        rows.map(() => ({
          success: true,
          id: `a0${objectApiName.length}${String(++counter).padStart(12, '0')}`,
        })),
      update: async (rows: Array<Record<string, unknown>>) =>
        rows.map((row) => {
          // The link of pass 2 meets the lock once; the cancel comes as it goes in.
          if (++linkSends === 1) return LOCKED;
          abort.abort();
          return { success: true, id: row.Id };
        }),
    });
    const deps = makeDeps({
      dataset,
      writer: writerOver(sobject),
      describes: echoDescribes(dataset),
      queryImpl: async (_org, soql) =>
        soql.includes('FROM OrderStatus')
          ? [
              { ApiName: 'ST002', StatusCode: 'Activated' },
              { ApiName: 'ST001', StatusCode: 'Draft' },
            ]
          : [],
    });

    const failure = await failureOf(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { signal: abort.signal })),
    );

    expect(failure).toBeInstanceOf(FrozenLoadCancelledError);
    expect((failure as FrozenLoadCancelledError).written.sentAgainForALock).toEqual([
      { objectApiName: 'ObjA__c', write: 'update', rows: 1, written: 1, stillLocked: 0 },
    ]);
  });

  it("says, in the error of a load that failed part way, the purge's deletes its writer sent again for a lock before it", async () => {
    const ids = { 'Account-000001': '001000000000001AAA' };
    const sas = await earlierLoad(ids);
    const held = new Set<string>(Object.values(ids));
    let deletes = 0;
    const sobject = () => ({
      destroy: async (batch: string[]) =>
        batch.map((id) => {
          if (++deletes === 1) return LOCKED;
          held.delete(id);
          return { success: true, id };
        }),
    });
    const writer = writerOver(sobject);
    // The purge went through; the first insert after it threw.
    writer.insert = async () => {
      throw new Error('the target went away');
    };
    const dataset = accounts();
    const deps = makeDeps({ dataset, writer, queryImpl: heldOf(held) });
    deps.mappingStore = new SasReferenceIdMappingStore(sas, { guard: new SasPathGuard(repoRoot) });

    const failure = await failureOf(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true, sasDir: sas })),
    );

    expect(failure).toBeInstanceOf(FrozenLoadFailedError);
    const { written } = failure as FrozenLoadFailedError;
    expect(written.purge.deleted).toEqual({ Account: 1 });
    expect(written.sentAgainForALock).toEqual([
      { objectApiName: 'Account', write: 'delete', rows: 1, written: 1, stillLocked: 0 },
    ]);
  });
});
