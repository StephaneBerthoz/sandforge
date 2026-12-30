/**
 * What someone typed, once a rewind had stopped, on the records it had given
 * their checkpoint values back.
 *
 * A rewind taken up finds such a record differing from the checkpoint and,
 * confirmed, writes over it a second time. Its journal keeps of each field the
 * value from before the first write, which stands for its undo: what the
 * automation of the org makes of a record between two passes is nobody's. So
 * what a colleague had typed between the two was in no file, and the undo,
 * which said it had given everything back, gave the value from before the
 * rewind.
 *
 * So as a rewind is taken up, before it writes, the fields that differ on a
 * record it had given back are kept once more when the last change of that
 * record is someone's: another user's, or its own user's when the org dates it
 * after the last call of the stopped one could have ended. The undo gives
 * these back in place of those from before the rewind, and says of how many
 * records. The automation of the org writes as the rewind's own user in the
 * same breath as its calls, or as the platform's: what it left is not kept.
 *
 * Kept beside the values from before, in the journal's folder
 * (`BackupRecordStore.keepSince`), which are read with them laid over.
 */

import { open } from 'node:fs/promises';

import type { RewindResult } from '@sandforge/shared';

import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { BackupRecordStore, nodeBackupFiles } from '../dataops/BackupRecordStore.js';
import { keptSinceIn, type SinceLine } from '../dataops/keptSince.js';
import { idLists, RECORDS_PER_CALL, type OrgSession } from '../dataops/RecordRemoval.js';
import { PERSON_ACCOUNT_FLAG, rowToWriteBack } from './checkpointFields.js';
import { liveSpoolOf, spooledRows } from './orgStreams.js';
import { classFileOf } from './rewindDiff.js';
import type { RewindJournal, RewindJournalRead } from './rewindJournal.js';

/** How long after its last write a call of the stopped rewind may still date a record. */
export const LANDS_WITHIN_MS = 60_000;

const keyOf = (id: string): string => id.slice(0, 15);

/** Per object, how many records someone typed on: `RewindResult.typedSinceStop`. */
export type TypedSinceStop = NonNullable<RewindResult['typedSinceStop']>;

/** What the log and the command line say of them, of a rewind taken up or of an undo. */
export function typedNotes(act: 'rewind' | 'undo', typed: TypedSinceStop): string[] {
  return typed.map(({ objectApiName, count }) =>
    act === 'rewind'
      ? `${count} ${objectApiName} record(s) the rewind had given back were changed by someone ` +
        'since it stopped: what they typed is kept, and Undo gives that back, not the values ' +
        'from before the rewind.'
      : `${count} ${objectApiName} record(s) someone changed while the rewind was stopped, before ` +
        'it was taken up, hold what they typed then, not the values from before the rewind.',
  );
}

/** The store of a journal's values, each line it adds flushed to the disk before it answers. */
function valuesOf({ dir }: Pick<RewindJournal, 'dir'>): BackupRecordStore {
  const files = nodeBackupFiles(dir);
  return new BackupRecordStore({
    ...files,
    appendFile: async (file, content) => {
      await files.appendFile(file, content);
      const handle = await open(file, 'r+');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
  });
}

/** The rows of a file of the read a rewind acts on; none when it kept no such file. */
async function* rowsOf(file: string): AsyncGenerator<Record<string, unknown>> {
  try {
    yield* spooledRows(file);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/**
 * Whether the last change of a record a rewind may have written is someone's,
 * once it stopped: see the module's comment. Told from what its journal says
 * of the stopped one, by who changed the record and when.
 */
export function someonesSince(
  read: Pick<RewindJournalRead, 'head' | 'passes' | 'lastWriteAt' | 'orgAheadMs'>,
): (row: Readonly<Record<string, unknown>>) => boolean {
  const writers = new Set([read.head.userId, ...read.passes.map((pass) => pass.userId)].map(keyOf));
  const platform = read.head.automatedProcessUserId;
  const until = Date.parse(read.lastWriteAt ?? '') + (read.orgAheadMs ?? 0) + LANDS_WITHIN_MS;
  return ({ LastModifiedById: by, LastModifiedDate: at }) => {
    const who = typeof by === 'string' ? keyOf(by) : undefined;
    if (platform !== undefined && who === keyOf(platform)) return false;
    // By no one the org names, as by the rewind's own user: the date says.
    if (who !== undefined && !writers.has(who)) return true;
    return Date.parse(String(at)) > until;
  };
}

/**
 * Keep, as a rewind is taken up and before it writes, what someone typed on
 * the records it had given back: see the module's comment.
 *
 * @param dir - The folder of the read it acts on, which names the fields that
 *   differ and who last changed each record.
 * @returns Per object, how many records it kept some of; nothing where no one typed anything.
 * @throws When the values could not be read or kept: nothing is written then.
 */
export async function keepTypedSinceStop(
  org: Pick<OrgSession, 'query'>,
  journal: Pick<RewindJournal, 'dir' | 'backup' | 'resumed'>,
  read: Pick<RewindJournalRead, 'head' | 'passes' | 'lastWriteAt' | 'orgAheadMs' | 'did'>,
  dir: string,
): Promise<TypedSinceStop> {
  if (!journal.resumed) return [];
  const someones = someonesSince(read);
  const store = valuesOf(journal);
  const typedOn: TypedSinceStop = [];
  for (const { objectApiName, ids } of read.did.givenBack) {
    const given = new Set(ids.map(keyOf));
    /** The fields that differ on each record it had given back, by key. */
    const differing = new Map<string, { id: string; fields: string[] }>();
    for await (const row of rowsOf(classFileOf(dir, objectApiName, 'giveBack'))) {
      if (typeof row.Id !== 'string' || !given.has(keyOf(row.Id))) continue;
      const fields = (Array.isArray(row.fields) ? row.fields : []).map(String);
      differing.set(keyOf(row.Id), { id: row.Id, fields });
    }
    if (differing.size === 0) continue;
    const typed = new Map<string, { id: string; fields: string[] }>();
    for await (const row of rowsOf(liveSpoolOf(dir, objectApiName))) {
      const found = differing.get(keyOf(String(row.Id)));
      if (found && someones(row)) typed.set(keyOf(found.id), found);
    }
    const found = [...typed.values()];
    let kept = 0;
    for (let at = 0; at < found.length; at += RECORDS_PER_CALL) {
      const page = found.slice(at, at + RECORDS_PER_CALL);
      const fields = [...new Set(page.flatMap((record) => record.fields))];
      const person = objectApiName === 'Account' ? [PERSON_ACCOUNT_FLAG] : [];
      const lines: SinceLine[] = [];
      for (const list of idLists(page.map(({ id }) => id))) {
        const rows = await readColumnsApart(
          `SELECT ${['Id', ...fields, ...person].map(assertSoqlIdentifier).join(', ')} ` +
            `FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${list})`,
          async (statement) =>
            (await org.query(statement)).records as Array<Record<string, unknown>>,
        );
        for (const row of rows) {
          const of = typed.get(keyOf(String(row.Id)));
          if (!of) continue;
          const now = rowToWriteBack(objectApiName, row, of.fields);
          delete now.Id;
          if (Object.keys(now).length > 0) lines.push({ Id: of.id, now });
        }
      }
      if (lines.length === 0) continue;
      await store.keepSince(journal.backup, objectApiName, lines);
      kept += lines.length;
    }
    if (kept > 0) typedOn.push({ objectApiName, count: kept });
  }
  return typedOn;
}

/**
 * Per object, how many records an undo gave what someone typed while the
 * rewind was stopped; `gave` tells the records it gave their values back.
 */
export async function typedGivenBack(
  { dir, backup }: Pick<RewindJournal, 'dir' | 'backup'>,
  objects: ReadonlyArray<{ objectApiName: string }>,
  gave: (id: string) => boolean,
): Promise<TypedSinceStop> {
  const store = valuesOf({ dir });
  const typedOn: TypedSinceStop = [];
  for (const { objectApiName } of objects) {
    const kept = await keptSinceIn(await store.since(backup, objectApiName, RECORDS_PER_CALL));
    const count = [...kept.values()].filter(({ Id, now }) => now && gave(Id)).length;
    if (count > 0) typedOn.push({ objectApiName, count });
  }
  return typedOn;
}
