import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
} from './ForgeExecutor.js';
import { toSaveOutcome } from '../../core/common/existingRecordMatch.js';
import type { ForgeBatchStrategy, ResolvedBatchStrategy } from './ForgeBatchStrategy.js';
import { forgeRunResult } from './runResult.js';
import type { SoqlRow } from '../../test/memorySoql.js';
import { ValidationRulesOrg, type OrgRule } from '../../test/validationRulesOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const RULE = 'Enter the phone in international format';
const REASON = `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`;

/** The source's phone as a run writes it: a fictional number in its place. */
const FICTIONAL: unknown = expect.stringMatching(/^\+3363998\d{4}$/);

/** The same number in the other layouts the run tries once the rule refused the first. */
const FIRST_OTHER_FORM: unknown = expect.stringMatching(/^\+33 \(0\)6 39 98 \d{2} \d{2}$/);
const SECOND_OTHER_FORM: unknown = expect.stringMatching(/^\+33\(0\)63998\d{4}$/);

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Contact', 0), node('Case', 1)],
  edges: [
    { sourceObject: 'Contact', targetObject: 'Case', relationshipName: 'Cases', type: 'lookup' },
  ],
  totalRecords: 2,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const FIELDS: Record<string, FieldInfo[]> = {
  Contact: [
    { name: 'Id', queryable: true, createable: false, isReference: false },
    { name: 'LastName', queryable: true, createable: true, isReference: false },
    { name: 'Phone', queryable: true, createable: true, isReference: false, type: 'phone' },
  ],
  Case: [
    { name: 'Id', queryable: true, createable: false, isReference: false },
    { name: 'Subject', queryable: true, createable: true, isReference: false },
    {
      name: 'ContactId',
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['Contact'],
      nillable: true,
    },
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
    'Contact',
  );

/**
 * Deps reading one contact and its case, counting one request per call, and
 * answering each insert of the contact with `contactAnswers`, in turn. The
 * rule refuses the phone in every layout the run tries after the first: a
 * call of contacts whose phones all carry `(0)` is refused on the phone, its
 * answer taken from no turn.
 */
function deps(contactAnswers: InsertResult[][]): ForgeExecutorDeps & {
  inserts: Array<[string, Record<string, unknown>[]]>;
} {
  let sent = 0;
  const inserts: Array<[string, Record<string, unknown>[]]> = [];
  const answers = [...contactAnswers];
  return {
    inserts,
    requestsSent: () => sent,
    describeFields: async (_org, objectName) => {
      sent++;
      return FIELDS[objectName] ?? [];
    },
    queryRecords: async (org, soql) => {
      sent++;
      if (org !== 'src') return [];
      if (soql.includes('FROM Contact')) {
        return [{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' }];
      }
      if (soql.includes('FROM Case')) {
        return [{ Id: '500OLD1', Subject: 'Help', ContactId: '003OLD1' }];
      }
      return [];
    },
    insertRecords: async (_org, objectName, records) => {
      sent++;
      inserts.push([objectName, records.map((r) => ({ ...r }))]);
      if (
        objectName === 'Contact' &&
        records.length > 0 &&
        records.every((r) => typeof r.Phone === 'string' && r.Phone.includes('(0)'))
      ) {
        return records.map(() => refusedOnThePhone());
      }
      if (objectName === 'Contact') return answers.shift() ?? [];
      return records.map((_, i) => ({ id: `500NEW${i + 1}`, success: true, errors: [] }));
    },
  };
}

/*
 * A contact a validation rule of the target refused on its phone, and the case
 * hanging from it. Run for real, the contact was refused, and what hung from it
 * failed or was skipped for want of it.
 */
describe('ForgeExecutor — a row a validation rule refused on a field it named', () => {
  it('writes the contact again without its phone, and the case under it finds it', async () => {
    const d = deps([[refusedOnThePhone()], [{ id: '003NEW1', success: true, errors: [] }]]);
    const events: ForgeProgressEvent[] = [];

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', (e) => events.push(e));

    // The phone went neutralized, a fictional number, and was refused all the
    // same, in each other layout of it too.
    expect(d.inserts).toEqual([
      ['Contact', [{ LastName: 'Doe', Phone: FICTIONAL }]],
      ['Contact', [{ LastName: 'Doe', Phone: FIRST_OTHER_FORM }]],
      ['Contact', [{ LastName: 'Doe', Phone: SECOND_OTHER_FORM }]],
      ['Contact', [{ LastName: 'Doe' }]],
      ['Case', [{ Subject: 'Help', ContactId: '003NEW1' }]],
    ]);
    expect(summary.contactPoints?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 0, withoutField: 1 },
    ]);
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0, errors: [] });
    expect(summary.remapTable).toEqual({ '003OLD1': '003NEW1', '500OLD1': '500NEW1' });
    expect(summary.writtenWithoutFields).toEqual([
      {
        objectApiName: 'Contact',
        rows: 1,
        fields: [{ field: 'Phone', refusedBy: 'validation-rule', reason: REASON, rows: 1 }],
      },
    ]);
    // The object's line says which field the row went without, and why.
    expect(events.find((e) => e.objectName === 'Contact' && e.status === 'done')?.message).toBe(
      `Completed Contact: 1 succeeded, 0 failed, 1 written without Phone: ` +
        `a validation rule of the target refused it, ${REASON}`,
    );
    // The calls that wrote it again are the run's calls.
    expect(summary.apiCalls).toBe(d.requestsSent?.());
    expect(d.inserts).toHaveLength(5);
  });

  it('writes the contact with its phone in another layout of the same fictional number when the rule takes it', async () => {
    // Run into a client sandbox, the rule wanted a +, a ( and a ): the
    // neutralized phone was refused, and the contact went without it.
    const d = deps([[refusedOnThePhone()]]);
    const insert = d.insertRecords;
    d.insertRecords = async (org, objectName, records) => {
      if (objectName === 'Contact' && records.every((r) => String(r.Phone).includes('(0)'))) {
        d.inserts.push([objectName, records.map((r) => ({ ...r }))]);
        return records.map((_, i) => ({ id: `003NEW${i + 1}`, success: true, errors: [] }));
      }
      return insert(org, objectName, records);
    };

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

    expect(d.inserts).toEqual([
      ['Contact', [{ LastName: 'Doe', Phone: FICTIONAL }]],
      ['Contact', [{ LastName: 'Doe', Phone: FIRST_OTHER_FORM }]],
      ['Case', [{ Subject: 'Help', ContactId: '003NEW1' }]],
    ]);
    expect(summary.writtenWithoutFields).toBeUndefined();
    expect(summary.contactPoints?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 1, withoutField: 0 },
    ]);
  });

  it('keeps, by record, a lookup a lookup filter refused and the run left empty, in the result the run is recorded under', async () => {
    const d = deps([[{ id: '003NEW1', success: true, errors: [] }]]);
    const insertCase = d.insertRecords;
    const filter = 'Value does not exist or does not match filter criteria.';
    let refused = false;
    d.insertRecords = async (org, objectName, records) => {
      if (objectName !== 'Case' || refused) return insertCase(org, objectName, records);
      refused = true;
      d.inserts.push([objectName, records.map((r) => ({ ...r }))]);
      return [
        toSaveOutcome(
          {
            success: false,
            errors: [
              {
                statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION',
                message: filter,
                fields: ['ContactId'],
              },
            ],
          },
          'Case',
        ),
      ];
    };

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);
    const result = forgeRunResult(summary, GRAPH, { startedAt: Date.now(), status: 'success' });

    expect(d.inserts.filter(([object]) => object === 'Case').map(([, rows]) => rows)).toEqual([
      [{ Subject: 'Help', ContactId: '003NEW1' }],
      [{ Subject: 'Help' }],
    ]);
    const leftEmpty = [
      { objectApiName: 'Case', field: 'ContactId', records: 1, recordIds: ['500NEW1'] },
    ];
    expect(summary.lookupsLeftEmptyByFilter).toEqual(leftEmpty);
    expect(result.lookupsLeftEmptyByFilter).toEqual(leftEmpty);
  });

  it('keeps the field left out in the result the run is recorded under', async () => {
    const d = deps([[refusedOnThePhone()], [{ id: '003NEW1', success: true, errors: [] }]]);

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);
    const result = forgeRunResult(summary, GRAPH, { startedAt: Date.now(), status: 'success' });

    expect(result.writtenWithoutFields).toEqual(summary.writtenWithoutFields);
  });

  it('fails the contact refused again with the second refusal, the case going in without it', async () => {
    const refusedAgain = toSaveOutcome(
      {
        success: false,
        errors: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: 'Give a phone or an email',
            fields: [],
          },
        ],
      },
      'Contact',
    );
    const d = deps([[refusedOnThePhone()], [refusedAgain]]);

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

    expect(summary.remapTable['003OLD1']).toBeUndefined();
    expect(summary.writtenWithoutFields).toBeUndefined();
    expect(summary.errors.find((e) => e.objectApiName === 'Contact')).toMatchObject({
      stage: 'insert',
      failedCount: 1,
      attemptedCount: 1,
      samples: [
        {
          recordSummary: expect.stringMatching(/^LastName=Doe Phone=\+3363998\d{4}$/),
          messages: [
            'FIELD_CUSTOM_VALIDATION_EXCEPTION: Give a phone or an email',
            'Sent again with Phone in another form that reaches no one after the first ' +
              `refusal: ${REASON} [Phone]`,
            'Sent again with Phone in another form that reaches no one after the second ' +
              `refusal: ${REASON} [Phone]`,
            `Sent again without Phone too after the third refusal: ${REASON} [Phone]`,
            'A validation rule of the target, or a trigger with its code, refused the row without ' +
              'naming a field: there was none to send it again without.',
          ],
        },
      ],
    });
    // The contact in each layout of its phone, then without it, never again
    // after; the case's lookup at it left empty.
    expect(d.inserts).toEqual([
      ['Contact', [{ LastName: 'Doe', Phone: FICTIONAL }]],
      ['Contact', [{ LastName: 'Doe', Phone: FIRST_OTHER_FORM }]],
      ['Contact', [{ LastName: 'Doe', Phone: SECOND_OTHER_FORM }]],
      ['Contact', [{ LastName: 'Doe' }]],
      ['Case', [{ Subject: 'Help' }]],
    ]);
  });

  it('says the field left out on the line of an object that mostly failed', async () => {
    const d = deps([
      [
        refusedOnThePhone(),
        {
          id: '',
          success: false,
          errors: ['INVALID_CROSS_REFERENCE_KEY: invalid cross reference id'],
        },
        {
          id: '',
          success: false,
          errors: ['INVALID_CROSS_REFERENCE_KEY: invalid cross reference id'],
        },
      ],
      [{ id: '003NEW1', success: true, errors: [] }],
    ]);
    const contacts = [1, 2, 3].map((i) => ({
      Id: `003OLD${i}`,
      LastName: `L${i}`,
      Phone: '555-0100',
    }));
    const reading: ForgeExecutorDeps = {
      ...d,
      queryRecords: async (org, soql, onTruncated) =>
        org === 'src' && soql.includes('FROM Contact')
          ? contacts.map((c) => ({ ...c }))
          : d.queryRecords(org, soql, onTruncated),
    };
    const events: ForgeProgressEvent[] = [];

    await new ForgeExecutor(reading).execute(GRAPH, 'src', 'tgt', (e) => events.push(e));

    expect(events.find((e) => e.objectName === 'Contact' && e.status === 'error')?.message).toBe(
      `2/3 Contact records failed (>50%), 1 written without Phone: a validation rule of the ` +
        `target refused it, ${REASON} — the records that cannot be written without one of those ` +
        'not written are held back',
    );
  });

  it('says the field left out on the line of an object a cancel stopped, and counts the row it kept from its second call', async () => {
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 2 }),
    };
    const d = deps([
      [refusedOnThePhone()],
      [refusedOnThePhone()],
      [{ id: '003NEW1', success: true, errors: [] }],
    ]);
    const contacts = [1, 2].map((i) => ({
      Id: `003OLD${i}`,
      LastName: `L${i}`,
      Phone: '555-0100',
    }));
    const events: ForgeProgressEvent[] = [];
    let contactCalls = 0;
    const executor: ForgeExecutor = new ForgeExecutor({
      ...d,
      batchStrategy: oneByOne,
      queryRecords: async (org, soql, onTruncated) =>
        org === 'src' && soql.includes('FROM Contact')
          ? contacts.map((c) => ({ ...c }))
          : d.queryRecords(org, soql, onTruncated),
      insertRecords: async (org, objectName, records) => {
        const answer = await d.insertRecords(org, objectName, records);
        // The cancel comes once the first row went in again without its
        // phone — after each row's first call and two other layouts of its
        // phone — before the second.
        if (objectName === 'Contact' && ++contactCalls === 7) executor.abort();
        return answer;
      },
    });

    const stopped = await executor
      .execute(GRAPH, 'src', 'tgt', (e) => events.push(e))
      .catch((err: unknown) => err);

    expect(stopped).toBeInstanceOf(Error);
    expect(events.find((e) => e.objectName === 'Contact' && e.status === 'stopped')?.message).toBe(
      `Stopped Contact: 1 succeeded, 1 failed, 0 not sent, 1 written without Phone: ` +
        `a validation rule of the target refused it, ${REASON}`,
    );
  });
});

/*
 * A rule whose error shows at the top of the page, Setup's default, refuses a
 * row and names no field. Run between two real orgs, one on an email's address
 * lost the email, though the run had said it would go again under `.test`.
 */
describe('ForgeExecutor — a row a validation rule refused without naming a field', () => {
  const NO_INVALID: OrgRule = {
    object: 'Contact',
    name: 'No_Invalid',
    message: 'This address cannot be used',
    formula: 'CONTAINS(Email, ".invalid")',
  };

  /**
   * {@link deps} for a contact with an address, whose target runs `rules` and
   * refuses, at the top of the page or on `shownOn`, a contact `refuses` finds
   * against them. It holds the contacts of `held`, and describes `formulas`
   * among the fields of a contact.
   */
  function depsWithRules(
    rules: readonly OrgRule[],
    refuses: (row: Record<string, unknown>) => string | undefined,
    {
      required = false,
      shownOn = [],
      held = [],
      formulas = [],
    }: {
      required?: boolean;
      shownOn?: readonly string[];
      held?: readonly SoqlRow[];
      formulas?: readonly string[];
    } = {},
  ): ReturnType<typeof deps> & { rules: ValidationRulesOrg } {
    const org = new ValidationRulesOrg(rules);
    const d = deps([]);
    const { describeFields, insertRecords, queryRecords } = d;
    const contact = {
      name: 'Email',
      queryable: true,
      createable: true,
      isReference: false,
      type: 'email',
    };
    d.describeFields = async (at, objectName) => {
      const fields = await describeFields(at, objectName);
      return objectName === 'Contact'
        ? [
            ...fields,
            { ...contact, nillable: !required || at === 'src' },
            ...formulas.map((name) => ({
              name,
              queryable: true,
              createable: false,
              isReference: false,
              type: 'boolean',
              calculated: true as const,
            })),
          ]
        : fields;
    };
    const reads = org.reads({ rows: { Contact: held } });
    d.queryRecords = async (at, soql) => {
      if (at === 'tgt' && soql.includes('FROM Contact WHERE') && reads.records) {
        return [...(await reads.records(soql))];
      }
      const rows = await queryRecords(at, soql);
      return soql.includes('FROM Contact')
        ? rows.map((row) => ({ ...row, Email: 'jane@acme.com' }))
        : rows;
    };
    d.insertRecords = async (at, objectName, records) => {
      if (objectName !== 'Contact') return insertRecords(at, objectName, records);
      d.inserts.push([objectName, records.map((r) => ({ ...r }))]);
      return records.map((record, i) => {
        const said = refuses(record);
        return said === undefined
          ? { id: `003NEW${i + 1}`, success: true, errors: [] }
          : toSaveOutcome(
              { success: false, errors: [ValidationRulesOrg.refusal(said, shownOn)] },
              'Contact',
            );
      });
    };
    d.queryTooling = (_org, soql) => org.tooling(soql);
    return Object.assign(d, { rules: org });
  }

  const contactsOf = (d: ReturnType<typeof deps>): Record<string, unknown>[] =>
    d.inserts.filter(([object]) => object === 'Contact').flatMap(([, rows]) => rows);

  const refusesInvalid = (row: Record<string, unknown>): string | undefined =>
    String(row.Email).endsWith('.invalid') ? NO_INVALID.message : undefined;

  it('writes it again under .test, as the run said, and what hangs from it finds it', async () => {
    const d = depsWithRules([NO_INVALID], refusesInvalid);

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

    // The phone, which the rule does not read, goes as it was first sent.
    expect(contactsOf(d)).toEqual([
      { LastName: 'Doe', Phone: FICTIONAL, Email: 'jane@acme.com.invalid' },
      { LastName: 'Doe', Phone: FICTIONAL, Email: 'jane@acme.com.test' },
    ]);
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0, errors: [] });
    expect(summary.remapTable).toEqual({ '003OLD1': '003NEW1', '500OLD1': '500NEW1' });
    expect(summary.contactPoints?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
    ]);
    expect(summary.writtenWithoutFields).toBeUndefined();
  });

  it('writes it without the address once .test is refused too, and counts it', async () => {
    const d = depsWithRules([NO_INVALID], (row) => (row.Email ? NO_INVALID.message : undefined));

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

    expect(contactsOf(d).at(-1)).toEqual({ LastName: 'Doe', Phone: FICTIONAL });
    expect(contactsOf(d)).toHaveLength(3);
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0 });
    expect(summary.contactPoints?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 0, withoutField: 1 },
    ]);
    expect(summary.writtenWithoutFields).toEqual([
      {
        objectApiName: 'Contact',
        rows: 1,
        fields: [
          {
            field: 'Email',
            refusedBy: 'validation-rule',
            reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${NO_INVALID.message}`,
            rows: 1,
          },
        ],
      },
    ]);
  });

  it('fails it, never written without the address, when the target requires one', async () => {
    const d = depsWithRules([NO_INVALID], () => NO_INVALID.message, { required: true });

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

    expect(contactsOf(d).map((row) => row.Email)).toEqual([
      'jane@acme.com.invalid',
      'jane@acme.com.test',
    ]);
    expect(summary.remapTable['003OLD1']).toBeUndefined();
    expect(JSON.stringify(summary.errors)).toContain('and the target requires Email.');
  });

  it('sends it once when the rule reads nothing the run wrote unreachable, and says so', async () => {
    const other = { ...NO_INVALID, name: 'Name_Wanted', formula: 'LEN(LastName) < 5' };
    const d = depsWithRules([other], () => other.message);

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

    expect(contactsOf(d)).toHaveLength(1);
    expect(summary.writtenWithoutFields).toBeUndefined();
    expect(JSON.stringify(summary.errors)).toContain(
      'Validation rule Name_Wanted of the target refused the row without naming a field, and ' +
        'reads none of the addresses and phone numbers the run wrote unreachable in it',
    );
  });

  it('tries the other forms of a contact refused in words of no rule read, never without a field', async () => {
    const d = depsWithRules([NO_INVALID], () => 'Said by a trigger');
    const events: ForgeProgressEvent[] = [];

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', (e) => events.push(e));

    const test = 'jane@acme.com.test';
    expect(contactsOf(d)).toEqual([
      { LastName: 'Doe', Phone: FICTIONAL, Email: 'jane@acme.com.invalid' },
      { LastName: 'Doe', Phone: FIRST_OTHER_FORM, Email: test },
      { LastName: 'Doe', Phone: SECOND_OTHER_FORM, Email: test },
    ]);
    expect(summary.remapTable['003OLD1']).toBeUndefined();
    expect(summary.writtenWithoutFields).toBeUndefined();
    expect(events.some((e) => e.message.includes('written without'))).toBe(false);
    expect(JSON.stringify(summary.errors)).toContain(
      'in the words of no validation rule the run could read. The run wrote Phone, Email ' +
        'unreachable in it: none of the other forms that reach no one was taken',
    );
  });

  it('writes it under .test for a rule that reads the address through a formula field', async () => {
    const fine = { ...NO_INVALID, formula: 'NOT(Email_Is_Fine__c)' };
    const d = depsWithRules([fine], refusesInvalid, { formulas: ['Email_Is_Fine__c'] });

    const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

    expect(contactsOf(d)).toHaveLength(2);
    expect(contactsOf(d)[1]).toMatchObject({ Email: 'jane@acme.com.test' });
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0, errors: [] });
  });

  describe('for a contact the target already holds', () => {
    const HELD = { Id: '003000000000009AAA', LastName: 'Doe', Email: 'jane@acme.com.invalid' };
    const holdsIt = { held: [HELD] };
    /** What a trigger that knows a contact by its address answers a second one with. */
    const taken =
      (message: string) =>
      (row: Record<string, unknown>): string | undefined =>
        row.Email === HELD.Email ? message : undefined;

    it.each([
      [
        'DUPLICATE_VALUE, duplicate value found: Email_Key__c duplicates value on record with ' +
          `id: ${HELD.Id}`,
        [],
        'The refusal quotes a duplicate: it was not sent again under another form',
      ],
      [
        'A contact with this email already exists',
        [],
        `The target already holds a record of Contact with the Email the row was sent, ${HELD.Id}`,
      ],
      [
        'A contact with this email already exists',
        ['Email'],
        `The target already holds a record of Contact with the Email the row was sent, ${HELD.Id}`,
      ],
    ])('sends it once and creates none, refused "%s" on [%s]', async (message, shownOn, said) => {
      const d = depsWithRules([], taken(message), { ...holdsIt, shownOn });

      const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

      expect(contactsOf(d)).toHaveLength(1);
      expect(summary.remapTable['003OLD1']).toBeUndefined();
      expect(summary.contactPoints?.refusedForms).toBeUndefined();
      const errors = JSON.stringify(summary.errors);
      expect(errors).toContain(message);
      expect(errors).toContain(said);
    });

    it('sends it again all the same for a rule that reads its address, and looks no other up', async () => {
      const d = depsWithRules([NO_INVALID], refusesInvalid, holdsIt);

      const summary = await new ForgeExecutor(d).execute(GRAPH, 'src', 'tgt', () => undefined);

      expect(contactsOf(d)).toHaveLength(2);
      expect(summary).toMatchObject({ successCount: 2, failedCount: 0 });
    });
  });
});

/*
 * Rows of a custom object whose record type in the target was never given
 * values of a restricted picklist: it takes none of them, while the UI API
 * answers the field's every value for it, so the check before the write lets
 * "Yes" through. Run for real between two orgs, the target refused every row
 * of the object so, and what hung from them failed with them.
 */
describe('ForgeExecutor — a row a restricted picklist refused for its value', () => {
  /** The record type of the rows in the source, and the one the mapping gives them in the target. */
  const SOURCE_TYPE = '012SR0000000001AAA';
  const TARGET_TYPE = '012TG0000000001AAA';
  const BAD_YES = 'bad value for restricted picklist field: Yes';
  const PICKLIST_REASON = `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: ${BAD_YES}`;

  const VISIT_GRAPH: ForgeGraph = {
    nodes: [node('Visit__c', 0)],
    edges: [],
    totalRecords: 2,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  const VISIT_FIELDS: FieldInfo[] = [
    { name: 'Id', queryable: true, createable: false, isReference: false },
    { name: 'Name', queryable: true, createable: true, isReference: false },
    {
      name: 'RecordTypeId',
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['RecordType'],
    },
    {
      name: 'Rating__c',
      queryable: true,
      createable: true,
      isReference: false,
      type: 'picklist',
      restrictedPicklist: true,
      picklistValues: ['Yes', 'No'],
    },
  ];

  /** One row to a call: what the first call learns reaches the second. */
  const oneByOne: ForgeBatchStrategy = {
    resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 2 }),
  };

  /** Deps reading two rows, the UI API answering both values, the target refusing "Yes". */
  function visitDeps(): ForgeExecutorDeps & {
    inserts: Record<string, unknown>[][];
    uiApiReads: Array<[string, string, string]>;
  } {
    const inserts: Record<string, unknown>[][] = [];
    const uiApiReads: Array<[string, string, string]> = [];
    let next = 0;
    return {
      inserts,
      uiApiReads,
      batchStrategy: oneByOne,
      describeFields: async () => VISIT_FIELDS,
      queryRecords: async (org, soql) =>
        org === 'src' && soql.includes('FROM Visit__c')
          ? [1, 2].map((i) => ({
              Id: `a01OLD${i}`,
              Name: `V${i}`,
              RecordTypeId: SOURCE_TYPE,
              Rating__c: 'Yes',
            }))
          : [],
      recordTypePicklists: async (org, object, recordTypeId) => {
        uiApiReads.push([org, object, recordTypeId]);
        return new Map([['Rating__c', { values: ['Yes', 'No'], defaultValue: null }]]);
      },
      insertRecords: async (_org, _object, records) => {
        inserts.push(records.map((r) => ({ ...r })));
        return records.map((r) =>
          r['Rating__c'] === 'Yes'
            ? toSaveOutcome(
                {
                  success: false,
                  errors: [
                    {
                      statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
                      message: BAD_YES,
                      fields: ['Rating__c'],
                    },
                  ],
                },
                'Visit__c',
              )
            : { id: `a01NEW${++next}`, success: true, errors: [] },
        );
      },
    };
  }

  it('writes the rows without the field, the second without it from its first call, and says what refused it', async () => {
    const d = visitDeps();
    const events: ForgeProgressEvent[] = [];

    const summary = await new ForgeExecutor(d).execute(
      VISIT_GRAPH,
      'src',
      'tgt',
      (e) => events.push(e),
      {
        recordTypeMappings: [
          { sourceId: SOURCE_TYPE, targetId: TARGET_TYPE, developerName: 'Visit' },
        ],
      },
    );

    // The check read the record type's values, and kept "Yes" by them.
    expect(d.uiApiReads).toEqual([['tgt', 'Visit__c', TARGET_TYPE]]);
    expect(summary.picklistValuesChanged).toBeUndefined();
    expect(d.inserts).toEqual([
      [{ Name: 'V1', RecordTypeId: TARGET_TYPE, Rating__c: 'Yes' }],
      [{ Name: 'V2', RecordTypeId: TARGET_TYPE }],
      [{ Name: 'V1', RecordTypeId: TARGET_TYPE }],
    ]);
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0, errors: [] });
    expect(summary.writtenWithoutFields).toEqual([
      {
        objectApiName: 'Visit__c',
        rows: 2,
        fields: [
          {
            field: 'Rating__c',
            refusedBy: 'restricted-picklist',
            reason: PICKLIST_REASON,
            rows: 2,
          },
        ],
      },
    ]);
    expect(events.find((e) => e.objectName === 'Visit__c' && e.status === 'done')?.message).toBe(
      'Completed Visit__c: 2 succeeded, 0 failed, 2 written without Rating__c: a restricted ' +
        `picklist of the target refused its value, ${PICKLIST_REASON}`,
    );
  });
});
