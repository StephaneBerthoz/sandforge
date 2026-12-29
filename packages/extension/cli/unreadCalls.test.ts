/**
 * The word that settles a call no sweep can check (`--accept-unread-call`),
 * refused while a record of the run still dates the call's window: its
 * refusal names the way out that ends, played here to its end. Of a run whose
 * records two users created, the listing it named first is refused too, and
 * named alone, the two refusals sent the person from one to the other.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { describeContacts } from '../src/test/describedContacts.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { earlierRunOpenOf } from '../src/modules/sync/earlierRunOpen.js';
import { cliEarlierRuns } from './syncEarlierRuns.js';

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
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async (): Promise<ForgeTargetAutomation> => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main } from './sandforge-sync.js';
import { settlesAtAWordAlone, wordAloneEnd } from './unreadCalls.js';
import type { SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);
/** A user other than the one the run wrote as. */
const OTHER_USER = fakeId('005', 42);

describe('--accept-unread-call refused while a record of the run dates the call’s window', () => {
  let dir: string;
  let org: MemoryRemovalOrg;
  let runFile: string;
  let stdout: string;
  let stderr: string;
  /** When the run wrote, ten minutes ago, as the org dated its accounts. */
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  const plus = (ms: number): string => new Date(Date.parse(at) + ms).toISOString();
  /** The call as the word names it. */
  const word = `Contact@${at}`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-unread-calls-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    // Its clock read as it is asked: a test moves both clocks.
    org = new MemoryRemovalOrg({}, { now: () => Date.now() });
    vi.mocked(removalOrg).mockReturnValue(org);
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
    // A run of a saved configuration, its user kept nowhere: two accounts,
    // then a call of contacts that broke once out, and its end.
    const runs = join(dir, 'journal', SYNC_RUNS_DIR);
    mkdirSync(runs, { recursive: true });
    runFile = join(runs, 'sandforge-sync-two-creators.ndjson');
    writeFileSync(
      runFile,
      [
        {
          run: {
            runId: 'sandforge-sync-two-creators',
            configId: 'cfg-1',
            configName: 'cfg-1',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            targetOrganizationId: ORG_ID,
            startedAt: at,
            answersNameJobs: true,
          },
        },
        { sending: { object: 'Account', rows: 2, at } },
        { object: 'Account', created: [A1, A2], at },
        { sending: { object: 'Contact', rows: 3, at } },
        { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
        { end: { at: plus(2_000), status: 'partial' } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    // Created by two users, as the org tells them.
    org.add('Account', { Id: A1, CreatedById: MEMORY_ORG_USER }, at);
    org.add('Account', { Id: A2, CreatedById: OTHER_USER }, at);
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  /** `main`, its exit code: 0 when it returns. */
  const exitOf = async (...args: string[]): Promise<number> => {
    stdout = '';
    stderr = '';
    try {
      await main(['node', 'sandforge-sync.ts', ...args]);
      return 0;
    } catch (err: unknown) {
      return Number(/exit (\d+)/.exec(String(err))?.[1] ?? -1);
    }
  };
  /** The run's accounts deleted by hand, then emptied from the recycle bin. */
  const emptied = (): void => {
    for (const id of [A1, A2]) {
      org.trash('Account', id);
      org.purge(id);
    }
  };
  /** Why the next run of the configuration is refused, or undefined when it is not. */
  const refused = async (): Promise<string | undefined> =>
    (
      await earlierRunOpenOf(
        cliEarlierRuns(nodeSyncRunCreations(join(dir, 'journal')), { id: ORG_ID }, 'TGT'),
        { id: 'cfg-1', sourceOrgId: 'SRC' },
        [{ objectApiName: 'Contact' }],
        new Map(),
      )
    ).refusal;

  it('names, beside the listing, the way out of a run whose records two users created, and that way settles the call', async () => {
    // The listing is refused: whose records came with the run cannot be told.
    expect(await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')).toBe(3);
    expect(JSON.parse(stdout).listing.refusal).toContain(
      "The run's records were created by 2 different users",
    );

    // The word is refused while the accounts date the window, and says what ends it.
    expect(
      await exitOf('--remove', runFile, '--target', 'TGT', '--accept-unread-call', word, '--json'),
    ).toBe(1);
    expect(stderr + stdout).toContain('UNREAD_CALL_READABLE');
    expect(stderr + stdout).toContain(
      "Should --sweep-list be refused, two users having created the run's records, the run's " +
        'removal without --accept-unread-call deletes them, and once neither the org nor its ' +
        'recycle bin holds any of them, --accept-unread-call settles the call. Nothing was ' +
        'deleted.',
    );
    expect(org.deletes).toEqual([]);
    expect(await refused()).toContain('that broke once it was out');

    // As it says: the removal takes the accounts back, the call named still…
    expect(await exitOf('--remove', runFile, '--target', 'TGT', '--json')).toBe(3);
    expect(org.all('Account')).toEqual([]);
    // …and once the recycle bin holds them no more, the word settles the call.
    org.purge(A1);
    org.purge(A2);
    expect(
      await exitOf('--remove', runFile, '--target', 'TGT', '--accept-unread-call', word, '--json'),
    ).toBe(0);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'accepted' });
    expect(await refused()).toBeUndefined();
  });

  it('is refused while the org may still be writing the call, with the time to give the word again', async () => {
    // Settled four minutes after the call went, the next run of the
    // configuration copied its contacts, and the org wrote them after.
    emptied();
    const accept = ['--remove', runFile, '--target', 'TGT', '--accept-unread-call', word, '--json'];
    const before = readFileSync(runFile, 'utf8');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(at) + 4 * 60_000);

    expect(await exitOf(...accept)).toBe(1);

    const { refused: said } = JSON.parse(stdout) as { refused: { code: string; retryAt: string } };
    expect(said.code).toBe('CALL_UNDERWAY');
    expect(Math.abs(Date.parse(said.retryAt) - Date.parse(at) - 600_000)).toBeLessThan(5_000);
    expect(stderr).toContain(`the call of 3 Contact row(s) ${word} is not to settle yet`);
    expect(org.deletes).toEqual([]);
    expect(readFileSync(runFile, 'utf8')).toBe(before);
    expect(await refused()).toContain('that broke once it was out');

    // At the time it gives, the same line settles the call.
    vi.setSystemTime(Date.parse(said.retryAt));
    expect(await exitOf(...accept)).toBe(3);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'accepted' });
    expect(await refused()).toBeUndefined();
  });

  it('is refused to a user without View All Data, who may not see a record of the run, and settles the call for one who has it', async () => {
    // Both accounts are in the org, hidden from the user by its sharing: a
    // read answers none of them, live or in the recycle bin, as if gone.
    const seen = MemoryRemovalOrg.prototype.queryDeleted;
    const accounts = org.all('Account').length;
    vi.spyOn(org, 'queryDeleted').mockImplementation(async function (soql: string) {
      return / FROM Account /.test(soql) ? { records: [] } : seen.call(org, soql);
    });
    const permissions = { Id: fakeId('0', 1), PermissionsViewAllData: false };
    org.add('UserPermissionAccess', permissions, at);
    const accept = ['--remove', runFile, '--target', 'TGT', '--accept-unread-call', word, '--json'];

    expect(await exitOf(...accept)).toBe(1);
    expect(stderr + stdout).toContain(
      '--accept-unread-call: the user the org is read as has no View All Data: a record of the ' +
        "run it cannot see may still be in the org or its recycle bin, and date the call's " +
        'window. Run the same command as a user who has View All Data. Nothing was deleted.',
    );
    expect(org.deletes).toEqual([]);
    expect(org.all('Account')).toHaveLength(accounts);
    // The call is named still, and the next run of the configuration refused for it.
    expect(await refused()).toContain('that broke once it was out');

    // The same command as a user who has it: the accounts are there to see, and date the window.
    vi.mocked(org.queryDeleted).mockRestore();
    org.edit('UserPermissionAccess', permissions.Id, { PermissionsViewAllData: true });
    expect(await exitOf(...accept)).toBe(1);
    expect(stderr + stdout).toContain('records the run created are still in the org');
    // Gone from the org for good, the word settles the call.
    emptied();
    // The removal it rides on finds no account to take, and says so (exit 3).
    expect(await exitOf(...accept)).toBe(3);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'accepted' });
    expect(await refused()).toBeUndefined();
  });

  it('is refused while the permissions of the user cannot be read, saying why', async () => {
    emptied();
    org.refuseRead.set('UserPermissionAccess', {
      errorCode: 'INVALID_TYPE',
      message: "sObject type 'UserPermissionAccess' is not supported.",
    });

    expect(
      await exitOf('--remove', runFile, '--target', 'TGT', '--accept-unread-call', word, '--json'),
    ).toBe(1);
    expect(stderr + stdout).toContain(
      'whether the user the org is read as has View All Data could not be read (INVALID_TYPE: ' +
        "sObject type 'UserPermissionAccess' is not supported.)",
    );
    expect(await refused()).toContain('that broke once it was out');
  });

  it('settles by its own look the call of a run that created nothing, whose user its writes tell', async () => {
    // Its window is dated by its writes, and nothing of the call is in it.
    describeContacts(org);
    writeFileSync(
      runFile,
      [
        {
          run: {
            runId: 'sandforge-sync-two-creators',
            configId: 'cfg-1',
            configName: 'cfg-1',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            targetOrganizationId: ORG_ID,
            startedAt: at,
            answersNameJobs: true,
            runUserId: MEMORY_ORG_USER,
          },
        },
        { sending: { object: 'Contact', rows: 3, at } },
        { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
        { end: { at: plus(2_000), status: 'failure' } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    // A contact made then, by someone else: none of the call's.
    org.add('Contact', { Id: fakeId('003', 9), CreatedById: OTHER_USER }, at);

    expect(
      await exitOf('--remove', runFile, '--target', 'TGT', '--accept-unread-call', word, '--json'),
    ).toBe(0);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'sweep-list' });
    expect(await refused()).toBeUndefined();
  });
});

describe('the word alone, where the removal it rides on is refused', () => {
  const word = {
    acceptUnreadCalls: ['Contact@2026-10-14T08:00:06.000Z'],
    sweep: false,
    muteAutomation: false,
  };
  /** A run whose only open thing is its call: nothing written over, deleted or under way in a job. */
  const callOnly = { created: [], end: undefined } as unknown as SyncRunKept;

  it('goes on with the word alone, nothing to give back, bring back or read back, no sweep and no mute', () => {
    expect(settlesAtAWordAlone(word, callOnly)).toBe(true);
  });

  it('never goes on for a line without the word, or with a sweep or a mute, which would write', () => {
    expect(settlesAtAWordAlone({ ...word, acceptUnreadCalls: [] }, callOnly)).toBe(false);
    expect(settlesAtAWordAlone({ sweep: false, muteAutomation: false }, callOnly)).toBe(false);
    expect(settlesAtAWordAlone({ ...word, sweep: true }, callOnly)).toBe(false);
    expect(settlesAtAWordAlone({ ...word, muteAutomation: true }, callOnly)).toBe(false);
  });

  it('goes on for a run with values to give back or records to bring back, which the word leaves as they are', () => {
    // Refused for them, the call of a run that wrote over a record had no
    // way out in a production org: its listing named the word.
    const over = { objectApiName: 'Account', ids: [fakeId('001', 9)] };
    expect(settlesAtAWordAlone(word, { ...callOnly, overwritten: [over] } as SyncRunKept)).toBe(
      true,
    );
    expect(settlesAtAWordAlone(word, { ...callOnly, deleted: [over] } as SyncRunKept)).toBe(true);
  });

  it('never goes on for a run with a Bulk API job to read back, which only a removal takes', () => {
    expect(
      settlesAtAWordAlone(word, {
        ...callOnly,
        jobs: [{ objectApiName: 'Account', rows: 2, at: '2026-10-14T08:00:06.000Z' }],
      } as unknown as SyncRunKept),
    ).toBe(false);
  });

  it('goes on with a job’s word, for a run whose every open job it names', () => {
    const job = fakeId('750', 1);
    const accepts = { acceptUnreadJobs: [job], sweep: false, muteAutomation: false };
    const run = (...ids: string[]) =>
      ({
        ...callOnly,
        jobs: ids.map((id) => ({
          objectApiName: 'Account',
          rows: 2,
          at: '2026-10-14T08:00:06.000Z',
          job: id,
        })),
      }) as unknown as SyncRunKept;

    expect(settlesAtAWordAlone(accepts, run(job))).toBe(true);
    expect(settlesAtAWordAlone({ ...accepts, ...word }, run(job))).toBe(true);
    expect(settlesAtAWordAlone(accepts, run(job, fakeId('750', 2)))).toBe(false);
    expect(settlesAtAWordAlone({ ...accepts, sweep: true }, run(job))).toBe(false);
  });

  it('counts the records the run created as left, but once a call’s word found none of them', () => {
    const run = {
      created: [{ objectApiName: 'Account', ids: [fakeId('001', 9)] }],
      end: { at: '2026-10-14T08:00:06.000Z', status: 'failure' },
    } as unknown as SyncRunKept;

    const byJob = wordAloneEnd('PROD', run, { acceptUnreadJobs: [fakeId('750', 1)] });
    expect(byJob.status).toBe('partial');
    expect(byJob.lines.join('\n')).toContain('1 record(s) the run created are in its file');
    expect(wordAloneEnd('PROD', run, word)).toMatchObject({ status: 'success' });
  });

  it('ends partial, saying them yours to give back and bring back, while values or records are left', () => {
    const at = '2026-10-14T08:00:06.000Z';
    const end = wordAloneEnd('PROD', {
      created: [],
      end: { at, status: 'partial' },
      overwritten: [{ objectApiName: 'Account', ids: [fakeId('001', 9)], backup: 'bk-1' }],
      deleted: [{ objectApiName: 'Contact', ids: [fakeId('003', 9), fakeId('003', 10)] }],
    } as unknown as SyncRunKept);

    expect(end.status).toBe('partial');
    expect(end.lines.join('\n')).toContain(
      '1 record(s) the run wrote over keep its values: no command gives them back in PROD, they ' +
        'are yours to give back by hand',
    );
    expect(end.lines.join('\n')).toContain(
      '2 record(s) the run deleted stay in the recycle bin of PROD',
    );
    expect(end.lines.join('\n')).not.toContain('brings back no more');
  });

  it('counts apart, of the records to bring back by hand, those Salesforce brings back no more', () => {
    const end = wordAloneEnd('PROD', {
      created: [],
      end: { at: '2026-10-14T08:00:06.000Z', status: 'partial' },
      deleted: [{ objectApiName: 'Contact', ids: [fakeId('003', 9), fakeId('003', 10)] }],
      notComingBack: [{ objectApiName: 'Contact', ids: [fakeId('003', 9)] }],
    } as unknown as SyncRunKept);

    expect(end.status).toBe('partial');
    expect(end.lines.join('\n')).toContain(
      '1 record(s) the run deleted stay in the recycle bin of PROD',
    );
    const lost =
      '  1 record(s) the run deleted that Salesforce brings back no more, deleted before a ' +
      'record they hang from or name';
    expect(end.lines).toContain(lost);

    // Nor is one its removal would have made again elsewhere brought back by hand.
    const kept = wordAloneEnd('PROD', {
      created: [],
      end: { at: '2026-10-14T08:00:06.000Z', status: 'partial' },
      deleted: [{ objectApiName: 'AccountContactRelation', ids: [fakeId('07k', 9)] }],
      notComingBack: [{ objectApiName: 'AccountContactRelation', ids: [fakeId('07k', 9)] }],
      relationsKept: { backup: 'sync-before-1', ids: [fakeId('07k', 9)] },
    } as unknown as SyncRunKept);
    expect(kept.lines).toContain(lost);

    // Nothing of those is left to do by hand.
    const alone = wordAloneEnd('PROD', {
      created: [],
      end: { at: '2026-10-14T08:00:06.000Z', status: 'partial' },
      deleted: [{ objectApiName: 'Contact', ids: [fakeId('003', 9)] }],
      notComingBack: [{ objectApiName: 'Contact', ids: [fakeId('003', 9)] }],
    } as unknown as SyncRunKept);
    expect(alone.lines).toContain(lost);
    expect(alone.status).toBe('success');
  });

  it('ends partial, naming them, while a call of the run stays named; success once none does', () => {
    const at = '2026-10-14T08:00:06.000Z';
    const still = wordAloneEnd('PROD', {
      created: [],
      brokenCalls: [{ objectApiName: 'Contact', rows: 3, at, brokeAt: at }],
      end: { at, status: 'partial' },
    } as unknown as SyncRunKept);
    expect(still.status).toBe('partial');
    expect(still.lines.join('\n')).toContain(`1 call(s) of the run stay named: Contact@${at}`);

    const settled = wordAloneEnd('PROD', {
      created: [],
      end: { at, status: 'partial' },
    } as unknown as SyncRunKept);
    expect(settled.status).toBe('success');
    expect(settled.lines.join('\n')).toContain(
      'PROD takes no delete: the removal is not made there, and nothing of the run is deleted',
    );
  });
});
