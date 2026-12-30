import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CopiesHolding, LocalCopy } from '@sandforge/shared';
import { compressedSnapshotFiles } from '../checkpoint/compressedSnapshotFiles.js';
import { BackupRecordStore, nodeBackupFiles, type BackupRecord } from './BackupRecordStore.js';
import {
  copiesHolding,
  recordsOfCheckpoint,
  recordsOfJournal,
  recordsOfStore,
  type CopyRecords,
  type ReadableCopy,
} from './copiesHolding.js';

/** The contact erased, its account, and another contact. */
const JANE = '003xx0000000001AAA';
const JOHN = '003xx0000000002AAA';
const ACME = '001xx0000000001AAA';

const ERASED: CopiesHolding = { objects: ['Contact'], ids: [JANE] };

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-copies-holding-test-'));
  made.push(dir);
  return dir;
}

/** A copy whose records are given, an object's list each. */
function copyOf(
  id: string,
  records: Record<string, BackupRecord[]> | undefined,
  more: Partial<LocalCopy> = {},
): ReadableCopy {
  const read: CopyRecords = async (object) => {
    const held = records?.[object[0]!.toUpperCase() + object.slice(1)];
    return held
      ? {
          async *[Symbol.asyncIterator]() {
            yield held;
          },
        }
      : 'none';
  };
  return {
    copy: { kind: 'backup', id, objects: Object.keys(records ?? {}), ...more },
    ...(records ? { records: read } : {}),
  };
}

/** Each copy named, with why it is not known of when it is not. */
const named = (found: { copies: LocalCopy[] }): string[] =>
  found.copies.map((copy) => `${copy.id}${copy.doubt ? `: ${copy.doubt}` : ''}`);

describe('copiesHolding, after an erasure', () => {
  it('names the copies that hold a record erased, whatever the form of its Id, and counts the others', async () => {
    const found = await copiesHolding(
      [
        copyOf('with-jane', { Contact: [{ Id: JOHN }, { Id: JANE }] }),
        copyOf('with-jane-15', { Contact: [{ Id: JANE.slice(0, 15) }] }),
        copyOf('with-john', { Contact: [{ Id: JOHN }] }),
        copyOf('leads', { Lead: [{ Id: '00Qxx0000000001AAA', Email: 'jane@example.com' }] }),
        copyOf('accounts', { Account: [{ Id: ACME, Name: 'Acme' }] }),
      ],
      ERASED,
    );

    expect(named(found)).toEqual(['with-jane', 'with-jane-15']);
    expect(found.without).toBe(3);
  });

  it('does not take for a record of the person one that only names them, a colleague’s or a case', async () => {
    const found = await copiesHolding(
      [copyOf('reports-to', { Contact: [{ Id: JOHN, ReportsToId: JANE }] })],
      ERASED,
    );

    expect(found).toEqual({ copies: [], without: 1 });
  });

  it('names a copy of what the org deleted along with the person', async () => {
    const task = { Id: '00Txx0000000001AAA', WhoId: JANE };
    const copies = [copyOf('tasks', { Task: [task] })];

    expect(named(await copiesHolding(copies, { ...ERASED, along: ['Task'] }))).toEqual(['tasks']);
    expect(named(await copiesHolding(copies, ERASED))).toEqual([]);
  });

  it('names a copy of the other half of a person account, and not of a business account', async () => {
    const copies = [
      copyOf('person', {
        Contact: [{ Id: JOHN, AccountId: ACME, IsPersonAccount: true }],
      }),
      copyOf('business', {
        Contact: [{ Id: JOHN, AccountId: ACME, IsPersonAccount: false }],
      }),
    ];
    expect(named(await copiesHolding(copies, { objects: ['Account'], ids: [ACME] }))).toEqual([
      'person',
    ]);
    expect(
      named(
        await copiesHolding(
          [copyOf('account', { Account: [{ Id: ACME, PersonContactId: JANE }] })],
          ERASED,
        ),
      ),
    ).toEqual(['account']);
  });

  it('says apart a copy that holds what the person was searched by on another record', async () => {
    const searched = {
      ...ERASED,
      email: 'jane@example.com',
      name: 'Jane Doe',
      phone: '+33 6 12 34 56 78',
    };
    const found = await copiesHolding(
      [
        copyOf('address', { Contact: [{ Id: JOHN, Email: 'Jane@Example.com' }] }),
        copyOf('number', { Contact: [{ Id: JOHN, Phone: '06.12.34.56.78' }] }),
        copyOf('digits', { Contact: [{ Id: JOHN, Phone: '٠٦ ١٢ ٣٤ ٥٦ ٧٨' }] }),
        copyOf('name', { Contact: [{ Id: JOHN, FirstName: 'Jane', LastName: 'Doe' }] }),
        // Another person, and a text that quotes digits.
        copyOf('john', {
          Contact: [{ Id: JOHN, Email: 'john@example.com', Note__c: 'ref a0612345678b' }],
        }),
      ],
      searched,
    );

    expect(named(found)).toEqual([
      'address: alike',
      'number: alike',
      'digits: alike',
      'name: alike',
    ]);
    expect(found.without).toBe(1);
  });

  it('says apart a copy it could not read through, unless what it read holds the person', async () => {
    const failing =
      (first: BackupRecord[]): CopyRecords =>
      async (object) =>
        object === 'contact'
          ? {
              async *[Symbol.asyncIterator]() {
                yield first;
                throw new Error(`damaged: ${JANE}`);
              },
            }
          : 'none';
    const contacts: LocalCopy = { kind: 'snapshot', id: 'damaged', objects: ['Contact'] };
    const found = await copiesHolding(
      [
        { copy: contacts, records: failing([{ Id: JOHN }]) },
        { copy: { ...contacts, id: 'damaged-after' }, records: failing([{ Id: JANE }]) },
        // A damaged checkpoint says nothing of what it holds.
        copyOf('damaged-checkpoint', undefined, { kind: 'checkpoint', objects: [] }),
      ],
      ERASED,
    );

    expect(named(found)).toEqual([
      'damaged: unread',
      'damaged-after',
      'damaged-checkpoint: unread',
    ]);
    expect(found.without).toBe(0);
    expect(JSON.stringify(found)).not.toContain(JANE);
  });

  it('stops reading once its time is over, and says so of what it had not read', async () => {
    let clock = 0;
    const slow = copyOf('first', { Contact: [{ Id: JOHN }] });
    const found = await copiesHolding(
      [
        {
          ...slow,
          records: (object) => {
            clock = 21_000;
            return slow.records!(object);
          },
        },
        copyOf('second', { Contact: [{ Id: JANE }] }),
        copyOf('leads', { Lead: [{ Id: JOHN }] }),
      ],
      ERASED,
      { now: () => clock },
    );

    // Of objects the erasure did not touch, there is nothing to read.
    expect(named(found)).toEqual(['first: unread', 'second: unread']);
    expect(found.without).toBe(1);
  });

  it('names the checkpoint whose rewind’s journal holds the person: the journal goes with it alone', async () => {
    const checkpoint = copyOf('ck-1', { Account: [{ Id: ACME }] }, { kind: 'checkpoint' });
    const journal = (id: string, contacts: BackupRecord[]): ReadableCopy =>
      copyOf(id, { Contact: contacts }, { kind: 'rewind', checkpointId: 'ck-1' });

    expect(
      named(await copiesHolding([checkpoint, journal('rw-1', [{ Id: JANE }])], ERASED)),
    ).toEqual(['ck-1', 'rw-1']);
    expect(await copiesHolding([checkpoint, journal('rw-2', [{ Id: JOHN }])], ERASED)).toEqual({
      copies: [],
      without: 2,
    });
  });
});

describe('copiesHolding, after a masking', () => {
  const MASKED: CopiesHolding = { objects: ['Contact'] };

  it('names the copies of an object masked, whichever its records, and the ones that say nothing apart', async () => {
    const found = await copiesHolding(
      [
        copyOf('contacts', { Contact: [{ Id: JOHN }], Lead: [] }),
        copyOf('leads', { Lead: [{ Id: '00Qxx0000000001AAA' }] }),
        copyOf('damaged', undefined, { kind: 'checkpoint', objects: [] }),
      ],
      MASKED,
    );

    expect(named(found)).toEqual(['contacts', 'damaged: unread']);
    expect(found.without).toBe(1);
  });

  it('names a copy of person accounts after a masking of contacts, and not one of companies', async () => {
    const found = await copiesHolding(
      [
        copyOf('companies', { Account: [{ Id: ACME, IsPersonAccount: false, PersonEmail: null }] }),
        copyOf('people', { Account: [{ Id: ACME }, { Id: ACME, IsPersonAccount: true }] }),
        // The snapshot of a masking holds the fields it wrote over alone.
        copyOf('masked-people', { Account: [{ Id: ACME, PersonEmail: 'jane@example.com' }] }),
      ],
      MASKED,
    );

    expect(named(found)).toEqual(['people', 'masked-people']);
    expect(found.without).toBe(1);
  });
});

/** Keep an object's records as a backup does. */
async function kept(
  store: BackupRecordStore,
  id: string,
  object: string,
  records: BackupRecord[],
): Promise<void> {
  await store.begin(id, object);
  await store.append(id, object, records);
}

/** What a reader gives of an object, its records in one list. */
async function readOf(records: CopyRecords, object: string): Promise<unknown> {
  const read = await records(object);
  if (typeof read === 'string') return read;
  const all: BackupRecord[] = [];
  for await (const batch of read) all.push(...batch);
  return all;
}

describe('the records of a copy', () => {
  it('reads a store’s from its files, from its list for a backup taken before them, and each slice of a set', async () => {
    const files = new BackupRecordStore(nodeBackupFiles(scratch()));
    await kept(files, 'op-1', 'Contact', [{ Id: JANE }]);
    await kept(files, 'set-1-s0002', 'Contact', [{ Id: JOHN }]);
    const list = {
      get: <T>(key: string) =>
        (key === 'backup:op-old:Contact' ? [{ Id: JOHN }] : undefined) as T | undefined,
    };
    const piece = (snapshotId: string) => ({ snapshotId, objectApiName: 'Contact' });
    const records = (ids: string[], gone = false): CopyRecords =>
      recordsOfStore(list, files, ids.map(piece), () => gone);

    expect(await readOf(records(['op-1']), 'contact')).toEqual([{ Id: JANE }]);
    expect(await readOf(records(['op-old']), 'Contact')).toEqual([{ Id: JOHN }]);
    expect(await readOf(records(['op-1', 'set-1-s0002']), 'Contact')).toHaveLength(2);
    expect(await readOf(records(['op-1']), 'Lead')).toBe('none');
    // Nowhere here: nothing of it once its folder says so, and not known otherwise.
    expect(await readOf(records(['op-lost'], true), 'Contact')).toBe('none');
    expect(await readOf(records(['op-lost']), 'Contact')).toBe('unread');
    await expect(readOf(records(['op-lost', 'op-1']), 'Contact')).rejects.toThrow('not on this');
  });

  it('reads a checkpoint’s, compressed or plain as one taken before, and not one whose file is not there', async () => {
    const dir = scratch();
    const plain = nodeBackupFiles(dir);
    const compressed = new BackupRecordStore(compressedSnapshotFiles(plain));
    await kept(compressed, 'op-1', 'Contact', [{ Id: JANE }]);
    await kept(new BackupRecordStore(plain), 'op-1', 'Lead', [{ Id: JOHN }]);
    const records = recordsOfCheckpoint(
      dir,
      'op-1',
      new Map([
        ['Contact', 1],
        ['Lead', 1],
        ['Account', 3],
        ['Task', 0],
      ]),
    );

    expect(await readOf(records, 'contact')).toEqual([{ Id: JANE }]);
    expect(await readOf(records, 'Lead')).toEqual([{ Id: JOHN }]);
    expect(await readOf(records, 'Account')).toBe('unread');
    expect(await readOf(records, 'Task')).toBe('none');
    expect(await readOf(records, 'Case')).toBe('none');
  });

  it('reads the values a rewind’s journal keeps, and none of an object it wrote over none of', async () => {
    const dir = scratch();
    const journal = new BackupRecordStore(nodeBackupFiles(join(dir, 'rewinds', 'rw-1')));
    await kept(journal, 'sync-before-rw-1', 'Contact', [{ Id: JANE }]);

    expect(await readOf(recordsOfJournal(dir, 'rw-1'), 'contact')).toEqual([{ Id: JANE }]);
    expect(await readOf(recordsOfJournal(dir, 'rw-1'), 'Account')).toBe('none');
    // A folder that cannot be listed says nothing of what it holds.
    mkdirSync(join(dir, 'rewinds', 'rw-2'), { recursive: true });
    writeFileSync(join(dir, 'rewinds', 'rw-2', 'backups'), '');
    expect(await readOf(recordsOfJournal(dir, 'rw-2'), 'Contact')).toBe('unread');
  });

  it('never reads the records of a packaged object for those of the plain one that ends like it, nor the other way', async () => {
    const dir = scratch();
    const VISIT = 'a00xx0000000001AAA';
    const PACKED = 'a01xx0000000001AAA';
    const journalOf = (rewindId: string): BackupRecordStore =>
      new BackupRecordStore(nodeBackupFiles(join(dir, 'rewinds', rewindId)));

    // The rewind wrote over one of the two alone.
    await kept(journalOf('rw-pack'), 'sync-before-rw-pack', 'Pack__Visit__c', [{ Id: PACKED }]);
    expect(await readOf(recordsOfJournal(dir, 'rw-pack'), 'visit__c')).toBe('none');
    expect(await readOf(recordsOfJournal(dir, 'rw-pack'), 'pack__visit__c')).toEqual([
      { Id: PACKED },
    ]);
    await kept(journalOf('rw-plain'), 'sync-before-rw-plain', 'Visit__c', [{ Id: VISIT }]);
    expect(await readOf(recordsOfJournal(dir, 'rw-plain'), 'Pack__Visit__c')).toBe('none');

    // It wrote over both.
    const both = journalOf('rw-both');
    await kept(both, 'sync-before-rw-both', 'Pack__Visit__c', [{ Id: PACKED }]);
    await kept(both, 'sync-before-rw-both', 'Visit__c', [{ Id: VISIT }]);
    expect(await readOf(recordsOfJournal(dir, 'rw-both'), 'Visit__c')).toEqual([{ Id: VISIT }]);
    expect(await readOf(recordsOfJournal(dir, 'rw-both'), 'Pack__Visit__c')).toEqual([
      { Id: PACKED },
    ]);
  });
});
