import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SyncConfig } from '@sandforge/shared';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import type { LockSelf } from '../checkpoint/linkedLock.js';
import {
  runGoingOnLine,
  runGoingOnRefusal,
  syncRunLockFileOf,
  syncRunLockIn,
  type SyncRunLockPlace,
} from './syncRunLock.js';

const TARGET = '00D000000000002AAA';
const NOW = Date.parse('2026-11-20T02:00:00.000Z');

/** Another process of this machine, started an hour before {@link NOW}. */
const OTHER: LockSelf = {
  host: hostname(),
  pid: ANOTHER_PID,
  startedAt: new Date(NOW - 60 * 60_000).toISOString(),
};

const checks = (alive: boolean, now = NOW) => ({
  isAlive: () => alive,
  bootedAt: () => NOW - 3 * 60 * 60_000,
  now: () => now,
});

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function store(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-lock-'));
  made.push(dir);
  return dir;
}

function config(
  over: Partial<SyncConfig> = {},
  operation = 'insert',
  object: Record<string, unknown> = {},
): SyncConfig {
  return {
    id: 'cfg-1',
    name: 'Contacts to QA',
    sourceOrgId: 'source',
    targetOrgId: 'target',
    direction: 'source_to_target',
    mode: 'full',
    objects: [{ objectApiName: 'Contact', operation, ...object }],
    conflictStrategy: 'source_wins',
    ...over,
  } as unknown as SyncConfig;
}

function lockOf(storagePath: string, over: Partial<SyncRunLockPlace> = {}) {
  return syncRunLockIn({
    storagePath,
    ranFrom: 'editor',
    target: TARGET,
    isSaved: () => true,
    log: () => undefined,
    ...over,
  });
}

/** The way to let go of a lock that was taken; a failed test when it was not. */
function held(outcome: ReturnType<ReturnType<typeof syncRunLockIn>>): () => void {
  if (outcome === undefined || !('release' in outcome)) {
    throw new Error(`the lock was not taken: ${JSON.stringify(outcome)}`);
  }
  return outcome.release;
}

describe('the run lock of a saved configuration', () => {
  it('refuses a second run while the first goes on, naming since when and the way out, then lets it go', () => {
    const dir = store();
    const release = held(lockOf(dir)(config()));

    const second = lockOf(dir)(config());

    expect(second).toMatchObject({
      refusal: expect.stringMatching(
        /^"Contacts to QA" is already running into this org: a run in VS Code started at \d{4}-\d\d-\d\dT[\d:.]+Z \(process \d+ on .+\) has not ended, and both would create the same records\. Nothing was written\. Run this one again once that run ends, or cancel that run first: in Live Operations on the Monitor page\.$/,
      ),
    });
    release();
    held(lockOf(dir)(config()))();
    expect(readdirSync(join(dir, 'sync-links'))).toEqual([]);
  });

  it('names a run of the command line by the way it is stopped there', () => {
    const dir = store();
    held(
      lockOf(dir, { ranFrom: 'commandLine', options: { self: OTHER, checks: checks(true) } })(
        config(),
      ),
    );

    const second = lockOf(dir, { options: { checks: checks(true) } })(config());

    expect(second).toEqual({
      refusal:
        '"Contacts to QA" is already running into this org: a run from the command line ' +
        `started at 2026-11-20T02:00:00.000Z (process ${ANOTHER_PID} on ${hostname()}) ` +
        'has not ended, and both would create the same records. Nothing was written. ' +
        'Run this one again once that run ends, or cancel that run first: with Ctrl+C where it runs.',
    });
  });

  it('takes over the lock of a process that is gone, and one older than a day', () => {
    const gone = store();
    held(lockOf(gone, { options: { self: OTHER, checks: checks(true) } })(config()));
    held(lockOf(gone, { options: { checks: checks(false) } })(config()))();

    const old = store();
    held(lockOf(old, { options: { self: OTHER, checks: checks(true) } })(config()));
    const later = NOW + 25 * 60 * 60_000;
    held(lockOf(old, { options: { checks: checks(true, later) } })(config()))();
  });

  it('names the run that holds it to one that only asks, and takes nothing', () => {
    const dir = store();
    const asks = lockOf(dir, { options: { checks: checks(true) } });
    expect(asks.goingOn?.(config())).toBeUndefined();
    const release = held(
      lockOf(dir, { ranFrom: 'commandLine', options: { self: OTHER, checks: checks(true) } })(
        config(),
      ),
    );

    const running = asks.goingOn?.(config());

    expect(running).toEqual({ startedAt: '2026-11-20T02:00:00.000Z', from: 'commandLine' });
    expect(runGoingOnLine(running!)).toMatch(
      /^another run of this configuration into this org is going on, started at 2026-11-20T02:00:00\.000Z from the command line: .+ before that run ends$/,
    );
    // What it refuses a run for, as a dry run says it, with the way out a run is told.
    expect(runGoingOnRefusal(running!)).toEqual({
      code: 'SYNC_ALREADY_RUNNING',
      message:
        'A run of this configuration into this org, started at 2026-11-20T02:00:00.000Z from ' +
        'the command line, has not ended, and both would create the same records. Run this one ' +
        'once that run ends, or cancel that run first: with Ctrl+C where it runs.',
    });
    expect(runGoingOnRefusal({ ...running!, from: 'editor' }).message).toMatch(
      /in VS Code, has not ended.+ first: in Live Operations on the Monitor page\.$/,
    );
    // Neither a run that keeps none, nor one whose process is gone.
    expect(asks.goingOn?.(config({}, 'update'))).toBeUndefined();
    expect(lockOf(dir, { options: { checks: checks(false) } }).goingOn?.(config())).toBeUndefined();
    release();
    expect(readdirSync(join(dir, 'sync-links'))).toEqual([]);
  });

  it('keeps apart neither two configurations, nor two targets of one', () => {
    const dir = store();
    const releases = [
      held(lockOf(dir)(config())),
      held(lockOf(dir)(config({ id: 'cfg-2' }))),
      held(lockOf(dir, { target: '00D000000000003AAA' })(config())),
    ];
    for (const release of releases) release();
  });

  it('is taken by a run that creates records of a saved configuration alone', () => {
    const dir = store();

    expect(lockOf(dir)(config({}, 'update'))).toBeUndefined();
    expect(lockOf(dir, { isSaved: () => false })(config())).toBeUndefined();

    expect(existsSync(join(dir, 'sync-links'))).toBe(false);
  });

  it('is taken by an upsert matched on fields, which creates the records its key finds none of', () => {
    const dir = store();
    const keyed = config({}, 'upsert', { matchKey: ['Email'] });
    const release = held(lockOf(dir)(keyed));

    expect(lockOf(dir)(keyed)).toMatchObject({
      refusal: expect.stringMatching(/^"Contacts to QA" is already running into this org: /),
    });
    release();
    // The org matches an upsert on an External ID as it writes each row, and
    // an update matched on fields creates nothing.
    expect(lockOf(dir)(config({}, 'upsert', { externalIdField: 'Ext_Id__c' }))).toBeUndefined();
    expect(lockOf(dir)(config({}, 'update', { matchKey: ['Email'] }))).toBeUndefined();
    expect(readdirSync(join(dir, 'sync-links'))).toEqual([]);
  });

  it('never uses the id of a configuration as a path', () => {
    const file = syncRunLockFileOf('/store', '../../etc/passwd', TARGET);

    expect(file.startsWith(join('/store', 'sync-links', 'run-'))).toBe(true);
    expect(file).toMatch(/run-[0-9a-f]{32}\.lock$/);
  });

  it('lets the run go where no lock can be made, and says it', () => {
    const dir = store();
    // A file where the folder of the pairs should be.
    writeFileSync(join(dir, 'sync-links'), '');
    const log = vi.fn();

    expect(lockOf(dir, { log })(config())).toBeUndefined();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toMatch(
      /^No lock could be made for the runs of "Contacts to QA" in .+: the run goes on, and nothing stops another run/,
    );
  });
});
