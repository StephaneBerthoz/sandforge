import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { openMasking } from '../../test/openMasking.js';
import { BackupRecordStore, nodeBackupFiles } from './BackupRecordStore.js';
import type { BinReads } from './comesAlong.js';
import { askedOfMasking } from './maskingLine.js';
import { MaskingCheckpointStore, type MaskingProgress } from './MaskingCheckpointStore.js';
import { maskingsAhead, maskingsAheadLines, runsPutBackOf } from './maskingsAhead.js';
import { everyMaskingTold } from './maskingsTold.js';
import {
  MaskingJournals,
  maskingJournalFile,
  type MaskingJournalsDeps,
} from './maskingWriteAhead.js';
import type { RowPutBack, RunsPutBack } from './restoredRuns.js';
import { BackupSetStore } from './slices/backupSet.js';

const FINGERPRINT = 'a'.repeat(64);
/** When the act being taken back began, before the maskings below did anything. */
const HELD_AT = '2026-01-01T00:00:00.000Z';
const SAVED_AT = '2026-02-01T00:00:00.000Z';

const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const account = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

/** An org whose recycle bin holds, of each account, the contacts that went with it. */
function binOf(under: Record<string, string[]>) {
  const contacts = Object.entries(under).flatMap(([AccountId, ids]) =>
    ids.map((Id) => ({ Id, AccountId })),
  );
  const queryDeleted = vi.fn(async (soql: string) => {
    const after = /Id > '(\w+)'/.exec(soql)?.[1] ?? '';
    const rows = soql.includes('FROM Contact') ? contacts : [];
    return { records: rows.filter(({ Id }) => Id > after) };
  });
  const org: BinReads = {
    queryDeleted,
    describe: async (name) => ({
      fields: name === 'Contact' ? [{ name: 'AccountId', referenceTo: ['Account'] }] : [],
    }),
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Contact', keyPrefix: '003' },
        { name: 'Account', keyPrefix: '001' },
      ],
    }),
  };
  return { org, queryDeleted };
}

describe('what an act would do to the maskings left stopped', () => {
  let folder: string;
  let config: ConfigStore;
  let checkpoints: MaskingCheckpointStore;
  let journals: MaskingJournals;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-maskings-ahead-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    checkpoints = new MaskingCheckpointStore(config);
    journals = new MaskingJournals({
      backups: () => path.join(folder, 'backups'),
      checkpoints: () => checkpoints,
      log: () => undefined,
      snapshots: () => ({ taken: [], has: () => false }),
      setOpen: () => false,
      writtenByOthers: () => [],
    });
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** Keep where a run of whole objects of `templateId` stopped. */
  function stopped(templateId: string, objects: MaskingProgress[]): void {
    checkpoints.save({
      id: `run-of-${templateId}`,
      orgId: 'org-1',
      templateId,
      fingerprint: FINGERPRINT,
      savedAt: SAVED_AT,
      objects,
    });
  }

  const kept = (templateId: string): boolean =>
    checkpoints.load('org-1', templateId, FINGERPRINT) !== undefined;

  function maskings(by: MaskingJournals = journals, fieldPattern = 'Contact.Email'): RunsPutBack {
    return runsPutBackOf({
      orgId: 'org-1',
      config,
      journals: by,
      templateRules: () => [{ fieldPattern, ruleType: 'hash', description: '' }],
      files: new BackupRecordStore(nodeBackupFiles(folder)),
    });
  }

  /** An act that brings `ids` back, and gives `rows` of contacts their values. */
  function act(ids: string[] = [], rows: RowPutBack[] = [], org = binOf({}).org) {
    return {
      org,
      heldAt: HELD_AT,
      aheadMs: async () => 0,
      bringsBack: () => (ids.length > 0 ? [ids] : []),
      givesBack: async function* () {
        if (rows.length > 0) yield { objectApiName: 'Contact', rows };
      },
    };
  }

  it('counts the contacts back in clear, those that come back with their account apart, each once whatever the maskings that had gone past it, and has none of them forget anything', async () => {
    stopped('tpl-1', [
      { objectApiName: 'Contact', done: false, afterId: contact(3), refused: [contact(2)] },
    ]);
    stopped('tpl-2', [{ objectApiName: 'Contact', done: true, refused: [] }]);
    const { org } = binOf({ [account(1)]: [contact(1), contact(4)], [account(2)]: [contact(5)] });

    const told = maskings();
    const ahead = await maskingsAhead(
      told,
      act(
        [account(1)],
        [
          { id: contact(3), fields: ['Email', 'Title'] },
          { id: contact(6), fields: ['Title'] },
        ],
        org,
      ),
    );

    expect(ahead).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 3, along: 2 }],
      forgotten: true,
    });
    expect([kept('tpl-1'), kept('tpl-2')]).toEqual([true, true]);
    expect(told.touched).toBe(false);
    // What the act then does is what was said of it.
    await told.before('Contact', [{ id: contact(1) }], true, HELD_AT);
    expect([kept('tpl-1'), kept('tpl-2')]).toEqual([false, false]);
  });

  it('counts the records of a masking of whole objects batch after batch, past the first that would have it forget its place', async () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: false, afterId: contact(3), refused: [] }]);

    const ahead = await maskingsAhead(maskings(), {
      ...act(),
      bringsBack: () => [[contact(1)], [contact(2), contact(9)], [contact(3)]],
    });

    expect(ahead).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 3 }],
      forgotten: true,
    });
  });

  it('counts a record once behind two maskings of one template, each held to a filter of its own, and has both keep their place', async () => {
    const GROUPS = ["LastName LIKE 'A%'", "LastName LIKE 'B%'"];
    for (const [at, where] of GROUPS.entries()) {
      checkpoints.save({
        id: `run-${at}`,
        orgId: 'org-1',
        templateId: 'tpl-1',
        fingerprint: String(at).repeat(64),
        asked: askedOfMasking({ objects: ['Contact'], where }, ['Contact']),
        savedAt: SAVED_AT,
        objects: [{ objectApiName: 'Contact', done: false, afterId: contact(3 + at), refused: [] }],
      });
    }
    const waiting = (): number => checkpoints.progressOn('org-1').length;
    expect(waiting()).toBe(2);

    const told = maskings();
    const ahead = await maskingsAhead(told, act([contact(2), contact(4), contact(9)]));

    expect(ahead).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 2 }],
      forgotten: true,
    });
    expect(waiting()).toBe(2);
    // The act has the one that had gone past the fourth contact alone forget its place.
    await told.beforeUndelete([contact(4)], undefined, HELD_AT);
    expect(waiting()).toBe(1);
  });

  it('counts what a masking in slices takes again, and leaves its set and its lists as they are', async () => {
    const { set, listed } = openMasking(config, folder, {
      orgId: 'org-1',
      objectApiName: 'Contact',
      field: 'Email',
      lastId: contact(9),
      done: true,
      lastActivityAt: SAVED_AT,
    });
    const before = set();

    // The ninth twice, and one past the last slice, which the resume reads.
    const ahead = await maskingsAhead(
      maskings(),
      act([contact(8), contact(9), contact(12)], [{ id: contact(9), fields: ['Email'] }]),
    );

    expect(ahead).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 3 }],
      slices: [{ setId: 'set-1', maskAgain: 3 }],
    });
    expect(set()).toEqual(before);
    expect(await listed()).toEqual([]);
  });

  it('tells apart what a masking held to a filter reads again, and what it never read and leaves', async () => {
    const { set } = openMasking(config, folder, {
      orgId: 'org-1',
      objectApiName: 'Contact',
      field: 'Email',
      lastId: contact(9),
      done: true,
      lastActivityAt: SAVED_AT,
    });
    const files = new BackupRecordStore(nodeBackupFiles(folder));
    await files.begin('set-1-s0001', 'Contact');
    await files.append('set-1-s0001', 'Contact', [{ Id: contact(1) }]);
    const held = set();
    held.objects[0].where = "Department = 'Sales'";
    new BackupSetStore(config).save(held);
    const keys = config.getAllKeys();

    const ahead = await maskingsAhead(maskings(), act([contact(1), contact(2), contact(12)]));

    expect(config.getAllKeys()).toEqual(keys);
    expect(ahead).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 2 }],
      slices: [{ setId: 'set-1', maskAgain: 1, readAgain: 1 }],
      neverRead: [{ setId: 'set-1', objectApiName: 'Contact', records: 1 }],
    });
  });

  it('is nothing, and asks the org nothing, of an org no masking is left stopped on, or left alone since the act taken back', async () => {
    const { org, queryDeleted } = binOf({ [account(1)]: [contact(1)] });
    const gives = vi.fn(async function* () {});

    expect(await maskingsAhead(undefined, act([account(1)], [], org))).toBeUndefined();
    expect(
      await maskingsAhead(maskings(), { ...act([account(1)], [], org), givesBack: gives }),
    ).toBeUndefined();
    openMasking(config, folder, {
      orgId: 'org-1',
      objectApiName: 'Contact',
      field: 'Email',
      lastId: contact(9),
      lastActivityAt: HELD_AT,
    });
    expect(await maskingsAhead(maskings(), act([account(1)], [], org))).toBeUndefined();
    expect(queryDeleted).not.toHaveBeenCalled();
    expect(gives).not.toHaveBeenCalled();
  });

  it('is nothing for records the masking has still to read, or put back in fields it does not mask', async () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: false, afterId: contact(3), refused: [] }]);

    expect(
      await maskingsAhead(maskings(), act([contact(4)], [{ id: contact(1), fields: ['Title'] }])),
    ).toBeUndefined();
  });

  /** The journal of a run killed after it masked the contacts up to the third, nothing else kept. */
  function killed(): { file: string; next: MaskingJournals } {
    const deps: MaskingJournalsDeps = {
      backups: () => path.join(folder, 'backups'),
      checkpoints: () => checkpoints,
      log: () => undefined,
      snapshots: () => ({ taken: [], has: () => false }),
      setOpen: () => false,
      writtenByOthers: () => [],
    };
    const dead = new MaskingJournals({ ...deps, self: { pid: 1, startedAt: SAVED_AT } });
    const run = { runId: 'run-1', orgId: 'org-1', templateId: 'tpl-1' };
    const progress: MaskingProgress = {
      objectApiName: 'Contact',
      done: false,
      afterId: contact(3),
      refused: [],
    };
    const journal = dead.begin(
      { ...run, snapshot: false, fingerprint: FINGERPRINT },
      () => ({ objects: [progress] }),
      { namesGiven: () => 'AAAA' },
    );
    dead.firstWrite(run, journal).before();
    journal?.sent(progress, [{ Id: contact(4), Email: 'masked-4@example.invalid' }]);
    return {
      file: maskingJournalFile(path.join(folder, 'masking-journal'), 'org-1', 'tpl-1'),
      next: new MaskingJournals({
        ...deps,
        self: { pid: 2, startedAt: SAVED_AT },
        checks: { isAlive: () => false },
      }),
    };
  }

  it('reads where a run killed outright stopped from its journal, which stays on the disk', async () => {
    const { file, next } = killed();

    const ahead = await maskingsAhead(maskings(next), act([contact(1), contact(2)]));

    expect(ahead).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 2 }],
      forgotten: true,
    });
    expect(existsSync(file)).toBe(true);
    expect(kept('tpl-1')).toBe(false);
  });

  it('says why the act would stop before it puts anything back, and nothing once what stops it is gone', async () => {
    const { file, next } = killed();
    renameSync(file, `${file}.aside`);
    mkdirSync(file);

    const ahead = await maskingsAhead(maskings(next), act([contact(1)]));
    expect(ahead).toEqual({ inClear: [], stops: expect.stringContaining(file) });
    expect(maskingsAheadLines(ahead, 'DEV')).toEqual([
      expect.stringMatching(
        /^ {2}it would stop before it puts these records back: .+ Then start this again$/,
      ),
    ]);

    // Of values given back too, though which objects its run went through is not known.
    expect(
      await maskingsAhead(maskings(next), act([], [{ id: contact(1), fields: ['Email'] }])),
    ).toEqual({ inClear: [], stops: expect.stringContaining(file) });

    rmSync(file, { recursive: true });
    renameSync(`${file}.aside`, file);
    expect(await maskingsAhead(maskings(next), act([contact(1)]))).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 1 }],
      forgotten: true,
    });
  });

  it('goes on without what it could not read of the org, and says so', async () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: true, afterId: contact(9), refused: [] }]);
    const { org } = binOf({});
    const noBin = {
      ...org,
      queryDeleted: () => Promise.reject(new Error('QUERY_TIMEOUT: too long')),
    };

    const unread = await maskingsAhead(maskings(), act([contact(1)], [], noBin));
    expect(unread).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 1 }],
      forgotten: true,
      unread: [{ objectApiName: 'Contact', reason: 'QUERY_TIMEOUT: too long' }],
    });

    const failed = await maskingsAhead(maskings(), {
      ...act(),
      // eslint-disable-next-line require-yield
      givesBack: async function* () {
        throw new Error('INVALID_SESSION_ID: Session expired');
      },
    });
    expect(failed).toEqual({ inClear: [], failed: 'INVALID_SESSION_ID: Session expired' });
    expect(maskingsAheadLines(failed, 'DEV').join('\n')).toContain('run this preview again');
  });

  it('counts a record once over the stores of a window and of the command line', async () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: true, afterId: contact(9), refused: [] }]);
    const both = everyMaskingTold([maskings(), maskings()]);

    expect((await maskingsAhead(both, act([contact(1)])))?.inClear).toEqual([
      { objectApiName: 'Contact', records: 1 },
    ]);
  });
});

describe('the lines of the command line', () => {
  it('say how many records come back in clear, with what, and what becomes of each masking', () => {
    expect(
      maskingsAheadLines(
        {
          inClear: [
            { objectApiName: 'Contact', records: 1200, along: 900 },
            { objectApiName: 'Lead', records: 1 },
          ],
          forgotten: true,
          slices: [{ setId: 'set-1', maskAgain: 300, readAgain: 2 }],
          neverRead: [{ setId: 'set-1', objectApiName: 'Contact', records: 4 }],
          unread: [{ objectApiName: 'Case', reason: 'timed out' }],
        },
        'DEV',
      ),
    ).toEqual([
      '  Contact: up to 1200 records back in clear, which a masking left stopped on DEV had gone ' +
        'past, 900 of them with the record they hang from',
      '  Lead: up to 1 record back in clear, which a masking left stopped on DEV had gone past',
      '  where that masking stopped is forgotten then: run it again, and it masks every record',
      '  the masking in slices set-1 takes 300 of them again: sandforge dataops anonymize, run ' +
        'again as it was with --resume, masks them, and with --abandon leaves them in clear',
      '  the masking in slices set-1, held to a filter, reads 2 of them again: its resume masks ' +
        'those the filter still chooses, and leaves the others in clear',
      '  Contact: up to 4 records back that the masking in slices set-1, held to a filter, never ' +
        'read: its resume leaves them as they are, and once it is done, a new run with the same ' +
        'filter masks those the filter keeps',
      '  Case: which records come back with the others could not be read (timed out): more may ' +
        'come back in clear than said here',
    ]);
    expect(maskingsAheadLines(undefined, 'DEV')).toEqual([]);
  });
});
