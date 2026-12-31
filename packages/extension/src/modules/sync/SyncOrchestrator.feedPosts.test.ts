/**
 * A sync of a case, its emails and its feed: Salesforce posts the creation of
 * the case and each email to it by itself. Sent beside those, each entry read
 * stood twice in the feed of the copy.
 */

import { describe, expect, it } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { DataSync } from './DataSync.js';
import { ConflictResolver } from './ConflictResolver.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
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
  answered,
  postedCase,
  type PostedCaseOver,
} from '../../test/postedCase.js';

const FIXED_AT_CREATION = ['TaskSubtype', 'ActivityId', 'Type', 'ParentId', 'FeedItemId'];

const field = (name: string, type = 'string', referenceTo?: string[]) => ({
  name,
  type,
  createable: true,
  updateable: !FIXED_AT_CREATION.includes(name),
  nillable: true,
  ...(referenceTo ? { referenceTo } : {}),
});

const DESCRIBES: Record<string, TargetWriteFields> = {
  Case: targetWriteFieldsOf({ name: 'Case', fields: [field('Subject')] }),
  Task: targetWriteFieldsOf({
    name: 'Task',
    fields: [
      field('Subject'),
      field('Status', 'picklist'),
      field('TaskSubtype', 'picklist'),
      field('WhatId', 'reference', ['Case']),
    ],
  }),
  EmailMessage: targetWriteFieldsOf({
    name: 'EmailMessage',
    fields: [
      field('Subject'),
      field('FromAddress', 'email'),
      field('CcAddress'),
      field('ParentId', 'reference', ['Case']),
      field('ActivityId', 'reference', ['Task']),
    ],
  }),
  FeedItem: targetWriteFieldsOf({
    name: 'FeedItem',
    fields: [
      field('Type', 'picklist'),
      field('Body', 'textarea'),
      field('ParentId', 'reference', ['Case']),
    ],
  }),
  FeedComment: targetWriteFieldsOf({
    name: 'FeedComment',
    fields: [field('CommentBody', 'textarea'), field('FeedItemId', 'reference', ['FeedItem'])],
  }),
};

const objectConfig = (
  objectApiName: string,
  insertOrder: number,
  over: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
  ...over,
});

/** The feed listed first, as a user may add it. */
const CONFIG: SyncConfig = {
  id: 'config-feed',
  name: 'Cases and their feed',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: ['FeedItem', 'Case', 'Task', 'EmailMessage', 'FeedComment'].map((name, at) =>
    objectConfig(name, at),
  ),
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function orchestrator(target: PostingTarget, over: PostedCaseOver = {}): SyncOrchestrator {
  const rows = postedCase(over);
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: async (object, records) => target.insert(object, records),
      update: async (object, records) => target.update(object, records),
      upsert: async () => [],
      delete: async (_object, ids) => target.remove(ids),
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      (rows[objectApiName] ?? []).map((row): Record<string, unknown> => ({ ...row })),
    querySourceRows: async (soql) => selectRows(rows, soql),
    queryTarget: async () => [],
    queryTargetRows: async (soql) => target.query(soql),
    describeTargetFields,
    readSourceIds: async ({ objectApiName }) =>
      (rows[objectApiName] ?? []).map((row) => String(row['Id'])),
    findInTarget: async () => new Map(),
  });
}

describe('SyncOrchestrator — the feed of a case', () => {
  it('holds each entry once, the comments under the post Salesforce wrote', async () => {
    const target = new PostingTarget();

    const result = await orchestrator(target).execute(CONFIG);

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(ANSWERED_AS_READ);
    const feed = result.objectResults.find(({ objectApiName }) => objectApiName === 'FeedItem');
    expect(feed).toMatchObject({ processed: 1, failed: 0, skipped: 4 });
    expect(feed?.errors).toEqual([
      '4 posts of a feed written by the platform with the record or the email they tell of: ' +
        'linked to its own and not sent',
    ]);
    expect(result.status).toBe('success');
  });

  it.each([
    ['one goes again after the others', ONE_SENT_AGAIN, ANSWERED_AS_READ],
    ['the post of one is gone', ONE_POST_GONE, ANSWERED_WITHOUT_THE_FIRST],
  ])('hangs each comment under the post of its own email when %s', async (_, over, as) => {
    const target = new PostingTarget();

    const result = await orchestrator(target, over).execute(CONFIG);

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(as);
    expect(result.objectResults.map(({ failed }) => failed)).toEqual([0, 0, 0, 0, 0]);
  });

  it('sends as read, and says so, the posts it cannot tell the email of', async () => {
    const target = new PostingTarget();

    const result = await orchestrator(target, NOT_TOLD).execute(CONFIG);

    expect(answered(target)).toEqual(ANSWERED_NOT_TOLD);
    const feed = result.objectResults.find(({ objectApiName }) => objectApiName === 'FeedItem');
    expect(feed).toMatchObject({ processed: 3, failed: 0, skipped: 1 });
    expect(feed?.errors).toEqual([
      '1 post of a feed written by the platform with the record or the email they tell of: ' +
        'linked to its own and not sent',
      '2 went as read, with the comments left on them, and may stand beside the posts Salesforce ' +
        'wrote: which email, comment, activity or article each tells of could not be told',
    ]);
  });

  it('is written after what the platform posts to it, which a simulation says with how many it may', async () => {
    const target = new PostingTarget();

    const simulation = await orchestrator(target).simulate(CONFIG);

    expect(simulation.error).toBeUndefined();
    expect(simulation.writeOrder?.objects).toEqual([
      'Case',
      'EmailMessage',
      'Task',
      'FeedItem',
      'FeedComment',
    ]);
    expect(simulation.writeOrder?.moved).toContainEqual({
      objectApiName: 'FeedItem',
      after: expect.stringMatching(/^(EmailMessage|Task)$/),
      field: 'ParentId',
      why: 'feedPosts',
    });
    const feed = simulation.objects.find(({ objectApiName }) => objectApiName === 'FeedItem');
    expect(feed).toMatchObject({ insert: 5, refused: 0 });
    expect(feed?.notes).toEqual([
      'Up to 4 posts of a feed the platform may write with the record or the email they tell of, ' +
        'where the target follows it: the run then links each to its own and does not send it',
    ]);
    expect(target.sent).toEqual({});
  });

  it('is sent as read, and says so, when the target will not say what it posted', async () => {
    const target = new PostingTarget();
    target.feedRefusedWith = 'FeedItem requires a filter by Id';

    const result = await orchestrator(target).execute(CONFIG);

    const feed = result.objectResults.find(({ objectApiName }) => objectApiName === 'FeedItem');
    expect(feed).toMatchObject({ processed: 5, skipped: 0 });
    expect(feed?.errors).toEqual([
      'The posts Salesforce wrote in the target for the records created and the emails were not ' +
        'looked up, so 4 went as read and may stand beside them: FeedItem requires a filter by Id',
    ]);
  });
});
