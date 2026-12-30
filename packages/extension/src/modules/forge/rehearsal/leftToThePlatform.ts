/**
 * What a rehearsal says of the rows the run leaves to the platform, once the
 * target has answered for the records it writes them with.
 *
 * The run's preparation leaves them out before any call: it takes every record
 * for one the target creates. The calls then show one of them refused, or
 * linked to a record the target holds, with which the platform writes nothing:
 * a run finds the target's own row there, or sends the source's. Said written
 * by the platform all the same, the relation of a contact the target held was
 * announced safe, and met the target's rules in the run alone.
 *
 * Such a row is said not judged, not sent in one more call: its values, and
 * whether it goes at all, are the executor's to say once it knows the record
 * the target holds.
 */

import type { ForgeRehearsal, ForgeRehearsalNotJudgedReason } from '@sandforge/shared';
import type { RehearsedRow } from './RehearsalWriter.js';

/** A record the platform writes itself, and the rows of the run it writes it with. */
export interface WrittenWith {
  objectApiName: string;
  rows: readonly RehearsedRow[];
}

/** Why the platform does not write a record with a row of the run. */
export type NotWrittenWith = Extract<
  ForgeRehearsalNotJudgedReason,
  'parent_refused' | 'record_linked'
>;

/**
 * The rows the run leaves to the platform, those of a record the target did
 * not create set apart.
 *
 * @param counted - The rows left to the platform, as the run counts them.
 * @param remapTable - By the id of each row read, what the run links it to.
 * @param writtenWith - What a value stands for, when it is a record the
 *   platform writes with those of the run.
 * @param reasonOf - Why the platform writes nothing with a row of the run;
 *   undefined for one the target creates, or that no call settled.
 */
export function leftToThePlatform(
  counted: NonNullable<ForgeRehearsal['writtenByThePlatform']>,
  remapTable: Readonly<Record<string, string>>,
  writtenWith: (value: string) => WrittenWith | undefined,
  reasonOf: (row: RehearsedRow) => NotWrittenWith | undefined,
): {
  writtenByThePlatform: NonNullable<ForgeRehearsal['writtenByThePlatform']>;
  notJudged: Array<{ objectApiName: string; reason: NotWrittenWith }>;
} {
  const notJudged: Array<{ objectApiName: string; reason: NotWrittenWith }> = [];
  const out = new Map<string, number>();
  for (const id of Object.values(remapTable)) {
    const record = writtenWith(id);
    if (!record) continue;
    const reasons = record.rows.map(reasonOf);
    const reason = reasons.find((each) => each === 'parent_refused') ?? reasons.find(Boolean);
    if (!reason) continue;
    notJudged.push({ objectApiName: record.objectApiName, reason });
    out.set(record.objectApiName, (out.get(record.objectApiName) ?? 0) + 1);
  }
  return {
    writtenByThePlatform: counted
      .map(({ objectApiName, rows }) => ({
        objectApiName,
        rows: rows - (out.get(objectApiName) ?? 0),
      }))
      .filter(({ rows }) => rows > 0),
    notJudged,
  };
}
