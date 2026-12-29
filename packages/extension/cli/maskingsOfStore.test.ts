import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { MaskingWaiting } from '@sandforge/shared';
import type { ConfigStore } from '../src/core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import {
  MaskingCheckpointStore,
  type MaskingProgress,
} from '../src/modules/dataops/MaskingCheckpointStore.js';
import { askedOfMasking, type AskedOfMasking } from '../src/modules/dataops/maskingLine.js';
import { snapshotsOfRuns } from '../src/modules/dataops/maskingRebuilt.js';
import { MaskingJournals, maskingJournalFile } from '../src/modules/dataops/maskingWriteAhead.js';
import { RUN_FORGOTTEN } from '../src/modules/dataops/restoredRuns.js';
import { storageWrittenDirOf } from '../src/modules/forge/storageWritten.js';
import { CallsOut } from '../src/modules/sync/callsOut.js';
import { openMasking } from '../src/test/openMasking.js';
import { fileConfigStore } from './fileConfigStore.js';
import { maskingsOfStore, maskingsWaitingIn } from './maskingsOfStore.js';

const ORG_ID = '00D000000000001AAA';
const OTHER_ORG_ID = '00D000000000002AAA';
/** The org of the test, as a command line names it. */
const DEV = { alias: 'DEV', organizationId: ORG_ID };
const FINGERPRINT = 'a'.repeat(64);
const AT = '2026-01-01T00:00:00.000Z';

const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** The folder the journals of a store are in. */
const journalsIn = (storeDir: string): string =>
  join(new BackupRecordStore(nodeBackupFiles(storeDir)).directory, '..', 'masking-journal');

/** The journals of a store, as a process killed since wrote them, and as a resume reads them. */
function journalsOf(storeDir: string, config: ConfigStore): MaskingJournals {
  return new MaskingJournals({
    backups: () => new BackupRecordStore(nodeBackupFiles(storeDir)).directory,
    checkpoints: () => new MaskingCheckpointStore(config),
    log: () => undefined,
    snapshots: (orgId, templateId) => snapshotsOfRuns(config, orgId, templateId),
    setOpen: () => false,
    writtenByOthers: () => [],
    self: { pid: 999_999_999, startedAt: AT },
    checks: { isAlive: () => false },
  });
}

/**
 * A run killed past two pages of contacts, its snapshot kept.
 *
 * @param of.asked - What it was asked for, as this version keeps it; an earlier one kept none.
 * @param of.cut - Whether the line of its second call does not read.
 */
function killed(
  storeDir: string,
  config: ConfigStore,
  of: { asked?: AskedOfMasking; cut?: boolean } = {},
): MaskingJournals {
  const journals = journalsOf(storeDir, config);
  const { asked, cut } = of;
  const run = {
    runId: 'run-1',
    orgId: 'DEV',
    templateId: 'tpl-1',
    snapshot: true,
    ...(asked
      ? { asked, kept: { fingerprint: FINGERPRINT, objects: ['Contact'], snapshot: true, asked } }
      : {}),
  };
  config.set(
    'backup:run-1-snapshot',
    {
      operationId: 'run-1-snapshot',
      orgId: 'DEV',
      organizationId: ORG_ID,
      timestamp: AT,
      masking: { runId: 'run-1', templateId: 'tpl-1', leftUnsaid: true },
    },
    'backups',
  );
  const progress: MaskingProgress = { objectApiName: 'Contact', done: false, refused: [] };
  const journal = journals.begin(
    { ...run, fingerprint: FINGERPRINT },
    () => ({ objects: [progress] }),
    { namesGiven: () => 'AAAA' },
  );
  journals.firstWrite(run, journal).before();
  for (const n of [1, 2]) {
    const page = [{ Id: contact(n), Email: `masked-${n}@example.invalid` }];
    journal?.sent(progress, page);
    progress.afterId = contact(n);
    journal?.answered(progress, page, []);
  }
  if (cut) {
    const file = maskingJournalFile(journalsIn(storeDir), 'DEV', 'tpl-1', asked?.line);
    const lines = readFileSync(file, 'utf8').split('\n');
    writeFileSync(file, [...lines.slice(0, 3), 'cut', ...lines.slice(4)].join('\n'));
  }
  return journals;
}

describe('the maskings sandforge dataops left stopped, told by another command', () => {
  let storeDir: string;
  let config: ConfigStore;
  let said: string[];

  beforeEach(() => {
    storeDir = join(mkdtempSync(join(tmpdir(), 'sandforge-maskings-of-store-')), 'backups');
    mkdirSync(storeDir);
    config = fileConfigStore(join(storeDir, 'snapshots.json'));
    said = [];
  });

  afterEach(() => {
    rmSync(join(storeDir, '..'), { recursive: true, force: true });
  });

  const told = (alias = 'DEV') =>
    maskingsOfStore({ alias, organizationId: ORG_ID }, (line) => said.push(line), storeDir);

  /** Keep where a run of whole objects under `orgId` stopped, done with the contacts. */
  function stopped(orgId: string): () => boolean {
    const checkpoints = new MaskingCheckpointStore(config);
    checkpoints.save({
      id: 'run-1',
      orgId,
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      savedAt: AT,
      objects: [{ objectApiName: 'Contact', done: true, refused: [] }],
    });
    return () => checkpoints.load(orgId, 'tpl-1', FINGERPRINT) !== undefined;
  }

  const set = (orgId: string, setId: string, organizationId?: string) =>
    openMasking(config, storeDir, {
      orgId,
      setId,
      ...(organizationId !== undefined ? { organizationId } : {}),
      objectApiName: 'Contact',
      field: 'Email',
      lastId: contact(9),
      lastActivityAt: AT,
    });

  it('are those of the alias, of the Organization Id, and of another alias of the same org, never those of the org the alias named before', async () => {
    const byAlias = set('DEV', 'set-alias');
    const byOther = set('DEV-OLD', 'set-other', ORG_ID.slice(0, 15));
    const refreshed = set('DEV', 'set-refreshed', OTHER_ORG_ID);
    const elsewhere = set('UAT', 'set-uat', OTHER_ORG_ID);
    // Its org is named by the snapshot taken with it alone.
    const place = stopped('DEV-SNAPSHOT');
    config.set(
      'backup:op-1',
      { operationId: 'op-1', orgId: 'DEV-SNAPSHOT', organizationId: ORG_ID },
      'backups',
    );

    const maskings = told();
    expect(maskings?.goneThrough()).toEqual(['Contact']);
    await maskings?.before('Contact', [{ id: contact(3), fields: ['Email'] }]);

    expect(await byAlias.listed()).toEqual([contact(3)]);
    expect(await byOther.listed()).toEqual([contact(3)]);
    expect(await refreshed.listed()).toEqual([]);
    expect(await elsewhere.listed()).toEqual([]);
    expect(place()).toBe(false);
    // Said in the command line's words, whatever is asked.
    const lines = maskings?.lines('page', false) ?? [];
    expect(lines).toContain(RUN_FORGOTTEN);
    expect(lines.join('\n')).toContain('sandforge dataops anonymize, run again as it was with');
    expect(lines.join('\n')).not.toContain('Masking tab');
    expect(said).toEqual([]);
  });

  it('are told where one stopped whose journal does not read whole, so that its resume leaves in clear no record put back', async () => {
    const journals = killed(storeDir, config, { cut: true });

    const maskings = told();
    await maskings?.before('Contact', [{ id: contact(1), fields: ['Email'] }]);

    // Made again from its journal, its place was past the record put back.
    expect(maskings?.touched).toBe(true);
    expect(maskings?.lines(undefined, true)).toContain(RUN_FORGOTTEN);
    expect(journals.reading('DEV', 'tpl-1').checkpoints.stopped('DEV', 'tpl-1')).toBeUndefined();
  });

  it('keep the place of a masking in slices left open, whatever a run of whole objects left beside it', async () => {
    killed(storeDir, config, { cut: true });
    set('DEV', 'set-1');
    const checkpoints = new MaskingCheckpointStore(config);
    checkpoints.save({
      id: 'run-2',
      setId: 'set-1',
      orgId: 'DEV',
      templateId: 'tpl-1',
      fingerprint: FINGERPRINT,
      savedAt: AT,
      objects: [{ objectApiName: 'Contact', done: false, refused: [] }],
    });

    await told()?.before('Contact', [{ id: contact(1), fields: ['Email'] }]);

    expect(checkpoints.stopped('DEV', 'tpl-1')).toMatchObject({ setId: 'set-1' });
  });

  it('make no place again from under a run that another program still writes, whose note does not read', async () => {
    killed(storeDir, config, { cut: true });
    const [note, ...others] = config.getKeysByPrefix('anonymization:writing');
    expect(note).toContain(':run-1');
    expect(others).toEqual([]);
    config.set(note, { v: 2 }, 'anonymizationCheckpoints');
    // What a masking notes for the other programs of the machine as it begins, in the process that started this one.
    mkdirSync(storageWrittenDirOf(), { recursive: true });
    const begun = join(storageWrittenDirOf(), `${ORG_ID.slice(0, 15)}.ndjson`);
    writeFileSync(
      begun,
      `${JSON.stringify({
        at: new Date().toISOString(),
        begunMB: 0,
        run: 'run-1',
        pid: process.ppid,
        host: hostname(),
        action: 'anonymize_execute',
        side: 'terminal',
      })}\n`,
    );
    try {
      const maskings = told();
      await maskings?.before('Contact', [{ id: contact(1), fields: ['Email'] }]);

      // The run keeps its own place: what it noted, and its journal, are left to it.
      expect(maskings?.touched).toBe(false);
      expect(new MaskingCheckpointStore(config).stopped('DEV', 'tpl-1')).toBeUndefined();
      expect(config.has(note)).toBe(true);
    } finally {
      rmSync(begun);
    }
  });

  it('are none, and nothing is made on the disk, where sandforge dataops never kept any', () => {
    const none = join(storeDir, 'none');

    expect(
      maskingsOfStore({ organizationId: ORG_ID }, (line) => said.push(line), none),
    ).toBeUndefined();
    expect(existsSync(none)).toBe(false);
    expect(said).toEqual([]);
  });

  it('are said not told when the store does not read, and what to do of one left there', () => {
    writeFileSync(join(storeDir, 'snapshots.json'), '{"backupSet:x": ');

    expect(told()).toBeUndefined();
    expect(said).toEqual([
      expect.stringMatching(
        /^The maskings kept in .+ could not be read .+: one left stopped there is not told .+ --abandon, and run it again\.$/,
      ),
    ]);
  });
});

describe('the maskings of an org that wait in a store', () => {
  let storeDir: string;

  beforeEach(() => {
    storeDir = join(mkdtempSync(join(tmpdir(), 'sandforge-maskings-waiting-')), 'backups');
    mkdirSync(storeDir);
  });

  afterEach(() => {
    rmSync(join(storeDir, '..'), { recursive: true, force: true });
  });

  it('are listed with what each was asked for and what it left, and nothing of them changes', () => {
    const file = join(storeDir, 'snapshots.json');
    const checkpoints = new MaskingCheckpointStore(fileConfigStore(file));
    const kept = (id: string, orgId: string, objectApiName: string, where?: string): void =>
      checkpoints.save({
        id,
        orgId,
        templateId: 'tpl-gdpr-standard',
        fingerprint: FINGERPRINT,
        savedAt: AT,
        objects: [{ objectApiName, done: true, refused: [contact(1)] }],
        asked: askedOfMasking(
          { objects: [objectApiName], ...(where !== undefined ? { where } : {}) },
          [objectApiName],
        ),
      });
    kept('run-1', 'DEV', 'Contact', "LastName = 'A'");
    kept('run-2', 'DEV', 'Lead');
    kept('run-3', 'UAT', 'Lead');
    const before = readFileSync(file, 'utf8');

    const waiting = maskingsWaitingIn(storeDir, DEV);

    expect(waiting.map(({ id, objects, where }) => [id, objects, where]).sort()).toEqual([
      ['run-1', ['Contact'], "LastName = 'A'"],
      ['run-2', ['Lead'], undefined],
    ]);
    expect(waiting.map(({ templateName }) => templateName)).toEqual(
      Array.from({ length: 2 }, () => expect.stringContaining('GDPR')),
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('are listed without a resume once the retention removed the snapshot it reads', () => {
    const config = fileConfigStore(join(storeDir, 'snapshots.json'));
    new MaskingCheckpointStore(config).save({
      id: 'run-1',
      orgId: 'DEV',
      templateId: 'tpl-gdpr-standard',
      fingerprint: FINGERPRINT,
      savedAt: AT,
      snapshot: true,
      objects: [{ objectApiName: 'Contact', done: true, refused: [contact(1)] }],
      asked: askedOfMasking({ objects: ['Contact'] }, ['Contact']),
    });
    const why = (): unknown => maskingsWaitingIn(storeDir, DEV)[0]?.notResumed;
    expect(why()).toBe('snapshotGone');
    config.set('backup:run-1-snapshot', { id: 'run-1-snapshot' }, 'backups');
    expect(why()).not.toBe('snapshotGone');
  });

  it.each([
    { journal: 'reads whole', cut: false, at: contact(2) },
    { journal: 'has a line that does not read', cut: true, at: contact(1) },
  ])(
    'are left as they are of a run killed whose journal $journal: its resume starts where it would have',
    ({ cut, at }) => {
      const store = join(storeDir, 'snapshots.json');
      killed(storeDir, fileConfigStore(store), {
        asked: askedOfMasking({ objects: ['Contact'] }, ['Contact']),
        cut,
      });
      /** Every file of the store and of its journals, as it is on the disk. */
      const onDisk = (): string[][] =>
        [
          store,
          ...readdirSync(journalsIn(storeDir)).map((name) => join(journalsIn(storeDir), name)),
        ]
          .sort()
          .map((file) => [file, readFileSync(file, 'utf8')]);
      const before = onDisk();

      expect(maskingsWaitingIn(storeDir, DEV).map(({ id }) => id)).toEqual(['run-1']);
      expect(maskingsWaitingIn(storeDir, DEV)).toHaveLength(1);

      expect(onDisk()).toEqual(before);
      const { checkpoints } = journalsOf(storeDir, fileConfigStore(store)).reading('DEV', 'tpl-1');
      expect(checkpoints.stopped('DEV', 'tpl-1')?.objects).toEqual([
        { objectApiName: 'Contact', done: false, afterId: at, refused: [] },
      ]);
    },
  );

  it('are said to go on for a set of slices another command line masks now, with no line of their own', () => {
    openMasking(fileConfigStore(join(storeDir, 'snapshots.json')), storeDir, {
      orgId: 'DEV',
      organizationId: ORG_ID,
      objectApiName: 'Contact',
      field: 'Email',
      lastId: contact(9),
      lastActivityAt: AT,
    });
    const waiting = (): MaskingWaiting[] => maskingsWaitingIn(storeDir, DEV);
    expect(waiting()).toEqual([expect.objectContaining({ id: 'set-1', notResumed: 'noPlace' })]);

    // The set's first run, as it noted itself in a process alive that is not this one.
    mkdirSync(storageWrittenDirOf(), { recursive: true });
    const note = join(storageWrittenDirOf(), `${ORG_ID.slice(0, 15)}.ndjson`);
    writeFileSync(
      note,
      `${JSON.stringify({
        at: new Date().toISOString(),
        begunMB: 0,
        run: 'set-1',
        pid: process.ppid,
        host: hostname(),
        action: 'anonymize_execute',
        side: 'terminal',
      })}\n`,
    );
    try {
      expect(waiting()).toEqual([expect.objectContaining({ id: 'set-1', goesOn: true })]);
      expect(waiting()[0]).not.toHaveProperty('notResumed');
    } finally {
      rmSync(note);
    }
  });

  it('say which records of the call a set was killed during the org may mask, by the org it was noted under', () => {
    openMasking(fileConfigStore(join(storeDir, 'snapshots.json')), storeDir, {
      orgId: 'DEV',
      organizationId: ORG_ID,
      objectApiName: 'Contact',
      field: 'Email',
      lastId: contact(9),
      lastActivityAt: AT,
    });
    const sent = [1, 2].map((n) => ({ id: contact(n), fields: ['Email'], digest: '' }));
    const calls = new CallsOut({ orgId: ORG_ID, runId: 'set-1', by: 'masking' });
    calls.goes({ doing: 'update', objectApiName: 'Contact', rows: 2, sent });
    try {
      expect(maskingsWaitingIn(storeDir, DEV)[0].unanswered).toEqual({
        records: 2,
        until: expect.any(String),
        inBackup: true,
      });
    } finally {
      calls.answered('Contact');
    }
    expect(maskingsWaitingIn(storeDir, DEV)[0]).not.toHaveProperty('unanswered');
  });

  it('are none, and nothing is made on the disk, where nothing was kept', () => {
    expect(maskingsWaitingIn(storeDir, DEV)).toEqual([]);
    expect(readdirSync(storeDir)).toEqual([]);
  });
});
