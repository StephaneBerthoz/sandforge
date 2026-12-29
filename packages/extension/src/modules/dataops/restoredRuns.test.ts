import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { openMasking } from '../../test/openMasking.js';
import type { MaskedAside } from '../checkpoint/dataChangeMarks.js';
import { MaskingCheckpointStore, type MaskingProgress } from './MaskingCheckpointStore.js';
import {
  MaskingJournals,
  maskingJournalFile,
  type MaskingJournalsDeps,
} from './maskingWriteAhead.js';
import { BackupRecordStore, nodeBackupFiles } from './BackupRecordStore.js';
import { orgSession } from './RecordRemoval.js';
import { BackupSetStore, type BackupSet, type BackupSlice } from './slices/backupSet.js';
import { RefusedRows } from './slices/refusedRows.js';
import { RUN_FORGOTTEN, RunsPutBack, tellingRuns } from './restoredRuns.js';

const FINGERPRINT = 'a'.repeat(64);

/** An id shaped as the org gives one, numbered. */
function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}`;
}

describe('a masking run that stopped, once its records are put back', () => {
  let folder: string;
  let config: ConfigStore;
  let checkpoints: MaskingCheckpointStore;
  let journals: MaskingJournals;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-restored-runs-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    checkpoints = new MaskingCheckpointStore(config);
    journals = new MaskingJournals(journalsDeps());
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** What the journals of a host with nothing else under way go through. */
  const journalsDeps = (): MaskingJournalsDeps => ({
    backups: () => path.join(folder, 'backups'),
    checkpoints: () => checkpoints,
    log: () => undefined,
    snapshots: () => ({ taken: [], has: () => false }),
    setOpen: () => false,
    writtenByOthers: () => [],
  });

  /** Keep where a run of `templateId` stopped. */
  function stopped(
    templateId: string,
    objects: MaskingProgress[],
    over: { orgId?: string; setId?: string } = {},
  ): void {
    const { orgId = 'org-1', setId } = over;
    checkpoints.save({
      id: `run-of-${templateId}`,
      orgId,
      templateId,
      fingerprint: FINGERPRINT,
      savedAt: '2026-01-01T00:00:00.000Z',
      objects,
      ...(setId !== undefined ? { setId } : {}),
    });
  }

  function kept(templateId: string, orgId = 'org-1'): boolean {
    return checkpoints.load(orgId, templateId, FINGERPRINT) !== undefined;
  }

  /** What a restore into `org-1` is told of the runs it puts records back behind. */
  function putBack(by: Pick<MaskingJournals, 'adopted'> = journals, rules?: string[]): RunsPutBack {
    return new RunsPutBack({
      ...(rules
        ? {
            rulesOf: () =>
              rules.map((fieldPattern) => ({ fieldPattern, ruleType: 'hash', description: '' })),
          }
        : {}),
      orgId: 'org-1',
      checkpoints,
      journals: by,
      sets: new BackupSetStore(config),
      files: new BackupRecordStore(nodeBackupFiles(folder)),
    });
  }

  /** Records by their numbers. */
  function rows(...numbers: number[]): Array<{ id: string }> {
    return numbers.map((n) => ({ id: idOf(n) }));
  }

  it('forgets every template a run of which is done with a record, whatever the case of its object', async () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: false, afterId: idOf(200), refused: [] }]);
    stopped('tpl-2', [{ objectApiName: 'Contact', done: true, refused: [] }]);

    const restore = putBack();
    await restore.before('contact', rows(200, 201));

    expect([kept('tpl-1'), kept('tpl-2')]).toEqual([false, false]);
    expect(restore.touched).toBe(true);
    expect(restore.sentence(undefined, true)).toBe(`; ${RUN_FORGOTTEN}`);
  });

  it('names the objects the runs left stopped have gone through, and none of a set closed or that did nothing since', () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: true, refused: [] }]);
    const setOn = (objectApiName: string, setId: string, state: 'open' | 'done'): void => {
      const { set } = openMasking(config, folder, {
        orgId: 'org-1',
        setId,
        objectApiName,
        field: 'Email',
        lastId: idOf(9),
        lastActivityAt: '2026-01-02T00:00:00.000Z',
      });
      if (state !== 'open') new BackupSetStore(config).save({ ...set(), state });
    };
    setOn('Lead', 'set-1', 'open');
    setOn('Case', 'set-2', 'done');

    expect(putBack().goneThrough()).toEqual(['Contact', 'Lead']);
    expect(putBack().goneThrough('2026-01-03T00:00:00.000Z')).toEqual(['Contact']);
  });

  it('keeps the place of a run that has still to read, or to try again, the records put back', async () => {
    stopped('tpl-1', [
      {
        objectApiName: 'Contact',
        done: false,
        afterId: idOf(200),
        refused: [idOf(7)],
        unconfirmed: [{ id: idOf(200), fields: ['Email'], digest: 'b'.repeat(64) }],
      },
    ]);

    const restore = putBack();
    await restore.before('Contact', rows(7, 200, 201, 5000));

    expect(kept('tpl-1')).toBe(true);
    expect(restore.touched).toBe(false);
    expect(restore.sentence('page', false)).toBe('');
  });

  it('keeps the place of a run when only fields its template does not mask are put back', async () => {
    const at = (): void =>
      stopped('tpl-1', [
        { objectApiName: 'Contact', done: true, refused: [] },
        { objectApiName: 'Account', done: true, refused: [] },
      ]);
    /** Whether the run keeps its place once `fields` of a record are put back. */
    const keeps = async (
      objectApiName: string,
      fields: string[] | undefined,
      rules?: string[],
    ): Promise<boolean> => {
      at();
      await putBack(journals, rules).before(objectApiName, [
        { id: idOf(1), ...(fields ? { fields } : {}) },
      ]);
      return kept('tpl-1');
    };
    const rules = ['contact.Email', 'Contact.Phone'];

    expect(await keeps('Contact', ['Title', 'Department'], rules)).toBe(true);
    expect(await keeps('Contact', ['Title', 'email'], rules)).toBe(false);
    // Which fields were put back, or what the template masks, is not known.
    expect(await keeps('Contact', undefined, rules)).toBe(false);
    expect(await keeps('Contact', ['Title'])).toBe(false);
    // A person account holds its contact's fields, and others the run masks unnamed.
    expect(await keeps('Account', ['Industry'], rules)).toBe(true);
    expect(await keeps('Account', ['Phone'], rules)).toBe(false);
    expect(await keeps('Account', ['PersonBirthdate'], rules)).toBe(false);
  });

  it('keeps the place of a run that never reached the object, of a set of slices and of another org', async () => {
    stopped('tpl-1', [
      { objectApiName: 'Contact', done: false, refused: [] },
      { objectApiName: 'Lead', done: true, refused: [] },
    ]);
    stopped('tpl-2', [{ objectApiName: 'Contact', done: false, afterId: idOf(9), refused: [] }], {
      setId: 'set-1',
    });
    stopped('tpl-3', [{ objectApiName: 'Contact', done: true, refused: [] }], { orgId: 'org-10' });

    const restore = putBack();
    await restore.before('Contact', rows(1, 9));

    expect(restore.touched).toBe(false);
    expect([kept('tpl-1'), kept('tpl-2'), kept('tpl-3', 'org-10')]).toEqual([true, true, true]);
  });

  it('is told by a rewind of each record before it goes, those of the recycle bin by what their Ids begin with', async () => {
    stopped('tpl-1', [{ objectApiName: 'Contact', done: false, afterId: idOf(200), refused: [] }]);
    const calls: string[] = [];
    const place = (): string => (kept('tpl-1') ? 'kept' : 'forgotten');
    const org = {
      update: async (objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push(`update ${objectApiName} ${records.length} ${place()}`);
        return [];
      },
      create: async () => [],
      describe: () => 'as it was',
    };
    const told = tellingRuns(putBack(), org, async (ids) => {
      calls.push(`undelete ${ids.length} ${place()}`);
      return [];
    });

    expect(told.org.describe()).toBe('as it was');
    await told.undelete(['001000000000001', idOf(201)]);
    await told.org.update('Contact', [{ Id: idOf(300), Email: 'a@example.com' }]);
    await told.undelete([idOf(7)]);
    expect(calls).toEqual(['undelete 2 kept', 'update Contact 1 kept', 'undelete 1 forgotten']);
  });

  it('is told of an update held to a date, which goes to the org with it', async () => {
    const update = vi.fn().mockResolvedValue([]);
    const conn = { sobject: () => ({ update }) } as unknown as Connection;
    const told = tellingRuns(putBack(), orgSession(conn, 'removal'), async () => []);
    const records = [{ Id: idOf(300), Email: 'a@example.com' }];

    await told.org.update('Contact', records, {
      unmodifiedSince: Date.parse('2026-11-05T09:00:07.000Z'),
    });

    expect(update).toHaveBeenCalledExactlyOnceWith(records, {
      headers: expect.objectContaining({
        'If-Unmodified-Since': 'Thu, 05 Nov 2026 09:00:07 GMT',
      }) as unknown,
    });
  });

  it('is told by a rewind of a record it makes again, before it goes: a run done with its object forgets its place', async () => {
    const contact = { objectApiName: 'Contact', refused: [] };
    const place = async (
      run: MaskingProgress,
      record: Record<string, unknown>,
      rules?: string[],
    ): Promise<string[]> => {
      stopped('tpl-1', [run]);
      const calls: string[] = [];
      const org = {
        update: async () => [],
        create: async (_objectApiName: string, _records: unknown[]) => {
          calls.push(kept('tpl-1') ? 'kept' : 'forgotten');
          return [{ success: true, id: idOf(900) }];
        },
      };
      const told = tellingRuns(putBack(journals, rules), org, async () => []);
      expect(await told.org.create('Contact', [record])).toEqual([
        { success: true, id: idOf(900) },
      ]);
      return calls;
    };
    const clear = { LastName: 'Martin', Email: 'a@example.com' };

    expect(await place({ ...contact, done: true }, clear, ['Contact.Email'])).toEqual([
      'forgotten',
    ]);
    // Still reading the object, it comes to the new Id, after every other.
    expect(await place({ ...contact, done: false, afterId: idOf(9) }, clear)).toEqual(['kept']);
    // Made without the field the run masks: nothing in clear.
    expect(
      await place({ ...contact, done: true }, { ...clear, Email: null }, ['Contact.Email']),
    ).toEqual(['kept']);
  });

  it('keeps the place of a run that did nothing since the values given back were held, and forgets one that went on', async () => {
    const place = async (heldAt: string): Promise<string[]> => {
      const all: string[] = [];
      for (const act of ['update', 'undelete'] as const) {
        stopped('tpl-1', [{ objectApiName: 'Contact', done: true, refused: [] }]);
        const told = tellingRuns(
          putBack(),
          // An org that takes no insert, as a removal's.
          { update: async (_objectApiName: string, _records: unknown[]) => [] },
          async () => [],
          undefined,
          heldAt,
        );
        if (act === 'update') await told.org.update('Contact', [{ Id: idOf(3), Email: 'x' }]);
        else {
          stopped('tpl-1', [
            { objectApiName: 'Contact', done: false, afterId: idOf(9), refused: [] },
          ]);
          await told.undelete([idOf(3)]);
        }
        all.push(kept('tpl-1') ? 'kept' : 'forgotten');
      }
      return all;
    };

    // The run said where it got on 1 January, at midnight.
    expect(await place('2026-01-01T00:00:00.000Z')).toEqual(['kept', 'kept']);
    expect(await place('2025-12-31T23:59:59.000Z')).toEqual(['forgotten', 'forgotten']);
  });

  it('keeps the place of a run that had ended before the records a rewind brings back were deleted', async () => {
    const at = '2026-01-01T00:00:00.000Z';
    const place = async (aside: MaskedAside): Promise<string> => {
      stopped('tpl-1', [{ objectApiName: 'Contact', done: false, afterId: idOf(9), refused: [] }]);
      await tellingRuns(
        putBack(),
        { update: async () => [], create: async () => [] },
        async () => [],
        aside,
      ).undelete([idOf(3)]);
      return kept('tpl-1') ? 'kept' : 'forgotten';
    };

    expect(await place({ objects: ['contact'], fields: ['contact.Email'], endedAt: at })).toBe(
      'kept',
    );
    // It went on after the last masking the rewind knows of, or masks an object that one did not.
    expect(
      await place({
        objects: ['Contact'],
        fields: ['Contact.Email'],
        endedAt: '2025-12-31T23:59:59.000Z',
      }),
    ).toBe('forgotten');
    expect(await place({ objects: ['Lead'], fields: ['Lead.Email'], endedAt: at })).toBe(
      'forgotten',
    );
    // Masked before the run went on, another object since: the contact may hold what it had masked.
    expect(
      await place({
        objects: ['Contact', 'Lead'],
        fields: ['Contact.Email', 'Lead.Email'],
        endedAt: at,
        endedAtOf: { contact: '2025-12-31T23:59:59.000Z', lead: at },
      }),
    ).toBe('forgotten');
  });

  /** A run killed outright past the ninth contact, its journal still on the disk, and the journals of what comes next. */
  function killedOutright(over: Partial<MaskingJournalsDeps> = {}): {
    file: string;
    next: MaskingJournals;
  } {
    const progress: MaskingProgress = {
      objectApiName: 'Contact',
      done: false,
      afterId: idOf(9),
      refused: [],
    };
    const run = { runId: 'run-1', orgId: 'org-1', templateId: 'tpl-1' };
    const dead = {
      ...journalsDeps(),
      self: { pid: 1, startedAt: '2020-01-01T00:00:00.000Z' },
    };
    const killed = new MaskingJournals(dead);
    const journal = killed.begin(
      { ...run, snapshot: false, fingerprint: FINGERPRINT },
      () => ({ objects: [progress] }),
      { namesGiven: () => 'AAAA' },
    );
    killed.firstWrite(run, journal).before();
    journal?.sent(progress, [{ Id: idOf(10), Email: 'masked-1@example.invalid' }]);
    const file = maskingJournalFile(path.join(folder, 'masking-journal'), 'org-1', 'tpl-1');
    expect(existsSync(file)).toBe(true);
    return {
      file,
      next: new MaskingJournals({
        ...dead,
        self: { pid: 2, startedAt: '2026-01-01T00:00:00.000Z' },
        checks: { isAlive: () => false },
        ...over,
      }),
    };
  }

  it('forgets a run killed outright too, whose place its journal alone holds', async () => {
    const { file, next } = killedOutright();
    const restore = putBack(next);
    await restore.before('Contact', rows(3));
    expect(restore.touched).toBe(true);

    expect(existsSync(file)).toBe(false);
    expect(kept('tpl-1')).toBe(false);
    expect(next.reading('org-1', 'tpl-1').refusal).toBeUndefined();
  });

  it('stops what would put back a record the run masks while its journal cannot be opened, and tells the run once it can', async () => {
    const { file, next } = killedOutright();
    renameSync(file, `${file}.aside`);
    mkdirSync(file);
    const restore = putBack(next, ['Contact.Email']);

    // Nothing the run masks is written: nothing of it to tell.
    await restore.before('Contact', [{ id: idOf(3), fields: ['Title'] }]);
    const stopped = 'No more Contact records were put back: a masking left stopped on this org';
    await expect(restore.before('Contact', rows(3))).rejects.toThrow(stopped);
    await expect(restore.before('Contact', rows(3))).rejects.toThrow(file);
    await expect(restore.beforeCreate('Contact', [['Email']])).rejects.toThrow(stopped);

    rmSync(file, { recursive: true });
    renameSync(`${file}.aside`, file);
    await restore.before('Contact', rows(3));
    expect(restore.touched).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(kept('tpl-1')).toBe(false);
  });

  it('tells such a run of an undelete that names no object, though its journal alone holds which it went through', async () => {
    const { next } = killedOutright();
    const restore = putBack(next);

    await restore.beforeUndelete([idOf(3)]);

    expect(restore.touched).toBe(true);
    expect(kept('tpl-1')).toBe(false);
  });

  it('stops it all the same once asked which objects the runs have gone through, and by an undelete that names no object', async () => {
    const { file, next } = killedOutright();
    renameSync(file, `${file}.aside`);
    mkdirSync(file);
    const restore = putBack(next);

    // Asked first by an act that looks for what comes back with a parent: the
    // journal left on the disk was taken for adopted, and the records went.
    restore.goneThrough();
    const stopped = 'records were put back: a masking left stopped on this org';
    await expect(restore.before('Contact', rows(3))).rejects.toThrow(stopped);
    await expect(restore.beforeUndelete([idOf(3)])).rejects.toThrow(stopped);
    await restore.beforeUndelete([]);

    rmSync(file, { recursive: true });
    renameSync(`${file}.aside`, file);
    expect(restore.goneThrough()).toEqual(['Contact']);
    await restore.beforeUndelete([idOf(3)]);
    expect(kept('tpl-1')).toBe(false);
  });

  it('puts them back once that journal is deleted, and takes its place for none', async () => {
    const { file, next } = killedOutright();
    rmSync(file);
    mkdirSync(file);
    await expect(putBack(next).before('Contact', rows(3))).rejects.toThrow(file);

    rmSync(file, { recursive: true });
    await putBack(next).before('Contact', rows(3));
    expect(kept('tpl-1')).toBe(false);
  });

  it('stops it too while where the run stopped cannot be kept, which its journal would say again', async () => {
    const full = Object.assign(new MaskingCheckpointStore(config), {
      save: () => {
        throw new Error('ENOSPC');
      },
    });
    const { file, next } = killedOutright({ checkpoints: () => full });

    await expect(putBack(next).before('Contact', rows(3))).rejects.toThrow(
      'Where it stopped could not be kept (ENOSPC): free room on the disk',
    );
    expect(existsSync(file)).toBe(true);
  });

  describe('in slices, its set still open', () => {
    const files = (): BackupRecordStore => new BackupRecordStore(nodeBackupFiles(folder));

    function slice(index: number, first: number, last: number, over: Partial<BackupSlice> = {}) {
      return {
        index,
        ...(first > 1 ? { afterId: idOf(first - 1) } : {}),
        lastId: idOf(last),
        rows: last - first + 1,
        snapshotId: `set-1-s000${index}`,
        state: 'masked' as const,
        masked: last - first + 1,
        refused: 0,
        deletedSince: 0,
        nothingToMask: 0,
        sizeUsed: 100,
        ...over,
      };
    }

    /** Keep a set of two slices of a hundred contacts masked, every row of them in a slice. */
    function open(over: Partial<BackupSet['objects'][number]> = {}): void {
      // Where its snapshots are.
      mkdirSync(path.join(folder, 'backups'), { recursive: true });
      new BackupSetStore(config).save({
        setId: 'set-1',
        kind: 'masking',
        orgId: 'org-1',
        templateId: 'tpl-1',
        size: 100,
        state: 'open',
        startedAt: '2026-01-01T00:00:00.000Z',
        lastActivityAt: '2026-01-01T00:00:00.000Z',
        requestsSpent: 10,
        objects: [
          {
            objectApiName: 'Contact',
            select: 'Id, Email',
            done: true,
            slices: [slice(1, 1, 100), slice(2, 101, 200)],
            ...over,
          },
        ],
      });
    }

    function entry(): BackupSet['objects'][number] {
      const kept = new BackupSetStore(config).get('set-1')?.objects[0];
      if (!kept) throw new Error('no set');
      return kept;
    }

    it('lists each record on its slice once, in the order they are put back', async () => {
      open();
      const restore = putBack();
      await restore.before('Contact', rows(5), true);
      await restore.before('Contact', rows(5, 6, 150));

      expect(entry().slices.map((s) => [s.masked, s.refused, s.putBack])).toEqual([
        [98, 2, 2],
        [99, 1, 1],
      ]);
      const lists = new RefusedRows(files(), 'Contact');
      expect(await lists.idsOf(entry().slices[0]!)).toEqual([idOf(5), idOf(6)]);
      expect(restore.sentence('page', false)).toContain(
        'set-1 is still open, and 3 of the records it had handled hold their values again: ' +
          'Resume, on the Masking tab, masks them',
      );
      expect(restore.sentence(undefined, false)).toContain('sandforge dataops anonymize --resume');
    });

    it('has a record past its last slice read by its resume, once every one was in a slice', async () => {
      open();
      const restore = putBack();
      await restore.before('Contact', rows(300), true);

      expect(entry().done).toBe(false);
      expect(entry().slices.map((s) => s.refused)).toEqual([0, 0]);
      expect(restore.touched).toBe(true);
      // A restore puts records back two hundred at a time: those of its next call count too.
      await restore.before('Contact', rows(301, 302), true);
      expect(restore.sentence('page', false)).toContain('and 3 of the records it had handled');
    });

    it('has the records a rewind makes again read by its resume, each counted once though it gives them values after', async () => {
      open();
      const restore = putBack();
      const org = {
        update: async (_object: string, _records: unknown[]) => [],
        create: async (_object: string, records: unknown[]) =>
          records.map((_record, at) => ({ success: true, id: idOf(300 + at) })),
      };
      const told = tellingRuns(restore, org, async () => []);
      // Without the field the run masks: nothing to read again.
      await told.org.create('Contact', [{ LastName: 'Martin', Email: null }]);
      expect(entry().done).toBe(true);

      await told.org.create('Contact', [
        { LastName: 'Martin', Email: 'a@example.com' },
        { LastName: 'Garnier', Email: 'b@example.com' },
      ]);
      await told.org.update('Contact', [{ Id: idOf(300), Email: 'a@example.com' }]);

      expect(entry().done).toBe(false);
      expect(restore.sentence('page', false)).toContain('and 2 of the records it had handled');
    });

    it('of a run held to a filter, counts apart the records its resume reads again with that filter, and may leave', async () => {
      open({ where: "Department = 'Sales'" });
      await files().begin('set-1-s0001', 'Contact');
      await files().append('set-1-s0001', 'Contact', [{ Id: `${idOf(5)}AAA` }]);
      const org = {
        update: async (_object: string, _records: unknown[]) => [],
        create: async (_object: string, _records: unknown[]) => [{ success: true, id: idOf(300) }],
      };
      const restore = putBack();
      const told = tellingRuns(restore, org, async () => []);

      // One its slice masked, one made again, one back past what it had read.
      await told.org.update('Contact', [{ Id: idOf(5), Email: 'a@example.com' }]);
      await told.org.create('Contact', [{ Email: 'b@example.com', Department: 'Legal' }]);
      await restore.before('Contact', rows(301), true);

      expect(entry().done).toBe(false);
      expect(restore.lines('page', false)).toEqual([
        'the masking in slices set-1 is still open, and 1 of the records it had handled hold ' +
          'their values again: Resume, on the Masking tab, masks them, and Abandon leaves them ' +
          'as they are now',
        'the masking in slices set-1, held to a filter, is still open, and 2 records it is to ' +
          'read again hold their values: Resume, on the Masking tab, reads them again with ' +
          "the run's filter and masks those it still chooses, and Abandon leaves them as they " +
          'are now',
      ]);
      // The same, line for line, as the panel words them in the interface language.
      expect(restore.notices()).toEqual([
        { code: 'MASKING_SET_MASKS_AGAIN', params: { set: 'set-1', count: 1, formatted: 1 } },
        { code: 'MASKING_SET_READS_AGAIN', params: { set: 'set-1', count: 2, formatted: 2 } },
      ]);
    });

    it('of a run held to a filter whose resume may leave the one record put back, touches it all the same', async () => {
      open({ where: "Department = 'Sales'" });
      const restore = putBack();
      await restore.beforeCreate('Contact', [['Email']]);

      expect(restore.touched).toBe(true);
      expect(restore.lines(undefined, true)).toEqual([
        'the masking in slices set-1, held to a filter, is still open, and 1 record it is to ' +
          'read again holds its values: sandforge dataops anonymize, run again as it was with ' +
          "--resume, reads it again with the run's filter and masks it if the filter still " +
          'chooses it, and with --abandon leaves it as it is now',
      ]);
    });

    it('makes no record again when its set could not be kept, which its resume would leave in clear', async () => {
      open();
      const sets = new BackupSetStore(config);
      const created: string[] = [];
      const restore = new RunsPutBack({
        orgId: 'org-1',
        checkpoints,
        journals,
        sets: {
          list: (orgId) => sets.list(orgId),
          get: (setId) => sets.get(setId),
          save: () => {
            throw new Error('ENOSPC');
          },
        },
        files: files(),
      });
      const org = {
        update: async () => [],
        create: async (objectApiName: string, _records: unknown[]) => {
          created.push(objectApiName);
          return [];
        },
      };

      await expect(
        tellingRuns(restore, org, async () => []).org.create('Contact', [
          { Email: 'a@example.com' },
        ]),
      ).rejects.toThrow('No more Contact records were put back');
      expect(created).toEqual([]);
    });

    it('leaves out a record its filter kept out of its slices, a field it does not mask and another object', async () => {
      open({ where: "Department = 'Sales'" });
      await files().begin('set-1-s0001', 'Contact');
      await files().append('set-1-s0001', 'Contact', [{ Id: `${idOf(5)}AAA` }]);
      const restore = putBack();
      await restore.before('Lead', rows(5));
      await restore.before('Contact', [
        { id: idOf(4) },
        { id: idOf(5), fields: ['Email'] },
        { id: idOf(6), fields: ['Title'] },
      ]);

      expect(await new RefusedRows(files(), 'Contact').idsOf(entry().slices[0]!)).toEqual([
        idOf(5),
      ]);
    });

    it('leaves out the rows of the slice it stopped in that it has still to mask', async () => {
      open({ done: false, slices: [slice(1, 1, 100), slice(2, 101, 200, { state: 'masking' })] });
      stopped(
        'tpl-1',
        [
          {
            objectApiName: 'Contact',
            done: false,
            afterId: idOf(150),
            refused: [],
            slice: { setId: 'set-1', index: 2 },
          },
        ],
        { setId: 'set-1' },
      );
      await putBack().before('Contact', rows(1, 150, 151, 250));

      expect(entry().slices.map((s) => s.putBack)).toEqual([1, 1]);
      expect(entry().done).toBe(false);
    });

    it('lists a record back from the recycle bin past where it stopped in a slice, unless its snapshot holds it', async () => {
      open({ done: false, slices: [slice(1, 1, 200, { state: 'masking', masked: 150 })] });
      stopped(
        'tpl-1',
        [
          {
            objectApiName: 'Contact',
            done: false,
            afterId: idOf(150),
            refused: [idOf(170)],
            slice: { setId: 'set-1', index: 1 },
          },
        ],
        { setId: 'set-1' },
      );
      await files().begin('set-1-s0001', 'Contact');
      await files().append('set-1-s0001', 'Contact', [
        { Id: `${idOf(160)}AAA` },
        { Id: `${idOf(170)}AAA` },
      ]);

      await putBack().before('Contact', rows(160, 170, 180), true);

      expect(await new RefusedRows(files(), 'Contact').idsOf(entry().slices[0]!)).toEqual([
        idOf(180),
      ]);
    });

    it('of a run held to a filter, says once how many back from the recycle bin its slices do not hold, and lists those a slice of late rows holds', async () => {
      const late = slice(3, 1, 100, { snapshotId: 'set-1-s0003', late: true, lateOf: 1 });
      open({
        where: "Department = 'Sales'",
        slices: [slice(1, 1, 100), slice(2, 101, 200), late],
      });
      for (const [snapshotId, n] of [
        ['set-1-s0001', 5],
        ['set-1-s0002', 105],
        ['set-1-s0003', 7],
      ] as const) {
        await files().begin(snapshotId, 'Contact');
        await files().append(snapshotId, 'Contact', [{ Id: `${idOf(n)}AAA` }]);
      }

      const restore = putBack();
      await restore.before('Contact', rows(6, 7, 106), true);
      await restore.before('Contact', rows(6, 7, 106));

      expect(entry().slices.map((s) => s.refused)).toEqual([1, 0, 0]);
      expect(await new RefusedRows(files(), 'Contact').idsOf(entry().slices[0]!)).toEqual([
        idOf(7),
      ]);
      expect(restore.touched).toBe(true);
      expect(restore.lines(undefined, true)).toEqual([
        expect.stringContaining('1 of the records it had handled hold their values again'),
        '2 Contact records came back from the recycle bin that the masking in slices set-1, held ' +
          'to a filter, never read: its resume leaves them as they are, and once it is done, a ' +
          'new run with the same filter masks those the filter keeps',
      ]);
      expect(restore.notices()).toEqual([
        expect.objectContaining({ code: 'MASKING_SET_MASKS_AGAIN' }),
        {
          code: 'MASKING_SET_NEVER_READ',
          params: { set: 'set-1', object: 'Contact', count: 2, formatted: 2 },
        },
      ]);
    });
  });
});
