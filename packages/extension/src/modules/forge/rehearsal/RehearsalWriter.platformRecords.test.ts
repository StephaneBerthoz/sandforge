import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { canonicalRecordId } from '../../../core/common/existingRecordMatch.js';
import { ForgeExecutor } from '../ForgeExecutor.js';
import type { ExecutionSummary, FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import { EmailTarget, type Inserted } from '../../../test/emailTarget.js';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import { CASE, KIM, LEE, tiedEmail } from '../../../test/tiedEmail.js';
import type { CompositeRequestBody } from './compositeCalls.js';
import { rehearse } from './rehearse.js';
import { RehearsalWriter, rehearsalExecutorDeps } from './RehearsalWriter.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What the platform writes itself with the records of a run, the run reads
 * back and links to rather than send a second time. A rehearsal, which wrote
 * nothing, read back nothing: it sent the target the direct relation of each
 * contact, the target refused it as a duplicate, and the rehearsal announced
 * refused what no run sends.
 */

type Sent = Record<string, unknown>;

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
  type: 'reference',
  queryable: true,
  createable: true,
  updateable: true,
  isReference: true,
  referenceTo: targets,
  nillable: true,
  ...over,
});
const fixed = { updateable: false };

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, text('Name'), lookup('ParentId', ['Account'])],
  Case: [idField, text('Subject')],
  Contact: [
    idField,
    text('LastName'),
    text('Email', 'email'),
    text('Badge__c'),
    lookup('AccountId', ['Account']),
  ],
  AccountContactRelation: [
    idField,
    lookup('AccountId', ['Account'], { nillable: false }),
    lookup('ContactId', ['Contact'], { nillable: false }),
    text('Roles', 'multipicklist'),
    text('IsActive', 'boolean'),
    { ...text('IsDirect', 'boolean'), createable: false, updateable: false },
  ],
  Task: [
    idField,
    { ...text('TaskSubtype'), ...fixed },
    text('Subject'),
    text('Status'),
    lookup('WhoId', ['Contact', 'Lead']),
    lookup('WhatId', ['Account', 'Case']),
  ],
  TaskRelation: [
    idField,
    lookup('TaskId', ['Task'], { nillable: false }),
    lookup('RelationId', ['Contact', 'Lead', 'Account', 'Case']),
    { ...text('IsWhat', 'boolean'), createable: false, updateable: false },
  ],
  Event: [
    idField,
    text('Subject'),
    lookup('WhoId', ['Contact', 'Lead']),
    lookup('WhatId', ['Account', 'Case']),
  ],
  CaseComment: [
    idField,
    text('CommentBody'),
    lookup('ParentId', ['Case'], { ...fixed, nillable: false }),
  ],
  FeedItem: [
    idField,
    text('Type', 'picklist'),
    text('Body', 'textarea'),
    lookup('ParentId', ['Case', 'Task', 'Event'], { ...fixed, nillable: false }),
  ],
  FeedComment: [
    idField,
    text('CommentBody'),
    lookup('FeedItemId', ['FeedItem'], { ...fixed, nillable: false }),
  ],
  EventRelation: [
    idField,
    lookup('EventId', ['Event'], { nillable: false }),
    lookup('RelationId', ['Contact', 'Lead', 'User']),
    text('IsInvitee', 'boolean'),
    { ...text('IsWhat', 'boolean'), createable: false, updateable: false },
  ],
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
  Opportunity: [idField, text('Name'), lookup('SyncedQuoteId', ['Quote'])],
  Quote: [idField, text('Name'), lookup('OpportunityId', ['Opportunity'], { nillable: false })],
  OpportunityLineItem: [
    idField,
    lookup('OpportunityId', ['Opportunity'], { nillable: false }),
    text('Quantity'),
  ],
  QuoteLineItem: [
    idField,
    lookup('QuoteId', ['Quote'], { nillable: false }),
    lookup('OpportunityLineItemId', ['OpportunityLineItem']),
    text('Quantity'),
    text('Engraving__c'),
  ],
  Line_Note__c: [idField, text('Name'), lookup('Line__c', ['QuoteLineItem'], { nillable: false })],
};

const PREFIX: Record<string, string> = {
  Account: '001',
  Contact: '003',
  Case: '500',
  Task: '00T',
  Event: '00U',
  EmailMessage: '02s',
  Opportunity: '006',
  Quote: '0Q0',
  OpportunityLineItem: '00k',
  QuoteLineItem: '0QL',
  CaseComment: '00a',
  FeedItem: '0D5',
  FeedComment: '0D7',
};

/**
 * {@link EmailTarget} with what an org writes of the other records: the direct
 * relation of a contact with its account, the relation of a task and of an
 * event with its who, the line of a quote of each product of the opportunity
 * that syncs with it. A direct relation sent beside its own is refused, and so
 * is a contact whose badge the target holds.
 *
 * One that `follows` its cases posts to a feed the creation of each, and of
 * each task and event of one, and an email and a comment put under one; and it
 * refuses any post under an event, as an org does.
 */
class WritingTarget extends EmailTarget {
  constructor(private readonly follows = false) {
    super();
  }

  override insert(objectApiName: string, rows: readonly Sent[]): Inserted[] {
    if (objectApiName === 'AccountContactRelation') {
      const held = this.tables[objectApiName] ?? [];
      const twice = rows.map((row) =>
        held.some(
          (each) =>
            each['AccountId'] === row['AccountId'] && each['ContactId'] === row['ContactId'],
        ),
      );
      const taken = super.insert(objectApiName, rows);
      return taken.map((answer, at) =>
        twice[at]
          ? {
              id: '',
              success: false,
              errors: [
                'DUPLICATE_VALUE: This contact already has a relationship with this account.',
              ],
            }
          : answer,
      );
    }
    const answers = super.insert(objectApiName, rows);
    answers.forEach(({ id, success }, at) => {
      if (!success) return;
      const row = rows[at];
      this.post(objectApiName, id, row);
      if (objectApiName === 'Contact' && row['AccountId']) {
        this.hold('AccountContactRelation', '07k', {
          AccountId: String(row['AccountId']),
          ContactId: id,
          IsDirect: true,
          IsActive: true,
          Roles: null,
        });
      }
      const activity = { Task: 'TaskId', Event: 'EventId' }[objectApiName];
      if (activity && row['WhoId']) {
        this.hold(`${objectApiName}Relation`, '0RT', {
          [activity]: id,
          RelationId: String(row['WhoId']),
          IsWhat: false,
          ...(objectApiName === 'Event' ? { IsInvitee: false } : {}),
        });
      }
      const quote = this.tables['Opportunity']?.find((o) => o['Id'] === row['OpportunityId'])?.[
        'SyncedQuoteId'
      ];
      if (objectApiName === 'OpportunityLineItem' && quote) {
        this.hold('QuoteLineItem', '0QL', {
          QuoteId: quote,
          OpportunityLineItemId: id,
          Quantity: String(row['Quantity']),
          Engraving__c: null,
        });
      }
    });
    return answers;
  }

  private post(objectApiName: string, id: string, row: Sent): void {
    if (!this.follows) return;
    const post = (Type: string, ParentId: unknown): void =>
      this.hold('FeedItem', '0D5', {
        Type,
        ParentId: String(ParentId),
        CreatedDate: new Date().toISOString().replace('Z', '+0000'),
      });
    const ofACase = this.tables['Case'].some((held) => held['Id'] === row['WhatId']);
    if (objectApiName === 'Case' || ofACase) post('CreateRecordEvent', id);
    if (objectApiName === 'EmailMessage') post('EmailMessageEvent', row['ParentId']);
    if (objectApiName === 'CaseComment') post('CaseCommentPost', row['ParentId']);
  }

  protected override add(objectApiName: string, row: Readonly<Sent>): Inserted {
    const holds = (object: string): boolean =>
      this.tables[object]?.some((held) => held['Id'] === row['ParentId']) === true;
    const inNoFeed = holds('Event') || (holds('Case') && !this.follows);
    if (objectApiName === 'FeedItem' && inNoFeed) {
      const statusCode = 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY';
      const message = `${holds('Event') ? 'Event' : 'Case'} is not enabled for feeds`;
      return {
        id: '',
        success: false,
        errors: [`${statusCode}: ${message}`],
        errorDetails: [{ statusCode, message, fields: [] }],
      };
    }
    const held = this.tables[objectApiName]?.find(
      (each) => each['Badge__c'] && each['Badge__c'] === row['Badge__c'],
    );
    if (!held) return super.add(objectApiName, row);
    const statusCode = 'DUPLICATE_VALUE';
    const message = `duplicate value found: Badge__c duplicates value on record with id: ${String(held['Id'])}`;
    return {
      id: '',
      success: false,
      errors: [`${statusCode}: ${message}`],
      errorDetails: [{ statusCode, message, fields: [] }],
    };
  }

  private made = 0;

  private hold(objectApiName: string, prefix: string, row: FakeRow): void {
    const Id = `${prefix}TGTMADE${String(++this.made).padStart(5, '0')}AAA`;
    (this.tables[objectApiName] ??= []).push({ Id, ...row });
  }
}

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

/** A graph of these objects, an edge for each lookup of one at another. */
function graphOf(...objects: string[]): ForgeGraph {
  const edges = objects.flatMap((child) =>
    FIELDS[child].flatMap((f) =>
      (f.referenceTo ?? [])
        .filter((parent) => objects.includes(parent) && parent !== child)
        .map((parent): ForgeGraphEdge => ({
          sourceObject: parent,
          targetObject: child,
          relationshipName: f.name,
          type: 'lookup',
          ...(f.nillable === false ? { required: true } : {}),
        })),
    ),
  );
  return {
    nodes: objects.map(node),
    edges,
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

const HALTED = { body: [{ errorCode: 'PROCESSING_HALTED', message: '' }], httpStatusCode: 400 };

/** What a target answers a call of a rehearsal: its rows, up to the first request that refuses one. */
function answerOf(target: WritingTarget, { compositeRequest }: CompositeRequestBody) {
  const made = new Map<string, Inserted[]>();
  const valueOf = (value: unknown): unknown => {
    const [, request, at] = /^@\{(\w+)\[(\d+)\]\.id\}$/.exec(String(value)) ?? [];
    return request ? made.get(request)?.[Number(at)]?.id : value;
  };
  const answers: unknown[] = compositeRequest.map(() => HALTED);
  for (const [index, { body, referenceId }] of compositeRequest.slice(0, -1).entries()) {
    const { records } = body as { records: Array<Sent & { attributes: { type: string } }> };
    // The rows of each object together, as an org takes a call that mixes some.
    const saved: Inserted[] = [];
    for (const type of new Set(records.map(({ attributes }) => attributes.type))) {
      const places = [...records.keys()].filter((at) => records[at].attributes.type === type);
      const answered = target.insert(
        type,
        places.map((at) =>
          Object.fromEntries(
            Object.entries(records[at])
              .filter(([field]) => field !== 'attributes')
              .map(([field, value]) => [field, valueOf(value)]),
          ),
        ),
      );
      places.forEach((at, k) => (saved[at] = answered[k]));
    }
    made.set(referenceId, saved);
    if (saved.every(({ success }) => success)) continue;
    answers[index] = {
      body: saved.map(({ success, errorDetails: errors }) => ({ success, errors })),
      httpStatusCode: 200,
    };
    return { compositeResponse: answers };
  }
  // Nothing refused: the update that ends the call fails, and takes it all back.
  answers[answers.length - 1] = { body: [{ errorCode: 'NOT_FOUND' }], httpStatusCode: 404 };
  return { compositeResponse: answers };
}

/** The clone of `tables` from a root, by a run, then by a rehearsal of it: what each sends, by object. */
async function runAndRehearsal(
  tables: Record<string, FakeRow[]>,
  graph: ForgeGraph,
  [rootObjectApiName, rootRecordId]: [string, string],
  before: Record<string, FakeRow[]> = {},
  follows = false,
) {
  const held = Object.fromEntries(
    Object.entries(tables).map(([object, rows]) => [
      object,
      rows.map((row): FakeRow => ({ IsDeleted: false, ...row })),
    ]),
  );
  const targetOf = (): WritingTarget => {
    const target = new WritingTarget(follows);
    for (const [object, rows] of Object.entries(before)) {
      (target.tables[object] ??= []).push(...rows.map((row) => ({ ...row })));
    }
    return target;
  };
  const depsOf = (target: WritingTarget): ForgeExecutorDeps => ({
    describeFields: async (_org, object) => FIELDS[object] ?? [idField],
    describeObject: async (_org, object) => ({
      keyPrefix: PREFIX[object] ?? null,
      recordTypes: [],
    }),
    queryRecords: async (org, soql) => {
      if (org === 'src') return selectRows(held, soql);
      try {
        return target.query(soql);
      } catch {
        return [];
      }
    },
    insertRecords: async (_org, object, rows) => target.insert(object, rows),
    updateRecords: async (_org, object, rows) => target.update(object, rows),
  });
  const execute = (deps: ForgeExecutorDeps): Promise<ExecutionSummary> =>
    new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => {}, {
      rootRecordId,
      rootObjectApiName,
    });
  const counted = (rows: ReadonlyArray<{ objectApiName: string }>): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const { objectApiName } of rows) counts[objectApiName] = (counts[objectApiName] ?? 0) + 1;
    return counts;
  };

  const target = targetOf();
  const run = await execute(depsOf(target));
  const ran = counted(
    Object.entries(target.sent).flatMap(([objectApiName, rows]) =>
      rows.map(() => ({ objectApiName })),
    ),
  );
  const untouched = targetOf();
  const reads = depsOf(untouched);
  const keyPrefixOf = async (object: string): Promise<string | null> => PREFIX[object] ?? null;
  const runningUser = async (): Promise<string> => '005TGT000000001AAA';
  const followsFeed = async (object: string): Promise<boolean> => follows && object === 'Case';
  const writer = new RehearsalWriter(keyPrefixOf, runningUser, { followsFeed });
  const rehearsal = await execute(rehearsalExecutorDeps(reads, writer));
  /** What the rehearsal comes to once its calls are answered, each by a target of its own. */
  const verdicts = () =>
    rehearse({
      prepare: async (own) => {
        const summary = await execute(rehearsalExecutorDeps(reads, own));
        return {
          writtenByThePlatform: summary.writtenByThePlatform,
          idRemapTable: summary.remapTable,
        };
      },
      keyPrefixOf,
      runningUser,
      followsFeed,
      composite: async (body) => answerOf(targetOf(), body),
      apiPath: '/services/data/v66.0',
      writeHeaders: {},
      confirm: async () => {},
    });
  expect(untouched.sent).toEqual({});
  return { run, ran, writer, rehearsal, rehearsed: counted(writer.rows), verdicts };
}

const ACCOUNT = '001SRC000000001AAA';
const OPPORTUNITY = '006SRC000000001AAA';

describe('a rehearsal sends the rows a run sends, and none the platform writes itself', () => {
  it('leaves the direct relation of each contact to the platform, and sends the one with another account', async () => {
    const other = '001SRC000000002AAA';
    const { run, ran, rehearsed, rehearsal } = await runAndRehearsal(
      {
        Account: [
          { Id: ACCOUNT, Name: 'Acme', ParentId: other },
          { Id: other, Name: 'Globex' },
        ],
        Contact: [
          { Id: KIM, LastName: 'Kim', AccountId: ACCOUNT },
          { Id: LEE, LastName: 'Lee', AccountId: ACCOUNT },
        ],
        AccountContactRelation: [
          { Id: '07kSRC000000001AAA', AccountId: ACCOUNT, ContactId: KIM, Roles: 'Buyer' },
          { Id: '07kSRC000000002AAA', AccountId: ACCOUNT, ContactId: LEE, Roles: null },
          { Id: '07kSRC000000003AAA', AccountId: other, ContactId: KIM, Roles: 'Influencer' },
        ].map((row) => ({ ...row, IsActive: true, IsDirect: row.AccountId === ACCOUNT })),
      },
      graphOf('Account', 'Contact', 'AccountContactRelation'),
      ['Account', ACCOUNT],
    );

    expect(run.failedCount).toBe(0);
    expect(ran['AccountContactRelation']).toBe(1);
    expect(rehearsed).toEqual(ran);
    // Counted as the run counts them.
    expect(rehearsal.writtenByThePlatform).toEqual([
      { objectApiName: 'AccountContactRelation', rows: 2 },
    ]);
    expect(rehearsal.writtenByThePlatform).toEqual(run.writtenByThePlatform);
  });

  it('leaves the relation of a task and of an event with its who to the platform', async () => {
    const [TASK, EVENT] = ['00TSRC000000009AAA', '00USRC000000009AAA'];
    const { ran, run, rehearsed, rehearsal } = await runAndRehearsal(
      {
        Account: [{ Id: ACCOUNT, Name: 'Acme' }],
        Contact: [
          { Id: KIM, LastName: 'Kim', AccountId: ACCOUNT },
          { Id: LEE, LastName: 'Lee', AccountId: ACCOUNT },
        ],
        Task: [{ Id: TASK, Subject: 'Call', WhoId: KIM, WhatId: ACCOUNT }],
        TaskRelation: [
          { Id: '0RTSRC000000001AAA', TaskId: TASK, RelationId: KIM, IsWhat: false },
          { Id: '0RTSRC000000002AAA', TaskId: TASK, RelationId: LEE, IsWhat: false },
        ],
        Event: [{ Id: EVENT, Subject: 'Meeting', WhoId: LEE }],
        EventRelation: [
          { Id: '0RESRC000000001AAA', EventId: EVENT, RelationId: LEE, IsWhat: false },
          { Id: '0RESRC000000002AAA', EventId: EVENT, RelationId: KIM, IsWhat: false },
        ].map((row) => ({ ...row, IsInvitee: row.RelationId === KIM })),
      },
      graphOf('Account', 'Contact', 'Task', 'TaskRelation', 'Event', 'EventRelation'),
      ['Account', ACCOUNT],
    );

    // The second contact of the task, and the invitee of the event.
    expect(ran).toMatchObject({ TaskRelation: 1, EventRelation: 1 });
    expect(rehearsed).toEqual(ran);
    expect(rehearsal.writtenByThePlatform).toEqual(run.writtenByThePlatform);
  });

  it.each([
    ['on a case', 'Case', CASE],
    ['on an account', 'Account', ACCOUNT],
  ])(
    'leaves the tasks of an email %s, and the relations by address alone, to the platform',
    async (_, root, id) => {
      const tables: Record<string, FakeRow[]> = { ...tiedEmail(), Account: [] };
      if (root === 'Account') {
        tables['Account'] = [{ Id: ACCOUNT, Name: 'Acme' }];
        tables['Case'] = [];
        delete tables['EmailMessage'][0]['ParentId'];
        tables['EmailMessage'][0]['RelatedToId'] = ACCOUNT;
        for (const task of tables['Task']) task['WhatId'] = ACCOUNT;
        for (const contact of tables['Contact']) contact['AccountId'] = ACCOUNT;
      }
      const graph = graphOf(
        'Account',
        'Case',
        'Contact',
        'Task',
        'EmailMessage',
        'EmailMessageRelation',
      );

      const { ran, run, rehearsed, rehearsal, writer } = await runAndRehearsal(tables, graph, [
        root,
        id,
      ]);

      expect(run.failedCount).toBe(0);
      expect(ran['Task']).toBeUndefined();
      expect(rehearsed).toEqual(ran);
      expect(rehearsal.writtenByThePlatform).toEqual(run.writtenByThePlatform);
      // Each relation goes with the address the email went in with, as the run's.
      const addresses = writer.rows
        .filter(({ objectApiName }) => objectApiName === 'EmailMessageRelation')
        .map(({ fields }) => fields['RelationAddress']);
      expect(addresses).toEqual(['kim@example.com.invalid', 'lee@example.com.invalid']);
    },
  );

  it('sends the task of an email related to a record the clone leaves out, which the platform writes none for', async () => {
    const [EMAIL, TASK] = ['02sSRC000000009AAA', '00TSRC000000009AAA'];
    const { ran, run, rehearsed, rehearsal } = await runAndRehearsal(
      {
        Account: [{ Id: ACCOUNT, Name: 'Acme' }],
        Task: [{ Id: TASK, TaskSubtype: 'Email', Subject: 'Email: Offer', WhatId: ACCOUNT }],
        EmailMessage: [
          {
            Id: EMAIL,
            Subject: 'Offer',
            ToAddress: 'kim@example.com',
            RelatedToId: '0Q0SRC000000009AAA',
            ActivityId: TASK,
          },
        ],
      },
      graphOf('Account', 'Task', 'EmailMessage'),
      ['Account', ACCOUNT],
    );

    expect(run.failedCount).toBe(0);
    expect(ran).toEqual({ Account: 1, EmailMessage: 1, Task: 1 });
    expect(rehearsed).toEqual(ran);
    expect(run).not.toHaveProperty('writtenByThePlatform');
    expect(rehearsal).not.toHaveProperty('writtenByThePlatform');
  });

  it('sends no line of a quote that syncs with its opportunity, and gives its copy what the sync leaves out', async () => {
    const [QUOTE, PRODUCT, LINE] = ['0Q0SRC', '00kSRC', '0QLSRC'].map(
      (start) => `${start}000000001AAA`,
    );
    const { ran, rehearsed, writer } = await runAndRehearsal(
      {
        Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', SyncedQuoteId: QUOTE }],
        Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY }],
        OpportunityLineItem: [{ Id: PRODUCT, OpportunityId: OPPORTUNITY, Quantity: '2' }],
        QuoteLineItem: [
          {
            Id: LINE,
            QuoteId: QUOTE,
            OpportunityLineItemId: PRODUCT,
            Quantity: '2',
            Engraving__c: 'Oak',
          },
        ],
      },
      graphOf('Opportunity', 'Quote', 'OpportunityLineItem', 'QuoteLineItem'),
      ['Opportunity', OPPORTUNITY],
    );

    expect(ran['QuoteLineItem']).toBeUndefined();
    expect(rehearsed).toEqual(ran);
    expect(
      writer.updated.filter(({ objectApiName }) => objectApiName === 'QuoteLineItem'),
    ).toMatchObject([{ fields: { Engraving__c: 'Oak' } }]);
  });
});

describe('the posts of a feed the platform writes itself, in a rehearsal', () => {
  const [CALL, MEETING, NOTE] = ['00T', '00U', '00a'].map((start) => `${start}SRC000000009AAA`);
  const EMAILS = [1, 2].map((n) => `02sSRC00000000${n}AAA`);
  const post = (n: number, Type: string, ParentId: string, over: FakeRow = {}): FakeRow => ({
    Id: `0D5SRC00000000${n}AAA`,
    Type,
    ParentId,
    Body: null,
    ...over,
  });
  const at = (hour: number, second: number): FakeRow => ({
    CreatedDate: `2026-05-04T0${hour}:00:0${second}.000+0000`,
  });
  const tables: Record<string, FakeRow[]> = {
    Case: [{ Id: CASE, Subject: 'Broken' }],
    Task: [{ Id: CALL, Subject: 'Call', WhatId: CASE }],
    Event: [{ Id: MEETING, Subject: 'Visit', WhatId: CASE }],
    EmailMessage: EMAILS.map((Id, n) => ({
      Id,
      Subject: `Mail ${n + 1}`,
      FromAddress: 'someone@example.com',
      ParentId: CASE,
      ...at(n + 1, 0),
    })),
    CaseComment: [{ Id: NOTE, CommentBody: 'Seen', ParentId: CASE, ...at(5, 0) }],
    FeedItem: [
      post(1, 'CreateRecordEvent', CASE),
      post(2, 'CreateRecordEvent', CALL),
      post(3, 'CreateRecordEvent', MEETING),
      post(4, 'EmailMessageEvent', CASE, at(1, 1)),
      post(5, 'EmailMessageEvent', CASE, at(2, 1)),
      post(6, 'CaseCommentPost', CASE, at(5, 1)),
      post(7, 'TextPost', CASE, { Body: 'Called her back' }),
    ],
    FeedComment: [5, 7].map((n) => ({
      Id: `0D7SRC00000000${n}AAA`,
      CommentBody: 'Thanks',
      FeedItemId: `0D5SRC00000000${n}AAA`,
    })),
  };
  const graph = graphOf(
    'Case',
    'Task',
    'Event',
    'EmailMessage',
    'CaseComment',
    'FeedItem',
    'FeedComment',
  );
  const root: [string, string] = ['Case', CASE];

  it('are linked and not sent, as in the run, and the one a person wrote is judged alone', async () => {
    const { ran, run, rehearsed, rehearsal, writer, verdicts } = await runAndRehearsal(
      tables,
      graph,
      root,
      {},
      true,
    );

    expect(run.failedCount).toBe(0);
    expect(ran).toMatchObject({ FeedItem: 1, FeedComment: 2 });
    expect(rehearsed).toEqual(ran);
    expect(writer.rows.find(({ objectApiName }) => objectApiName === 'FeedItem')?.fields).toEqual(
      expect.objectContaining({ Type: 'TextPost' }),
    );
    expect(rehearsal.writtenByThePlatform).toEqual([{ objectApiName: 'FeedItem', rows: 6 }]);
    expect(rehearsal.writtenByThePlatform).toEqual(run.writtenByThePlatform);

    // Sent, the one of the event was refused, and the rehearsal called it blocking.
    const result = await verdicts();
    expect(result.gaps).toEqual([]);
    expect(result.writtenByThePlatform).toEqual(run.writtenByThePlatform);
    // The answer left on a post of the platform's, whose id no call knows.
    expect(result.notJudgedWhy).toEqual([
      expect.objectContaining({ objectApiName: 'FeedComment' }),
    ]);
  });

  it('are sent and judged where the target follows no case, as the run sends them there', async () => {
    const { ran, rehearsed, rehearsal, verdicts } = await runAndRehearsal(tables, graph, root);

    expect(rehearsed).toEqual({ ...ran, FeedComment: 2 });
    expect(rehearsal).not.toHaveProperty('writtenByThePlatform');
    expect((await verdicts()).gaps.map(({ objectApiName }) => objectApiName)).toContain('FeedItem');
  });
});

describe('what a rehearsal says of the rows left to the platform once the target has answered', () => {
  const HELD = canonicalRecordId('003000000000077') as string;
  const tables: Record<string, FakeRow[]> = {
    Account: [{ Id: ACCOUNT, Name: 'Acme' }],
    Contact: [
      { Id: KIM, LastName: 'Kim', AccountId: ACCOUNT, Badge__c: 'K-1' },
      { Id: LEE, LastName: 'Lee', AccountId: ACCOUNT, Badge__c: 'L-1' },
    ],
    AccountContactRelation: [KIM, LEE].map((ContactId, at) => ({
      Id: `07kSRC00000000${at}AAA`,
      AccountId: ACCOUNT,
      ContactId,
      IsActive: true,
      IsDirect: true,
      Roles: 'Buyer',
    })),
  };
  const graph = graphOf('Account', 'Contact', 'AccountContactRelation');

  it('counts them as the run does when the target creates every record they go with', async () => {
    const { run, verdicts } = await runAndRehearsal(tables, graph, ['Account', ACCOUNT]);

    const result = await verdicts();

    expect(result).toMatchObject({ judged: 3, passed: 3, notJudged: 0 });
    expect(result.writtenByThePlatform).toEqual([
      { objectApiName: 'AccountContactRelation', rows: 2 },
    ]);
    expect(result.writtenByThePlatform).toEqual(run.writtenByThePlatform);
  });

  it('does not say the platform writes the relation of a contact the target holds, which the run sends', async () => {
    const own = '001TGT000000009AAA';
    const { run, ran, verdicts } = await runAndRehearsal(tables, graph, ['Account', ACCOUNT], {
      Account: [{ Id: own, Name: 'Globex' }],
      Contact: [{ Id: HELD, LastName: 'Kim', AccountId: own, Badge__c: 'K-1' }],
      AccountContactRelation: [
        { Id: '07kTGT000000009AAA', AccountId: own, ContactId: HELD, IsDirect: true },
      ],
    });
    expect(run.failedCount).toBe(0);
    expect(ran['AccountContactRelation']).toBe(1);
    expect(run.writtenByThePlatform).toEqual([
      { objectApiName: 'AccountContactRelation', rows: 1 },
    ]);

    const result = await verdicts();

    expect(result).toMatchObject({ judged: 3, passed: 2, linked: 1, notJudged: 1 });
    expect(result.writtenByThePlatform).toEqual(run.writtenByThePlatform);
    expect(result.notJudgedWhy).toEqual([
      { objectApiName: 'AccountContactRelation', rows: 1, reason: 'record_linked' },
    ]);
  });

  it('leaves unjudged the relation of a contact the target holds without an account, which the run holds back and counts failed', async () => {
    const { run, ran, verdicts } = await runAndRehearsal(tables, graph, ['Account', ACCOUNT], {
      Contact: [{ Id: HELD, LastName: 'Kim', Badge__c: 'K-1' }],
    });
    expect(run.failedCount).toBe(1);
    expect(ran['AccountContactRelation']).toBeUndefined();
    expect(JSON.stringify(run.errors)).toContain(
      'its contact is one the target held already without an account',
    );

    const result = await verdicts();

    expect(result.writtenByThePlatform).toEqual(run.writtenByThePlatform);
    expect(result.notJudgedWhy).toEqual([
      { objectApiName: 'AccountContactRelation', rows: 1, reason: 'record_linked' },
    ]);
  });
});
