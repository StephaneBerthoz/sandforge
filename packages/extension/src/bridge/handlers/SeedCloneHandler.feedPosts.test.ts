/**
 * "Copy records from another org" of a case, its emails and its feed:
 * Salesforce posts the creation of the case and each email to it by itself.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { PostingTarget } from '../../test/postingTarget.js';
import {
  ANSWERED_AS_READ,
  ANSWERED_NOT_TOLD,
  ANSWERED_WITHOUT_THE_FIRST,
  EACH_ONCE,
  NOT_TOLD,
  ONE_POST_GONE,
  ONE_SENT_AGAIN,
  POSTS_OF_THE_EMAILS,
  POST_OF_THE_CASE,
  answered,
  postedCase,
} from '../../test/postedCase.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

/** The records written to the target org. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  limitSmallerCallsBy: vi.fn(),
  limitCost: vi.fn(),
}));
const fetcher = vi.hoisted(() => ({
  fetchRecords: vi.fn(),
  countRecords: vi.fn(async () => 1),
  fetchSample: vi.fn(async () => []),
  fetchColumns: vi.fn(async () => []),
  describe: vi.fn((conn: { describe: (name: string) => Promise<unknown> }, name: string) =>
    conn.describe(name),
  ),
}));
vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));
vi.mock('../../modules/seed/CloneRecordFetcher.js', () => ({
  CloneRecordFetcher: vi.fn().mockImplementation(function () {
    return fetcher;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

const field = (name: string, type = 'string') => ({
  name,
  type,
  createable: true,
  updateable: true,
  nillable: true,
});
const lookup = (name: string, referenceTo: string[], nillable = true) => ({
  ...field(name, 'reference'),
  referenceTo,
  nillable,
});
const FIELDS: Record<string, unknown[]> = {
  Case: [field('Subject')],
  Task: [
    field('Subject'),
    field('Status', 'picklist'),
    { ...field('TaskSubtype', 'picklist'), updateable: false },
    lookup('WhatId', ['Case']),
  ],
  EmailMessage: [
    field('Subject'),
    field('FromAddress', 'email'),
    field('CcAddress'),
    lookup('ParentId', ['Case']),
    { ...lookup('ActivityId', ['Task']), updateable: false },
  ],
  FeedItem: [
    { ...field('Type', 'picklist'), updateable: false },
    field('Body', 'textarea'),
    { ...lookup('ParentId', ['Case'], false), updateable: false },
  ],
  FeedComment: [
    field('CommentBody', 'textarea'),
    { ...lookup('FeedItemId', ['FeedItem'], false), updateable: false },
  ],
};
const PREFIXES: Record<string, string> = {
  Case: '500',
  Task: '00T',
  EmailMessage: '02s',
  FeedItem: '0D5',
  FeedComment: '0D7',
};

describe('SeedCloneHandler — the feed of a case it copies', () => {
  let target: PostingTarget;
  let deps: HandlerDeps;
  let rows: Record<string, FakeRow[]>;

  beforeEach(() => {
    vi.clearAllMocks();
    target = new PostingTarget();
    rows = postedCase();
    const connection = (read: (soql: string) => FakeRow[]) => ({
      describe: vi.fn(async (name: string) => ({
        keyPrefix: PREFIXES[name],
        createable: true,
        fields: FIELDS[name] ?? [],
        recordTypeInfos: [],
      })),
      query: vi.fn(async (soql: string) => {
        const records = read(soql);
        return { records, totalSize: records.length, done: true };
      }),
      sobject: vi.fn((name: string) => ({
        update: async (records: Array<Record<string, unknown>>) => target.update(name, records),
      })),
      limitInfo: undefined,
    });
    const orgs: Record<string, unknown> = {
      'src-org': connection((soql) => selectRows(rows, soql)),
      'tgt-org': connection((soql) => target.query(soql)),
    };
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId) => orgs[String(orgId)] as Awaited<ReturnType<typeof getJsforceConnection>>,
    );
    fetcher.fetchRecords.mockImplementation(async (_conn: unknown, name: string) =>
      (rows[name] ?? []).map((row) => ({ ...row })),
    );
    writer.insert.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      target.insert(name, records),
    );
    writer.update.mockImplementation(async (name: string, records: Record<string, unknown>[]) =>
      target.update(name, records),
    );
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn() },
      orgRegistry: {},
      configStore: { get: vi.fn(), set: vi.fn() },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
  });

  /** The clone of the case and what hangs from it, after its preview, and its result. */
  async function clone(): Promise<CloneExecutionResult> {
    const handler = new SeedCloneHandler(deps);
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: ['FeedComment', 'FeedItem', 'EmailMessage', 'Task', 'Case'].map((objectApiName) => ({
        objectApiName,
      })),
      keepContactPoints: true,
    };
    const ask = (type: string, over: object = {}) =>
      handler.handle(
        inboundRequest({
          id: `msg-${type}`,
          type,
          timestamp: 1,
          payload: { ...payload, ...over },
        } as BaseMessage),
      );
    await ask('seed:clone:preview');
    await ask('seed:clone:execute', { previewId: 'msg-seed:clone:preview' });
    const response = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: CloneExecutionResult })
      .find(({ type }) => type === 'seed:clone:execute:response');
    if (!response) throw new Error('no result posted');
    return response.payload;
  }
  const feedOf = (result: CloneExecutionResult) =>
    result.objectResults.find((o) => o.objectApiName === 'FeedItem');

  it('holds each entry once, the comments under the post Salesforce wrote', async () => {
    const result = await clone();

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(ANSWERED_AS_READ);
    expect(target.order.indexOf('FeedItem')).toBeGreaterThan(target.order.indexOf('EmailMessage'));
    const feed = feedOf(result);
    expect(feed).toMatchObject({
      sourceCount: 5,
      insertedCount: 1,
      failedCount: 0,
      linkedCount: 4,
      writtenByThePlatform: 4,
    });
    expect(feed?.postsNotLookedUp).toBeUndefined();
    const ofThePlatform = (feed?.idMappings ?? [])
      .filter(({ targetId }) => target.isItsOwn(targetId))
      .map(({ sourceId }) => sourceId);
    expect(ofThePlatform.sort()).toEqual([POST_OF_THE_CASE, ...POSTS_OF_THE_EMAILS]);
    expect(result.status).toBe('success');
  });

  it.each([
    ['one goes again after the others', ONE_SENT_AGAIN, ANSWERED_AS_READ],
    ['the post of one is gone', ONE_POST_GONE, ANSWERED_WITHOUT_THE_FIRST],
  ])('hangs each comment under the post of its own email when %s', async (_, over, as) => {
    rows = postedCase(over);

    const result = await clone();

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(as);
    expect(feedOf(result)?.postsNotTied).toBeUndefined();
    expect(result.status).toBe('success');
  });

  it('sends as read, and counts, the posts it cannot tell the email of', async () => {
    rows = postedCase(NOT_TOLD);

    const feed = feedOf(await clone());

    expect(answered(target)).toEqual(ANSWERED_NOT_TOLD);
    expect(feed).toMatchObject({ insertedCount: 3, writtenByThePlatform: 1, postsNotTied: 2 });
  });

  it('is sent as read, and says so, when the target will not say what it posted', async () => {
    target.feedRefusedWith = 'FeedItem requires a filter by Id';

    const feed = feedOf(await clone());

    expect(feed).toMatchObject({
      insertedCount: 5,
      postsNotLookedUp: { records: 4, why: 'FeedItem requires a filter by Id' },
    });
    expect(feed?.writtenByThePlatform).toBeUndefined();
  });
});
