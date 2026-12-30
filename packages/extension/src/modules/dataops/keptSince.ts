/**
 * What the records of a masking's snapshot held once more when the run came
 * to them: the values someone typed after the snapshot was read, kept beside
 * the first ones.
 *
 * A masking writes over whatever a field holds, and its snapshot held only
 * what the field held first. A phone corrected between the stop of a masking
 * and its resume was masked, was in no file, and the restore gave the old
 * number back as if nothing had happened.
 *
 * The lines are in a file of their own beside the object's rows, only ever
 * added to: a record that changed twice has two, and the last says. The rows
 * of the snapshot are read with them laid over (`BackupRecordStore.batches`),
 * so what reads a snapshot reads what a restore of it gives back.
 */

import { idKey } from '../forge/sample/sampleRank.js';

type Row = Record<string, unknown>;

/** Digests of the values an update sent, by field: what a field that holds one was written by the run. */
export type SentValues = Readonly<Record<string, string>>;

/** What is kept of one record, as one run found it. */
export interface SinceLine {
  Id: string;
  /** The values it held last: those a restore gives back in place of the first ones. */
  now?: Row;
  /** Values it held then that nothing tells from what a masking makes up: kept, and not given back. */
  unsure?: Row;
  /** What the run had sent of it, and may have left there: nothing, of one the org refused whole. */
  sent?: SentValues;
  /**
   * Of a contact, digests of what each field the run masks held once it was
   * done with it, for its person account to be told by
   * (`personMaskedTwice.ts`), `refused` when the org refused it: it is tried
   * again. Nothing else reads them.
   */
  left?: SentValues;
  refused?: true;
  /**
   * Of no record, `Id` being empty: digests of what a run sent on any, for a
   * value something copied to be told by (`valuesSent.ts`). `whole` when the
   * lines hold all the masking sent from its first update on, false when a run
   * noted nothing of what it sent. Nothing else reads them.
   */
  made?: string;
  whole?: boolean;
}

/** The object under which a snapshot keeps, beside an object's rows, what they held since. */
export function sinceSideOf(objectApiName: string): string {
  return `_since_${objectApiName}`;
}

/** Whether a name is one of a file kept beside an object's rows, and not an object's. */
export function isSideName(name: string): boolean {
  return name.startsWith('_');
}

/** What is kept of each record of an object, by {@link idKey}: what its lines say, the last of a field first. */
export type KeptSince = ReadonlyMap<string, SinceLine>;

/** Read the lines a snapshot keeps of an object: none when it has none. */
export async function keptSinceIn(
  lines: AsyncIterable<readonly Row[]> | null | undefined,
): Promise<KeptSince> {
  const kept = new Map<string, SinceLine>();
  for await (const batch of lines ?? []) {
    for (const line of batch as unknown as readonly SinceLine[]) {
      if (typeof line.Id !== 'string' || !(line.now ?? line.unsure ?? line.sent)) continue;
      const key = idKey(line.Id);
      const before = kept.get(key);
      kept.set(key, withLine(before, line));
    }
  }
  return kept;
}

/** What is kept of a record, with one line more. */
export function withLine(before: SinceLine | undefined, line: SinceLine): SinceLine {
  if (!before) return line;
  const now = { ...before.now, ...line.now };
  // A value given for good is no longer in doubt, and the other way round.
  const unsure = { ...without(before.unsure, line.now), ...line.unsure };
  const sent = { ...before.sent, ...line.sent };
  return {
    Id: before.Id,
    ...(Object.keys(now).length > 0 ? { now } : {}),
    ...(Object.keys(unsure).length > 0 ? { unsure } : {}),
    ...(Object.keys(sent).length > 0 ? { sent } : {}),
  };
}

function without(row: Row | undefined, fields: Row | undefined): Row {
  return Object.fromEntries(
    Object.entries(row ?? {}).filter(([field]) => !(field in (fields ?? {}))),
  );
}

/** Rows of a snapshot as a restore gives them back: with the values they held last, where some are kept. */
export function withLatest<T extends Row>(rows: readonly T[], kept: KeptSince): T[] {
  return rows.map((row) => {
    const now = kept.get(idKey(String(row.Id)))?.now;
    if (!now) return row;
    // Of the fields the row holds alone: the others are not the snapshot's to give back.
    const latest = Object.entries(now).filter(([field]) => field in row);
    return { ...row, ...Object.fromEntries(latest) };
  });
}

/** The rows of an object, batch by batch, with what is kept of them laid over. */
export function laidOver<T extends Row>(
  rows: AsyncIterable<T[]>,
  lines: AsyncIterable<readonly Row[]>,
): AsyncIterable<T[]> {
  return {
    async *[Symbol.asyncIterator]() {
      const kept = await keptSinceIn(lines);
      for await (const batch of rows) yield withLatest(batch, kept);
    },
  };
}

/** How many records of a snapshot changed before they were masked, and how many of them in doubt. */
export interface ChangedSinceCount {
  /** Those a restore gives the values they held last. */
  latest: number;
  /** Those it gives the first value of some fields, the later ones kept: nothing tells who wrote them. */
  unsure?: number;
}

/** Whether a record is short, once restored, of the backup's value in any of these fields. */
export type LeftShort = (id: string, fields: readonly string[]) => boolean;

/**
 * Count what is kept of the records of an object, added to `count`: of those
 * alone a restore gave its values to. One the org refused, or set again, was
 * said to hold what it held last while it held the masking's.
 */
export function countKept(
  kept: KeptSince,
  count: ChangedSinceCount,
  leftShort: LeftShort,
): ChangedSinceCount {
  let { latest, unsure = 0 } = count;
  for (const { Id, now, unsure: doubt } of kept.values()) {
    if (now && !leftShort(Id, Object.keys(now))) latest += 1;
    if (doubt && !leftShort(Id, Object.keys(doubt))) unsure += 1;
  }
  return { latest, ...(unsure > 0 ? { unsure } : {}) };
}

/** What a restore says of the records it gave the values they held last. Empty when there are none. */
export function latestGivenBack({ latest, unsure = 0 }: ChangedSinceCount): string {
  return (
    (latest > 0
      ? `; ${latest} of them had changed between the snapshot and their masking, and hold the ` +
        'values they held last'
      : '') +
    (unsure > 0
      ? `; ${unsure} held other values in some fields when they were masked, which nothing tells ` +
        'typed from written by a masking, itself or through what the org runs: those fields hold ' +
        'their first ones, and an export of the backup shows the others'
      : '')
  );
}
