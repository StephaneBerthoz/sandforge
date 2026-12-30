import { describe, expect, it } from 'vitest';
import type { BackupObjectHeld } from '@sandforge/shared';
import { backupsKeptOf, heldByBackups, setsAsBackups, type KeptBackup } from './heldByBackups.js';
import type { BackupSet } from './slices/backupSet.js';

const lead = (recordCount: number, more: Partial<BackupObjectHeld> = {}): BackupObjectHeld => ({
  objectApiName: 'Lead',
  recordCount,
  ...more,
});

const backup = (timestamp: string, ...objects: BackupObjectHeld[]): KeptBackup => ({
  operationId: `bk-${timestamp}`,
  timestamp,
  objects,
});

const asked = (objectApiName: string, where: string | undefined, rows: number | null) => ({
  objectApiName,
  where,
  rows,
  templateId: 'tpl-1',
});

const BY_COMPANY = "Company LIKE 'Quorvath%'";

describe('heldByBackups', () => {
  it('counts what a backup taken under a filter holds, and says the filter without its values', () => {
    // It said 0 rows of a backup whose own list says 8 records.
    const latest = backup('2026-12-02', lead(8, { where: BY_COMPANY }));

    expect(heldByBackups([latest], [], asked('lead', undefined, 8))).toEqual({
      backedUp: 8,
      truncated: false,
      filtered: true,
      underFilter: { condition: "Company LIKE '…'" },
    });
  });

  it('takes the backup of the run’s own filter as holding what it masks', () => {
    const latest = backup('2026-12-02', lead(8, { where: BY_COMPANY }));

    expect(heldByBackups([latest], [], asked('Lead', BY_COMPANY, 8))).toEqual({
      backedUp: 8,
      truncated: false,
    });
  });

  it('says that the rows may be others when the run is held to another filter', () => {
    const latest = backup('2026-12-02', lead(8, { where: BY_COMPANY }));

    expect(heldByBackups([latest], [], asked('Lead', "Status = 'Open'", 8)).underFilter).toEqual({
      condition: "Company LIKE '…'",
      otherRows: true,
    });
  });

  it('says that a backup of every row, cut before the end, may lack those of a run held to a filter', () => {
    const cut = lead(500, { truncated: true, stoppedAt: 'cap' });
    const latest = backup('2026-12-03', cut);
    const before = backup('2026-12-02', lead(5, { where: BY_COMPANY }));

    expect(heldByBackups([latest, before], [], asked('Lead', BY_COMPANY, 20))).toEqual({
      backedUp: 500,
      truncated: true,
      stoppedAt: 'cap',
      rowsCut: true,
      elsewhere: { timestamp: '2026-12-02', backedUp: 5 },
    });
    // Nor does one of the kind bring back for sure what the latest lacks.
    expect(heldByBackups([before, latest], [], asked('Lead', BY_COMPANY, 20))).not.toHaveProperty(
      'elsewhere',
    );
    // A run of every row masks the 500 among them.
    expect(heldByBackups([latest], [], asked('Lead', undefined, 900))).not.toHaveProperty(
      'rowsCut',
    );
  });

  it('keeps why the backup stopped, and the fields a restore leaves, of one under a filter too', () => {
    const latest = backup(
      '2026-12-02',
      lead(500, {
        where: BY_COMPANY,
        truncated: true,
        stoppedAt: 'cap',
        notWritable: ['CleanStatus'],
      }),
    );

    expect(heldByBackups([latest], [], asked('Lead', undefined, 900))).toMatchObject({
      backedUp: 500,
      truncated: true,
      stoppedAt: 'cap',
      notWritable: ['CleanStatus'],
    });
  });

  it('names the backup before it, or the set of slices, that holds more of the rows', () => {
    const latest = backup('2026-12-03', lead(8, { where: BY_COMPANY }));
    const before = backup('2026-12-02', lead(30));
    const older = backup('2026-12-01', lead(30));
    const set = backup('2026-11-30', lead(40));

    expect(
      heldByBackups([latest, before, older], [], asked('Lead', undefined, 40)).elsewhere,
    ).toEqual({
      timestamp: '2026-12-02',
      backedUp: 30,
    });
    expect(heldByBackups([latest, before], [set], asked('Lead', undefined, 40)).elsewhere).toEqual({
      timestamp: '2026-11-30',
      backedUp: 40,
    });
    // The org would not count them: any that holds more is worth naming.
    expect(heldByBackups([latest, before], [], asked('Lead', undefined, null)).elsewhere).toEqual({
      timestamp: '2026-12-02',
      backedUp: 30,
    });
    // No backup but a set.
    expect(heldByBackups([], [set], asked('Lead', undefined, 40))).toEqual({
      backedUp: 0,
      truncated: false,
      elsewhere: { timestamp: '2026-11-30', backedUp: 40 },
    });
  });

  it('names no other when the latest holds every row, or the other’s rows are not told', () => {
    const latest = backup('2026-12-03', lead(8));
    const before = backup('2026-12-02', lead(30));
    expect(heldByBackups([latest, before], [], asked('Lead', undefined, 8))).toEqual({
      backedUp: 8,
      truncated: false,
    });

    const other = backup('2026-12-02', lead(30, { where: BY_COMPANY }));
    expect(
      heldByBackups([latest, other], [], asked('Lead', "Status = 'Open'", 20)),
    ).not.toHaveProperty('elsewhere');
  });

  it('names no other that a masking of another template took, which keeps the fields of that one alone', () => {
    const latest = backup('2026-12-03', lead(8));
    const taken = (maskedWith: string) => ({ ...backup('2026-12-02', lead(30)), maskedWith });
    const held = (other: KeptBackup) =>
      heldByBackups([latest, other], [other], asked('Lead', undefined, 30)).elsewhere;

    expect(held(taken('tpl-2'))).toBeUndefined();
    expect(held(taken('tpl-1'))).toEqual({ timestamp: '2026-12-02', backedUp: 30 });
  });

  it('says that the latest was taken by a masking of another template, and names one that keeps every field', () => {
    const latest = { ...backup('2026-12-03', lead(30)), maskedWith: 'tpl-2' };

    expect(heldByBackups([latest], [], asked('Lead', undefined, 30))).toEqual({
      backedUp: 30,
      truncated: false,
      otherFields: true,
    });
    expect(
      heldByBackups([latest, backup('2026-12-02', lead(30))], [], asked('Lead', undefined, 30)),
    ).toMatchObject({ otherFields: true, elsewhere: { timestamp: '2026-12-02', backedUp: 30 } });
    expect(
      heldByBackups([{ ...latest, maskedWith: 'tpl-1' }], [], asked('Lead', undefined, 30)),
    ).not.toHaveProperty('otherFields');
  });

  it('holds nothing of an object no backup read', () => {
    expect(heldByBackups([backup('2026-12-02')], [], asked('Lead', undefined, 3))).toEqual({
      backedUp: 0,
      truncated: false,
    });
  });
});

describe('backupsKeptOf', () => {
  it('lists the org’s backups the newest first, without their records, slices and other orgs’', () => {
    const kept: Record<string, unknown> = {
      'backup:bk-1': { orgId: 'org-1', timestamp: '2026-12-01', objects: [lead(1)] },
      'backup:bk-1:Lead': [{ Id: '00Q000000000001AAA' }],
      'backup:bk-2': {
        orgId: 'org-1',
        timestamp: '2026-12-02',
        objects: [lead(2)],
        masking: { templateId: 'tpl-1' },
      },
      'backup:set-1-0001': { orgId: 'org-1', timestamp: '2026-12-04', origin: 'slice' },
      'backup:bk-3': { orgId: 'org-2', timestamp: '2026-12-05', objects: [lead(3)] },
    };
    const store = {
      getKeysByPrefix: (prefix: string) => Object.keys(kept).filter((k) => k.startsWith(prefix)),
      get: <T>(key: string) => kept[key] as T | undefined,
    };

    expect(backupsKeptOf(store, 'org-1')).toEqual([
      { ...backup('2026-12-02', lead(2)), operationId: 'bk-2', maskedWith: 'tpl-1' },
      { ...backup('2026-12-01', lead(1)), operationId: 'bk-1' },
    ]);
  });
});

describe('setsAsBackups', () => {
  it('makes one backup of the slices of a set that is over, and none of an open one', () => {
    const set = (state: BackupSet['state']) =>
      ({
        setId: `set-${state}`,
        state,
        templateId: 'tpl-1',
        lastActivityAt: '2026-12-01',
        objects: [
          { objectApiName: 'Lead', where: BY_COMPANY, slices: [{ rows: 50 }, { rows: 7 }] },
        ],
      }) as unknown as BackupSet;

    expect(setsAsBackups([set('open'), set('done')])).toEqual([
      {
        operationId: 'set-done',
        timestamp: '2026-12-01',
        objects: [{ objectApiName: 'Lead', recordCount: 57, where: BY_COMPANY }],
        maskedWith: 'tpl-1',
      },
    ]);
  });
});
