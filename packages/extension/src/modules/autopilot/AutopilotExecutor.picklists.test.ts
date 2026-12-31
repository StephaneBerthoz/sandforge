import { describe, it, expect, vi } from 'vitest';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import { runNoteWords } from '@sandforge/shared';
import {
  AutopilotExecutor,
  type AutopilotExecutorDeps,
  type InsertFn,
  type QueryFn,
} from './AutopilotExecutor.js';
import { targetFieldInfosOf, type DescribedTargetField } from './autopilotPicklists.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { RestrictedLists, type Inserted } from '../../test/emailTarget.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A copy of emails with their contacts and tasks into an org that sends from
 * other addresses: every email was refused for the one it was sent from.
 */

const KIM = '003SRC000000001AAA';
const LEE = '003SRC000000002AAA';
const SENT = '02sSRC000000001AAA';
const RECEIVED = '02sSRC000000002AAA';
const CASE = '500SRC000000001AAA';
const SENDER = 'support@old.example.com';

const field = (
  name: string,
  type = 'string',
  more: Partial<DescribedTargetField> = {},
): DescribedTargetField => ({ name, type, createable: true, nillable: true, ...more });

const list = (values: string[], more: Partial<DescribedTargetField> = {}) => ({
  restrictedPicklist: true,
  picklistValues: values.map((value) => ({ value, active: true })),
  ...more,
});

/** What the target describes of each object: its lists above all. */
const describes = (senders: string[]): Record<string, DescribedTargetField[]> => ({
  Contact: [field('LastName'), field('Email', 'email')],
  Case: [field('Subject'), field('Level__c', 'picklist', list(['High', 'Low']))],
  EmailMessage: [
    field('Subject'),
    field('FromAddress', 'email'),
    field('ToAddress'),
    field('ParentId', 'reference'),
    field('ActivityId', 'reference'),
    field('ValidatedFromAddress', 'picklist', list(senders)),
  ],
  EmailMessageRelation: [
    field('EmailMessageId', 'reference'),
    field('RelationId', 'reference'),
    field('RelationType', 'picklist', list(['FromAddress', 'ToAddress'])),
    field('RelationAddress'),
  ],
  Task: [field('Subject'), field('WhoId', 'reference')],
});

const relation = (n: number, email: string, type: string, to: string, address: string) => ({
  Id: `0CZSRC00000000${n}AAA`,
  EmailMessageId: email,
  RelationId: to,
  RelationType: type,
  RelationAddress: address,
});

const rows = (): Record<string, Record<string, unknown>[]> => ({
  Contact: [
    { Id: KIM, LastName: 'Kim', Email: 'kim@example.com' },
    { Id: LEE, LastName: 'Lee', Email: 'lee@example.com' },
  ],
  EmailMessage: [
    {
      Id: SENT,
      Subject: 'Our answer',
      FromAddress: SENDER,
      ToAddress: 'kim@example.com',
      ValidatedFromAddress: SENDER,
    },
    {
      Id: RECEIVED,
      Subject: 'Your question',
      FromAddress: 'lee@example.com',
      ToAddress: SENDER,
      ValidatedFromAddress: null,
    },
  ],
  EmailMessageRelation: [
    relation(1, SENT, 'ToAddress', KIM, 'kim@example.com'),
    relation(2, RECEIVED, 'FromAddress', LEE, 'lee@example.com'),
  ],
  Task: [{ Id: '00TSRC000000001AAA', Subject: 'Call back', WhoId: KIM }],
  Case: [{ Id: CASE, Subject: 'Broken', Level__c: 'Urgent' }],
});

const edge = (from: string, to: string, field: string, required = false): AutopilotEdge => ({
  from: from as ApiName,
  to: to as ApiName,
  fieldApiName: field,
  relationshipType: 'lookup',
  required,
});

const EDGES = [
  edge('EmailMessage', 'EmailMessageRelation', 'EmailMessageId', true),
  edge('Contact', 'EmailMessageRelation', 'RelationId'),
  edge('Contact', 'Task', 'WhoId'),
  edge('Case', 'EmailMessage', 'ParentId'),
];

const planOf = (objects: string[]): ExecutionPlan =>
  ({
    waves: objects.map((name, order) => ({ order, objects: [name], dependsOn: [] })),
    totalRecords: 5,
    complianceFramework: 'none',
    cycleResolutions: [],
  }) as unknown as ExecutionPlan;

/** Copy `objects` into `target`, which describes its lists as `described`. */
async function copy(
  objects: string[],
  target: RestrictedLists,
  described: Record<string, DescribedTargetField[]>,
  source = rows(),
  more: Partial<AutopilotExecutorDeps> = {},
) {
  const query: QueryFn = async (objectApiName, afterId, limit) => {
    const table = source[objectApiName] ?? [];
    const start = afterId === undefined ? 0 : table.findIndex((row) => row['Id'] === afterId) + 1;
    return table.slice(start, start + limit).map((row) => ({ ...row }));
  };
  const insert: InsertFn = async (objectApiName, records) =>
    target.insert(
      objectApiName,
      records.map((record) =>
        Object.fromEntries(
          Object.entries(record).filter(([name, value]) => name !== 'Id' && value !== null),
        ),
      ),
    );
  const result = await new AutopilotExecutor({
    query,
    insert,
    update: vi.fn(async () => []),
    queryTarget: async (soql) => target.query(soql),
    describeFields: async (name) => targetFieldInfosOf(described[name] ?? []),
    anonymizer: { anonymize: (records: unknown[]) => records } as unknown as SmartAnonymizer,
    remapper: new RecordIdRemapper(),
    batchSize: 200,
    ...more,
  }).execute(
    planOf(objects),
    EDGES,
    [],
    new Map(objects.map((name) => [name, source[name].length])),
    undefined,
    undefined,
    { keepContactPoints: true },
  );
  return { result, target };
}

const EVERYTHING = ['Contact', 'EmailMessage', 'EmailMessageRelation', 'Task'];

describe('AutopilotExecutor — the picklist values a target does not take', () => {
  it.each([
    ['holds other addresses', ['hello@new.example.com']],
    ['holds none', []],
    // Beside a `FromAddress` made up, the address read is a second sender: the org refuses the email.
    ['holds the address of the sender too', [SENDER]],
  ])(
    'writes an email sent and one received into an org whose list of senders %s',
    async (_, senders) => {
      const { result, target } = await copy(
        EVERYTHING,
        new RestrictedLists({ 'EmailMessage.ValidatedFromAddress': senders }),
        describes(senders),
      );

      expect(autopilotRunStatus(result)).toBe('success');
      expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({ written: 2, failed: 0 });
      // Never sent, not refused first: each email went once, and Salesforce copies its sender itself.
      expect(target.sent['EmailMessage']).toHaveLength(2);
      for (const email of target.sent['EmailMessage']) {
        expect(email).not.toHaveProperty('ValidatedFromAddress');
      }
      expect(target.sent['EmailMessage'][0]).toMatchObject({ FromAddress: SENDER });
      // Their relations and the task follow.
      const [kim, lee] = target.tables['Contact'].map(({ Id }) => String(Id));
      expect(target.tied()).toEqual([`FromAddress ${lee}`, `ToAddress ${kim}`]);
      expect(target.tables['Task']).toContainEqual(
        expect.objectContaining({ Subject: 'Call back', WhoId: kim }),
      );
      // Nothing is lost for it, and nothing is said to be.
      expect(result.objectOutcomes?.['EmailMessage']).not.toHaveProperty('picklistValuesChanged');
      expect(JSON.stringify(result.objectOutcomes)).not.toContain(SENDER);
    },
  );

  it('sends again without it a value the describe lists and the target refuses', async () => {
    const { target, result } = await copy(
      ['Case'],
      new RestrictedLists({ 'Case.Level__c': ['Low'] }),
      { Case: [field('Subject'), field('Level__c', 'picklist', list(['Urgent', 'Low']))] },
    );

    expect(target.tables['Case']).toMatchObject([{ Subject: 'Broken' }]);
    expect(target.tables['Case'][0]).not.toHaveProperty('Level__c');
    expect(result.objectOutcomes?.['Case']).toMatchObject({
      written: 1,
      failed: 0,
      picklistValuesChanged: [
        { field: 'Level__c', reason: 'record-type', recordType: 'Master', values: ['Urgent'] },
      ],
    });
  });

  it('writes a record with the first value of the list in a required field with no default, and what hangs from it', async () => {
    const { target, result } = await copy(
      ['Case', 'EmailMessage'],
      new RestrictedLists({ 'Case.Level__c': ['High', 'Low'] }, ['Case.Level__c']),
      {
        ...describes([]),
        Case: [
          field('Subject'),
          field('Level__c', 'picklist', list(['High', 'Low'], { nillable: false })),
        ],
      },
      {
        ...rows(),
        EmailMessage: [{ Id: SENT, Subject: 'About it', ParentId: CASE }],
      },
    );

    expect(target.tables['Case']).toMatchObject([{ Subject: 'Broken', Level__c: 'High' }]);
    expect(target.tables['EmailMessage']).toHaveLength(1);
    expect(result.objectOutcomes?.['Case']).toMatchObject({
      written: 1,
      failed: 0,
      picklistValuesChanged: [
        {
          field: 'Level__c',
          reason: 'not-in-target',
          values: ['Urgent'],
          rows: 1,
          replacedBy: 'High',
          replacement: 'first',
        },
      ],
    });
    expect(result.objectOutcomes?.['Case']?.picklistValuesChanged?.[0]).not.toHaveProperty(
      'recordType',
    );
  });

  describe('in a required picklist the framework empties', () => {
    const emptying = {
      anonymizer: {
        anonymize: (records: Record<string, unknown>[]) => {
          for (const record of records) record['Level__c'] = null;
          return records;
        },
      } as unknown as SmartAnonymizer,
    };
    /** Copy a case at `level`, emptied, into a target that lists High and Low and takes `takes`. */
    const emptied = async (level: string, takes = ['High', 'Low']) => {
      const { target, result } = await copy(
        ['Case'],
        new RestrictedLists({ 'Case.Level__c': takes }, ['Case.Level__c']),
        {
          Case: [
            field('Subject'),
            field('Level__c', 'picklist', list(['High', 'Low'], { nillable: false })),
          ],
        },
        { ...rows(), Case: [{ ...rows()['Case'][0], Level__c: level }] },
        emptying,
      );
      return { written: target.tables['Case'], outcome: result.objectOutcomes?.['Case'] };
    };
    const given = (replacedBy: string) => ({
      objectApiName: 'Case',
      field: 'Level__c',
      reason: 'anonymized',
      values: [],
      rows: 1,
      replacedBy,
      replacement: 'first',
    });

    it('writes the first value of its list, whatever it held, and names it', async () => {
      const { written, outcome } = await emptied('Low');

      expect(written).toMatchObject([{ Subject: 'Broken', Level__c: 'High' }]);
      expect(outcome).toMatchObject({ written: 1, failed: 0 });
      expect(outcome?.picklistValuesChanged).toEqual([given('High')]);
    });

    it('names the one written when the target refuses the first, and no value the source did not hold', async () => {
      const { written, outcome } = await emptied('High', ['Low']);

      expect(written).toMatchObject([{ Subject: 'Broken', Level__c: 'Low' }]);
      expect(outcome?.picklistValuesChanged).toMatchObject([given('Low')]);
    });

    it('names nothing for a record that held none', async () => {
      const { written, outcome } = await emptied('');

      expect(written).toBeUndefined();
      expect(outcome).toMatchObject({ written: 0, failed: 1 });
      expect(outcome).not.toHaveProperty('picklistValuesChanged');
    });
  });

  it('refuses a record for a required field whose list holds nothing in the target, and says which', async () => {
    const { result } = await copy(
      ['Case', 'EmailMessage'],
      new RestrictedLists({ 'Case.Level__c': [] }, ['Case.Level__c']),
      {
        ...describes([]),
        Case: [field('Subject'), field('Level__c', 'picklist', list([], { nillable: false }))],
      },
      {
        ...rows(),
        EmailMessage: [{ Id: SENT, Subject: 'About it', ParentId: CASE }],
      },
    );

    const refused = result.objectOutcomes?.['Case'];
    expect(refused).toMatchObject({ written: 0, failed: 1 });
    expect(refused?.refusals).toMatchObject([
      { statusCode: 'REQUIRED_FIELD_MISSING', fields: ['Level__c'], count: 1 },
    ]);
    expect(refused?.refusals[0].message).toMatch(
      /missing: \[Level__c\] \(the run left out .*Level__c: "Urgent" not a value of the field in the target, left out\)$/,
    );
    expect(refused).not.toHaveProperty('picklistValuesChanged');
  });

  it('writes a record refused on the first of the list with the next one, in a field the target requires', async () => {
    const { target, result } = await copy(
      ['Case'],
      new RestrictedLists({ 'Case.Level__c': ['Low'] }, ['Case.Level__c']),
      {
        Case: [
          field('Subject'),
          field('Level__c', 'picklist', list(['High', 'Low'], { nillable: false })),
        ],
      },
    );

    expect(target.tables['Case']).toMatchObject([{ Subject: 'Broken', Level__c: 'Low' }]);
    expect(result.objectOutcomes?.['Case']).toMatchObject({
      written: 1,
      failed: 0,
      picklistValuesChanged: [
        { field: 'Level__c', values: ['Urgent'], rows: 1, replacedBy: 'Low', replacement: 'first' },
      ],
    });
  });

  it('says the value the source holds of a record refused on the one written in its place', async () => {
    const { result } = await copy(
      ['Case'],
      new RestrictedLists({ 'Case.Level__c': [] }, ['Case.Level__c']),
      {
        Case: [
          field('Subject'),
          field('Level__c', 'picklist', list(['High'], { nillable: false })),
        ],
      },
    );

    const refused = result.objectOutcomes?.['Case'];
    expect(refused).toMatchObject({ written: 0, failed: 1 });
    expect(refused?.refusals[0].message).toMatch(
      /High \(the run replaced in the source's record what the target does not take: Level__c: "Urgent" not a value of the field in the target, replaced by "High", the first value of its list: the field is required and has no default there\)$/,
    );
    // And the panel is told it, to say it in its own language.
    expect(runNoteWords(refused?.refusals[0].message ?? '')?.words.map(({ key }) => key)).toEqual([
      'runNotes.autopilot.replaced',
    ]);
  });

  it('says under one refusal the value it left out and the one it replaced, for the panel to say both', async () => {
    /** A trigger of the target that takes no such case, on the two fields at once. */
    class Closed extends RestrictedLists {
      protected override add(): Inserted {
        const message = 'No case of that level';
        const fields = ['Level__c', 'Tier__c'];
        const statusCode = 'FIELD_INTEGRITY_EXCEPTION';
        return {
          id: '',
          success: false,
          errors: [`${statusCode}: ${message}`],
          errorDetails: [{ statusCode, message, fields }],
        };
      }
    }
    const { result } = await copy(
      ['Case'],
      new Closed({}),
      {
        Case: [
          field('Subject'),
          field('Level__c', 'picklist', list([], { nillable: false })),
          field('Tier__c', 'picklist', list(['High'], { nillable: false })),
        ],
      },
      { Case: [{ Id: CASE, Subject: 'Broken', Level__c: 'Urgent', Tier__c: 'Gold' }] },
    );

    const said = runNoteWords(result.objectOutcomes?.['Case']?.refusals[0].message ?? '');
    expect(said?.before).toBe('No case of that level ');
    expect(said?.words).toMatchObject([
      {
        key: 'runNotes.autopilot.leftOutAndReplaced',
        params: {
          changes: [{ params: { field: 'Level__c', text: '"Urgent"' } }],
          replaced: [{ params: { field: 'Tier__c', text: '"Gold"' } }],
        },
      },
    ]);
  });

  it('gives a record its record type default for a value the type does not take', async () => {
    const source = 'RecordType';
    const type = (org: string) => ({
      Id: `012${org}000000000001AAA`.slice(0, 18),
      Name: 'Support',
      DeveloperName: 'Support',
      NamespacePrefix: null,
      SobjectType: 'Case',
    });
    const read = vi.fn(
      async () => new Map([['Level__c', { values: ['High', 'Low'], defaultValue: 'Low' }]]),
    );
    const { target, result } = await copy(
      ['Case'],
      new RestrictedLists({ 'Case.Level__c': ['High', 'Low'] }),
      {
        Case: [
          field('Subject'),
          field('RecordTypeId', 'reference'),
          field('Level__c', 'picklist', list(['Urgent', 'High', 'Low'])),
        ],
      },
      { ...rows(), Case: [{ ...rows()['Case'][0], RecordTypeId: type('SRC').Id }] },
      {
        querySource: async (soql) => (soql.includes(source) ? [type('SRC')] : []),
        queryTarget: async (soql) => (soql.includes(source) ? [type('TGT')] : []),
        recordTypePicklists: read,
      },
    );

    expect(read).toHaveBeenCalledExactlyOnceWith('Case', type('TGT').Id);
    expect(target.tables['Case']).toMatchObject([
      { Level__c: 'Low', RecordTypeId: type('TGT').Id },
    ]);
    expect(result.objectOutcomes?.['Case']?.picklistValuesChanged).toMatchObject([
      { values: ['Urgent'], recordType: 'Support', replacedBy: 'Low', replacement: 'default' },
    ]);
  });
});
