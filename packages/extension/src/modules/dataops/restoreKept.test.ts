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

function restoring(backup: Partial<RestoredBackup> = {}, left: string[] | undefined = []) {
  const mark = vi.fn().mockResolvedValue(undefined);
  const read = vi.fn().mockResolvedValue(left);
  const kept = new RestoreKept(
    { operationId: 'run-1-snapshot', timestamp: TAKEN_AT, ...backup },
    () => ({ registered: ORG_ID }),
    () => undefined,
    mark,
    read,
  );
  return { kept, read, changes: () => mark.mock.calls.map(([, change]) => change as object) };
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

  it('leaves counting the fields the org refused a value of, whatever their case, and says which', async () => {
    const { kept, changes } = restoring({}, ['Contact.Email']);
    kept.rows('Contact', CONTACTS, new Set());
    kept.refused(['contact.email']);

    expect(await kept.ended(true, [{}])).toEqual({
      of: 'run-1',
      inSlices: false,
      fields: ['Contact.Email'],
      refused: ['Contact.Email'],
    });
    expect(changes()).toMatchObject([{ kind: 'restored', fields: ['Contact.Title'] }]);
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
    expect(await some.kept.ended(true, [{ slice: SLICES[1] }])).toBeUndefined();
    expect(some.changes()).toEqual([]);

    expect(await some.kept.ended(true, [{ slice: SLICES[1] }, { slice: SLICES[0] }])).toEqual({
      of: 'set-1',
      inSlices: true,
      fields: [],
    });
    expect(some.changes()).toEqual([
      { kind: 'restored', fields: ['Contact.Email', 'Contact.Title'], set: 'set-1' },
    ]);
  });

  it('says a set given back once the slices it did not write are proven back too', async () => {
    const last = restoring({ operationId: 'set-1', set: setOf('masking') }, ['Contact.Email']);
    last.kept.rows('Contact', CONTACTS, new Set(['title']));
    expect(await last.kept.ended(false, [{ slice: SLICES[1] }], true)).toBeUndefined();
    // One of them holds another value: what the previews still count is told, and nothing kept.
    expect(await last.kept.ended(true, [{ slice: SLICES[1] }], false)).toEqual({
      of: 'set-1',
      inSlices: true,
      fields: ['Contact.Email'],
    });
    expect(last.changes()).toEqual([]);

    await last.kept.ended(true, [{ slice: SLICES[1] }], true);
    expect(last.changes()).toEqual([{ kind: 'restored', fields: ['Contact.Email'], set: 'set-1' }]);
  });

  it('keeps nothing of a masking whose values all went back and were not all read again, and tells it counts on', async () => {
    const run = restoring(undefined, ['Contact.Email']);
    run.kept.rows('Contact', CONTACTS, new Set());
    expect(await run.kept.ended({}, [{}])).toEqual({
      of: 'run-1',
      inSlices: false,
      fields: ['Contact.Email'],
      unproven: {},
    });
    expect(run.changes()).toEqual([]);

    // Of a set, once every slice is back, by this restore or by one before it.
    const last = restoring({ operationId: 'set-1', set: setOf('masking') }, ['Contact.Email']);
    last.kept.rows('Contact', CONTACTS, new Set());
    expect(await last.kept.ended({}, [{ slice: SLICES[1] }])).toBeUndefined();
    const but = { restoredBut: { at: TAKEN_AT, fields: ['Email'] } };
    for (const before of [{ restoredAt: TAKEN_AT }, but]) {
      const slices = SLICES.map((of) => ({ ...of, ...before }));
      const back = { ...setOf('masking'), objects: [{ objectApiName: 'Contact', slices }] };
      const all = restoring({ operationId: 'set-1', set: back as BackupSet }, ['Contact.Email']);
      all.kept.rows('Contact', CONTACTS, new Set());
      expect(await all.kept.ended({}, [{ slice: SLICES[1] }])).toMatchObject({ unproven: {} });
    }
    // Lifted before: nothing is said of it.
    const lifted = restoring();
    lifted.kept.rows('Contact', CONTACTS, new Set());
    expect(await lifted.kept.ended({}, [{}])).toBeUndefined();
  });

  it('names, of what the previews still count, the fields the rows went back without', async () => {
    const { kept } = restoring({ operationId: 'set-1', set: setOf('masking') }, [
      'contact.Title',
      'Contact.Phone',
    ]);
    kept.rows('Contact', CONTACTS, new Set(['title', 'systemmodstamp']));
    expect(await kept.ended(true, [{ slice: SLICES[0] }, { slice: SLICES[1] }])).toEqual({
      of: 'set-1',
      inSlices: true,
      fields: ['contact.Title', 'Contact.Phone'],
      leftOut: ['contact.Title'],
    });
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
    expect(backup.read).not.toHaveBeenCalled();
    expect(slices.read).not.toHaveBeenCalled();
  });

  it('tells what the previews still count of the run whose snapshot is back, and nothing when none is kept', async () => {
    const lifted = restoring();
    lifted.kept.rows('Contact', CONTACTS, new Set());
    expect(await lifted.kept.ended(true, [{}])).toEqual({
      of: 'run-1',
      inSlices: false,
      fields: [],
    });
    expect(lifted.read).toHaveBeenCalledWith(ORG_ID, 'run-1');
    lifted.read.mockResolvedValue(undefined);
    expect(await lifted.kept.ended(true, [{}])).toBeUndefined();
    lifted.read.mockRejectedValue(new Error('EACCES'));
    expect(await lifted.kept.ended(true, [{}])).toBeUndefined();
  });
});
