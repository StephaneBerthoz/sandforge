import { describe, expect, it, vi } from 'vitest';

import { RestoreKept, type RestoredBackup } from './restoreKept.js';
import { RowsDigest } from './rowsDigest.js';
import type { BackupSet, BackupSlice } from './slices/backupSet.js';

/*
 * What a restore of DataOps keeps beside the org's checkpoints: that values
 * kept earlier go back, before they do, and what it proved it gave back of a
 * masking.
 */

const ORG_ID = '00D000000000001AAA';
const TAKEN_AT = '2026-11-21T08:00:00.000Z';
const CONTACTS = [
  { attributes: { type: 'Contact' }, Id: '003000000000001AAA', Email: 'a@example.com', Title: '' },
  { attributes: { type: 'Contact' }, Id: '003000000000002AAA', Email: null, Title: 'CTO' },
];

function restoring(backup: Partial<RestoredBackup> = {}) {
  const mark = vi.fn().mockResolvedValue(undefined);
  const kept = new RestoreKept(
    { operationId: 'run-1-snapshot', timestamp: TAKEN_AT, ...backup },
    () => ({ registered: ORG_ID }),
    () => undefined,
    mark,
  );
  return { kept, changes: () => mark.mock.calls.map(([, change]) => change as object) };
}

const slice = (index: number, takenAt: string): BackupSlice =>
  ({ index, state: 'masked', rows: 1, takenAt }) as BackupSlice;
const SLICES = [slice(1, '2026-11-21T08:05:00.000Z'), slice(2, '2026-11-21T08:10:00.000Z')];
const setOf = (kind: BackupSet['kind']): BackupSet =>
  ({
    setId: 'set-1',
    kind,
    objects: [{ objectApiName: 'Contact', slices: SLICES }],
  }) as BackupSet;

describe('RestoreKept', () => {
  it('says before the first write of an object which fields go back, and when they were read', async () => {
    const { kept, changes } = restoring();

    kept.rows('Contact', CONTACTS.slice(0, 1), new Set(['title']));
    await kept.beforeWrite('Contact');
    kept.rows('Contact', CONTACTS.slice(1), new Set(['title']));
    await kept.beforeWrite('Contact');

    expect(changes()).toEqual([{ kind: 'restoring', from: TAKEN_AT, fields: ['Contact.Email'] }]);
  });

  it('dates a backup from when its read began to when it ended, a masking begun meanwhile being in it', async () => {
    const readFrom = '2026-11-21T07:50:00.000Z';
    const { kept, changes } = restoring({ readFrom });

    kept.rows('Contact', CONTACTS, new Set(['title']));
    await kept.beforeWrite('Contact');

    expect(changes()).toEqual([
      { kind: 'restoring', from: readFrom, to: TAKEN_AT, fields: ['Contact.Email'] },
    ]);
  });

  it('says of a set when its last slice was read, and of a backup of no date that it may be of any', async () => {
    const ofSet = restoring({ set: setOf('masking') });
    ofSet.kept.rows('Contact', CONTACTS, new Set());
    await ofSet.kept.beforeWrite('Contact');
    // Not whose set it is: a slice of its own masking can bring that back too.
    expect(ofSet.changes()).toEqual([
      {
        kind: 'restoring',
        from: TAKEN_AT,
        to: '2026-11-21T08:10:00.000Z',
        fields: ['Contact.Email', 'Contact.Title'],
      },
    ]);

    const undated = restoring({ timestamp: undefined });
    undated.kept.rows('Contact', CONTACTS, new Set());
    await undated.kept.beforeWrite('Contact');
    const [{ from, to }] = undated.changes() as Array<{ from: string; to: string }>;
    expect(from).toBe('1970-01-01T00:00:00.000Z');
    expect(Date.parse(to)).toBeGreaterThan(Date.parse(TAKEN_AT));
  });

  it('says what the snapshot of a run gave back, with the rows, once all of it is proven', async () => {
    const { kept, changes } = restoring();
    const put = new RowsDigest();
    for (const { Id } of CONTACTS) put.add(Id);
    kept.rows('Contact', CONTACTS, new Set(['title']));

    await kept.ended(false, [{}]);
    expect(changes()).toEqual([]);

    await kept.ended(true, [{}]);
    expect(changes()).toEqual([
      {
        kind: 'restored',
        fields: ['Contact.Email'],
        run: 'run-1',
        rows: { Contact: put.toString() },
      },
    ]);
  });

  it('says when it began to write, until when the masking had held whole', async () => {
    const { kept, changes } = restoring();
    const before = Date.now();

    kept.rows('Contact', CONTACTS, new Set(['title']));
    await kept.beforeWrite('Contact');
    const written = Date.now();
    await kept.ended(true, [{}]);

    const [, restored] = changes() as Array<{ kind: string; began: string }>;
    expect(restored?.kind).toBe('restored');
    expect(Date.parse(restored?.began ?? '')).toBeGreaterThanOrEqual(before);
    expect(Date.parse(restored?.began ?? '')).toBeLessThanOrEqual(written);
  });

  it('says a set given back once one restore put every slice of it back', async () => {
    const some = restoring({ operationId: 'set-1', set: setOf('masking') });
    some.kept.rows('Contact', CONTACTS, new Set());
    await some.kept.ended(true, [{ slice: SLICES[1] }]);
    expect(some.changes()).toEqual([]);

    await some.kept.ended(true, [{ slice: SLICES[1] }, { slice: SLICES[0] }]);
    expect(some.changes()).toEqual([
      { kind: 'restored', fields: ['Contact.Email', 'Contact.Title'], set: 'set-1' },
    ]);
  });

  it('gives back no masking from a backup that was no masking’s, or that held no row', async () => {
    const backup = restoring({ operationId: 'backup-1' });
    backup.kept.rows('Contact', CONTACTS, new Set());
    await backup.kept.ended(true, [{}]);
    const slices = restoring({ operationId: 'set-1', set: setOf('backup') });
    slices.kept.rows('Contact', CONTACTS, new Set());
    await slices.kept.ended(true, [{ slice: SLICES[0] }, { slice: SLICES[1] }]);
    const empty = restoring();
    await empty.kept.ended(true, [{}]);

    for (const { changes } of [backup, slices, empty]) expect(changes()).toEqual([]);
  });
});
