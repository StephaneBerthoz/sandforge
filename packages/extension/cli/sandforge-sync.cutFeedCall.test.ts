import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeSweepListing, ForgeTargetAutomation } from '@sandforge/shared';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
/** What the target runs as the removal writes, as it reads it: nothing. */
const automationRead = vi.fn(async (): Promise<ForgeTargetAutomation> => ({
  objectsRead: [],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({ read: automationRead })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main } from './sandforge-sync.js';

/**
 * A Sync run that wrote over a case, then was killed during a call of one
 * feed item, its removal's --sweep-list read over the org as the command line
 * reads it. The platform writes a status post and the post of a record's
 * creation itself, and a sweep reads them as its own, out of every class; but
 * the API takes an insert of either (probed on a scratch org: only a
 * TrackedChange is refused), so one the cut call may have written is read as
 * the call's. Read as the platform's, the post the call left was out of the
 * listing, and the call was settled with its row in the org.
 */
describe('sandforge-sync --remove --sweep-list of a run killed during a call of feed items', () => {
  /** A fake id: the object's prefix and a counter, the length of a real one. */
  const fakeId = (prefix: string, n: number): string =>
    `${prefix}${String(n).padStart(12, '0')}AAA`;
  const ORG_ID = '00D000000000001AAA';
  const ACCOUNT = fakeId('001', 1);
  const CASE = fakeId('500', 1);
  const POST = fakeId('0D5', 1);
  const COLLEAGUE = fakeId('005', 7);
  const runId = 'sandforge-sync-killed-feed';
  const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];

  let dir: string;
  let org: MemoryRemovalOrg;
  let stdout: string;
  let stderr: string;
  let runFile: string;
  /** When the run wrote: ten minutes ago, as the org dated the account it created. */
  let at: string;

  const fieldsOf = (list: Array<[string, string, string?]>) =>
    list.map(([name, type, to]) => ({
      name,
      label: name,
      type,
      ...(to ? { referenceTo: [to] } : {}),
    }));

  /**
   * The org once the run was killed: the account it created, the case it
   * wrote over, and the feed item `type` a second after the call went, or
   * `after` milliseconds, as the run's user — or nothing.
   */
  const orgAfterRun = (type: string | undefined, after = 1_000): void => {
    org = new MemoryRemovalOrg({
      Case: [{ childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true }],
    });
    org.add('Account', { Id: ACCOUNT }, at);
    org.add(
      'Case',
      {
        Id: CASE,
        CreatedById: COLLEAGUE,
        CreatedDate: '2026-01-01T10:00:00.000Z',
        LastModifiedById: MEMORY_ORG_USER,
      },
      at,
    );
    if (type !== undefined) {
      org.add(
        'FeedItem',
        { Id: POST, CreatedById: MEMORY_ORG_USER, Type: type, ParentId: CASE },
        new Date(Date.parse(at) + after).toISOString(),
      );
    }
    // The columns the real objects keep: a feed item has no Name and says
    // not who last modified it.
    org.changeSchema(
      'FeedItem',
      fieldsOf([
        ['Id', 'id'],
        ['CreatedById', 'reference', 'User'],
        ['CreatedDate', 'datetime'],
        ['LastModifiedDate', 'datetime'],
        ['SystemModstamp', 'datetime'],
        ['Type', 'picklist'],
        ['ParentId', 'reference', 'Case'],
      ]),
    );
    org.changeSchema(
      'Case',
      fieldsOf([
        ['Id', 'id'],
        ['CreatedById', 'reference', 'User'],
        ['CreatedDate', 'datetime'],
        ['LastModifiedById', 'reference', 'User'],
        ['LastModifiedDate', 'datetime'],
      ]),
    );
    const described = org.describe.bind(org);
    vi.spyOn(org, 'describe').mockImplementation(async (name: string) => ({
      ...((await described(name)) as object),
      queryable: true,
      deletable: true,
    }));
    vi.mocked(removalOrg).mockReturnValue(org);
    // The connection as the command line gets it, over the org: what a sweep
    // counts and reads goes to the org, as the removal's reads do.
    vi.mocked(makeConn).mockReturnValue({
      version: org.version,
      query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
          : soql.startsWith('SELECT OrganizationType')
            ? { records: [{ OrganizationType: 'Developer Edition' }] }
            : org.query(soql, options),
      ),
      queryMore: (url: string) => org.queryMore(url),
      request: (request: Parameters<MemoryRemovalOrg['request']>[0]) => org.request(request),
    } as unknown as Connection);
  };

  /**
   * The run's file as the kill left it: the call of `object` under way, its
   * answer never kept, no end; or, without one, the update of the case itself.
   */
  const cutDuring = (object: string | undefined): void => {
    const runs = join(dir, 'journal', SYNC_RUNS_DIR);
    mkdirSync(runs, { recursive: true });
    runFile = join(runs, `${runId}.ndjson`);
    const lines = [
      {
        run: {
          runId,
          configId: 'sandforge-sync',
          configName: 'sandforge-sync',
          sourceOrgId: 'SRC',
          targetOrgId: 'TGT',
          targetOrganizationId: ORG_ID,
          startedAt: at,
          answersNameJobs: true,
          runUserId: MEMORY_ORG_USER,
        },
      },
      { sending: { object: 'Account', rows: 1, at } },
      { object: 'Account', created: [ACCOUNT], at },
      { overwriting: { object: 'Case', backup: 'bk-cut-feed', ids: [CASE], at } },
      ...(object !== undefined
        ? [
            { overwrote: { object: 'Case', notWritten: [], at } },
            { sending: { object, rows: 1, at } },
          ]
        : []),
    ];
    writeFileSync(runFile, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  };

  /** What `--sweep-list --json` says of the call, and what it listed. */
  const listed = async (
    object = 'FeedItem',
  ): Promise<{ line: string; inFlightCall: unknown; listing: ForgeSweepListing }> => {
    await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')).catch(
      () => undefined,
    );
    const answer = JSON.parse(stdout) as { listing: ForgeSweepListing; inFlightCall?: unknown };
    const line =
      stderr.split('\n').find((one) => one.includes(`the call of 1 ${object} row(s)`)) ??
      '(no line)';
    return { line, inFlightCall: answer.inFlightCall, listing: answer.listing };
  };
  const lastLine = (): unknown =>
    JSON.parse(readFileSync(runFile, 'utf8').trim().split('\n').at(-1) ?? '');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-cut-feed-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    at = new Date(Date.now() - 10 * 60_000).toISOString();
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['TextPost', 'ChangeStatusPost', 'CreateRecordEvent'])(
    'keeps the call named, its row listed, when the org holds a %s of the run’s user the call may have written',
    async (type) => {
      orgAfterRun(type);
      cutDuring('FeedItem');

      const { line, inFlightCall, listing } = await listed();

      expect(line).toContain('stays named');
      expect(inFlightCall).not.toMatchObject({ settled: true });
      expect(lastLine()).not.toHaveProperty('callSettled');
      expect(listing.found).toEqual([expect.objectContaining({ objectApiName: 'FeedItem' })]);
      expect(org.all('FeedItem').map((row) => row.Id)).toEqual([POST]);
    },
  );

  it('settles the call when all the org holds is the tracked change of the run’s own update, which the API inserts for nobody', async () => {
    orgAfterRun('TrackedChange');
    cutDuring('FeedItem');

    const { listing } = await listed();

    expect(listing.found).toEqual([]);
    expect(stderr).not.toContain('stays named');
    expect(lastLine()).toHaveProperty('callSettled');
    expect(org.all('FeedItem').map((row) => row.Id)).toEqual([POST]);
  });

  it('still reads the status post of the run’s update as its own when the call it stopped during was of another object', async () => {
    orgAfterRun('ChangeStatusPost');
    cutDuring('Account');

    const { listing } = await listed('Account');

    expect(listing.found.some((found) => found.objectApiName === 'FeedItem')).toBe(false);
    expect(org.all('FeedItem').map((row) => row.Id)).toEqual([POST]);
  });

  it.each([
    ['whose update the kill cut, dated when it went', undefined, false],
    ['whose update was answered, half a minute before', 'Account', true],
  ])(
    'reads a status post half a minute after the write as the run’s own only for a run %s',
    async (_, object, listedThere) => {
      // An update the org was still saving when the run was killed is dated
      // when it went: its own post, seconds later, was listed as made by the
      // target's automation, and a sweep deleted it.
      orgAfterRun('ChangeStatusPost', 30_000);
      cutDuring(object);

      const { listing } = await listed(object ?? 'Case');

      expect(listing.found.some((found) => found.objectApiName === 'FeedItem')).toBe(listedThere);
    },
  );
});
