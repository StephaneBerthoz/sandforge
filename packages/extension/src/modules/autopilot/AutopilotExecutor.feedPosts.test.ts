import { describe, it, expect, vi } from 'vitest';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import { AutopilotExecutor, type AutopilotExecutorDeps } from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';
import { selectRows } from '../../test/fakeSoql.js';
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
  type PostedCaseOver,
} from '../../test/postedCase.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The feed of a case: Salesforce posts the creation of the case and each of its
 * emails to it as it takes them, beside the posts the copy read.
 */

const WAVES = ['Case', 'Task', 'EmailMessage', 'FeedItem', 'FeedComment'];

const edge = (from: string, to: string, field: string, required = false): AutopilotEdge => ({
  from: from as ApiName,
  to: to as ApiName,
  fieldApiName: field,
  relationshipType: 'lookup',
  required,
});

const EDGES = [
  edge('Case', 'Task', 'WhatId'),
  edge('Case', 'EmailMessage', 'ParentId'),
  edge('Task', 'EmailMessage', 'ActivityId'),
  edge('Case', 'FeedItem', 'ParentId', true),
  edge('FeedItem', 'FeedComment', 'FeedItemId', true),
];

function planOf(objects: string[]): ExecutionPlan {
  return {
    waves: objects.map((name, order) => ({ order, objects: [name as ApiName], dependsOn: [] })),
    totalRecords: 5,
    estimatedDurationSec: 1,
    estimatedApiCalls: 2,
    complianceFramework: 'none',
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {
        fake: 0,
        mask: 0,
        hash: 0,
        nullify: 0,
        redact: 0,
        shuffle: 0,
        truncate: 0,
        preserve_format: 0,
        age_band: 0,
        generalize: 0,
        constant: 0,
      },
      objectsWithPii: [],
    },
    cycleResolutions: [],
  };
}

/** The copy of a case, its emails and its feed into `target`. */
async function copy(target: PostingTarget, over: PostedCaseOver = {}, objects = WAVES) {
  const rows = postedCase(over);
  const remapper = new RecordIdRemapper();
  const deps: AutopilotExecutorDeps = {
    query: async (objectApiName, afterId, limit) => {
      const list = rows[objectApiName] ?? [];
      const start = afterId === undefined ? 0 : list.findIndex((row) => row['Id'] === afterId) + 1;
      return list.slice(start, start + limit).map((row) => ({ ...row }));
    },
    insert: async (objectApiName, records) =>
      target.insert(
        objectApiName,
        records.map(({ Id: _id, ...fields }) => fields),
      ),
    update: async (objectApiName, records) => target.update(objectApiName, records),
    querySource: async (soql) => selectRows(rows, soql),
    queryTarget: async (soql) => target.query(soql),
    anonymizer: { anonymize: (records: unknown[]) => records } as unknown as SmartAnonymizer,
    remapper,
    batchSize: 200,
  };
  const result = await new AutopilotExecutor(deps).execute(
    planOf(objects),
    EDGES.filter(({ from, to }) => objects.includes(from) && objects.includes(to)),
    [],
    new Map(objects.map((name) => [name, rows[name].length])),
  );
  return { result, remapper };
}

describe('AutopilotExecutor — the feed of a case it copies', () => {
  it('holds each entry once, the comments under the post Salesforce wrote', async () => {
    const target = new PostingTarget();

    const { result, remapper } = await copy(target);

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(ANSWERED_AS_READ);
    expect(target.order.indexOf('FeedItem')).toBeGreaterThan(target.order.indexOf('EmailMessage'));
    for (const id of [POST_OF_THE_CASE, ...POSTS_OF_THE_EMAILS]) {
      expect(target.isItsOwn(remapper.getTargetId('FeedItem' as ApiName, id))).toBe(true);
    }
    expect(result.objectOutcomes?.['FeedItem']).toMatchObject({
      written: 1,
      linked: 4,
      failed: 0,
      withWhatTheyTellOf: 4,
    });
    expect(result.objectOutcomes?.['FeedItem']?.postsNotLookedUp).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it.each([
    ['one goes again after the others', ONE_SENT_AGAIN, ANSWERED_AS_READ],
    ['the post of one is gone', ONE_POST_GONE, ANSWERED_WITHOUT_THE_FIRST],
  ])('hangs each comment under the post of its own email when %s', async (_, over, as) => {
    const target = new PostingTarget();

    const { result } = await copy(target, over);

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(as);
    expect(result.objectOutcomes?.['FeedItem']?.postsNotTied).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('sends as read, and counts, the posts it cannot tell the email of', async () => {
    const target = new PostingTarget();

    const { result } = await copy(target, NOT_TOLD);

    expect(answered(target)).toEqual(ANSWERED_NOT_TOLD);
    expect(result.objectOutcomes?.['FeedItem']).toMatchObject({
      written: 3,
      linked: 1,
      failed: 0,
      postsNotTied: 2,
    });
  });

  it('holds what the source holds where the target follows no case', async () => {
    const target = new PostingTarget();
    target.follows = false;

    const { result } = await copy(target);

    expect(target.feed()).toHaveLength(5);
    expect(result.objectOutcomes?.['FeedItem']).toMatchObject({ written: 5, linked: 0 });
    expect(result.objectOutcomes?.['FeedItem']?.withWhatTheyTellOf).toBeUndefined();
  });

  it('is sent as read, and says so, when the target will not say what it posted', async () => {
    const target = new PostingTarget();
    target.feedRefusedWith = 'FeedItem requires a filter by Id';

    const { result } = await copy(target);

    expect(result.objectOutcomes?.['FeedItem']).toMatchObject({
      written: 5,
      postsNotLookedUp: { records: 4, why: 'FeedItem requires a filter by Id' },
    });
  });
});
