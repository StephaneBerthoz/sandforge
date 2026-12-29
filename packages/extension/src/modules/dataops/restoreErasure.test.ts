import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { markDataChange, type DataChangeMark } from '../checkpoint/dataChangeMarks.js';
import {
  ERASED_BOX,
  RESTORE_PREDATES_ERASURE,
  erasedListedOf,
  erasedSinceKept,
  erasuresOf,
  restoreErasureRefusal,
} from './restoreErasure.js';

const ORG = '00D000000000001AAA';
const KEPT_AT = '2026-12-03T14:41:33.000Z';

const erased = (at: string, ...objects: string[]): DataChangeMark => ({
  kind: 'erased',
  at,
  objects,
});

describe('erasedSinceKept', () => {
  it('names an erasure that ended after the copy was kept, on an object the restore writes', () => {
    expect(
      erasedSinceKept([erased('2026-12-03T14:42:47.871Z', 'Contact')], KEPT_AT, ['Contact']),
    ).toEqual({ objects: ['Contact'], at: '2026-12-03T14:42:47.871Z' });
  });

  it('leaves out an erasure that ended before the copy was kept, or at the same moment', () => {
    expect(
      erasedSinceKept(
        [erased('2026-12-03T14:40:00.000Z', 'Contact'), erased(KEPT_AT, 'Contact')],
        KEPT_AT,
        ['Contact'],
      ),
    ).toBeUndefined();
  });

  it('leaves out an erasure of an object the restore neither writes nor brings back', () => {
    expect(
      erasedSinceKept([erased('2026-12-03T15:00:00.000Z', 'Lead')], KEPT_AT, ['Contact']),
    ).toBeUndefined();
  });

  it('reads an erasure of an account as reaching a restore of contacts: a person account’s contact goes with it', () => {
    expect(
      erasedSinceKept([erased('2026-12-03T15:00:00.000Z', 'Account')], KEPT_AT, ['contact']),
    ).toEqual({ objects: ['Account'], at: '2026-12-03T15:00:00.000Z' });
  });

  it('counts every erasure for a copy whose time was not kept, and the last one’s time', () => {
    expect(
      erasedSinceKept(
        [
          erased('2026-12-01T10:00:00.000Z', 'Contact'),
          { kind: 'masked', at: '2026-12-04T10:00:00.000Z', fields: ['Contact.Email'] },
          erased('2026-12-02T10:00:00.000Z', 'Contact', 'FeedItem'),
        ],
        undefined,
        ['Contact'],
      ),
    ).toEqual({ objects: ['Contact', 'FeedItem'], at: '2026-12-02T10:00:00.000Z' });
  });
});

describe('erasedListedOf', () => {
  it('lists what a restore would undo beside a backup, and nothing when it would undo none', () => {
    const marks = [erased('2026-12-03T14:42:47.871Z', 'Contact')];
    expect(erasedListedOf(marks, KEPT_AT, ['Contact'])).toEqual({
      erasedSince: { objects: ['Contact'], at: '2026-12-03T14:42:47.871Z' },
    });
    expect(erasedListedOf(marks, KEPT_AT, ['Lead'])).toEqual({});
  });
});

describe('erasuresOf', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('reads the erasures kept for each Organization Id the org goes by, each once, nothing else', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sandforge-restore-erasure-'));
    roots.push(root);
    const at = new Date('2026-12-03T14:42:47.871Z');
    await markDataChange(ORG, { kind: 'erased', objects: ['Contact'] }, { root, now: at });
    await markDataChange(ORG, { kind: 'masked', fields: ['Contact.Email'] }, { root, now: at });
    await markDataChange(
      '00D000000000002AAA',
      { kind: 'erased', objects: ['Lead'] },
      { root, now: at },
    );

    expect(await erasuresOf([ORG, ORG.slice(0, 15), undefined, 'org-1'], root)).toEqual([
      erased('2026-12-03T14:42:47.871Z', 'Contact'),
    ]);
    expect(await erasuresOf(['00D000000000003AAA'], root)).toEqual([]);
  });
});

describe('restoreErasureRefusal', () => {
  const since = { objects: ['Contact'], at: '2026-12-03T14:42:47.871Z' };

  it('names the erasure, refuses, and says where the box is that lets the restore through', () => {
    const refusal = restoreErasureRefusal('SANDBOX', since, 'page');
    expect(refusal.code).toBe(RESTORE_PREDATES_ERASURE);
    expect(refusal.message).toBe(
      "DataOps erased a person's records from SANDBOX (Contact) on 2026-12-03 14:42 UTC, " +
        'after this backup was taken: it still holds them, and the restore would bring them ' +
        'back from the recycle bin or give them their values back. Restore refused; tick ' +
        `“${ERASED_BOX}” in the restore's question to restore all the same. Nothing was written.`,
    );
  });

  it('says, of an erasure made after the list accepted, that the new list is to be accepted', () => {
    expect(restoreErasureRefusal('SANDBOX', since, 'page', true).message).toBe(
      "DataOps erased a person's records from SANDBOX (Contact) on 2026-12-03 14:42 UTC, " +
        'after the list you accepted was read: this backup still holds them too, and the restore ' +
        'would bring them back from the recycle bin or give them their values back. Restore ' +
        `refused; ask for it again, then tick “${ERASED_BOX}” under the new list to restore all ` +
        'the same. Nothing was written.',
    );
  });

  it('gives the page what its sentence names, for it to say in its own language', () => {
    expect(restoreErasureRefusal('SANDBOX', since, 'page')).toMatchObject({ erasedSince: since });
    expect(restoreErasureRefusal('SANDBOX', since, 'page')).not.toHaveProperty('afterList');
    expect(restoreErasureRefusal('SANDBOX', since, 'page', true)).toMatchObject({
      erasedSince: since,
      afterList: true,
    });
  });

  it('names --accept-erased at the command line, and both ways elsewhere', () => {
    expect(restoreErasureRefusal('SANDBOX', since, 'command line').message).toContain(
      'Restore refused; give --accept-erased to restore all the same. Nothing was written.',
    );
    const elsewhere = restoreErasureRefusal('SANDBOX', since, undefined).message;
    expect(elsewhere).toContain(`“${ERASED_BOX}”`);
    expect(elsewhere).toContain('--accept-erased');
  });
});
