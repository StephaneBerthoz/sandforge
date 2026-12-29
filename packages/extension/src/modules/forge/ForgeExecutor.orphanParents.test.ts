import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  InsertResult,
} from './ForgeExecutor.js';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import { toSaveOutcome } from '../../core/common/existingRecordMatch.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { callsInFlight } from './ForgeInFlight.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An asset whose account was never in the graph: the run copies the account
 * from the source on its own (`expandOrphanParents`). Copied with none of the
 * rules the run's own rows go in on, a restricted value its record type
 * refused, or a validation rule's refusal of its phone, cost the account and
 * the asset with it; and a person account's contact, which the platform
 * writes with it, was never linked to.
 */

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ASSET = id('02i', 1);
const ACCOUNT = id('001', 1);
const PERSON_CONTACT = id('003', 1);
/** The account's record type in the source, and the one the mapping gives it in the target. */
const SOURCE_RETAIL = id('012', 1);
const TARGET_RETAIL = id('012', 101);
const RULE = 'Enter the phone in international format';

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Asset: [
    field('Id'),
    field('Name'),
    field('AccountId', { isReference: true, referenceTo: ['Account'], nillable: false }),
    field('ContactId', { isReference: true, referenceTo: ['Contact'], nillable: true }),
  ],
  Account: [
    field('Id'),
    field('Name'),
    field('LastName'),
    field('Phone', { type: 'phone' }),
    field('RecordTypeId', { isReference: true, referenceTo: ['RecordType'] }),
    field('Tier__c', {
      type: 'picklist',
      restrictedPicklist: true,
      picklistValues: ['Gold', 'Silver', 'Bronze'],
    }),
    field('IsPersonAccount', { createable: false, updateable: false }),
    field('PersonContactId', {
      createable: false,
      updateable: false,
      isReference: true,
      referenceTo: ['Contact'],
    }),
  ],
};

/** The key prefix of the records the target writes, by object. */
const PREFIX: Record<string, string> = { Account: '001', Contact: '003' };

/** What the target's record type Retail keeps of Tier__c: "Gold" is active, and not kept. */
const RETAIL: RecordTypePicklists = new Map([
  ['Tier__c', { values: ['Silver', 'Bronze'], defaultValue: 'Silver' }],
]);

function asset(): ForgeGraphNode {
  return {
    objectApiName: 'Asset',
    recordCount: 1,
    fieldCount: FIELDS.Asset.length,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: FIELDS.Asset.length - 1,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [asset()],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const OPTIONS: ExecuteOptions = {
  expandOrphanParents: true,
  recordTypeMappings: [
    { sourceId: SOURCE_RETAIL, targetId: TARGET_RETAIL, developerName: 'Retail' },
  ],
};

/** The rule's refusal of the phone, as the writers read it from the platform. */
const refusedOnThePhone = (): InsertResult =>
  toSaveOutcome(
    {
      success: false,
      errors: [
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE, fields: ['Phone'] },
      ],
    },
    'Account',
  );

/**
 * A source holding the asset and `account`, and a target that refuses an
 * account whose restricted value its record type does not keep, as the
 * platform does, and — with `rule` — one that carries a phone; that writes a
 * contact with an account sent as a person, its last name and no name, and
 * names it when asked.
 *
 * @param more - The target's record types of the account, each with its
 *   `IsPersonType` — it refuses an account of a business one sent without its
 *   name, as the platform does; the fields of both orgs, when they are not
 *   {@link FIELDS}; and the contact the source holds.
 */
function orgs(
  account: Record<string, unknown>,
  rule = false,
  {
    recordTypes = [],
    fields = FIELDS,
    contact,
  }: {
    recordTypes?: Record<string, unknown>[];
    fields?: Record<string, FieldInfo[]>;
    contact?: Record<string, unknown>;
  } = {},
) {
  const inserted: Array<{ object: string; rows: Record<string, unknown>[] }> = [];
  const PLATFORM_CONTACT = id('003', 901);
  /** The accounts the target wrote a contact with. */
  const writtenAsPersons = new Set<string>();
  let next = 0;
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => fields[object] ?? []),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') {
        if (/FROM Asset\b/.test(soql)) {
          // The asset of a person names the contact of its account as well.
          const contact = account['IsPersonAccount'] === true ? PERSON_CONTACT : null;
          return [{ Id: ASSET, Name: 'Van', AccountId: ACCOUNT, ContactId: contact }];
        }
        if (/FROM Account\b/.test(soql)) return [{ ...account }];
        if (/FROM Contact\b/.test(soql) && contact) return [{ ...contact }];
        return [];
      }
      if (soql.startsWith('SELECT Id, IsPersonType FROM RecordType')) {
        return recordTypes.map((row) => ({ ...row }));
      }
      // The target names the contact it wrote with each person account it holds.
      const asked = /^SELECT Id, PersonContactId FROM Account WHERE Id IN \((.*)\)$/.exec(soql);
      return asked
        ? [...asked[1].matchAll(/'([^']+)'/g)].map(([, accountId]) => ({
            Id: accountId,
            PersonContactId: writtenAsPersons.has(accountId) ? PLATFORM_CONTACT : null,
          }))
        : [];
    }),
    insertRecords: vi.fn(
      async (
        _org: string,
        object: string,
        rows: Record<string, unknown>[],
      ): Promise<InsertResult[]> => {
        inserted.push({ object, rows: rows.map((row) => ({ ...row })) });
        return rows.map((row): InsertResult => {
          if (object === 'Account') {
            const tier = row['Tier__c'];
            if (typeof tier === 'string' && !RETAIL.get('Tier__c')?.values.includes(tier)) {
              return {
                id: '',
                success: false,
                errors: [
                  `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: ${tier} [Tier__c]`,
                ],
              };
            }
            if (rule && row['Phone'] !== undefined) return refusedOnThePhone();
            const business = recordTypes.some(
              (type) => type['Id'] === row['RecordTypeId'] && type['IsPersonType'] === false,
            );
            if (business && !row['Name']) {
              return {
                id: '',
                success: false,
                errors: ['REQUIRED_FIELD_MISSING: Required fields are missing: [Name]'],
              };
            }
          }
          const written = id(PREFIX[object] ?? '02i', 900 + ++next);
          if (object === 'Account' && typeof row['LastName'] === 'string') {
            writtenAsPersons.add(written);
          }
          return { id: written, success: true, errors: [] };
        });
      },
    ),
    recordTypePicklists: vi.fn(async () => RETAIL),
  } satisfies ForgeExecutorDeps;
  return { deps, inserted, PLATFORM_CONTACT };
}

const BUSINESS_ACCOUNT = {
  Id: ACCOUNT,
  Name: 'Acme',
  LastName: null,
  Phone: '555-0100',
  RecordTypeId: SOURCE_RETAIL,
  Tier__c: 'Gold',
  IsPersonAccount: false,
  PersonContactId: null,
};

/** A person account, as the source holds it. */
const PERSON_ACCOUNT = {
  ...BUSINESS_ACCOUNT,
  Name: 'Jane Doe',
  LastName: 'Doe',
  Phone: null,
  Tier__c: 'Silver',
  IsPersonAccount: true,
  PersonContactId: PERSON_CONTACT,
};

/** The target's record types of the account: Retail, the one the mapping gives, is a business account's. */
const RETAIL_FOR_BUSINESS = [
  { Id: id('012', 102), IsPersonType: true },
  { Id: TARGET_RETAIL, IsPersonType: false },
];

describe('ForgeExecutor, a parent copied from outside the graph', () => {
  it("replaces a restricted value its record type does not keep, writes it, and says so with the run's", async () => {
    const { deps, inserted } = orgs(BUSINESS_ACCOUNT);

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OPTIONS,
    );

    // Its phone a fictional number, as a row of the run's.
    expect(inserted.find(({ object }) => object === 'Account')?.rows).toEqual([
      {
        Name: 'Acme',
        Phone: expect.stringMatching(/^\+3363998\d{4}$/),
        RecordTypeId: TARGET_RETAIL,
        Tier__c: 'Silver',
      },
    ]);
    const newAccount = summary.remapTable[ACCOUNT];
    expect(inserted.find(({ object }) => object === 'Asset')?.rows).toEqual([
      { Name: 'Van', AccountId: newAccount },
    ]);
    expect(summary.picklistValuesChanged).toEqual([
      {
        objectApiName: 'Account',
        field: 'Tier__c',
        reason: 'record-type',
        values: ['Gold'],
        rows: 1,
        recordType: 'Retail',
        replacedBy: 'Silver',
        replacement: 'default',
      },
    ]);
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__'),
    ).toBeUndefined();
  });

  it('writes it again in the other layouts of its number, then without the fields a validation rule refused it on, and says which', async () => {
    const { deps, inserted } = orgs({ ...BUSINESS_ACCOUNT, Tier__c: 'Bronze' }, true);

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OPTIONS,
    );

    expect(
      inserted.filter(({ object }) => object === 'Account').map(({ rows }) => rows[0]['Phone']),
    ).toEqual([
      expect.stringMatching(/^\+3363998\d{4}$/),
      expect.stringMatching(/^\+33 \(0\)6 39 98 \d{2} \d{2}$/),
      expect.stringMatching(/^\+33\(0\)63998\d{4}$/),
      undefined,
    ]);
    expect(inserted.find(({ object }) => object === 'Asset')?.rows[0]['AccountId']).toBe(
      summary.remapTable[ACCOUNT],
    );
    expect(summary.writtenWithoutFields).toEqual([
      {
        objectApiName: 'Account',
        rows: 1,
        fields: [
          {
            field: 'Phone',
            refusedBy: 'validation-rule',
            reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
            rows: 1,
          },
        ],
      },
    ]);
    expect(summary.failedCount).toBe(0);
  });

  it("points what points at a person account's contact at the one the platform wrote with it", async () => {
    const { deps, inserted, PLATFORM_CONTACT } = orgs({
      ...BUSINESS_ACCOUNT,
      Name: 'Jane Doe',
      LastName: 'Doe',
      Phone: null,
      Tier__c: 'Silver',
      IsPersonAccount: true,
      PersonContactId: PERSON_CONTACT,
    });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OPTIONS,
    );

    // A person account goes in without its computed name.
    expect(inserted.find(({ object }) => object === 'Account')?.rows).toEqual([
      { LastName: 'Doe', RecordTypeId: TARGET_RETAIL, Tier__c: 'Silver' },
    ]);
    expect(inserted.find(({ object }) => object === 'Asset')?.rows).toEqual([
      { Name: 'Van', AccountId: summary.remapTable[ACCOUNT], ContactId: PLATFORM_CONTACT },
    ]);
    expect(summary.remapTable[PERSON_CONTACT]).toBe(PLATFORM_CONTACT);
    // Linked to, never created by the run: no removal deletes it on its own.
    expect(summary.existingSourceIds).toContain(PERSON_CONTACT);
  });

  it("writes a person account whose record type in the target is a business account's as a business one, by its name", async () => {
    // Sent as a person account, without its name, the target refused it, and
    // the asset that needed it with it.
    const { deps, inserted } = orgs(PERSON_ACCOUNT, false, { recordTypes: RETAIL_FOR_BUSINESS });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OPTIONS,
    );

    expect(inserted.find(({ object }) => object === 'Account')?.rows).toEqual([
      { Name: 'Jane Doe', RecordTypeId: TARGET_RETAIL, Tier__c: 'Silver' },
    ]);
    expect(inserted.find(({ object }) => object === 'Asset')?.rows[0]['AccountId']).toBe(
      summary.remapTable[ACCOUNT],
    );
    // The target wrote no contact with it: nothing points at one.
    expect(summary.remapTable[PERSON_CONTACT]).toBeUndefined();
  });

  it('copies the contact of such an account as a contact of its own, for a row that needs it', async () => {
    // Refused as a contact the platform writes with its account, it was never
    // copied, and the asset that may not go without it was lost with it.
    const { deps, inserted } = orgs(PERSON_ACCOUNT, false, {
      recordTypes: RETAIL_FOR_BUSINESS,
      fields: {
        ...FIELDS,
        Asset: FIELDS.Asset.map((f) => (f.name === 'ContactId' ? { ...f, nillable: false } : f)),
        Contact: [
          field('Id'),
          field('LastName'),
          field('AccountId', { isReference: true, referenceTo: ['Account'] }),
          field('IsPersonAccount', { createable: false, updateable: false }),
        ],
      },
      contact: { Id: PERSON_CONTACT, LastName: 'Doe', AccountId: ACCOUNT, IsPersonAccount: true },
    });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OPTIONS,
    );

    expect(inserted.map(({ object }) => object)).toEqual(['Account', 'Contact', 'Asset']);
    expect(inserted.find(({ object }) => object === 'Contact')?.rows).toEqual([
      { LastName: 'Doe', AccountId: summary.remapTable[ACCOUNT] },
    ]);
    expect(inserted.find(({ object }) => object === 'Asset')?.rows).toEqual([
      {
        Name: 'Van',
        AccountId: summary.remapTable[ACCOUNT],
        ContactId: summary.remapTable[PERSON_CONTACT],
      },
    ]);
  });

  it('copies it without the fields the user excluded, and a renamed one under the name the target has', async () => {
    const { deps, inserted } = orgs({ ...BUSINESS_ACCOUNT, Tier__c: 'Silver' });

    await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...OPTIONS,
      fieldExclusions: { Account: ['Phone'] },
      fieldMappings: { Account: { Tier__c: 'Level__c' } },
    });

    expect(inserted.find(({ object }) => object === 'Account')?.rows).toEqual([
      { Name: 'Acme', RecordTypeId: TARGET_RETAIL, Level__c: 'Silver' },
    ]);
  });
});

describe("ForgeExecutor, a parent copied from outside the graph, in the run's journal", () => {
  it('keeps the insert of the parent before it goes, as the run keeps its own, closed once the parent is registered', async () => {
    const { deps } = orgs({ ...BUSINESS_ACCOUNT, Tier__c: 'Silver' });
    const disk = memoryRunFile();
    const store = ForgeRunStore.open(disk);

    await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...OPTIONS,
      stream: { store },
    });
    store.close();

    const lines = disk.text().split('\n');
    const sent = lines
      .filter((line) => line.startsWith('["x"'))
      .map((line) => JSON.parse(line) as unknown[]);
    expect(sent.map((line) => line[2])).toEqual(['Account', 'Asset']);
    expect(sent[0]?.[5]).toEqual([[ACCOUNT, expect.stringMatching(/^[0-9a-z]{14}$/)]]);
    // Its record before the line that closes its call.
    const created = lines.findIndex((line) => line.startsWith(`["c","${ACCOUNT}"`));
    const closed = lines.indexOf(JSON.stringify(['a', sent[0]?.[1]]));
    expect(created).toBeGreaterThan(0);
    expect(closed).toBeGreaterThan(created);
    expect(callsInFlight(memoryRunFile(disk.text()))).toBe(0);
  });
});
