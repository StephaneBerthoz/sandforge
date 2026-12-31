import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  defaultBackupStoreOf,
  deletionsByOrg,
  expiredLine,
  openBackupStore,
  restoredSliceLines,
  restoreRefusedLines,
  restoreTargetOf,
  setLine,
  toolStoreOf,
  valuesOf,
  type StoreFolderFs,
} from './backupStore.js';
import { fileConfigStore } from './fileConfigStore.js';
import { BackupSetStore, type BackupSet } from '../src/modules/dataops/slices/backupSet.js';
import { parseArgs as parseBackupArgs } from './sandforge-backup.js';
import { parseArgs as parseDataOpsArgs } from './sandforge-dataops.js';

/** Whether the system gives files an owner and permission bits the store can rely on. */
const POSIX = process.platform !== 'win32';

describe('defaultBackupStoreOf', () => {
  it('keeps the snapshots in the user’s own SandForge folder, never in the shared temp directory', () => {
    expect(defaultBackupStoreOf({})).toBe(join(homedir(), '.sandforge', 'backups'));
    expect(defaultBackupStoreOf({})).not.toContain(tmpdir());
  });

  it('goes under the folder SANDFORGE_JOURNAL_DIR names, as the clone command’s journals do', () => {
    // Resolved as the store resolves it: on Windows the folder takes the
    // current drive, which a bare join leaves out.
    expect(defaultBackupStoreOf({ SANDFORGE_JOURNAL_DIR: '/srv/runner/sandforge' })).toBe(
      join(resolve('/srv/runner/sandforge'), 'backups'),
    );
    expect(defaultBackupStoreOf({ SANDFORGE_JOURNAL_DIR: '  ' })).toBe(
      join(homedir(), '.sandforge', 'backups'),
    );
  });

  it('keeps the state of Compare and Monitor beside it, each in a folder of its own', () => {
    // Both kept it in a fixed folder of the system's temp directory.
    expect(toolStoreOf('compare', {})).toBe(join(homedir(), '.sandforge', 'compare'));
    expect(toolStoreOf('monitor', { SANDFORGE_JOURNAL_DIR: '/srv/runner/sandforge' })).toBe(
      join(resolve('/srv/runner/sandforge'), 'monitor'),
    );
    expect(toolStoreOf('compare', {})).not.toContain(tmpdir());
  });

  it('is where both command lines put their snapshots when they are told no folder', () => {
    const store = defaultBackupStoreOf();
    expect(parseBackupArgs(['node', 'sandforge-backup', '--org', 'O', '--list']).storeDir).toBe(
      store,
    );
    expect(
      parseDataOpsArgs(['node', 'sandforge-dataops', 'anonymize', '--org', 'O', '--restore', 's'])
        .storeDir,
    ).toBe(store);
  });
});

describe('expiredLine', () => {
  const expired = { operationId: 'snap-1', days: 30, takenAt: '2026-10-01T09:00:00.000Z' };

  it('says what the retention removed, and of a dry run what a run would remove', () => {
    expect(expiredLine(expired)).toBe(
      'deleted snapshot snap-1, taken 2026-10-01T09:00:00.000Z: past the retention of 30 day(s) ' +
        '(--max-age-days, 0 keeps them all)',
    );
    expect(expiredLine(expired, true)).toBe(
      'a run would first delete snapshot snap-1, taken 2026-10-01T09:00:00.000Z: past the ' +
        'retention of 30 day(s) (--max-age-days, 0 keeps them all); a dry run deletes nothing',
    );
  });

  it('names what goes with the snapshot of a Sync run, gone or still to go', () => {
    const ofRun = { ...expired, syncRunId: 'run-7' };
    expect(expiredLine(ofRun)).toContain(
      '. It held what the Sync run run-7 wrote over: the removal of that run with sandforge sync ' +
        '--remove no longer puts those values back',
    );
    expect(expiredLine(ofRun, true)).toContain(
      '. It holds what the Sync run run-7 wrote over: once it is gone, the removal of that run ' +
        'with sandforge sync --remove no longer puts those values back',
    );
  });
});

describe('expiredLine of a backup left for a masking', () => {
  const awaitedBy = { id: 'mask-1', templateId: 'tpl-1', objects: ['Contact'] };
  const takenAt = '2026-10-01T09:00:00.000Z';

  it('says it stays, by its age or by the number kept', () => {
    const left = { operationId: 'mask-1-snapshot', takenAt, orgId: 'DEV', awaitedBy };
    expect(expiredLine({ ...left, days: 30 })).toBe(
      'snapshot mask-1-snapshot, taken 2026-10-01T09:00:00.000Z, is past the retention of 30 ' +
        'day(s) (--max-age-days) and stays: a masking that did not end reads it to go on',
    );
    expect(expiredLine(left)).toContain(', is past the number kept of its org and stays: ');
    expect(expiredLine({ ...left, days: 30 }, true)).toContain(' and would stay: ');
    const ofSet = { ...left, operationId: 'set-1', awaitedBy: { ...awaitedBy, setId: 'set-1' } };
    expect(expiredLine(ofSet)).toMatch(/^set set-1, taken /);
  });
});

describe('openBackupStore', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-store-test-'));
    made.push(dir);
    return dir;
  };

  it.runIf(POSIX)('makes the folder readable by its owner alone', () => {
    const dir = join(scratch(), 'nested', 'backups');

    expect(openBackupStore(dir)).toBeUndefined();

    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('opens a folder of the user’s own that is already there', () => {
    expect(openBackupStore(scratch())).toBeUndefined();
  });

  it('refuses a folder another user owns, who could read the snapshots and replace them', () => {
    const fs: StoreFolderFs = {
      mkdir: () => undefined,
      stat: () => ({ isDirectory: () => true, uid: 0 }),
      uid: () => 1000,
    };

    expect(openBackupStore('/tmp/sandforge-backups', fs)).toBe(
      'The store /tmp/sandforge-backups belongs to another user, who can read its snapshots and ' +
        'change them: name a folder of your own with --store.',
    );
  });

  it('opens any folder where the system has no owner to compare', () => {
    const fs: StoreFolderFs = {
      mkdir: () => undefined,
      stat: () => ({ isDirectory: () => true, uid: 0 }),
    };

    expect(openBackupStore('C:\\Users\\me\\.sandforge\\backups', fs)).toBeUndefined();
  });

  it('refuses a path that is a file, and says why one cannot be made', () => {
    const file = join(scratch(), 'a-file');
    writeFileSync(file, '');

    expect(openBackupStore(file)).toMatch(/^The store .* (is not a folder\.|could not be made: )/);
    expect(openBackupStore(join(file, 'under'))).toMatch(/^The store .* could not be made: /);
  });
});

describe('what a restore and a listing read of a set of slices, from the store alone', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-store-sets-'));
    made.push(dir);
    return dir;
  };

  /** A masking set of three slices of contacts, the second put back already, the fourth never taken. */
  function setIn(dir: string): BackupSet {
    const slice = (index: number, rows: number, extra: Record<string, unknown> = {}) => ({
      index,
      rows,
      snapshotId: `set-1-s000${index}`,
      state: 'masked' as const,
      masked: rows,
      refused: 0,
      deletedSince: 0,
      nothingToMask: 0,
      sizeUsed: 100,
      ...extra,
    });
    const set: BackupSet = {
      setId: 'set-1',
      kind: 'masking',
      orgId: 'ORG',
      size: 100,
      state: 'done',
      startedAt: '2026-11-01T08:00:00.000Z',
      lastActivityAt: '2026-11-02T08:00:00.000Z',
      requestsSpent: 12,
      objects: [
        {
          objectApiName: 'Contact',
          where: "LastName LIKE 'S%'",
          done: true,
          slices: [
            slice(1, 100),
            slice(2, 100, { state: 'restored', restoredAt: '2026-11-03T08:00:00.000Z' }),
            slice(3, 40),
            { ...slice(4, 0), state: 'pending' as const },
          ],
        },
      ],
    };
    new BackupSetStore(fileConfigStore(join(dir, 'snapshots.json'))).save(set);
    return set;
  }

  it('counts the slices a restore puts back as it chooses them: those not put back yet, every one, or those named', () => {
    const dir = scratch();
    const set = setIn(dir);
    const store = fileConfigStore(join(dir, 'snapshots.json'));

    expect(restoreTargetOf(store, 'set-1')).toEqual({
      words: 'set set-1 (the 2 slice(s) not put back yet, of 3)',
      objects: [{ objectApiName: 'Contact', records: 140 }],
      totalRecords: 140,
      // What it reads: the snapshots of the slices still to put back.
      parts: [
        { snapshotId: 'set-1-s0001', objectApiName: 'Contact', recordCount: 100 },
        { snapshotId: 'set-1-s0003', objectApiName: 'Contact', recordCount: 40 },
      ],
      // The whole of it: whether anything is left to put back is judged on that.
      set,
      // When the set began: an erasure since is read against it.
      keptAt: '2026-11-01T08:00:00.000Z',
    });
    expect(restoreTargetOf(store, 'set-1', { rewriteAll: true })?.totalRecords).toBe(240);
    expect(restoreTargetOf(store, 'set-1', { slices: [2] })).toMatchObject({
      words: 'set set-1 (slice(s) 2, of 3)',
      totalRecords: 100,
    });
    expect(restoreTargetOf(store, 'nothing')).toBeUndefined();
  });

  it('lists a set in one line, its filter, its slices and when the retention removes it', () => {
    const set = setIn(scratch());

    expect(setLine(set, 30)).toBe(
      "set-1  2026-11-01T08:00:00.000Z  ORG  Contact (where LastName LIKE '…')  4 slice(s) of up " +
        'to 100  240 record(s)  masking, done  expires 2026-12-02 UTC',
    );
    expect(setLine(set, 0)).toMatch(/kept \(--max-age-days 0\)$/);
    const tasks = { ...set.objects[0], objectApiName: 'Task', where: undefined, archived: 2 };
    expect(setLine({ ...set, objects: [tasks] }, 30)).toContain('  Task(2 archived)  ');
  });

  it('lists a backup in slices that is not done as partial, a masking set left open as open', () => {
    const set = setIn(scratch());

    expect(setLine({ ...set, kind: 'backup', state: 'open' }, 30)).toContain('  backup, partial  ');
    // The retention leaves it while its run may be carried on.
    expect(setLine({ ...set, state: 'open' }, 30)).toMatch(
      / {2}masking, open {2}expires 2026-12-02 UTC, or once its masking ends if later$/,
    );
  });

  it('says each slice a restore reached, and one it put back before', () => {
    expect(
      restoredSliceLines({
        slices: [
          { index: 1, objectApiName: 'Contact', restored: 3, failed: 1, unchanged: 96 },
          {
            index: 2,
            objectApiName: 'Contact',
            restored: 0,
            failed: 0,
            unchanged: 0,
            skipped: true,
          },
          {
            index: 3,
            objectApiName: 'Contact',
            restored: 0,
            failed: 0,
            unchanged: 100,
            broughtBack: 40,
            valuesRefused: 2,
          },
        ],
      }),
    ).toEqual([
      '  slice 1  Contact  put back 3  refused 1  unchanged 96',
      '  slice 2  Contact  put back before, not read again (--slice or --rewrite-all puts it back again)',
      '  slice 3  Contact  put back 0  refused 0  unchanged 100  from the recycle bin 40  short of a value 2',
    ]);
    expect(restoredSliceLines({ message: 'a snapshot' })).toEqual([]);
  });

  it('names each row a restore was refused, by its Id, and counts those it does not', () => {
    const locked = { objectApiName: 'Contact', message: 'UNABLE_TO_LOCK_ROW: locked' };
    expect(
      restoreRefusedLines({
        totalFailed: 12,
        errors: [{ ...locked, id: '003000000000001AAA' }, locked],
      }),
    ).toEqual([
      '  refused Contact 003000000000001AAA: UNABLE_TO_LOCK_ROW: locked',
      '  refused Contact: UNABLE_TO_LOCK_ROW: locked',
      '  and 10 more refused',
    ]);
    // One someone changed as its update waited is left, the org having refused nothing of it.
    const theirs = { objectApiName: 'Contact', message: 'CHANGED_SINCE_SENT: left as it is' };
    expect(restoreRefusedLines({ totalFailed: 3, errors: [locked, theirs] })).toEqual([
      '  refused Contact: UNABLE_TO_LOCK_ROW: locked',
      '  left Contact: CHANGED_SINCE_SENT: left as it is',
      '  and 1 more not put back',
    ]);
    expect(restoreRefusedLines({ totalFailed: 1, errors: [locked] })).toHaveLength(1);
    expect(restoreRefusedLines({ totalFailed: 0, errors: [] })).toEqual([]);
    expect(restoreRefusedLines({ message: 'a refusal of the whole restore' })).toEqual([]);
  });

  it('reads every value a flag is given, the flag given again', () => {
    expect(valuesOf(['--slice', '1', '--org', 'O', '--slice', '2,3'], '--slice')).toEqual([
      '1',
      '2,3',
    ]);
    expect(valuesOf(['--slice'], '--slice')).toEqual([]);
  });

  it('groups the ids a deletion names by the org the store took each of, a slice and a set as their own, an unknown one in none', () => {
    const dir = scratch();
    setIn(dir);
    const store = fileConfigStore(join(dir, 'snapshots.json'));
    store.set('backup:op-a', { operationId: 'op-a', orgId: 'DEV', timestamp: 't' });
    store.set('backup:op-a:Contact', [{ Id: '003xx0000000001AAA' }]);
    store.set('backup:op-b', { operationId: 'op-b', orgId: 'OLD-DEV', timestamp: 't' });
    store.set('backup:set-1-s0001', { operationId: 'set-1-s0001', orgId: 'ORG', origin: 'slice' });

    expect(
      deletionsByOrg(store, ['op-a', 'op-b', 'set-1', 'set-1-s0001', 'nowhere', 'op-a:Contact']),
    ).toEqual(
      new Map([
        ['DEV', ['op-a']],
        ['OLD-DEV', ['op-b']],
        ['ORG', ['set-1', 'set-1-s0001']],
      ]),
    );
  });

  it('finds what a deletion names of the org given, under whichever alias it was taken', () => {
    const store = fileConfigStore(join(scratch(), 'snapshots.json'));
    const of = (id: string, orgId: string, organizationId?: string): void =>
      store.set(`backup:${id}`, { operationId: id, orgId, organizationId, timestamp: 't' });
    of('op-a', 'uat', '00D000000000001AAA');
    of('op-b', 'uat-bis', '00D000000000001');
    of('op-c', 'qa', '00D000000000002AAA');
    of('op-d', 'old');

    expect(deletionsByOrg(store, ['op-a', 'op-b', 'op-c', 'op-d', 'gone'], 'uat')).toEqual(
      new Map([
        // What the org does not hold is asked of it under its own name, and found there no more.
        ['uat', ['op-a', 'op-c', 'op-d', 'gone']],
        ['uat-bis', ['op-b']],
      ]),
    );
  });
});
