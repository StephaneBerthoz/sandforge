import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  forgeRunCreatedRecords,
  forgeRunLinkedKept,
  type ForgeGraph,
  type ForgeGraphEdge,
  type ForgeGraphNode,
} from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { workedIn } from '../../test/datedTargetOrg.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { EmailTarget } from '../../test/emailTarget.js';
import { served, type Served } from '../../test/emailTargetServed.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import {
  CASE,
  KIM,
  LEE,
  REFUSES_THE_FIRST,
  TASK_OF_KIM,
  TASK_OF_LEE,
  TYPED,
  TYPED_HERE,
  emailOfAPerson,
  emailsOfTheirTasks,
  tasksHeld,
  tasksNamed,
  theirTasks,
  tiedEmail,
} from '../../test/tiedEmail.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The clone of a case whose email is tied to two contacts, each with its task.
 * Run for real, Salesforce deleted the first contact's as it tied the email,
 * with what a person had typed on it, and the second's stood there twice.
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
const lookup = (name: string, targets: string[], over: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: true,
  referenceTo: targets,
  nillable: true,
  ...over,
});
const fixed = { updateable: false };

const ACCOUNT = '001SRC000000001AAA';

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, text('Name')],
  Case: [idField, text('Subject')],
  Contact: [idField, text('LastName'), text('Email', 'email')],
  EmailMessage: [
    idField,
    text('Subject'),
    text('FromAddress', 'email'),
    text('ToAddress', 'textarea'),
    text('CcAddress', 'textarea'),
    lookup('ParentId', ['Case'], fixed),
    lookup('RelatedToId', ['Account', 'Case']),
    lookup('ActivityId', ['Task'], fixed),
  ],
  EmailMessageRelation: [
    idField,
    lookup('EmailMessageId', ['EmailMessage'], { ...fixed, nillable: false }),
    lookup('RelationId', ['Contact', 'Lead', 'User']),
    text('RelationType'),
    text('RelationAddress'),
  ],
  Task: [
    idField,
    { ...text('TaskSubtype'), ...fixed },
    text('Subject'),
    text('Description', 'textarea'),
    text('Status'),
    lookup('WhoId', ['Contact', 'Lead']),
    lookup('WhatId', ['Account', 'Case']),
  ],
};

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

/** The tasks before the emails, as the lookup of the one at the other would have them. */
const graph = (...without: string[]): ForgeGraph => ({
  nodes: ['Account', 'Case', 'Contact', 'Task', 'EmailMessage', 'EmailMessageRelation']
    .filter((object) => !without.includes(object))
    .map((object, level) => node(object, level)),
  edges: [
    edge('Account', 'EmailMessage'),
    edge('Case', 'EmailMessage'),
    edge('Account', 'Task'),
    edge('Case', 'Task'),
    edge('Contact', 'Task'),
    edge('Task', 'EmailMessage'),
    edge('EmailMessage', 'EmailMessageRelation', true),
    edge('Contact', 'EmailMessageRelation'),
  ].filter((each) => !without.includes(each.sourceObject) && !without.includes(each.targetObject)),
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
});

/** The same email, on an account instead of the case. */
function onAnAccount(): Record<string, FakeRow[]> {
  const tables = tiedEmail();
  tables['Account'] = [{ Id: ACCOUNT, Name: 'Acme' }];
  tables['Case'] = [];
  delete tables['EmailMessage'][0]['ParentId'];
  tables['EmailMessage'][0]['RelatedToId'] = ACCOUNT;
  for (const task of tables['Task']) task['WhatId'] = ACCOUNT;
  return tables;
}

/** The tasks the source holds, as {@link tasksHeld} says them. */
const AS_THE_SOURCE = [
  `Kim: ${TYPED.Status}, ${TYPED.Description}`,
  'Lee: Completed, To: kim@example.com\nCC: lee@example.com',
];

interface Over {
  tables?: Record<string, FakeRow[]>;
  drawn?: ForgeGraph;
  options?: Partial<ExecuteOptions>;
  target?: EmailTarget;
  fields?: Record<string, FieldInfo[]>;
  /** Told once the target answered an insert of an object: a cancel. */
  stopsAfter?: string;
  /** Whether the run is given nothing to delete with. */
  keeps?: boolean;
  /** The target reached through a connection of the product. */
  org?: Served;
  /** What someone types on a task of the target once the run has looked at it. */
  typed?: Record<string, unknown>;
}

/** The run of `graph` from a source of `tables`: what the target holds, and what was said. */
async function run(over: Over = {}) {
  const { tables = tiedEmail(), drawn = graph(), options = {}, target = new EmailTarget() } = over;
  const events: ForgeProgressEvent[] = [];
  const asked = { told: undefined as ForgeWriteBoundary | undefined, after: 0 };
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
    describeFields: vi.fn(
      async (_org: string, object: string) => (over.fields ?? FIELDS)[object] ?? [idField],
    ),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') return read(soql);
      if (asked.told) asked.after++;
      return target.query(soql);
    }),
    queryPages: async function* (org: string, soql: string) {
      if (org !== 'src' && asked.told) asked.after++;
      yield org === 'src' ? read(soql) : target.query(soql);
    },
    countRecords: vi.fn(async (_org: string, soql: string) => read(soql).length),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) => {
      const answers = await (over.org ?? target).insert(object, rows);
      if (object === over.stopsAfter) executor.abort();
      return answers;
    }),
    updateRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      target.update(object, rows),
    ),
    readFileBody: vi.fn(async () => Buffer.from('Hello').toString('base64')),
    insertFile: vi.fn(
      async (_org: string, object: string, record: Record<string, unknown>) =>
        target.insert(object, [record])[0],
    ),
    remainingFileStorageMB: vi.fn(async () => 100),
    ...(over.keeps
      ? {}
      : { deleteRecords: vi.fn(async (_org, _object, ids) => target.remove(ids)) }),
  } satisfies ForgeExecutorDeps;
  const org = workedIn({ deps, rowsOf: (object) => target.tables[object] ?? [] });
  const { typed } = over;
  const typedOn: string[] = [];
  org.meanwhile.read = (soql) => {
    const task = target.tables['Task'].find((row) => / FROM Task /.test(soql) && row['Id']);
    if (!typed || !task || typedOn.length > 0) return;
    typedOn.push(String(task['Id']));
    org.edit('Task', typedOn[0], typed);
  };
  const executor = new ForgeExecutor(typed ? org.deps : deps);
  const summary = await executor.execute(drawn, 'src', 'tgt', (event) => events.push(event), {
    ...(options.stream ? {} : { rootRecordId: CASE, rootObjectApiName: 'Case' }),
    ...options,
    beforeWrite: async (boundary) => {
      asked.told = boundary;
      return undefined;
    },
  });
  const line = (object: string): string =>
    events.filter((e) => e.objectName === object).at(-1)?.message ?? '';
  return { summary, target, line, asked, typedOn };
}

const saidOf = ({ errors }: Awaited<ReturnType<typeof run>>['summary']): string =>
  errors.flatMap(({ samples }) => samples.flatMap(({ messages }) => messages)).join(' ');

describe('the tasks of an email a clone ties to its contacts', () => {
  it.each([
    ['on a case', tiedEmail],
    ['on an account', onAnAccount],
  ])('are two for the two of the source, with its words, the email %s', async (_, tables) => {
    const source = tables();
    const { summary, target, line } = await run({
      tables: source,
      options: source['Case'].length > 0 ? {} : { stream: { everything: true } },
    });

    expect(target.order.slice(-2)).toEqual(['EmailMessage', 'EmailMessageRelation']);
    expect(target.tied()).toHaveLength(2);
    expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
    // Of the tasks Salesforce deleted, none is the run's.
    expect(target.sent['Task']).toBeUndefined();
    expect(summary.failedCount).toBe(0);
    expect(line('Task')).toContain(
      "2 written by the platform with their email, 2 given the source's fields they lacked",
    );
  });

  it('keep what someone typed on one since the platform wrote it, and the run names it', async () => {
    const { summary, target, typedOn } = await run({ typed: { Description: 'Handled by phone' } });

    const task = target.tables['Task'].find(({ Id: id }) => id === typedOn[0]);
    expect(task).toMatchObject({ Description: 'Handled by phone' });
    expect(summary.errors.flatMap(({ valuesSetSince }) => valuesSetSince ?? [])).toContainEqual({
      objectApiName: 'Task',
      field: 'Description',
      count: 1,
      recordIds: typedOn,
    });
    expect(summary.failedCount).toBe(0);
  });

  it('are the two of the source in a clone of whole tables, read page by page', async () => {
    const { summary, target, line } = await run({ options: { stream: { everything: true } } });

    expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
    expect(target.sent['Task']).toBeUndefined();
    expect(summary.failedCount).toBe(0);
    expect(line('Task')).toContain('2 written by the platform with their email');
  });

  it('are in what a removal of the run deletes, each of its own, and in the count of none it created', async () => {
    const { summary, target } = await run();

    expect(summary.withTheirRecordSourceIds?.sort()).toEqual([TASK_OF_KIM, TASK_OF_LEE]);
    expect(summary.linkedCount).toBe(2);
    expect(summary.successCount).toBe(6);
    const entry = {
      idRemapTable: summary.remapTable,
      idRemapExisting: summary.existingSourceIds,
      idRemapCreated: summary.createdByObject,
      idRemapWithTheirRecord: summary.withTheirRecordSourceIds,
    };
    // Salesforce says it deletes the one the email names with it, and of the others nothing.
    const [first] = forgeRunCreatedRecords(entry);
    expect(first.objectApiName).toBe('Task');
    expect(first.ids.sort()).toEqual(target.tables['Task'].map(({ Id }) => Id).sort());
    expect(forgeRunLinkedKept(entry)).toEqual([]);
  });

  it('get the files that hang on those of the source', async () => {
    const tables = tiedEmail();
    tables['Attachment'] = [
      {
        Id: '00PSRC000000001AAA',
        ParentId: TASK_OF_LEE,
        Name: 'note.txt',
        ContentType: 'text/plain',
        BodyLength: 5,
        IsPrivate: false,
      },
    ];

    const { target, summary } = await run({ tables, options: { files: { maxFileBytes: 1_000 } } });

    const ofLee = target.tables['Task'].find(({ WhoId }) => WhoId === summary.remapTable[LEE]);
    expect(target.sent['Attachment']).toEqual([
      expect.objectContaining({ Name: 'note.txt', ParentId: ofLee?.Id }),
    ]);
  });

  it('are announced by a dry run as the run writes them, which updates nothing', async () => {
    const { summary, target, line } = await run({ options: { dryRun: true } });

    expect(target.sent).toEqual({});
    expect(target.updated).toEqual({});
    expect(line('Task')).toContain('2 would be written by the platform with their email');
    expect(summary.failedCount).toBe(0);
  });

  it('are asked for and updated in the requests the gate announced', async () => {
    const { asked, target } = await run();

    // One call gives the two their fields.
    expect(target.updated['Task']).toHaveLength(2);
    // At most: it counts the addresses of whom the relations name, which these
    // hold already, and the clock of a target which tells none here.
    expect(asked.told?.writeReads).toBe(asked.after + 1 + 1 + 1);
  });

  it.each(['EmailMessage', 'EmailMessageRelation'])(
    'are two in a clone taken up that stopped as the target answered its %s',
    async (stopsAfter) => {
      const target = new EmailTarget();
      const journal = memoryRunFile(
        `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: new Date().toISOString() } })}\n`,
      );
      const whole = (): Partial<ExecuteOptions> => ({
        stream: { everything: true, store: ForgeRunStore.open(journal) },
      });
      await expect(run({ target, options: whole(), stopsAfter })).rejects.toThrow(/aborted/);
      expect(target.sent['Task']).toBeUndefined();

      const { summary } = await run({ target, options: whole() });

      expect(target.tied()).toHaveLength(2);
      expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
      expect(target.sent['Task']).toBeUndefined();
      expect(target.tables['EmailMessage']).toHaveLength(1);
      expect(summary.failedCount).toBe(0);
    },
  );

  it('are two, tied to their contacts, when the graph stopped at the email', async () => {
    // As a discovery one level deep from the case draws it: run for real, the
    // email went in tied to nobody, and nothing said so.
    const drawn = graph('EmailMessageRelation');

    const { summary, target, line } = await run({ drawn });
    const simulated = await run({ drawn, options: { dryRun: true } });

    expect(target.tied()).toHaveLength(2);
    expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
    expect(summary.failedCount).toBe(0);
    expect(line('EmailMessageRelation')).toContain('2 succeeded, 0 failed');
    expect(simulated.line('EmailMessageRelation')).toContain('2 would be inserted, 0 failed');
  });

  it('go in as any others when the relations are left out of the run', async () => {
    const { target, summary } = await run({
      options: { excludedObjects: ['EmailMessageRelation'] },
    });

    // The email on a case names its task, which nothing deletes.
    expect(target.order.slice(-2)).toEqual(['Task', 'EmailMessage']);
    expect(target.deleted).toEqual([]);
    expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
    expect(target.tables['EmailMessage'][0]['ActivityId']).toBeDefined();
    expect(summary.failedCount).toBe(0);
  });

  it('go in as any others when the target ties the email to nobody', async () => {
    const { target } = await run({ drawn: graph('Contact') });

    expect(target.tied()).toEqual([]);
    expect(target.order.slice(-2)).toEqual(['Task', 'EmailMessage']);
    expect(target.tables['Task'].map((task) => task['Status'])).toEqual([
      TYPED.Status,
      'Completed',
    ]);
  });

  it.each([
    ['of a case', {}],
    ['of whole tables', { stream: { everything: true as const } }],
  ])(
    'go in as any others, the email naming its own, when a clone %s leaves out the addresses it went to',
    async (_, over) => {
      // Tied to nobody, for want of them, the email went in without its task.
      const fieldExclusions = { EmailMessage: ['ToAddress', 'CcAddress'] };
      const { target, summary } = await run({ options: { ...over, fieldExclusions } });

      expect(target.tied()).toEqual([]);
      expect(target.order.slice(-2)).toEqual(['Task', 'EmailMessage']);
      expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
      expect(target.tables['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
      expect(saidOf(summary)).not.toContain('ActivityId');
      expect(saidOf(summary)).toContain('the email in the target does not hold the address');
      expect(summary.failedCount).toBe(0);
    },
  );

  it('are the platform’s but that of the contact whose address is left out, in a dry run as in its run', async () => {
    const options = { fieldExclusions: { EmailMessage: ['ToAddress'] } };
    const { target, line, summary } = await run({ options });
    const dry = await run({ options: { ...options, dryRun: true } });

    expect(target.tied()).toHaveLength(1);
    expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
    expect(target.sent['Task']).toHaveLength(1);
    expect(saidOf(summary)).not.toContain('ActivityId');
    const written = '1 written by the platform with their email';
    expect([line('Task'), dry.line('Task')]).toEqual([
      expect.stringContaining(written),
      expect.stringContaining('1 would be written by the platform with their email'),
    ]);
  });

  it.each<[string, Partial<ExecuteOptions>, string[]]>([
    ['from its case, the target holding none of their ids', {}, []],
    ['from its case, the target holding its own under their ids', {}, [KIM, LEE]],
    ['of whole tables, the target holding none', { stream: { everything: true } }, []],
    ['of whole tables, the target holding its own', { stream: { everything: true } }, [KIM, LEE]],
  ])(
    'go in before the email, which names one, when its contacts were refused: a clone %s',
    async (_, options, held) => {
      // Taken for one to be tied to the target's own, the email went in before
      // its task and never named it, its relations left untied.
      const target = new EmailTarget();
      target.tables['Contact'].push(...held.map((Id) => ({ Id, LastName: 'Other' })));
      const insert = target.insert.bind(target);
      target.insert = (object, rows) =>
        object === 'Contact'
          ? rows.map(() => ({ id: '', success: false, errors: ['DUPLICATES_DETECTED: Use one'] }))
          : insert(object, rows);

      const { summary } = await run({ target, options });

      expect(target.order).toEqual(['Case', 'Task', 'EmailMessage']);
      expect(target.sent['EmailMessage']).toEqual([
        expect.objectContaining({ ActivityId: summary.remapTable[TASK_OF_KIM] }),
      ]);
      expect(target.tied()).toEqual([]);
      expect(saidOf(summary)).not.toContain('ActivityId');
    },
  );

  describe('its email tied to a user alone', () => {
    const AGENT = '005SRC000000001AAA';
    const tables = (): Record<string, FakeRow[]> => {
      const source = tiedEmail();
      source['EmailMessageRelation'] = [
        { ...source['EmailMessageRelation'][0], RelationId: AGENT },
      ];
      source['Task'] = [{ ...source['Task'][0], WhoId: null }];
      return source;
    };
    const holding = (rewritesForUsers: boolean): EmailTarget => {
      const target = new EmailTarget();
      target.tables['User'] = [{ Id: AGENT }];
      target.rewritesForUsers = rewritesForUsers;
      return target;
    };

    it('is there once with its words, were Salesforce to write it again', async () => {
      const { target, summary } = await run({ tables: tables(), target: holding(true) });

      expect(target.tied()).toEqual([`FromAddress ${AGENT}`]);
      expect(target.deleted).toEqual([]);
      expect(tasksHeld(target)).toEqual([`nobody: ${TYPED.Status}, ${TYPED.Description}`]);
      expect(summary.failedCount).toBe(0);
    });

    it('is there once were it not to, the email said left without it, in a dry run as in its run', async () => {
      const said = [];
      for (const dryRun of [false, true]) {
        const { target, summary } = await run({
          tables: tables(),
          target: holding(false),
          options: { dryRun },
        });
        if (!dryRun) {
          expect(target.tied()).toEqual([`FromAddress ${AGENT}`]);
          expect(tasksHeld(target)).toEqual([`nobody: ${TYPED.Status}, ${TYPED.Description}`]);
        }
        said.push(saidOf(summary));
      }
      for (const words of said) expect(words).toContain("Lookup 'ActivityId' left empty");
    });
  });

  it('go in beside the platform’s when it made none for them', async () => {
    const tables = tiedEmail();
    const CALL = '00TSRC000000003AAA';
    tables['Task'].push({
      Id: CALL,
      TaskSubtype: 'Call',
      WhoId: KIM,
      WhatId: CASE,
      Subject: 'Email: Re: broken',
      Description: 'By phone',
      Status: 'Completed',
    });
    // Lee has a copy of the email, and the source two tasks of it for Lee.
    tables['Task'].push({ ...tables['Task'][1], Id: '00TSRC000000004AAA', Status: 'Deferred' });

    const { target, summary } = await run({ tables });

    expect(target.sent['Task'].map(({ Status }) => Status).sort()).toEqual([
      'Completed',
      'Deferred',
    ]);
    expect(tasksHeld(target)).toEqual(
      [
        ...AS_THE_SOURCE,
        'Kim: Completed, By phone',
        'Lee: Deferred, To: kim@example.com\nCC: lee@example.com',
      ].sort(),
    );
    expect(summary.failedCount).toBe(0);
  });

  it('are named when the target refuses them a field, and keep the others', async () => {
    const target = new EmailTarget();
    const update = target.update.bind(target);
    target.update = (object, rows) =>
      rows.flatMap((row) =>
        'Status' in row
          ? [
              {
                id: String(row['Id']),
                success: false,
                errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: An email is done'],
                errorDetails: [
                  {
                    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                    message: 'An email is done',
                    fields: ['Status'],
                  },
                ],
              },
            ]
          : update(object, [row]),
      );

    const { summary } = await run({ target });

    expect(tasksHeld(target)[0]).toBe(`Kim: Completed, ${TYPED.Description}`);
    expect(saidOf(summary)).toContain('1 linked without Status');
    expect(saidOf(summary)).toContain('An email is done');
  });

  it.each([
    ['on a case', tiedEmail],
    ['on an account', onAnAccount],
  ])(
    'are two still once a Retry writes the relations the target refused, the email %s',
    async (_, tables) => {
      const source = tables();
      const whole = source['Case'].length > 0 ? {} : { stream: { everything: true as const } };
      const target = new EmailTarget();
      const insert = target.insert.bind(target);
      target.insert = (object, rows) =>
        object === 'EmailMessageRelation'
          ? rows.map(() => ({ id: '', success: false, errors: ['UNKNOWN_EXCEPTION: Try again'] }))
          : insert(object, rows);
      const first = await run({ tables: source, options: whole, target });
      expect(target.tied()).toEqual([]);
      target.insert = insert;

      const { summary, asked } = await run({
        tables: source,
        target,
        options: {
          ...whole,
          writtenBefore: first.summary.remapTable,
          retried: { lookupsFilledIn: true },
        },
      });

      expect(target.tied()).toHaveLength(2);
      expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
      expect(summary.failedCount).toBe(0);
      // Salesforce deleted the one it had written with the email on an account.
      const twice = source['Case'].length > 0 ? 2 : 1;
      expect(target.removed).toHaveLength(twice);
      expect(saidOf(summary)).toContain(
        `${twice} deleted: the run retried had written them already.`,
      );
      // The gate announced the most it could ask: nothing was given nor made again here,
      // nor read before it was, and who changed the tasks it deletes is asked where the
      // org is reached.
      if (source['Case'].length > 0) {
        const more = (asked.told?.writeReads ?? 0) - asked.after;
        expect(more).toBeGreaterThanOrEqual(0);
        expect(more).toBeLessThanOrEqual(16);
      }
    },
  );

  it('are two still once a Retry ties the email to the one of its contacts the target refused', async () => {
    const target = new EmailTarget();
    const insert = target.insert.bind(target);
    target.insert = (object, rows) =>
      rows.flatMap((row) =>
        object === 'EmailMessageRelation' && row['RelationType'] === 'CcAddress'
          ? [{ id: '', success: false, errors: ['UNKNOWN_EXCEPTION: Try again'] }]
          : insert(object, [row]),
      );
    const first = await run({ target });
    expect(target.tied()).toHaveLength(1);
    target.insert = insert;

    // Tied to Lee, the email loses the task it names, Kim's, with its words.
    const { asked } = await run({
      target,
      options: { writtenBefore: first.summary.remapTable, retried: {} },
    });

    expect(target.tied()).toHaveLength(2);
    expect(target.deleted).toHaveLength(1);
    expect(tasksHeld(target)).toEqual(AS_THE_SOURCE);
    expect(asked.after).toBeLessThanOrEqual(asked.told?.writeReads ?? 0);
  });

  it('are said to stand twice after such a Retry when the target keeps Salesforce’s', async () => {
    const target = new EmailTarget();
    const insert = target.insert.bind(target);
    target.insert = (object, rows) =>
      object === 'EmailMessageRelation'
        ? rows.map(() => ({ id: '', success: false, errors: ['UNKNOWN_EXCEPTION: Try again'] }))
        : insert(object, rows);
    const first = await run({ target });
    target.insert = insert;

    const { summary } = await run({
      target,
      keeps: true,
      options: { writtenBefore: first.summary.remapTable, retried: {} },
    });

    expect(target.tables['Task']).toHaveLength(4);
    expect(saidOf(summary)).toMatch(
      /2 stand beside those the run retried wrote, for you to delete \(00T\w{15}, 00T\w{15}\)/,
    );
  });

  describe('beside those of an email a person sent to the same contacts', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** The tasks of `theirs` as the target holds them now. */
    const now = (target: EmailTarget, theirs: readonly FakeRow[]): unknown[] =>
      theirs.map(({ Id }) => target.tables['Task'].find((task) => task['Id'] === Id));

    it('leave the person’s as they are, sent from the cloned case as the clone runs', async () => {
      const target = new EmailTarget();
      const people = tiedEmail()['Contact'];
      target.tables['Contact'].push(...people);
      const insert = target.insert.bind(target);
      let theirs: FakeRow[] = [];
      // Once the case is there, and before the clone's own email is.
      target.insert = (object, rows) => {
        const answers = insert(object, rows);
        if (object === 'Case') {
          theirs = emailOfAPerson(target, {
            to: LEE,
            cc: KIM,
            on: answers[0].id,
            at: new Date(Date.now() + 5_000),
          });
        }
        return answers;
      };

      const { summary } = await run({
        drawn: graph('Contact'),
        options: { referenceFallback: 'keep' },
        target,
      });

      expect(now(target, theirs)).toEqual(theirs);
      expect(tasksHeld(target)).toEqual(
        [...AS_THE_SOURCE, `Kim: ${TYPED_HERE}`, `Lee: ${TYPED_HERE}`].sort(),
      );
      const listed = Object.values(summary.remapTable);
      for (const { Id } of theirs) expect(listed).not.toContain(Id);
    });

    it('go in as any others when the Retry of a task the target refused finds the person’s alone', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-02T08:00:00Z') });
      // The email is tied to nobody: Salesforce writes no task for it.
      const tables = tiedEmail();
      tables['EmailMessageRelation'] = [];
      const target = new EmailTarget();
      const insert = target.insert.bind(target);
      target.insert = (object, rows) =>
        rows.flatMap((row) =>
          object === 'Task' && row['Status'] === TYPED.Status
            ? [{ id: '', success: false, errors: ['UNKNOWN_EXCEPTION: Try again'] }]
            : insert(object, [row]),
        );
      const first = await run({ tables, target });
      expect(first.summary.remapTable[TASK_OF_KIM]).toBeUndefined();
      target.insert = insert;
      const [kim, lee] = target.tables['Contact'];
      const theirs = emailOfAPerson(target, {
        to: kim['Id'],
        cc: lee['Id'],
        on: target.tables['Case'][0]['Id'],
        at: new Date('2026-03-03T08:00:00Z'),
      });
      vi.setSystemTime(new Date('2026-03-03T09:00:00Z'));

      const { summary } = await run({
        tables,
        target,
        options: {
          writtenBefore: first.summary.remapTable,
          retried: { wroteFrom: '2026-03-02T08:00:00.000Z' },
        },
      });

      expect(now(target, theirs)).toEqual(theirs);
      expect(tasksHeld(target)).toContain(`Kim: ${TYPED.Status}, ${TYPED.Description}`);
      expect(theirs.map(({ Id }) => Id)).not.toContain(summary.remapTable[TASK_OF_KIM]);
    });
  });
});

describe('the tasks of emails tied to nobody, of which the target refuses one', () => {
  let org: Served | undefined;
  afterEach(() => org?.close());

  it('are those the clone wrote still, each named by its email', async () => {
    const target = new EmailTarget();
    target.rule = REFUSES_THE_FIRST;
    org = await served(target);

    const { summary } = await run({ tables: emailsOfTheirTasks(6), target, org });

    expect(tasksNamed(target)).toEqual(theirTasks(6));
    expect(target.deleted).toEqual([]);
    // Every task the run holds as its own is in the target, the refused email's too.
    const theirs = Object.values(summary.remapTable).filter((id) => id.startsWith('00T'));
    expect(theirs.sort()).toEqual(target.tables['Task'].map(({ Id }) => Id).sort());
    expect(summary.failedCount).toBe(1);
    expect(saidOf(summary)).toContain('No copy here');
  });
});
