import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { runAnonymization } from './ForgeAnonymizer.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { EmailTarget, RefusingInvalid, OWN_SENDER, type Inserted } from '../../test/emailTarget.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The clone of a case with its email and the two contacts it is tied to. Run
 * for real, the email went in with the four relations its addresses make, all
 * by address alone: neither contact's page showed it any more, where each did
 * in the source.
 */

const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
const text = (name: string, type = 'string'): FieldInfo => ({
  name,
  type,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
});
const lookup = (name: string, targets: string[], required = false): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: true,
  referenceTo: targets,
  nillable: !required,
});

const SENDERS = [OWN_SENDER];
const FIELDS: Record<string, FieldInfo[]> = {
  Case: [idField, text('Subject'), lookup('Approver__c', ['User'])],
  Contact: [idField, text('LastName'), text('Email', 'email')],
  EmailMessage: [
    idField,
    text('Subject'),
    text('FromAddress', 'email'),
    // The copy of the sender the platform keeps: a picklist of the addresses
    // the org's users may send from, which holds whoever sent the email.
    {
      ...text('ValidatedFromAddress', 'picklist'),
      restrictedPicklist: true,
      picklistValues: SENDERS,
    },
    text('ToAddress', 'textarea'),
    text('CcAddress', 'textarea'),
    lookup('ParentId', ['Case']),
    lookup('ActivityId', ['Task']),
  ],
  Task: [idField, text('Subject'), lookup('WhatId', ['Case'])],
  EmailMessageRelation: [
    idField,
    { ...lookup('EmailMessageId', ['EmailMessage'], true), updateable: false },
    lookup('RelationId', ['Contact', 'Lead', 'User']),
    text('RelationType'),
    text('RelationAddress'),
  ],
};

const CASE = '500SRC000000001AAA';
const KIM = '003SRC000000001AAA';
const LEE = '003SRC000000002AAA';
const EMAIL = '02sSRC000000001AAA';
const AGENT = '005SRC000000001AAA';
/** The same person as {@link AGENT}, made apart in the target. */
const SAME_AGENT = '005TGT000000099AAA';

const relation = (n: number, type: string, to: string | null, address: string): FakeRow => ({
  Id: `0CZSRC00000000${n}AAA`,
  EmailMessageId: EMAIL,
  RelationId: to,
  RelationType: type,
  RelationAddress: address,
});

/** The case of the real run: an email of four relations, two of them tied to a contact. */
const source = (): Record<string, FakeRow[]> => ({
  Case: [{ Id: CASE, Subject: 'Broken' }],
  Contact: [
    { Id: KIM, LastName: 'Kim', Email: 'kim@example.com' },
    { Id: LEE, LastName: 'Lee', Email: 'lee@example.com' },
  ],
  EmailMessage: [
    {
      Id: EMAIL,
      Subject: 'Re: broken',
      FromAddress: OWN_SENDER,
      ValidatedFromAddress: OWN_SENDER,
      ToAddress: 'kim@example.com',
      CcAddress: 'lee@example.com; else@example.com',
      ParentId: CASE,
    },
  ],
  EmailMessageRelation: [
    relation(1, 'FromAddress', null, 'help@example.com'),
    relation(2, 'ToAddress', KIM, 'kim@example.com'),
    relation(3, 'CcAddress', LEE, 'lee@example.com'),
    relation(4, 'CcAddress', null, 'else@example.com'),
  ],
});

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 1,
  fieldCount: 4,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 3,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'rest',
});

const edge = (parent: string, child: string, required = false): ForgeGraphEdge => ({
  sourceObject: parent,
  targetObject: child,
  relationshipName: `${parent}To${child}`,
  type: 'lookup',
  ...(required ? { required: true } : {}),
});

/** The relations before the contacts, as the order of their names leaves them when no lookup binds them. */
const graph = (...without: string[]): ForgeGraph => ({
  nodes: [
    node('Case', 0),
    node('EmailMessage', 1),
    node('EmailMessageRelation', 2),
    node('Contact', 2),
  ].filter(({ objectApiName }) => !without.includes(objectApiName)),
  edges: [
    edge('Case', 'EmailMessage'),
    edge('EmailMessage', 'EmailMessageRelation', true),
    edge('Contact', 'EmailMessageRelation'),
  ].filter((each) => !without.includes(each.sourceObject)),
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
});

/** The run of `graph` from a source of `tables`: what the target holds, and what was said. */
async function run(
  over: {
    tables?: Record<string, FakeRow[]>;
    drawn?: ForgeGraph;
    options?: Partial<ExecuteOptions>;
    target?: EmailTarget;
    /** The fields the user of the run is not shown in the source. */
    hidden?: string[];
    /** The fields that user may not write in the target. */
    unwritable?: string[];
  } = {},
) {
  const { tables = source(), drawn = graph(), options = {}, target = new EmailTarget() } = over;
  const events: ForgeProgressEvent[] = [];
  // Nothing of the source is in its recycle bin, which a read of the tasks says it leaves out.
  const held = Object.fromEntries(
    Object.entries(tables).map(([object, rows]) => [
      object,
      rows.map((row): FakeRow => ({ IsDeleted: false, ...row })),
    ]),
  );
  const read = (soql: string): FakeRow[] => {
    if (/ WHERE /.test(soql) && !/ ORDER BY /.test(soql)) return selectRows(held, soql);
    const statement = parseSoql(soql);
    return selectFrom(held[statement.object] ?? [], statement).map((row) => ({ ...row }));
  };
  const deps = {
    describeFields: vi.fn(async (org: string, object: string) =>
      (FIELDS[object] ?? [idField]).flatMap((field) => {
        if (org === 'src') return over.hidden?.includes(field.name) ? [] : [field];
        return over.unwritable?.includes(field.name) ? [{ ...field, createable: false }] : [field];
      }),
    ),
    queryRecords: vi.fn(async (org: string, soql: string) =>
      org === 'src' ? read(soql) : target.query(soql),
    ),
    queryPages: async function* (_org: string, soql: string) {
      yield read(soql);
    },
    countRecords: vi.fn(async (_org: string, soql: string) => read(soql).length),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      target.insert(object, rows),
    ),
  } satisfies ForgeExecutorDeps;
  const summary = await new ForgeExecutor(deps).execute(
    drawn,
    'src',
    'tgt',
    (event) => events.push(event),
    {
      ...(options.stream ? {} : { rootRecordId: CASE, rootObjectApiName: 'Case' }),
      ...options,
    },
  );
  const line = events.filter((e) => e.objectName === 'EmailMessageRelation').at(-1)?.message ?? '';
  return { summary, target, line, events };
}

describe('the relations of an email a clone writes', () => {
  it('ties the email to the contacts the run wrote, and leaves the others to the platform', async () => {
    const { summary, target, line } = await run();

    const [kim, lee] = target.tables['Contact'].map((row) => row['Id']);
    const email = target.tables['EmailMessage'][0]['Id'];
    expect(target.order.indexOf('EmailMessageRelation')).toBe(target.order.length - 1);
    expect(target.sent['EmailMessageRelation']).toEqual([
      {
        EmailMessageId: email,
        RelationId: kim,
        RelationType: 'ToAddress',
        // Made unreachable as the email's address is, so the platform finds it there.
        RelationAddress: 'kim@example.com.invalid',
      },
      {
        EmailMessageId: email,
        RelationId: lee,
        RelationType: 'CcAddress',
        RelationAddress: 'lee@example.com.invalid',
      },
    ]);
    expect(target.tied()).toEqual([`CcAddress ${lee}`, `ToAddress ${kim}`]);
    // Those its addresses make, and none beside them.
    expect(target.tables['EmailMessageRelation']).toHaveLength(4);
    expect(summary.failedCount).toBe(0);
    expect(line).toContain('2 succeeded, 0 failed, 2 email relations left out');
  });

  it.each([
    ['sent from an address the target lists', OWN_SENDER],
    ['received from one it does not', 'kim@example.com'],
  ])(
    'writes an email %s without the copy of its sender, which the platform writes, and says no value was lost',
    async (_, sender) => {
      for (const keepContactPoints of [false, true]) {
        const tables = source();
        Object.assign(tables['EmailMessage'][0], {
          FromAddress: sender,
          ValidatedFromAddress: sender,
        });

        const { summary, target } = await run({ tables, options: { keepContactPoints } });

        const [sent] = target.sent['EmailMessage'];
        const FromAddress = keepContactPoints ? sender : `${sender}.invalid`;
        expect(sent).toMatchObject({ FromAddress });
        expect(sent).not.toHaveProperty('ValidatedFromAddress');
        expect(target.tables['EmailMessage']).toEqual([
          expect.objectContaining({ FromAddress, ValidatedFromAddress: FromAddress }),
        ]);
        expect(summary.failedCount).toBe(0);
        expect(summary.picklistValuesChanged).toBeUndefined();
        expect(JSON.stringify(summary)).not.toContain('ValidatedFromAddress');
      }
    },
  );

  it('ties the relation of an address a rule of the target had go in under another ending', async () => {
    const target = new RefusingInvalid();

    const { summary } = await run({ target });

    const [kim, lee] = target.tables['Contact'].map((row) => row['Id']);
    expect(target.tables['EmailMessage'][0]['ToAddress']).toBe('kim@example.com.test');
    expect(target.sent['EmailMessageRelation'][0]).toMatchObject({
      RelationId: kim,
      RelationAddress: 'kim@example.com.test',
    });
    expect(target.tied()).toEqual([`CcAddress ${lee}`, `ToAddress ${kim}`]);
    // The same four as when the first ending goes in.
    expect(target.tables['EmailMessageRelation']).toHaveLength(4);
    expect(summary.failedCount).toBe(0);
  });

  it('says which it cannot tie, the target holding no record of the contact, and fails nothing', async () => {
    const { summary, target, line } = await run({ drawn: graph('Contact') });

    expect(target.sent['EmailMessageRelation']).toBeUndefined();
    expect(summary.failedCount).toBe(0);
    expect(line).toContain(
      '2 email relations tied to nobody: no match was found in the target for the contact, lead or user named',
    );
    expect(
      summary.errors
        .filter(({ objectApiName }) => objectApiName === 'EmailMessageRelation')
        .flatMap(({ samples }) => samples.map(({ recordSummary }) => recordSummary)),
    ).toEqual([
      'RelationId empty (2 records)',
      'RelationId with no match in the target (2 records)',
    ]);
  });

  describe('of an address the email in the target does not hold', () => {
    const relationErrors = (summary: Awaited<ReturnType<typeof run>>['summary']) =>
      summary.errors.filter(({ objectApiName }) => objectApiName === 'EmailMessageRelation');

    it('are not sent, whether their contact has an address or not, and cost the others nothing', async () => {
      const tables = source();
      // Of the two in copy, one has an address and the other has none.
      tables['Contact'].push({ Id: '003SRC000000003AAA', LastName: 'Max', Email: null });
      tables['EmailMessageRelation'].push(
        relation(5, 'CcAddress', '003SRC000000003AAA', 'max@example.com'),
      );

      const { summary, target, line } = await run({
        tables,
        options: { fieldExclusions: { EmailMessage: ['CcAddress'] } },
      });

      const [kim] = target.tables['Contact'].map((row) => row['Id']);
      expect(target.sent['EmailMessageRelation']).toHaveLength(1);
      expect(target.tied()).toEqual([`ToAddress ${kim}`]);
      expect(summary.failedCount).toBe(0);
      expect(line).toContain('1 succeeded, 0 failed');
      expect(line).toContain(
        '2 email relations not written: their email in the target does not hold their address, ' +
          'and Salesforce takes no new one on an email already saved — the address was left out ' +
          "of the run or of the dataset, the run's user may not read or write it, or the target " +
          'held those emails before; put that right, delete those emails from the target, then ' +
          'run again',
      );
      // Under no form are they in the target: the platform writes one for each address of the email.
      expect(
        target.tables['EmailMessageRelation'].map(({ RelationType }) => RelationType).sort(),
      ).toEqual(['FromAddress', 'ToAddress']);
      expect(
        relationErrors(summary).flatMap(({ samples }) =>
          samples.map(({ recordSummary }) => recordSummary),
        ),
      ).toEqual([
        'RelationId empty (2 records)',
        'RelationAddress not held by the email in the target (2 records)',
      ]);
      // Out of what the run says it clones of them, as the others left out are.
      expect(
        summary.readByObject.find(({ objectApiName }) => objectApiName === 'EmailMessageRelation'),
      ).toEqual({ objectApiName: 'EmailMessageRelation', read: 1 });
    });

    it('are tied once their address is no longer left out, as the run says', async () => {
      const options = { fieldExclusions: { EmailMessage: ['CcAddress'] } };
      const first = await run({ options });
      expect(first.line).toContain('delete that email from the target, then run again');

      const { target } = first;
      target.tables['EmailMessage'].length = 0;
      target.tables['EmailMessageRelation'].length = 0;
      const again = await run({ target });

      const email = target.tables['EmailMessage'][0]['Id'];
      const ofTheNew = target.tables['EmailMessageRelation'].filter(
        (row) => row['EmailMessageId'] === email && row['RelationId'],
      );
      expect(ofTheNew.map(({ RelationType }) => RelationType).sort()).toEqual([
        'CcAddress',
        'ToAddress',
      ]);
      expect(again.line).not.toContain('not written');
      expect(again.summary.failedCount).toBe(0);
    });

    it.each([
      ['read in the source', { hidden: ['CcAddress'] }],
      ['written in the target', { unwritable: ['CcAddress'] }],
    ])('are not sent where the user may not have the address %s', async (_, kept) => {
      const { summary, target, line } = await run(kept);

      const [kim] = target.tables['Contact'].map((row) => row['Id']);
      expect(target.tables['EmailMessage'][0]).not.toHaveProperty('CcAddress');
      expect(target.tied()).toEqual([`ToAddress ${kim}`]);
      expect(summary.failedCount).toBe(0);
      expect(line).toContain('1 succeeded, 0 failed');
      expect(line).toContain('1 email relation not written: its email in the target');
    });

    it.each([
      ['the run leaves it out', { options: { fieldExclusions: { EmailMessage: ['CcAddress'] } } }],
      ['the source does not show it', { hidden: ['CcAddress'] }],
      ['the target does not let the run write it', { unwritable: ['CcAddress'] }],
      ['no email leaves it out', {}],
    ])('are counted by a dry run as the run counts them: %s', async (_, kept) => {
      const relationsRead = ({ readByObject }: Awaited<ReturnType<typeof run>>['summary']) =>
        readByObject.find(({ objectApiName }) => objectApiName === 'EmailMessageRelation');
      const target = new EmailTarget();
      const options = 'options' in kept ? kept.options : {};

      const dry = await run({ ...kept, target, options: { ...options, dryRun: true } });
      expect(target.sent).toEqual({});
      const real = await run({ ...kept, target });

      const written = target.sent['EmailMessageRelation'].length;
      expect(dry.line).toContain(`${written} would be inserted`);
      expect(real.line).toContain(`${written} succeeded, 0 failed`);
      expect(dry.line.includes('1 email relation not written')).toBe(written === 1);
      expect(real.line.includes('1 email relation not written')).toBe(written === 1);
      expect(relationsRead(dry.summary)).toEqual(relationsRead(real.summary));
    });

    it('are sent where the target does not show the address to the user, and refused alone', async () => {
      const target = new EmailTarget();
      target.hidden = ['CcAddress'];

      const { target: after, line, summary } = await run({ target, unwritable: ['CcAddress'] });

      const [kim] = after.tables['Contact'].map((row) => row['Id']);
      expect(after.tied()).toEqual([`ToAddress ${kim}`]);
      expect(line).toContain('1 succeeded, 1 failed');
      // Nothing was read that says the email does not hold it: the org's own words are given.
      expect(line).not.toContain('not written');
      expect(JSON.stringify(summary.errors)).toContain('operation is not allowed');
    });

    const everything = { everything: true as const };
    it.each([
      ['a Retry', {}, { retried: {} }],
      [
        'a run taken up',
        { stream: everything },
        {
          stream: {
            ...everything,
            resumeAfter: {
              Case: { lastId: CASE, read: 1 },
              Contact: { lastId: LEE, read: 2 },
              EmailMessage: { lastId: EMAIL, read: 1 },
            },
          },
        },
      ],
    ])(
      'are not sent by %s, which finds the email as the run before it wrote it, with less addresses than the source',
      async (_, first, again) => {
        const target = new EmailTarget();
        const insert = target.insert.bind(target);
        target.insert = (object, rows) =>
          object === 'EmailMessageRelation'
            ? rows.map(() => ({ id: '', success: false, errors: ['UNKNOWN_EXCEPTION: Try again'] }))
            : insert(object, rows);
        const before = await run({
          target,
          options: { ...first, fieldExclusions: { EmailMessage: ['CcAddress'] } },
        });
        expect(target.tied()).toEqual([]);
        target.insert = insert;

        const { summary, line } = await run({
          target,
          options: { ...again, writtenBefore: before.summary.remapTable },
        });

        const [kim] = target.tables['Contact'].map((row) => row['Id']);
        expect(target.tables['EmailMessage']).toHaveLength(1);
        expect(target.sent['EmailMessageRelation']).toHaveLength(1);
        expect(target.tied()).toEqual([`ToAddress ${kim}`]);
        expect(summary.failedCount).toBe(0);
        expect(line).toContain('1 email relation not written: its email in the target');
      },
    );

    it('are said in the results with the fields to keep', async () => {
      const { summary } = await run({
        options: { fieldExclusions: { EmailMessage: ['ToAddress', 'CcAddress'] } },
      });

      expect(summary.successCount).toBe(4);
      expect(
        relationErrors(summary).flatMap(({ samples }) =>
          samples.flatMap(({ messages }) => messages),
        ),
      ).toContain(
        'Not written: the email in the target does not hold the address of the email relation, ' +
          'and Salesforce takes no new one on an email already saved. The address (FromAddress, ' +
          'ToAddress, CcAddress or BccAddress of the email, RelationAddress of the relation) was ' +
          "left out of the run, the run's user may not read or write it, or the target held that " +
          'email before. Put that right, delete that email from the target, then run again.',
      );
    });
  });

  it.each([
    ['operation', 'INVALID_OPERATION: operation is not allowed'],
    [
      'draft',
      'INSUFFICIENT_ACCESS_OR_READONLY: Can only be updated in the draft state [CcAddress]',
    ],
  ] as const)(
    'loses the one Salesforce refuses for its address alone, and no other of its call: %s',
    async (refusesWith, refusal) => {
      /** Holds no relation of an address in copy, which its email lists. */
      class WithoutCopies extends EmailTarget {
        override query(soql: string): FakeRow[] {
          const relations = this.tables['EmailMessageRelation'];
          const at = relations.findIndex((row) => row['RelationType'] === 'CcAddress');
          if (at >= 0) relations.splice(at, 1);
          return super.query(soql);
        }
      }
      const target = new WithoutCopies();
      target.refusesWith = refusesWith;
      const tables = source();
      tables['EmailMessage'][0]['CcAddress'] = 'lee@example.com';

      const { summary, line } = await run({ tables, target });

      const [kim] = target.tables['Contact'].map((row) => row['Id']);
      expect(target.tied()).toEqual([`ToAddress ${kim}`]);
      // Together, then each on its own.
      expect(target.sent['EmailMessageRelation']).toHaveLength(2 + 1 + 1);
      expect(line).toContain('1 succeeded, 1 failed');
      expect(summary.callsSentAgain).toEqual([{ why: 'address', calls: 2 }]);
      expect(JSON.stringify(summary.errors)).toContain(refusal);
    },
  );

  it('ties the contacts of an email whose relations the run reads without their address, by that of each contact', async () => {
    const tables = source();
    tables['Contact'].push({
      Id: '003SRC000000003AAA',
      LastName: 'Max',
      Email: 'moved@example.com',
    });
    tables['EmailMessageRelation'].push(
      relation(5, 'CcAddress', '003SRC000000003AAA', 'max@example.com'),
    );

    const { summary, target, line } = await run({
      tables,
      options: { fieldExclusions: { EmailMessageRelation: ['RelationAddress'] } },
    });

    const [kim, lee] = target.tables['Contact'].map((row) => String(row['Id']));
    expect(target.sent['EmailMessageRelation'].map((row) => row['RelationAddress'])).toEqual([
      'kim@example.com.invalid',
      'lee@example.com.invalid',
    ]);
    expect(target.tied()).toEqual([`CcAddress ${lee}`, `ToAddress ${kim}`]);
    expect(summary.failedCount).toBe(0);
    // The one whose contact has another address now, which the email does not hold.
    expect(line).toContain('1 email relation not written: its email in the target');
  });

  it('ties two contacts of one address, each by a relation of its own', async () => {
    const tables = source();
    tables['Contact'][1]['Email'] = 'kim@example.com';
    tables['EmailMessageRelation'] = [
      relation(1, 'FromAddress', null, 'help@example.com'),
      relation(2, 'ToAddress', KIM, 'kim@example.com'),
      relation(3, 'ToAddress', LEE, 'kim@example.com'),
    ];

    const { summary, target, line } = await run({ tables });

    const [kim, lee] = target.tables['Contact'].map((row) => String(row['Id']));
    expect(target.sent['EmailMessageRelation'].map((row) => row['RelationAddress'])).toEqual([
      'kim@example.com.invalid',
      'kim@example.com.invalid',
    ]);
    expect(target.tied()).toEqual([`ToAddress ${kim}`, `ToAddress ${lee}`]);
    expect(summary.failedCount).toBe(0);
    expect(line).toContain('2 succeeded, 0 failed');
  });

  it('ties the email to a contact outside the run a target that shares its ids holds', async () => {
    const target = new EmailTarget();
    target.tables['Contact'].push({ Id: KIM, LastName: 'Kim' });

    const { line } = await run({
      drawn: graph('Contact'),
      options: { referenceFallback: 'keep' },
      target,
    });

    expect(target.tied()).toEqual([`ToAddress ${KIM}`]);
    expect(line).toContain('1 succeeded, 0 failed');
    expect(line).toContain('1 email relation tied to nobody');
  });

  it.each([
    ['a record', {}],
    ['whole tables', { referenceFallback: 'keep' as const }],
  ])(
    'ties no email of a clone of %s to the contact a target holds under the id of one it refused',
    async (_, options) => {
      class RefusingLee extends EmailTarget {
        protected override add(object: string, row: Readonly<Record<string, unknown>>): Inserted {
          if (object !== 'Contact' || row['LastName'] !== 'Lee') return super.add(object, row);
          const why = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not this one';
          return { id: '', success: false, errors: [why] };
        }
      }
      const target = new RefusingLee();
      target.tables['Contact'].push({ Id: LEE, LastName: 'Someone of the target' });

      const { line } = await run({ target, options });

      const kim = target.tables['Contact'].find((row) => row['LastName'] === 'Kim');
      expect(target.tied()).toEqual([`ToAddress ${kim?.['Id']}`]);
      expect(line).toContain('1 email relation tied to nobody');
    },
  );

  it('ties no email to a user the run finds no match of', async () => {
    const tables = source();
    tables['EmailMessageRelation'][0]['RelationId'] = AGENT;

    const { target, line, summary } = await run({ tables });

    expect(target.tied()).toHaveLength(2);
    expect(line).toContain('1 email relation tied to nobody');
    expect(summary.failedCount).toBe(0);
  });

  it('counts in a dry run what the run would tie and what it would not', async () => {
    const { target, line } = await run({ options: { dryRun: true } });

    expect(target.sent).toEqual({});
    expect(line).toContain('2 email relations left out');
    expect(line).toMatch(/\b2 (records )?would be inserted|2 succeeded/);
  });

  it('leaves what it could not tie out of what a second pass is owed', async () => {
    const { summary } = await run({ drawn: graph('Contact') });

    expect(summary.errors.map(({ stage }) => stage)).toEqual(['scope']);
  });

  it('ties the email to a user the target holds under the same id, and owes nothing of it', async () => {
    const tables = source();
    tables['EmailMessageRelation'] = [relation(1, 'FromAddress', AGENT, 'help@example.com')];
    const target = new EmailTarget();
    target.tables['User'] = [{ Id: AGENT }];

    const { summary } = await run({ tables, target });

    expect(target.tied()).toEqual([`FromAddress ${AGENT}`]);
    expect(summary.errors).toEqual([]);
  });

  describe('tied to a user the target holds under another id', () => {
    /** The source's agent approves the case and sent its email. */
    const tables = (): Record<string, FakeRow[]> => ({
      ...source(),
      Case: [{ Id: CASE, Subject: 'Broken', Approver__c: AGENT }],
      EmailMessageRelation: [relation(1, 'FromAddress', AGENT, 'help@example.com')],
      User: [{ Id: AGENT, Username: 'agent@example.com' }],
    });
    const holding = (over: FakeRow = {}): EmailTarget => {
      const target = new EmailTarget();
      target.tables['User'] = [
        {
          Id: SAME_AGENT,
          Username: 'agent@example.com',
          IsActive: true,
          UserType: 'Standard',
          ...over,
        },
      ];
      return target;
    };
    const saidOf = (summary: Awaited<ReturnType<typeof run>>['summary']): string =>
      summary.errors
        .flatMap(({ samples }) => samples.flatMap(({ messages }) => messages))
        .join(' ');

    it.each([
      ['a record', {}],
      ['whole tables', { referenceFallback: 'keep' as const }],
    ])(
      'ties the email of a clone of %s to them when it keeps the owners, as its other lookups',
      async (_, options) => {
        const target = holding();

        const { summary, line } = await run({
          tables: tables(),
          target,
          options: { ...options, owners: 'same' },
        });

        expect(target.sent['Case'][0]['Approver__c']).toBe(SAME_AGENT);
        expect(target.sent['EmailMessageRelation']).toEqual([
          expect.objectContaining({
            RelationId: SAME_AGENT,
            RelationAddress: 'help@example.com.invalid',
          }),
        ]);
        expect(target.tied()).toEqual([`FromAddress ${SAME_AGENT}`]);
        expect(line).toContain('1 succeeded, 0 failed');
        expect(line).not.toContain('tied to nobody');
        expect(summary.errors).toEqual([]);
      },
    );

    it('names the choice that ties it when the run gives its records to its own user', async () => {
      const target = holding();

      const { summary, line } = await run({ tables: tables(), target });

      expect(target.tied()).toEqual([]);
      expect(line).toContain('1 email relation tied to nobody: no match was found in the target');
      expect(saidOf(summary)).toContain(
        'A user is matched by id, or, when the run keeps the owners (--owners same), by ' +
          'username with an active one',
      );
    });

    it('ties it to nobody when the target holds them inactive, as it leaves its other lookups empty', async () => {
      const target = holding({ IsActive: false });

      const { summary } = await run({ tables: tables(), target, options: { owners: 'same' } });

      expect(target.sent['Case'][0]).not.toHaveProperty('Approver__c');
      expect(target.tied()).toEqual([]);
      expect(summary.failedCount).toBe(0);
      expect(saidOf(summary)).toContain('by username with an active one');
    });
  });

  it('counts at its gate what it asks the target of the relations', async () => {
    const tables = source();
    tables['EmailMessageRelation'][0]['RelationId'] = AGENT;
    tables['EmailMessageRelation'].push(relation(5, 'BccAddress', AGENT, 'agent@example.com'));
    const target = new EmailTarget();
    target.tables['User'] = [{ Id: AGENT }];
    let told: ForgeWriteBoundary | undefined;
    let asked = 0;
    const query = target.query.bind(target);
    target.query = (soql) => {
      if (told) asked++;
      return query(soql);
    };

    await run({
      tables,
      drawn: graph('Contact'),
      target,
      options: {
        beforeWrite: async (boundary) => {
          told = boundary;
          return undefined;
        },
      },
    });

    expect(target.tied()).toEqual([`FromAddress ${AGENT}`]);
    // The two contacts, the user, the relations of the email, and, for the one
    // it was sent to in blind copy, its addresses; then the dates of the three
    // objects, a relation's in three reads.
    expect(asked).toBe(4 + 2 + 3);
    expect(told?.writeReads).toBe(asked);
  });

  describe('counted at its gate', () => {
    /** What the gate of a clone is told of the relations, and what a run of it wrote. */
    const counted = async (over: Parameters<typeof run>[0] = {}) => {
      let told: ForgeWriteBoundary | undefined;
      const options: Partial<ExecuteOptions> = {
        ...over.options,
        beforeWrite: async (boundary) => {
          told = boundary;
          return undefined;
        },
      };
      const { summary, target } = await run({ ...over, options });
      const objects = told?.objects ?? [];
      const relations = objects.find((each) => each.objectApiName === 'EmailMessageRelation');
      const rowsOf = (each?: (typeof objects)[number]): number =>
        each?.counted?.rows ?? each?.rows.length ?? 0;
      return {
        relations: rowsOf(relations),
        total: objects.reduce((sum, each) => sum + rowsOf(each), 0),
        mayBe: relations?.mayBeByThePlatform,
        leftOut: (relations?.leftOut?.leftToThePlatform ?? []).map(({ rows, untied }) => ({
          rows,
          untied,
        })),
        summary,
        sent: target.sent,
      };
    };
    type Case = [string, Parameters<typeof run>[0] & object, number, unknown[]];
    /** Whom each relation is tied to, as Salesforce names its object. */
    const kindsOf = (tables: Record<string, FakeRow[]>): Record<string, FakeRow[]> => {
      for (const row of tables['EmailMessageRelation']) {
        const { RelationId: tiedTo } = row;
        row['RelationObjectType'] = tiedTo === null ? null : tiedTo === AGENT ? 'User' : 'Contact';
      }
      return tables;
    };
    const toAnAgent = (): Record<string, FakeRow[]> => {
      const tables = source();
      tables['EmailMessageRelation'][0]['RelationId'] = AGENT;
      return kindsOf(tables);
    };

    it.each([
      ['every relation tied', {}, 2, []],
      [
        'an address the run leaves out',
        { options: { fieldExclusions: { EmailMessage: ['ToAddress'] } } },
        1,
        [{ rows: 1, untied: 'address' }],
      ],
      [
        'an address the source does not show',
        { hidden: ['CcAddress'] },
        1,
        [{ rows: 1, untied: 'address' }],
      ],
      [
        'an address the target does not let the run write',
        { unwritable: ['CcAddress'] },
        1,
        [{ rows: 1, untied: 'address' }],
      ],
      [
        'contacts outside the clone the target does not hold',
        { drawn: graph('Contact') },
        0,
        [{ rows: 2, untied: 'target' }],
      ],
      [
        'a user the target does not hold',
        { tables: toAnAgent() },
        2,
        [{ rows: 1, untied: 'target' }],
      ],
      [
        'whom they are tied to left out of the run',
        { options: { fieldExclusions: { EmailMessageRelation: ['RelationId'] } } },
        0,
        [{ rows: 2, untied: undefined }],
      ],
    ] as Case[])('are those the run writes: %s', async (_, over, written, leftOut) => {
      const dry = await counted({ ...over, options: { ...over.options, dryRun: true } });
      const real = await counted(over);

      expect(real.sent['EmailMessageRelation'] ?? []).toHaveLength(written);
      expect([dry.relations, real.relations]).toEqual([written, written]);
      expect(dry.leftOut).toEqual(leftOut);
      expect(real.leftOut).toEqual(leftOut);
      // One total: what the gate says, what the dry run says and what the run writes.
      expect([dry.total, dry.summary.wouldInsertCount]).toEqual([
        real.summary.successCount,
        real.summary.successCount,
      ]);
    });

    it.each([
      ['every relation tied', {}, 2, [{ rows: 2, untied: undefined }]],
      [
        'an address the run leaves out',
        { options: { fieldExclusions: { EmailMessage: ['ToAddress'] } } },
        1,
        [
          { rows: 2, untied: undefined },
          { rows: 1, untied: 'address' },
        ],
      ],
      [
        'an address the target does not let the run write',
        { unwritable: ['CcAddress'] },
        1,
        [
          { rows: 2, untied: undefined },
          { rows: 1, untied: 'address' },
        ],
      ],
      [
        'whom they are tied to left out of the run',
        { options: { fieldExclusions: { EmailMessageRelation: ['RelationId'] } } },
        0,
        [{ rows: 4, untied: undefined }],
      ],
    ] as Case[])(
      'are those a clone of the whole org writes, before it reads one: %s',
      async (_, over, written, leftOut) => {
        const { relations, total, summary, sent, ...told } = await counted({
          ...over,
          options: { ...over.options, stream: { everything: true } },
        });

        expect(sent['EmailMessageRelation'] ?? []).toHaveLength(written);
        expect(relations).toBe(written);
        expect(told.leftOut).toEqual(leftOut);
        expect(total).toBe(summary.successCount);
      },
    );

    it('are, of a clone of the whole org, those of a user it may find nobody for, counted in and said', async () => {
      const whole = { options: { stream: { everything: true } } } satisfies Parameters<
        typeof run
      >[0];
      const target = new EmailTarget();
      target.tables['User'] = [{ Id: AGENT }];

      const told = await counted({ ...whole, tables: toAnAgent(), target });
      const alone = await counted({ ...whole, tables: toAnAgent() });

      expect(told.sent['EmailMessageRelation']).toHaveLength(3);
      expect(alone.sent['EmailMessageRelation']).toHaveLength(2);
      expect([told.relations, told.mayBe]).toEqual([3, { rows: 1 }]);
      expect([alone.relations, alone.mayBe]).toEqual([3, { rows: 1 }]);
      expect((await counted({ ...whole, tables: kindsOf(source()) })).mayBe).toBeUndefined();
    });

    it('says in a dry run how many fewer than it read', async () => {
      const said: string[] = [];
      const { events } = await run({
        options: {
          fieldExclusions: { EmailMessage: ['ToAddress'] },
          dryRun: true,
          beforeWrite: async () => undefined,
        },
      });
      for (const { objectName, message } of events) {
        if (objectName === 'EmailMessageRelation' && message?.includes('inserted')) {
          said.push(message);
        }
      }

      expect(said[0]).toContain('[dry-run] EmailMessageRelation: 2 record(s) would be inserted');
      expect(said[1]).toBe(
        '[dry-run] EmailMessageRelation: 1 fewer would be inserted, which the run does not send',
      );
      expect(said.at(-1)).toContain('1 would be inserted');
    });
  });

  it('writes the relations after an email on a case, and before the task it names', async () => {
    const TASK = '00TSRC000000001AAA';
    const tables = source();
    tables['Task'] = [{ Id: TASK, Subject: 'Email: broken', WhatId: CASE }];
    tables['EmailMessage'][0]['ActivityId'] = TASK;
    const drawn = graph();
    drawn.nodes.push(node('Task', 3));
    drawn.edges.push(edge('Case', 'Task'), edge('Task', 'EmailMessage'));

    const { target, summary } = await run({ tables, drawn });

    expect(target.order.slice(-2)).toEqual(['EmailMessage', 'EmailMessageRelation']);
    // The one Salesforce wrote as it tied the email stands for the source's.
    expect(summary.remapTable[TASK]).toBe(target.tables['EmailMessage'][0]['ActivityId']);
    expect(target.sent['Task']).toBeUndefined();
    expect(target.tied()).toHaveLength(2);
    expect(summary.failedCount).toBe(0);
  });

  it('leaves every relation to the platform when the user excludes whom they are tied to', async () => {
    const { target, line } = await run({
      options: { fieldExclusions: { EmailMessageRelation: ['RelationId'] } },
    });

    expect(target.sent['EmailMessageRelation']).toBeUndefined();
    expect(line).toContain('4 email relations left out: the platform writes them itself');
  });

  describe('of a clone that anonymizes', () => {
    /** Two recipients who are contacts, one after her name, and one who is not. */
    const written = (): Record<string, FakeRow[]> => {
      const tables = source();
      tables['EmailMessage'][0]['ToAddress'] =
        '"Kim, Ada" <Kim@example.com>; lee@example.com; sales@acme.example';
      tables['EmailMessage'][0]['CcAddress'] = null;
      tables['EmailMessageRelation'] = [
        relation(1, 'FromAddress', null, 'help@example.com'),
        relation(2, 'ToAddress', KIM, 'kim@example.com'),
        relation(3, 'ToAddress', LEE, 'lee@example.com'),
      ];
      return tables;
    };
    type Method = 'fake' | 'hash' | 'redact' | 'mask' | 'preserve_format';
    const anonymizing = (
      mode: 'standard' | 'everything',
      email?: Method,
      ...edges: ForgeGraphEdge[]
    ) => {
      const drawn = graph();
      drawn.edges.push(...edges);
      const personal: Record<string, string[]> = {
        Contact: ['LastName', 'Email'],
        EmailMessage: ['FromAddress', 'ToAddress'],
        EmailMessageRelation: ['RelationAddress'],
      };
      for (const each of drawn.nodes) {
        each.anonymizeFields = personal[each.objectApiName] ?? [];
      }
      return {
        drawn,
        options: {
          anonymization: runAnonymization(
            true,
            drawn,
            email ? { email } : {},
            () => [],
            mode === 'everything' ? mode : undefined,
          ),
        },
      };
    };

    it.each(['standard', 'everything'] as const)(
      'writes one address for each recipient, that of their record, and ties them (%s)',
      async (mode) => {
        const { summary, target } = await run({ tables: written(), ...anonymizing(mode) });

        expect(summary.failedCount).toBe(0);
        const [email] = target.tables['EmailMessage'];
        const [kim, lee] = target.tables['Contact'];
        const recipients = String(email['ToAddress']).split('; ');
        expect(recipients).toEqual([
          kim['Email'],
          lee['Email'],
          expect.stringMatching(/^[^@\s]+@example\.invalid$/),
        ]);
        expect(new Set(recipients).size).toBe(3);
        expect(JSON.stringify(target.sent)).not.toMatch(/kim|\bada\b|lee@|acme|example\.com/i);
        expect(target.tied()).toEqual([`ToAddress ${kim['Id']}`, `ToAddress ${lee['Id']}`].sort());
        // Those its addresses make, and none beside them.
        expect(target.tables['EmailMessageRelation']).toHaveLength(4);
      },
    );

    // Redacted, its recipients all have one address, and each is still tied.
    it.each(['hash', 'redact', 'mask', 'preserve_format'] as const)(
      'gives each recipient the address of their record whatever the method (%s)',
      async (method) => {
        const { summary, target } = await run({
          tables: written(),
          ...anonymizing('standard', method),
        });

        expect(summary.failedCount).toBe(0);
        const [email] = target.tables['EmailMessage'];
        const [kim, lee] = target.tables['Contact'];
        expect(String(email['ToAddress']).split('; ')).toEqual([
          kim['Email'],
          lee['Email'],
          expect.stringMatching(/^[^@\s]+@[^@\s]+\.invalid$/),
        ]);
        expect(target.tied()).toHaveLength(2);
        expect(target.tables['EmailMessageRelation']).toHaveLength(4);
      },
    );

    it.each(['fake', 'hash', 'redact', 'mask', 'preserve_format'] as const)(
      'gives them the address of their record, in a list or alone (%s)',
      async (method) => {
        // Kim answers the first email. The contacts go first, whatever lookup
        // the emails hold: who has a copy tells which emails are to be tied.
        const tables = written();
        const answer = '02sSRC000000002AAA';
        tables['EmailMessage'].push({
          Id: answer,
          Subject: 'Re: Re: broken',
          FromAddress: 'kim@example.com',
          ToAddress: 'help@example.com; lee@example.com',
          ParentId: CASE,
        });
        tables['EmailMessageRelation'].push(
          { ...relation(4, 'FromAddress', KIM, 'kim@example.com'), EmailMessageId: answer },
          { ...relation(5, 'ToAddress', LEE, 'lee@example.com'), EmailMessageId: answer },
        );

        const { summary, target } = await run({
          tables,
          ...anonymizing('standard', method, edge('EmailMessage', 'Contact')),
        });

        expect(target.order).toEqual(['Case', 'Contact', 'EmailMessage', 'EmailMessageRelation']);
        expect(summary.failedCount).toBe(0);
        const [first, second] = target.tables['EmailMessage'];
        const [kim, lee] = target.tables['Contact'];
        const recipients = String(first['ToAddress']).split('; ');
        expect(recipients.slice(0, 2)).toEqual([kim['Email'], lee['Email']]);
        expect(second['FromAddress']).toBe(kim['Email']);
        expect(second['ToAddress']).toBe(
          `${String(first['FromAddress'])}; ${String(lee['Email'])}`,
        );
        expect(target.tied()).toHaveLength(4);
        // Those the addresses of the two emails make, and none beside them.
        expect(target.tables['EmailMessageRelation']).toHaveLength(4 + 3);
      },
    );
  });
});
