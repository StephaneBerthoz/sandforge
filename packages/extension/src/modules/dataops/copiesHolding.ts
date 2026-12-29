/**
 * Which of the copies this machine keeps of an org hold what an erasure or a
 * masking wrote over: the records of the copy are read, where they can be.
 *
 * After the erasure of one contact, the page said that five copies held the
 * person's records in clear, and offered to delete four of them. One held
 * contacts: the others were of leads, of account contact relations, and a
 * checkpoint of accounts with the journal of its rewind, work a click would
 * have taken for nothing.
 *
 * A copy counts when a record of it is one of those erased, by its Id. One
 * that could not be read through is said apart, and never taken for one that
 * holds nothing; so is one that holds the address, the name or the number the
 * person was searched by on a record of another Id, a colleague's or theirs
 * from before it was made again. What is read here stays here: the answer is
 * a kind and a count, never a value nor a record Id.
 */

import { join } from 'node:path';
import { phoneDigits, type CopiesHolding, type LocalCopy } from '@sandforge/shared';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { compressedSnapshotFiles } from '../checkpoint/compressedSnapshotFiles.js';
import { overwriteBackupIdOf } from '../sync/syncOverwrites.js';
import { BackupRecordStore, nodeBackupFiles, type BackupRecord } from './BackupRecordStore.js';
import { phoneTail, sameText } from './SubjectSearch.js';

/** Records read at once: a file of a million rows is never held whole. */
const BATCH = 500;

/**
 * How long the copies are read for, all of them together: past it, those left
 * are said not read through. The page waits thirty seconds for its answer.
 */
export const COPIES_READ_MS = 20_000;

/** An object's records in a copy: none, one batch after the other, or not to be read here. */
export type RecordsOfObject = 'none' | 'unread' | AsyncIterable<BackupRecord[]>;

/** How the records of a copy are read, an object at a time. Refused, or thrown while read: not read. */
export type CopyRecords = (objectApiName: string) => Promise<RecordsOfObject>;

/** A copy, and how its records are read; one with no reader, a damaged checkpoint, is not known. */
export interface ReadableCopy {
  copy: LocalCopy;
  records?: CopyRecords;
}

/** Records kept in pieces, each a snapshot of its own: a set's slices, or a snapshot alone. */
export interface RecordsPiece {
  snapshotId: string;
  objectApiName: string;
}

/**
 * The records of an object of a DataOps store, over the pieces that hold it:
 * its files, or the list itself for a backup taken before the files. A piece
 * that is nowhere is given up on last: what the others hold is read first.
 *
 * @param pieces - What the copy holds, rows and all: an object with none is left out.
 * @param goneByHand - Whether the folder was read and the piece is no longer
 *   in it: nothing of it is on this machine.
 */
export function recordsOfStore(
  list: Pick<ConfigStore, 'get'>,
  files: Pick<BackupRecordStore, 'batches'> | undefined,
  pieces: readonly RecordsPiece[],
  goneByHand: (piece: RecordsPiece) => boolean,
): CopyRecords {
  return async (objectApiName) => {
    const of = pieces.filter((piece) => sameName(piece.objectApiName, objectApiName));
    const read: AsyncIterable<BackupRecord[]>[] = [];
    let lost = false;
    for (const piece of of) {
      const { snapshotId, objectApiName: name } = piece;
      const inFile = await files?.batches(snapshotId, name, BATCH);
      if (inFile) {
        read.push(inFile);
        continue;
      }
      const inList = list.get<unknown>(`backup:${snapshotId}:${name}`);
      if (Array.isArray(inList)) read.push(batchesOf(inList as BackupRecord[]));
      else if (!goneByHand(piece)) lost = true;
    }
    if (read.length === 0) return lost ? 'unread' : 'none';
    return inTurn(read, lost);
  };
}

/** The records of a checkpoint, in its folder: compressed, or plain for one taken before they were. */
export function recordsOfCheckpoint(
  dir: string,
  snapshotId: string,
  held: ReadonlyMap<string, number>,
): CopyRecords {
  const plain = nodeBackupFiles(dir);
  const stores = [compressedSnapshotFiles(plain), plain].map((of) => new BackupRecordStore(of));
  return async (objectApiName) => {
    const name = [...held.keys()].find((one) => sameName(one, objectApiName));
    if (name === undefined || held.get(name) === 0) return 'none';
    for (const store of stores) {
      const batches = await store.batches(snapshotId, name, BATCH);
      if (batches) return batches;
    }
    return 'unread';
  };
}

/**
 * The values the journal of a rewind keeps, in its folder, under the backup
 * the rewind names after itself (`overwriteBackupIdOf`): of an object it
 * wrote over none, none. Found by the end of the files' names, `Visit__c` was
 * read in the file of `Pack__Visit__c`, another object's records.
 */
export function recordsOfJournal(checkpointDir: string, rewindId: string): CopyRecords {
  const store = new BackupRecordStore(nodeBackupFiles(join(checkpointDir, 'rewinds', rewindId)));
  const backupId = overwriteBackupIdOf(rewindId);
  return async (objectApiName) => {
    const held = await store.names();
    if (held === undefined) return 'unread';
    const files = store.namesOf(backupId, objectApiName);
    // An object is asked for whatever its case, and a file is named in its own.
    const file = [...held].find((name) => files.some((one) => sameName(one, name)));
    if (file === undefined) return 'none';
    const at = backupId.length + '__'.length;
    const name = file.slice(at, at + objectApiName.length);
    return (await store.batches(backupId, name, BATCH)) ?? 'unread';
  };
}

/** What was looked for, ready to compare. */
interface Looked {
  /** The objects written over, then those the org deleted records of along with them, in lower case. */
  erased: ReadonlySet<string>;
  along: ReadonlySet<string>;
  /** The records, by the 15 characters both forms of an Id begin with; empty: objects alone are looked for. */
  ids: ReadonlySet<string>;
  email?: string;
  name?: string;
  /** The last digits of the number, as the search compares it. */
  phone?: string;
}

const ACCOUNT = 'account';
const CONTACT = 'contact';

function lookedFor(holding: CopiesHolding): Looked {
  const lower = (names: readonly string[] | undefined): Set<string> =>
    new Set((names ?? []).map((name) => name.toLowerCase()));
  const phone = holding.phone !== undefined ? phoneTail(holding.phone) : '';
  return {
    erased: lower(holding.objects),
    along: lower(holding.along),
    ids: new Set((holding.ids ?? []).map(shortId)),
    ...(holding.email ? { email: holding.email } : {}),
    ...(holding.name ? { name: holding.name } : {}),
    ...(phone !== '' ? { phone } : {}),
  };
}

/**
 * The objects a copy is read for: those written over, those deleted along,
 * and of a person account's two halves, the other: its contact holds the
 * address and the name its account shows.
 */
function objectsToRead({ erased, along }: Looked): string[] {
  const names = new Set([...erased, ...along]);
  if (erased.has(ACCOUNT)) names.add(CONTACT);
  if (erased.has(CONTACT)) names.add(ACCOUNT);
  return [...names];
}

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function shortId(id: string): string {
  return id.slice(0, 15);
}

function batchesOf(records: readonly BackupRecord[]): AsyncIterable<BackupRecord[]> {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < records.length; i += BATCH) yield records.slice(i, i + BATCH);
    },
  };
}

/** Each piece in turn, then a failure when one of them is nowhere. */
async function* inTurn(
  pieces: readonly AsyncIterable<BackupRecord[]>[],
  lost: boolean,
): AsyncGenerator<BackupRecord[]> {
  for (const piece of pieces) yield* piece;
  if (lost) throw new Error('a part of the copy is not on this machine');
}

/** Whether a record of a copy is one of those erased, or says the same person on another. */
function matchOf(
  object: string,
  record: BackupRecord,
  looked: Looked,
): 'held' | 'alike' | undefined {
  const isErased = (value: unknown): boolean =>
    typeof value === 'string' &&
    (value.length === 15 || value.length === 18) &&
    looked.ids.has(shortId(value));
  if (looked.erased.has(object) && isErased(record.Id)) return 'held';
  // It went with them: it names one of them, whatever the field.
  if (looked.along.has(object) && Object.values(record).some(isErased)) return 'held';
  // After a masking, the other half counts where it is a person account's.
  if (looked.ids.size === 0) return isOfAPersonAccount(record) ? 'held' : undefined;
  if (object === ACCOUNT && isErased(record.PersonContactId)) return 'held';
  if (object === CONTACT && record.IsPersonAccount === true && isErased(record.AccountId)) {
    return 'held';
  }
  return saysThePerson(record, looked) ? 'alike' : undefined;
}

/** Whether an account or a contact is a person account's: by its flag, or by a person's field it fills. */
function isOfAPersonAccount(record: BackupRecord): boolean {
  return (
    record.IsPersonAccount === true ||
    Object.entries(record).some(
      ([field, value]) =>
        /^Person[A-Z]|__pc$/.test(field) && typeof value === 'string' && value !== '',
    )
  );
}

/** A value that may be a phone number: digits, and what is written between them. */
const PHONE_LIKE = /^[\d\s().+/x-]+$/i;

function saysThePerson(record: BackupRecord, { email, name, phone }: Looked): boolean {
  if (email === undefined && name === undefined && phone === undefined) return false;
  const values = Object.values(record).filter((v): v is string => typeof v === 'string');
  if (email !== undefined && values.some((value) => sameText(value, email))) return true;
  if (
    phone !== undefined &&
    values.some((value) => PHONE_LIKE.test(value) && phoneDigits(value).includes(phone))
  ) {
    return true;
  }
  return (
    name !== undefined &&
    [...values, `${String(record.FirstName)} ${String(record.LastName)}`].some((value) =>
      sameText(value, name),
    )
  );
}

/** What of `looked` a copy holds: undefined when it was read whole and holds none. */
async function heldBy(
  { records }: ReadableCopy,
  looked: Looked,
  late: () => boolean,
): Promise<'held' | 'alike' | 'unread' | undefined> {
  if (!records) return 'unread';
  let alike = false;
  let unread = false;
  for (const object of objectsToRead(looked)) {
    try {
      const batches = await records(object);
      if (batches === 'none') continue;
      if (batches === 'unread') {
        unread = true;
        continue;
      }
      // Of a masking, any record of an object masked is one it wrote over.
      if (looked.ids.size === 0 && looked.erased.has(object)) return 'held';
      if (late()) throw new Error('out of time');
      for await (const batch of batches) {
        for (const record of batch) {
          const match = matchOf(object, record, looked);
          if (match === 'held') return 'held';
          alike ||= match === 'alike';
        }
        if (late()) throw new Error('out of time');
      }
    } catch {
      // Refused, damaged, a part of it elsewhere, or out of time.
      unread = true;
    }
  }
  if (alike) return 'alike';
  return unread ? 'unread' : undefined;
}

/**
 * Of the copies of an org, those that hold what was written over, each it is
 * not known of with why (`doubt`), and how many of the others there are.
 *
 * A checkpoint whose rewind's journal holds a record erased is one of them:
 * the journal is in its folder, and goes with it alone.
 *
 * @param holding - The records an erasure wrote over or deleted, or a masking's objects.
 */
export async function copiesHolding(
  copies: readonly ReadableCopy[],
  holding: CopiesHolding,
  options: { readMs?: number; now?: () => number } = {},
): Promise<{ copies: LocalCopy[]; without: number }> {
  const now = options.now ?? Date.now;
  const until = now() + (options.readMs ?? COPIES_READ_MS);
  const looked = lookedFor(holding);
  const answers = new Map<LocalCopy, 'held' | 'alike' | 'unread' | undefined>();
  for (const one of copies) {
    answers.set(one.copy, await heldBy(one, looked, () => now() > until));
  }
  for (const [copy, answer] of answers) {
    if (copy.kind !== 'rewind' || answer !== 'held') continue;
    const checkpoint = copies.find(
      (one) => one.copy.kind === 'checkpoint' && one.copy.id === copy.checkpointId,
    );
    if (checkpoint) answers.set(checkpoint.copy, 'held');
  }
  const kept = copies.flatMap(({ copy }) => {
    const answer = answers.get(copy);
    if (answer === undefined) return [];
    return [answer === 'held' ? copy : { ...copy, doubt: answer }];
  });
  return { copies: kept, without: copies.length - kept.length };
}
