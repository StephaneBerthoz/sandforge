/**
 * What an Autopilot run does with the relation the platform makes of a
 * contact and its own account: linked to, and given the source's fields it
 * lacks, against a target that makes it with the contact, active and with no
 * role, and refuses a second one.
 */

import { describe, expect, it, vi } from 'vitest';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import { to18 } from '../../core/common/salesforceId.js';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { AutopilotExecutor, type AutopilotExecutorDeps } from './AutopilotExecutor.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';

const ACR = 'AccountContactRelation';
const FIELDS = ['AccountId', 'ContactId', 'Roles', 'IsActive', 'EndDate', 'Backup__c'];

type Row = Record<string, unknown>;

/** A contact the target held before the run. */
const HELD_CONTACT = to18('003HELD00000002');

/** The source: a decision maker, and a former employee with a second account. */
const SOURCE: Record<string, Row[]> = {
  Account: [{ Id: 'accSrc1' }, { Id: 'accSrc2' }],
  Contact: [
    { Id: 'conSrc1', AccountId: 'accSrc1', LastName: 'One' },
    { Id: 'conSrc2', AccountId: 'accSrc1', LastName: 'Two' },
  ],
  [ACR]: [
    {
      Id: 'acr1',
      AccountId: 'accSrc1',
      ContactId: 'conSrc1',
      Roles: 'Decision Maker',
      IsActive: true,
    },
    {
      Id: 'acr2',
      AccountId: 'accSrc1',
      ContactId: 'conSrc2',
      Roles: 'Evaluator',
      IsActive: false,
      EndDate: '2024-01-31',
      Backup__c: 'someone@example.com',
    },
    { Id: 'acr3', AccountId: 'accSrc2', ContactId: 'conSrc2', Roles: 'Other', IsActive: true },
  ],
};

const PLAN: ExecutionPlan = {
  waves: ['Account', 'Contact', ACR].map((name, order) => ({
    order,
    objects: [name as ApiName],
    dependsOn: [],
  })),
  totalRecords: 7,
  estimatedDurationSec: 10,
  estimatedApiCalls: 5,
  complianceFramework: 'none',
  anonymizationSummary: {
    totalPiiFields: 0,
    totalFieldsToAnonymize: 0,
    methodBreakdown: {},
    objectsWithPii: [],
  },
  cycleResolutions: [],
} as unknown as ExecutionPlan;

const edge = (from: string, to: string, fieldApiName: string): AutopilotEdge => ({
  from: from as ApiName,
  to: to as ApiName,
  fieldApiName,
  relationshipType: 'lookup',
  required: true,
});
const EDGES = [
  edge('Account', 'Contact', 'AccountId'),
  edge('Account', ACR, 'AccountId'),
  edge('Contact', ACR, 'ContactId'),
];

/**
 * A target with Contacts to Multiple Accounts. A contact it takes gets its
 * direct relation; one of `heldContacts`, by last name, it refuses as a
 * duplicate of the one it holds, naming it.
 */
function relationsOrg(
  options: {
    heldContacts?: Record<string, { id: string; relation: Row }>;
    refuse?: (record: Row) => SaveOutcome | undefined;
    fixed?: string[];
  } = {},
) {
  const relations: FakeRow[] = [];
  const heldContacts = options.heldContacts ?? {};
  let made = 0;
  const sent = { inserts: [] as Row[], updates: [] as Row[][] };
  const org: Partial<AutopilotExecutorDeps> = {
    query: vi.fn(async (name: string, after: string | undefined, limit: number) => {
      const rows = SOURCE[name] ?? [];
      const from = after === undefined ? 0 : rows.findIndex((row) => row['Id'] === after) + 1;
      return rows.slice(from, from + limit).map((row) => ({ ...row }));
    }),
    insert: vi.fn(async (name: string, records: Row[]) =>
      records.map((record): SaveOutcome => {
        const id =
          `${name === 'Contact' ? '003' : name === ACR ? '07k' : '001'}T${String(++made)}`.padEnd(
            18,
            '0',
          );
        if (name === ACR) {
          sent.inserts.push(record);
          return { id, success: true, errors: [] };
        }
        if (name !== 'Contact') return { id, success: true, errors: [] };
        const held = heldContacts[String(record['LastName'])];
        const contact = held?.id ?? id;
        relations.push({
          Id: `07kDIRECT${contact.slice(4, 6)}`.padEnd(18, '0'),
          IsDirect: true,
          AccountId: record['AccountId'],
          ContactId: contact,
          Roles: null,
          IsActive: true,
          EndDate: null,
          Backup__c: null,
          ...held?.relation,
        } as FakeRow);
        return held
          ? {
              id: '',
              success: false,
              errors: [`DUPLICATE_VALUE: duplicate value found: Key__c with id: ${contact}`],
              errorDetails: [
                {
                  statusCode: 'DUPLICATE_VALUE',
                  message: `duplicate value found: Key__c duplicates value on record with id: ${contact}`,
                  fields: [],
                },
              ],
            }
          : { id, success: true, errors: [] };
      }),
    ),
    update: vi.fn(async (_name: string, records: Row[]) => {
      sent.updates.push(records.map((record) => ({ ...record })));
      return records.map((record): SaveOutcome => {
        const refusal = options.refuse?.(record);
        if (refusal) return refusal;
        const held = relations.find((row) => row['Id'] === record['Id']);
        if (held) Object.assign(held, record);
        return { id: String(record['Id']), success: true, errors: [] };
      });
    }),
    queryTarget: vi.fn(async (soql: string) =>
      soql.includes(`FROM ${ACR}`) ? selectRows({ [ACR]: relations }, soql) : [],
    ),
    describeKeyPrefix: async (name) => (name === 'Contact' ? '003' : null),
    describeCreateableFields: async (name) =>
      new Set(name === ACR ? FIELDS : ['AccountId', 'LastName']),
    describeFieldsFixedAtInsert: async (name) =>
      new Set(name === ACR ? (options.fixed ?? ['AccountId', 'ContactId']) : []),
    anonymizer: { anonymize: (rows: Row[]) => rows } as unknown as SmartAnonymizer,
    remapper: new RecordIdRemapper(),
    batchSize: 200,
  };
  return {
    sent,
    relations,
    deps: (over: Partial<AutopilotExecutorDeps> = {}): AutopilotExecutorDeps =>
      ({ ...org, ...over }) as AutopilotExecutorDeps,
    /** What the target holds of the relation of a contact made second or held, by its account's own. */
    relationOf: (contact: (row: FakeRow) => boolean) => relations.find(contact),
  };
}

const COUNTS = new Map(Object.entries(SOURCE).map(([name, rows]) => [name, rows.length]));

const refusedOn = (field: string, message: string): SaveOutcome => ({
  id: '',
  success: false,
  errors: [`FIELD_INTEGRITY_EXCEPTION: ${message}`],
  errorDetails: [{ statusCode: 'FIELD_INTEGRITY_EXCEPTION', message, fields: [field] }],
});

describe('AutopilotExecutor — the relation of a contact with its own account', () => {
  it("gives the platform's relation of a contact it wrote the source's role, end and inactivity, and inserts the others alone", async () => {
    const org = relationsOrg();

    const result = await new AutopilotExecutor(org.deps()).execute(PLAN, EDGES, [], COUNTS);

    expect(org.relations).toMatchObject([
      { Roles: 'Decision Maker', IsActive: true },
      { Roles: 'Evaluator', IsActive: false, EndDate: '2024-01-31' },
    ]);
    expect(org.sent.inserts.map((row) => row['Id'])).toEqual(['acr3']);
    expect(result.objectOutcomes?.[ACR]).toMatchObject({
      written: 1,
      linked: 2,
      failed: 0,
      directRelations: { records: 2, given: 2 },
    });
    expect(autopilotRunStatus(result)).toBe('success');
    // Per object a read of the source and an insert, and for the relations a
    // read of the target and an update: each counted.
    expect(result.apiCallsUsed).toBe(3 * 2 + 2);
  });

  it('gives the relation of a contact the target held only what it holds empty, and says what it keeps', async () => {
    const org = relationsOrg({
      heldContacts: {
        Two: { id: HELD_CONTACT, relation: { Roles: 'Business User', IsActive: true } },
      },
    });

    const result = await new AutopilotExecutor(org.deps()).execute(PLAN, EDGES, [], COUNTS);

    expect(org.relationOf((row) => row['ContactId'] === HELD_CONTACT)).toMatchObject({
      Roles: 'Business User',
      IsActive: true,
      EndDate: '2024-01-31',
    });
    expect(result.objectOutcomes?.[ACR]?.directRelations).toEqual({
      records: 2,
      given: 2,
      kept: { records: 1, fields: ['IsActive', 'Roles'] },
    });
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('holds the update of a relation the target held to when it was read, and never that of one the run just made', async () => {
    const relation = { Roles: null, LastModifiedDate: '2026-01-05T09:00:00.000+0000' };
    const org = relationsOrg({ heldContacts: { Two: { id: HELD_CONTACT, relation } } });
    const deps = org.deps();

    await new AutopilotExecutor(deps).execute(PLAN, EDGES, [], COUNTS);

    const held = org.relationOf((row) => row['ContactId'] === HELD_CONTACT)?.['Id'];
    const conditions = vi
      .mocked(deps.update!)
      .mock.calls.map(([, records, condition]) => [
        records.some((record) => record['Id'] === held),
        condition,
      ]);
    expect(conditions).toHaveLength(2);
    expect(conditions).toContainEqual([
      true,
      { unmodifiedSince: Date.parse('2026-01-05T09:00:00.000Z') },
    ]);
    expect(conditions).toContainEqual([false, undefined]);
  });

  it('ends partial and names the field where the target refuses one, the others given', async () => {
    const org = relationsOrg({
      refuse: (record) =>
        record['IsActive'] === false
          ? refusedOn('IsActive', 'a direct relation stays active')
          : undefined,
    });

    const result = await new AutopilotExecutor(org.deps()).execute(PLAN, EDGES, [], COUNTS);

    expect(org.relations[1]).toMatchObject({ Roles: 'Evaluator', IsActive: true });
    expect(result.objectOutcomes?.[ACR]?.directRelations).toMatchObject({
      records: 2,
      given: 2,
      without: {
        records: 1,
        fields: ['IsActive'],
        refusal: expect.stringContaining('a direct relation stays active'),
      },
    });
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('says lost a field the target takes only as a relation is created', async () => {
    const org = relationsOrg({ fixed: ['AccountId', 'ContactId', 'EndDate'] });

    const result = await new AutopilotExecutor(org.deps()).execute(PLAN, EDGES, [], COUNTS);

    expect(org.sent.updates.flat().some((row) => 'EndDate' in row)).toBe(false);
    expect(result.objectOutcomes?.[ACR]?.directRelations?.without).toMatchObject({
      records: 1,
      fields: ['EndDate'],
    });
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('gives no email of a person: it is made unreachable first, as those of the records written', async () => {
    const org = relationsOrg();
    const fields = [{ name: 'Backup__c', type: 'email', length: 80 }] as unknown as FieldInfo[];

    const result = await new AutopilotExecutor(
      org.deps({ describeFields: async (name) => (name === ACR ? fields : []) }),
    ).execute(PLAN, EDGES, [], COUNTS);

    const sent = org.sent.updates.flat().flatMap((row) => row['Backup__c'] ?? []);
    expect(sent).toEqual([expect.stringMatching(/\.invalid$/)]);
    expect(result.contactPoints).toMatchObject({
      values: 1,
      fields: [{ objectApiName: ACR, field: 'Backup__c', values: 1 }],
    });
  });

  it('gives the relation of a contact it wrote, once it is in, the record written after it that it names', async () => {
    const VISIT = 'Visit__c' as ApiName;
    const org = relationsOrg();
    const base = org.deps();
    const plan = {
      ...PLAN,
      waves: [...PLAN.waves, { order: 3, objects: [VISIT], dependsOn: [] }],
    } as ExecutionPlan;

    await new AutopilotExecutor(
      org.deps({
        query: async (name, after, limit, ...rest) => {
          if (name === VISIT) return after === undefined ? [{ Id: 'visSrc1' }] : [];
          const rows = (await base.query(name, after, limit, ...rest)) as Row[];
          return name === ACR
            ? rows.map((row) => ({
                ...row,
                Last_Visit__c: row['Id'] === 'acr1' ? 'visSrc1' : null,
              }))
            : rows;
        },
        describeCreateableFields: async (name) =>
          new Set(name === ACR ? [...FIELDS, 'Last_Visit__c'] : ['AccountId', 'LastName']),
      }),
    ).execute(
      plan,
      [...EDGES, { ...edge(VISIT, ACR, 'Last_Visit__c'), required: false }],
      [],
      new Map([...COUNTS, [VISIT, 1]]),
    );

    expect(org.relations[0]).toMatchObject({
      Roles: 'Decision Maker',
      Last_Visit__c: base.remapper.getTargetId(VISIT, 'visSrc1'),
    });
    expect(base.remapper.getTargetId(VISIT, 'visSrc1')).toBeDefined();
  });

  it('sends the relations a page read, one call of them each, and sums what became of them', async () => {
    const org = relationsOrg();

    const result = await new AutopilotExecutor(org.deps({ batchSize: 1 })).execute(
      PLAN,
      EDGES,
      [],
      COUNTS,
    );

    expect(org.sent.updates.map((call) => call.length)).toEqual([1, 1]);
    expect(result.objectOutcomes?.[ACR]?.directRelations).toEqual({ records: 2, given: 2 });
  });

  it('updates none once the run was stopped, and says the relations left as they are', async () => {
    const org = relationsOrg();
    const controller = new AbortController();
    const { queryTarget } = org.deps();
    const executor = new AutopilotExecutor(
      org.deps({
        queryTarget: async (soql) => {
          const rows = await queryTarget!(soql);
          if (soql.includes(`FROM ${ACR}`)) controller.abort();
          return rows;
        },
      }),
    );

    const result = await executor.execute(PLAN, EDGES, [], COUNTS, controller.signal);

    expect(org.sent.updates).toEqual([]);
    expect(result.objectOutcomes?.[ACR]?.directRelations).toMatchObject({ records: 2, given: 0 });
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('links them as before, and updates none, where the run has no way to update', async () => {
    const org = relationsOrg();

    const result = await new AutopilotExecutor(org.deps({ update: undefined })).execute(
      PLAN,
      EDGES,
      [],
      COUNTS,
    );

    expect(result.objectOutcomes?.[ACR]).toMatchObject({ written: 1, linked: 2, failed: 0 });
    expect(result.objectOutcomes?.[ACR]?.directRelations).toBeUndefined();
  });
});
