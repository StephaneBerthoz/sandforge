/**
 * The feed of a case a load writes, against a target that posts the creation of
 * the case and each of its emails to it by itself, as a real org does.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { FakeRow } from '../../test/fakeSoql.js';
import { PostingTarget } from '../../test/postingTarget.js';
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
} from '../../test/postedCase.js';
import {
  FrozenDatasetLoader,
  type FrozenDatasetLoaderDeps,
  type FrozenLoadOptions,
} from './FrozenDatasetLoader.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { loadRecordsLeft } from './loadRecords.js';
import { PostsOfTheDataset } from './datasetPosts.js';
import type { FrozenLoadProgressEvent } from './loadTypes.js';
import type { FrozenDataset } from './types.js';

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** The reference a dataset gives a row of the source, by the object it is of. */
const refsOf = (source: Record<string, FakeRow[]>): Map<string, string> =>
  new Map(
    Object.entries(source).flatMap(([objectApiName, rows]) =>
      rows.map((row, at): [string, string] => [
        String(row.Id),
        `${objectApiName}-${String(at + 1).padStart(6, '0')}`,
      ]),
    ),
  );

/**
 * The rows of a source as a dataset carries them: its lookups by reference, no
 * empty value nor date, and which record each post of its feed tells of.
 */
function datasetOf(source: Record<string, FakeRow[]>): FrozenDataset {
  const refs = refsOf(source);
  const posts = new PostsOfTheDataset();
  for (const [objectApiName, rows] of Object.entries(source)) {
    for (const row of rows) {
      posts.add(objectApiName, String(row.Id), refs.get(String(row.Id)) as string, row);
    }
  }
  return {
    datasetVersion: '1.0.0',
    objects: Object.entries(source).map(([objectApiName, rows]) => ({
      objectApiName,
      records: rows.map(({ Id, CreatedDate: _at, ...fields }) => ({
        referenceId: refs.get(String(Id)) as string,
        fields: Object.fromEntries(
          Object.entries(fields)
            .filter(([, value]) => value !== null)
            .map(([field, value]) => [field, refs.get(String(value)) ?? value]),
        ),
        ...posts.of(String(Id)),
      })),
    })),
    recordTypes: {},
    personContactSidecar: [],
  };
}

function setup(data: FrozenDataset, target: PostingTarget) {
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-feed-posts-test-'));
  tmpDirs.push(sasDir);
  const guard = new ProductionGuard();
  const mappingStore = new SasReferenceIdMappingStore(sasDir, {
    guard: new SasPathGuard(repoRoot),
  });
  const deps: FrozenDatasetLoaderDeps = {
    orgAccess: {
      query: vi.fn(async (_org: string, soql: string) => target.query(soql)),
      describe: vi.fn(async (_org: string, objectApiName: string) => ({
        name: objectApiName,
        fields: [
          ...new Set(
            (data.objects.find((o) => o.objectApiName === objectApiName)?.records ?? []).flatMap(
              (r) => Object.keys(r.fields),
            ),
          ),
        ].map((name) => ({
          name,
          type: 'string',
          createable: true,
          updateable: !['TaskSubtype', 'ActivityId'].includes(name),
          nillable: true,
          defaultedOnCreate: false,
        })),
      })),
      picklistValues: vi.fn(async () => []),
    },
    writer: {
      insert: vi.fn(async (_org, objectApiName, records) => target.insert(objectApiName, records)),
      update: vi.fn(async (_org, objectApiName, records) => target.update(objectApiName, records)),
      delete: vi.fn(async (_org, _objectApiName, ids: string[]) =>
        ids.map((id) => ({ id, success: true, errors: [] })),
      ),
    },
    guard,
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => null) },
    mappingStore,
    sasGuard: new SasPathGuard(repoRoot),
  };
  const progress: FrozenLoadProgressEvent[] = [];
  const options = (over: Partial<FrozenLoadOptions> = {}): FrozenLoadOptions => ({
    orgId: '00D-target',
    orgTier: 'development',
    dataset: data,
    sasDir,
    onProgress: (event) => progress.push(event),
    ...over,
  });
  return { loader: new FrozenDatasetLoader(deps), options, progress, deps, mappingStore };
}

const ofObject = <T extends { objectApiName: string }>(
  perObject: readonly T[],
  objectApiName: string,
): T | undefined => perObject.find((o) => o.objectApiName === objectApiName);

describe('FrozenDatasetLoader — the feed of a case', () => {
  it('holds each entry once, the comments under the post Salesforce wrote', async () => {
    const source = postedCase();
    const target = new PostingTarget();
    const { loader, options, progress, mappingStore } = setup(datasetOf(source), target);

    const report = await loader.load(options());

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(ANSWERED_AS_READ);
    expect(target.order.indexOf('FeedItem')).toBeGreaterThan(target.order.indexOf('EmailMessage'));
    expect(ofObject(report.perObject, 'FeedItem')).toMatchObject({
      fromFiles: 5,
      inserted: 1,
      reused: 4,
      failed: [],
    });
    expect(report.status).toBe('completed');
    expect(progress.filter((e) => e.objectName === 'FeedItem').at(-1)?.message).toBe(
      'FeedItem: 1 inserted, 4 reused, 0 duplicates skipped, 0 failed, ' +
        '4 written by the platform with the record or the email they tell of',
    );

    // They go with the case, which the load's removal says.
    const refs = refsOf(source);
    const [kept] = await mappingStore.recordedLoads();
    expect(kept.withTheirRecord).toEqual(
      Object.fromEntries(
        [POST_OF_THE_CASE, ...POSTS_OF_THE_EMAILS].map((id) => [refs.get(id), refs.get(CASE)]),
      ),
    );
    expect(loadRecordsLeft(kept).map(({ objectApiName }) => objectApiName)).toContain('FeedItem');
  });

  it.each([
    ['one goes again after the others', ONE_SENT_AGAIN, ANSWERED_AS_READ],
    ['the post of one is gone', ONE_POST_GONE, ANSWERED_WITHOUT_THE_FIRST],
  ])('hangs each comment under the post of its own email when %s', async (_, over, as) => {
    const target = new PostingTarget();
    const { loader, options } = setup(datasetOf(postedCase(over)), target);

    const report = await loader.load(options());

    expect(target.feed()).toEqual(EACH_ONCE);
    expect(answered(target)).toEqual(as);
    expect(report.perObject.flatMap(({ failed }) => failed)).toEqual([]);
  });

  it('sends as read, and says so, the posts the dataset cannot tell the email of', async () => {
    const target = new PostingTarget();
    const { loader, options, progress } = setup(datasetOf(postedCase(NOT_TOLD)), target);

    const report = await loader.load(options());

    expect(answered(target)).toEqual(ANSWERED_NOT_TOLD);
    expect(ofObject(report.perObject, 'FeedItem')).toMatchObject({ inserted: 3, reused: 1 });
    expect(progress.filter((e) => e.objectName === 'FeedItem').at(-1)?.message).toBe(
      'FeedItem: 3 inserted, 1 reused, 0 duplicates skipped, 0 failed, ' +
        '1 written by the platform with the record or the email they tell of, ' +
        '2 went as read, with the comments left on them, and may stand beside the posts ' +
        'Salesforce wrote: which email, comment, activity or article each tells of could not be told',
    );
  });

  it('is sent as read, and says so, when the target will not say what it posted', async () => {
    const target = new PostingTarget();
    target.feedRefusedWith = 'FeedItem requires a filter by Id';
    const { loader, options, progress } = setup(datasetOf(postedCase()), target);

    const report = await loader.load(options());

    expect(ofObject(report.perObject, 'FeedItem')).toMatchObject({ inserted: 5, reused: 0 });
    expect(progress.filter((e) => e.objectName === 'FeedItem').at(-1)?.message).toBe(
      'FeedItem: 5 inserted, 0 reused, 0 duplicates skipped, 0 failed, the posts Salesforce wrote ' +
        'in the target for the records created and the emails were not looked up, so 4 went as ' +
        'read and may stand beside them: FeedItem requires a filter by Id',
    );
  });
});
