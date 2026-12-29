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
import { AddressesUnread, EmailTarget, RefusingInvalid } from '../../test/emailTarget.js';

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

const FIELDS: Record<string, FieldInfo[]> = {
  Case: [idField, text('Subject'), lookup('Approver__c', ['User'])],
  Contact: [idField, text('LastName'), text('Email', 'email')],
  EmailMessage: [
    idField,
    text('Subject'),
    text('FromAddress', 'email'),
    text('ToAddress', 'textarea'),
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
      FromAddress: 'help@example.com',
      ToAddress: 'kim@example.com',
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
  } = {},
) {
  const { tables = source(), drawn = graph(), options = {}, target = new EmailTarget() } = over;
  const events: ForgeProgressEvent[] = [];
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [idField]),
    queryRecords: vi.fn(async (org: string, soql: string) =>
      org === 'src' ? selectRows(tables, soql) : target.query(soql),
    ),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      target.insert(object, rows),
    ),
  } satisfies ForgeExecutorDeps;
  const summary = await new ForgeExecutor(deps).execute(
    drawn,
    'src',
    'tgt',
    (event) => events.push(event),
    { rootRecordId: CASE, rootObjectApiName: 'Case', ...options },
  );
  const line = events.filter((e) => e.objectName === 'EmailMessageRelation').at(-1)?.message ?? '';
  return { summary, target, line };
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
      // The email went to an address the target has no relation of: it goes with the contact's.
      { EmailMessageId: email, RelationId: lee, RelationType: 'CcAddress' },
    ]);
    expect(target.tied()).toEqual([`CcAddress ${lee}`, `ToAddress ${kim}`]);
    // One relation more than its addresses make: the one that tells of nobody by address.
    expect(target.tables['EmailMessageRelation']).toHaveLength(3);
    expect(summary.failedCount).toBe(0);
    expect(line).toContain('2 succeeded, 0 failed, 2 email relations left out');
  });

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
    // The same three as when the first ending goes in.
    expect(target.tables['EmailMessageRelation']).toHaveLength(3);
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

  describe('one of whose contacts has no address, and the email holds none for it', () => {
    /** Lee is in copy with no address of her own; the email's own list has Kim's alone. */
    const withoutAddress = (): Record<string, FakeRow[]> => {
      const tables = source();
      tables['Contact'][1]['Email'] = null;
      return tables;
    };

    it('does not send hers for want of an address, says how to get it, and ties the others', async () => {
      const tables = withoutAddress();
      const { summary, target, line } = await run({ tables });

      const [kim] = target.tables['Contact'].map((row) => row['Id']);
      expect(target.tied()).toEqual([`ToAddress ${kim}`]);
      expect(target.sent['EmailMessageRelation']).toHaveLength(1);
      expect(summary.failedCount).toBe(0);
      expect(line).toContain('1 succeeded, 0 failed');
      expect(line).toContain(
        '1 email relation not written: in the target, neither the email nor the contact, lead or ' +
          'user named holds an address for it — give that record an email address, in the source ' +
          'when the run copies it, then run again',
      );
      // It is in the target under no form: the platform writes one for each address of the email.
      expect(
        target.tables['EmailMessageRelation'].map(({ RelationType }) => RelationType).sort(),
      ).toEqual(['FromAddress', 'ToAddress']);
      expect(
        summary.errors
          .filter(({ objectApiName }) => objectApiName === 'EmailMessageRelation')
          .flatMap(({ samples }) => samples.map(({ recordSummary }) => recordSummary)),
      ).toEqual(['RelationId empty (2 records)', 'RelationId with no address (1 record)']);
      // Out of what the run says it clones of them, as the others left out are.
      expect(
        summary.readByObject.find(({ objectApiName }) => objectApiName === 'EmailMessageRelation'),
      ).toEqual({ objectApiName: 'EmailMessageRelation', read: 1 });

      // The way out it names: she is given an address in the source, and the clone runs again.
      tables['Contact'][1]['Email'] = 'lee@example.com';
      const again = await run({ tables });

      const [, lee] = again.target.tables['Contact'].map((row) => row['Id']);
      expect(again.target.tied()).toContain(`CcAddress ${lee}`);
      expect(again.line).not.toContain('not written');
    });

    it('has hers alone refused when the target does not say who has one', async () => {
      const target = new AddressesUnread();

      const { summary, line } = await run({ tables: withoutAddress(), target });

      const [kim] = target.tables['Contact'].map((row) => row['Id']);
      expect(target.tied()).toEqual([`ToAddress ${kim}`]);
      // Together, then each on its own.
      expect(target.sent['EmailMessageRelation']).toHaveLength(2 + 1 + 1);
      expect(line).toContain('1 succeeded, 1 failed');
      expect(summary.failedCount).toBe(1);
      expect(summary.callsSentAgain).toEqual([{ why: 'address', calls: 2 }]);
    });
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

  it('ties no email to a user the run finds no match of', async () => {
    const tables = source();
    tables['EmailMessageRelation'].push(relation(5, 'FromAddress', AGENT, 'agent@example.com'));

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
    tables['EmailMessageRelation'].push(relation(5, 'FromAddress', AGENT, 'agent@example.com'));
    const target = new EmailTarget();
    target.tables['User'] = [{ Id: AGENT, Email: 'agent@example.com' }];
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
    // The two contacts, the user, the relations of the email, and the user's
    // address; then the dates of the three objects, a relation's in three reads.
    expect(asked).toBe(4 + 2 + 3);
    // And at most the contacts' addresses, had the target held one of them.
    expect(told?.writeReads).toBe(asked + 1);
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
