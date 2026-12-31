import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from './ForgeExecutor.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import {
  ANSWERED_AS_READ,
  ANSWERED_NOT_TOLD,
  ANSWERED_WITHOUT_THE_FIRST,
  CASE,
  EACH_ONCE,
  NOT_TOLD,
  ONE_POST_GONE,
  ONE_SENT_AGAIN,
  POSTS_OF_THE_EMAILS,
  POST_OF_THE_CASE,
  answered,
  postedCase,
  type PostedCaseOver,
} from '../../test/postedCase.js';
import { PostingTarget } from '../../test/postingTarget.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The clone of a case, its three emails and its feed. Run for real, the feed of
 * the copy held each entry twice: the run's, and the one Salesforce adds by
 * itself as it takes the case and each email.
 */

const field = (name: string, over: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  type: 'string',
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  ...over,
});
const under = (name: string, target: string): FieldInfo =>
  field(name, {
    isReference: true,
    referenceTo: [target],
    nillable: false,
    updateable: false,
  });

const FIELDS: Record<string, FieldInfo[]> = {
  Case: [field('Id'), field('Subject')],
  Task: [
    field('Id'),
    field('TaskSubtype', { updateable: false }),
    field('Subject'),
    field('Status'),
    under('WhatId', 'Case'),
  ],
  EmailMessage: [
    field('Id'),
    field('Subject'),
    field('FromAddress'),
    field('CcAddress', { nillable: true }),
    under('ParentId', 'Case'),
    { ...under('ActivityId', 'Task'), nillable: true },
  ],
  FeedItem: [field('Id'), field('Type'), field('Body'), under('ParentId', 'Case')],
  FeedComment: [field('Id'), field('CommentBody'), under('FeedItemId', 'FeedItem')],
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
const edge = (parent: string, child: string): ForgeGraphEdge => ({
  sourceObject: parent,
  targetObject: child,
  relationshipName: `${parent}To${child}`,
  type: 'lookup',
  required: true,
});

const OBJECTS = ['Case', 'FeedItem', 'FeedComment', 'EmailMessage', 'Task'];

/** The feed before the emails, as nothing but the case joins the two. */
const graph = (objects = OBJECTS): ForgeGraph => ({
  nodes: objects.map(node),
  edges: [
    edge('Case', 'FeedItem'),
    edge('Case', 'EmailMessage'),
    edge('Case', 'Task'),
    { ...edge('Task', 'EmailMessage'), required: false },
    edge('FeedItem', 'FeedComment'),
  ].filter(
    ({ sourceObject, targetObject }) =>
      objects.includes(sourceObject) && objects.includes(targetObject),
  ),
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
});

async function run(
  target: PostingTarget,
  options: Partial<ExecuteOptions> = {},
  objects = OBJECTS,
  over: PostedCaseOver = {},
) {
  const tables = postedCase(over);
  const events: ForgeProgressEvent[] = [];
  const read = (soql: string): FakeRow[] => {
    if (/ WHERE /.test(soql) && !/ ORDER BY /.test(soql)) return selectRows(tables, soql);
    const statement = parseSoql(soql);
    return selectFrom(tables[statement.object] ?? [], statement).map((row) => ({ ...row }));
  };
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [field('Id')]),
    queryRecords: vi.fn(async (org: string, soql: string) =>
      org === 'src' ? read(soql) : target.query(soql),
    ),
    queryPages: async function* (org: string, soql: string) {
      yield org === 'src' ? read(soql) : target.query(soql);
    },
    countRecords: vi.fn(async (_org: string, soql: string) => read(soql).length),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      target.insert(object, rows),
    ),
    updateRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      target.update(object, rows),
    ),
  } satisfies ForgeExecutorDeps;
  const summary = await new ForgeExecutor(deps).execute(
    graph(objects),
    'src',
    'tgt',
    (event) => events.push(event),
    {
      ...(options.stream ? {} : { rootRecordId: CASE, rootObjectApiName: 'Case' }),
      ...options,
    },
  );
  const line = (object: string): string =>
    events.filter((e) => e.objectName === object).at(-1)?.message ?? '';
  return { summary, line };
}

describe('the feed of a case a clone copies', () => {
  it.each<[string, Partial<ExecuteOptions>]>([
    ['from the case', {}],
    ['page by page', { stream: { everything: true } }],
  ])('holds each entry once, %s, with what people answered', async (_, options) => {
    const target = new PostingTarget();
    const { summary, line } = await run(target, options);

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(ANSWERED_AS_READ);
    expect(summary.failedCount).toBe(0);
    expect(line('FeedItem')).toContain(
      '4 written by the platform with the record or the email they tell of',
    );
  });

  it.each<[string, Partial<ExecuteOptions>, PostedCaseOver, string[]]>([
    ['one goes again after the others', {}, ONE_SENT_AGAIN, ANSWERED_AS_READ],
    [
      'one goes again, page by page',
      { stream: { everything: true } },
      ONE_SENT_AGAIN,
      ANSWERED_AS_READ,
    ],
    ['the post of one is gone', {}, ONE_POST_GONE, ANSWERED_WITHOUT_THE_FIRST],
  ])('hangs each comment under the post of its own email when %s', async (_, options, over, as) => {
    const target = new PostingTarget();
    const { summary } = await run(target, options, OBJECTS, over);

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(as);
    expect(summary.failedCount).toBe(0);
  });

  it('sends as read, and says so, the posts it cannot tell the email of', async () => {
    const target = new PostingTarget();
    const { summary, line } = await run(target, {}, OBJECTS, NOT_TOLD);

    expect(answered(target)).toEqual(ANSWERED_NOT_TOLD);
    expect(summary.failedCount).toBe(0);
    expect(line('FeedItem')).toContain(
      ', 2 went as read, with the comments left on them, and may stand beside the posts ' +
        'Salesforce wrote: which email, comment, activity or article each tells of could not be told',
    );
  });

  it("says the platform's are in the run's removal, which takes the case they are under", async () => {
    const { summary } = await run(new PostingTarget());

    expect(summary.withTheirRecordSourceIds?.sort()).toEqual(
      [POST_OF_THE_CASE, ...POSTS_OF_THE_EMAILS].sort(),
    );
    expect(summary.writtenByThePlatform).toEqual([{ objectApiName: 'FeedItem', rows: 4 }]);
  });

  it('is sent as read to an org that does not follow its cases', async () => {
    const target = new PostingTarget();
    target.follows = false;
    const { line } = await run(target);

    expect(target.feed()).toEqual(EACH_ONCE.map((type) => `${type.replace(' sent', '')} sent`));
    expect(line('FeedItem')).toBe('Completed FeedItem: 5 succeeded, 0 failed');
  });

  it('holds each entry once when a retry sends it after the emails of the run before', async () => {
    const target = new PostingTarget();
    const before = await run(target, {}, ['Case', 'EmailMessage', 'Task']);

    await run(target, { writtenBefore: before.summary.remapTable });

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(ANSWERED_AS_READ);
  });

  it('is sent as read when the target will not say what it posted, and the run says so', async () => {
    const target = new PostingTarget();
    target.feedRefusedWith = 'Implementation restriction: FeedItem requires a filter by Id';
    const { summary, line } = await run(target);

    expect(target.feed()).toHaveLength(9);
    expect(summary.failedCount).toBe(0);
    expect(line('FeedItem')).toContain(
      'were not looked up, so 4 went as read and may stand beside them: Implementation restriction',
    );
  });

  it('is said by a dry run to hold up to four entries the platform writes itself', async () => {
    const target = new PostingTarget();
    const { line } = await run(target, { dryRun: true });

    expect(target.feed()).toEqual([]);
    expect(line('FeedItem')).toContain('5 would be inserted');
    expect(line('FeedItem')).toContain(
      'up to 4 of them written by the platform with the record or the email they tell of',
    );
  });
});
