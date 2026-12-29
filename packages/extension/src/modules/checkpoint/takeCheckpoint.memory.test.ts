import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import type { MemoryOrgRequest, MemoryQueryPage } from '../../test/memoryRemovalOrg.js';
import {
  RewindTestOrg,
  T0,
  clock,
  contact,
  opportunity,
  request as rewindOf,
} from '../../test/rewindTestOrg.js';
import { paced } from '../../test/runnerPace.js';
import { openCheckpointStore } from './OrgCheckpointStore.js';
import { previewCheckpoint } from './previewCheckpoint.js';
import { SnapshotIndex } from './snapshotIndex.js';
import { OBJECT_ROWS_MAX, takeCheckpoint } from './takeCheckpoint.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A checkpoint at the ceiling of one object, which no test org holds: a
 * million contacts, kept whole and read a page at a time, and one opportunity
 * more than that, named with its count and never read. What the take holds
 * meanwhile is a page and a few bytes a record, and the process goes on
 * answering; a preview of the checkpoint, nothing changed since, asks for what
 * moved and reads no page of the million again.
 */

/** The rows of a page: what Salesforce answers of a statement no wider than this one. */
const PAGE = 2_000;
const LONG_AGO = '2026-10-01T09:00:00.000+0000';
const MB = 1024 * 1024;

/** The objects too large to hold: their rows, made as a page of them is asked for. */
const HUGE: Record<string, { rows: number; id: (n: number) => string }> = {
  Contact: { rows: OBJECT_ROWS_MAX, id: contact },
  Opportunity: { rows: OBJECT_ROWS_MAX + 1, id: opportunity },
};

/** The rewind tests' org, holding {@link HUGE} beside its own records, none of them changed of late. */
class HugeOrg extends RewindTestOrg {
  /** The statements asked of the objects of {@link HUGE}, in order. */
  readonly statements: string[] = [];
  /** The pages of their rows answered. */
  pages = 0;

  private rowsOf(name: string, from: number, to: number): Array<Record<string, unknown>> {
    return Array.from({ length: to - from }, (_, i) => ({
      Id: HUGE[name].id(from + i + 1),
      LastName: `Contact ${from + i + 1}`,
      AccountId: null,
      SystemModstamp: LONG_AGO,
      CreatedDate: LONG_AGO,
      CreatedById: '005000000000001AAA',
      LastModifiedDate: LONG_AGO,
      LastModifiedById: '005000000000001AAA',
    }));
  }

  private pageOf(name: string, from: number): MemoryQueryPage {
    this.pages++;
    const { rows } = HUGE[name];
    const to = Math.min(rows, from + PAGE);
    return {
      totalSize: rows,
      done: to === rows,
      ...(to < rows ? { nextRecordsUrl: `/huge/${name}-${to}` } : {}),
      records: this.rowsOf(name, from, to),
    } as MemoryQueryPage;
  }

  /** What the org answers a statement on one of {@link HUGE}; undefined for any other. */
  private hugeAnswer(soql: string): MemoryQueryPage | undefined {
    const name = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
    const huge = HUGE[name];
    if (huge === undefined) return undefined;
    this.statements.push(soql);
    // Nothing in its recycle bin, nothing moved since the checkpoint.
    const filtered = / WHERE /.test(soql);
    if (/^SELECT COUNT\(\) /.test(soql) || filtered) {
      const totalSize = filtered ? 0 : huge.rows;
      return { totalSize, done: true, records: [] } as unknown as MemoryQueryPage;
    }
    if (/ LIMIT 1$/.test(soql)) {
      const last = this.rowsOf(name, huge.rows - 1, huge.rows);
      return { totalSize: 1, done: true, records: last } as unknown as MemoryQueryPage;
    }
    return this.pageOf(name, 0);
  }

  override async query(soql: string, options?: { scanAll?: boolean }): Promise<MemoryQueryPage> {
    const answer = this.hugeAnswer(soql);
    if (answer === undefined) return super.query(soql, options);
    this.requests++;
    return answer;
  }

  override async queryMore(nextRecordsUrl: string): Promise<MemoryQueryPage> {
    const [, name, from] = /^\/huge\/(\w+)-(\d+)$/.exec(nextRecordsUrl) ?? [];
    if (name === undefined) return super.queryMore(nextRecordsUrl);
    this.requests++;
    return this.pageOf(name, Number(from));
  }

  /** A composite, its statements on {@link HUGE} answered here and the others by the org. */
  override async request(request: MemoryOrgRequest): Promise<unknown> {
    if (request.method !== 'POST' || !request.url.endsWith('/composite')) {
      return super.request(request);
    }
    const body = JSON.parse(String(request.body)) as {
      compositeRequest: Array<{ url: string; referenceId: string }>;
    };
    const answers = new Map<string, unknown>();
    const others = body.compositeRequest.filter(({ url, referenceId }) => {
      const soql = /\/query(?:All)?\?q=(.*)$/.exec(url)?.[1];
      const answer = soql === undefined ? undefined : this.hugeAnswer(decodeURIComponent(soql));
      if (answer === undefined) return true;
      answers.set(referenceId, {
        referenceId,
        httpStatusCode: 200,
        httpHeaders: {},
        body: answer,
      });
      return false;
    });
    if (others.length === 0) {
      this.requests++;
    } else {
      const { compositeResponse } = (await super.request({
        ...request,
        body: JSON.stringify({ ...body, compositeRequest: others }),
      })) as { compositeResponse: Array<{ referenceId: string }> };
      for (const answer of compositeResponse) answers.set(answer.referenceId, answer);
    }
    return {
      compositeResponse: body.compositeRequest.map(({ referenceId }) => answers.get(referenceId)),
    };
  }
}

const dir = mkdtempSync(join(tmpdir(), 'sandforge-take-memory-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What the process holds now: its heap, and the buffers outside it. */
function held(): number {
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
}

/** The most `run` held over what was held before it, in bytes, and the longest it kept the process, in milliseconds. */
async function costOf<T>(
  run: () => Promise<T>,
): Promise<{ result: T; peak: number; waited: number }> {
  const before = held();
  let peak = before;
  let waited = 0;
  let last = performance.now();
  const sample = (): void => {
    const now = performance.now();
    waited = Math.max(waited, now - last);
    last = now;
    peak = Math.max(peak, held());
  };
  const sampling = setInterval(sample, 5);
  try {
    const result = await run();
    sample();
    return { result, peak: peak - before, waited };
  } finally {
    clearInterval(sampling);
  }
}

/**
 * Run as the extension ships, never under Stryker, whose workers it names
 * (STRYKER_MUTATOR_WORKER): instrumented, a million records through counted
 * code take past the time Stryker gives its initial test run.
 */
const describeShipped =
  process.env['STRYKER_MUTATOR_WORKER'] === undefined ? describe : describe.skip;

describeShipped('a checkpoint at the ceiling of one object', () => {
  it(
    'keeps a million records whole, a page held at a time, leaves one more than that out by name, and previews without reading them again',
    async () => {
      const org = new HugeOrg();
      clock.now = T0;
      const opened = openCheckpointStore({
        root: join(dir, 'store'),
        locksDir: join(dir, 'locks'),
      });
      if (!('store' in opened)) throw new Error(`no store: ${opened.refusal.reason}`);
      const { store } = opened;
      vi.mocked(getJsforceConnection).mockResolvedValue({
        query: (soql: string, options?: { scanAll?: boolean }) => org.query(soql, options),
        queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
        describe: (objectApiName: string) => org.describe(objectApiName),
      } as never);

      const take = await costOf(() =>
        takeCheckpoint(
          {
            org,
            store,
            handler: {
              log: () => undefined,
              orgManager: { getOrg: () => ({ orgType: 'Developer' }) } as never,
              orgRegistry: {} as never,
            },
            now: () => new Date(T0),
          },
          {
            orgId: 'org-1',
            orgName: 'DEV-ED',
            alias: 'DEV-ED',
            username: 'tester@example.com',
            instanceUrl: 'https://example.my.salesforce.com',
            registered: { orgType: 'Developer' },
            mode: 'picked',
            objects: ['Contact', 'Opportunity'],
            name: 'Before UAT',
            maxTotal: OBJECT_ROWS_MAX,
          },
        ),
      );

      if (!take.result.taken) throw new Error(`refused: ${take.result.refusal.message}`);
      const { checkpoint, notChecked } = take.result;
      expect(checkpoint.status).toBe('ready');
      expect(notChecked).toEqual([]);
      expect(
        checkpoint.objects.map(({ objectApiName, records }) => [objectApiName, records]),
      ).toEqual([['Contact', 1_000_000]]);
      expect(org.pages).toBe(OBJECT_ROWS_MAX / PAGE);

      // Each record of the file under its own id, the first and the last.
      const folder = store.folderOf(checkpoint.org.organizationId, checkpoint.checkpointId);
      const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, 'Contact');
      expect(index.size).toBe(OBJECT_ROWS_MAX);
      expect(index.has(contact(1))).toBe(true);
      expect(index.has(contact(OBJECT_ROWS_MAX))).toBe(true);
      expect(index.has(contact(OBJECT_ROWS_MAX + 1))).toBe(false);

      // One past the ceiling: counted, said, and none of its records asked for.
      expect(checkpoint.scope.leftOut).toEqual([
        {
          objectApiName: 'Opportunity',
          code: 'pastTheLimit',
          records: 1_000_001,
          limit: 1_000_000,
          reason:
            'Opportunity has 1000001 records, more than any checkpoint holds of one object ' +
            '(1000000): left out of the checkpoint, and a rewind to it does not touch ' +
            'Opportunity. Data Export, in Setup, or a Bulk API query keeps a copy of it.',
        },
      ]);
      expect(org.statements.filter((soql) => soql.includes('Opportunity'))).toEqual([
        'SELECT COUNT() FROM Opportunity',
      ]);

      // The rows of a million contacts held together take more than twice this.
      expect(take.peak).toBeLessThan(300 * MB);
      expect(take.waited).toBeLessThan(paced(3_000));

      const read = org.pages;
      const preview = await costOf(() =>
        previewCheckpoint({ org, store }, rewindOf({ checkpoint, folder })),
      );
      if (!preview.result.previewed) throw new Error(preview.result.refusal.message);
      expect(preview.result.diff.objects).toEqual([]);
      expect(preview.result.diff.unread).toEqual([]);
      expect(org.pages).toBe(read);
      expect(preview.peak).toBeLessThan(200 * MB);
      expect(preview.waited).toBeLessThan(paced(5_000));
    },
    paced(240_000),
  );
});
