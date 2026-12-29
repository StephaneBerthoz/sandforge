/**
 * What a resume finds of the records the runs before it left as they were,
 * their snapshot holding no copy of them (`heldBySnapshot.ts`).
 *
 * They are kept with the snapshot, and counted by every resume of the run: a
 * resume reads on from where that run stopped, never meets them again, and
 * ended in success while they kept their real values. Some hold nothing to
 * mask any more: read again by Id as the resume ends, one the org no longer
 * gives was deleted, and one whose every masked field is empty, or holds what
 * a masking writes, is counted no more.
 *
 * Only what the values prove: an address nobody can have, or the value the
 * field's own rule would write over it again. A made-up name reads as a name,
 * and a record that holds one stays counted, as does one the org would not
 * read. A whole run masks it.
 */

import type { DataOpsAnonymizationRule } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { asItsRuleWrites } from './maskingVerification.js';
import { isFilledValue } from './personalDataFields.js';

/** Addresses and nothing else, one or a list, where the ones a masking makes up are: nobody has them. */
const MADE_UP_ADDRESS = /^[^\s@;]+@example\.invalid(?:; [^\s@;]+@example\.invalid)*$/i;

/** How many records a statement names by Id. */
const IDS_PER_READ = 200;

type Row = Record<string, unknown>;

/** Whether every field `rules` mask of a record is empty, or holds what a masking writes. */
export function holdsNothingToMask(row: Row, rules: readonly DataOpsAnonymizationRule[]): boolean {
  return rules.every((rule) => {
    const value = row[rule.fieldApiName];
    if (!isFilledValue(value)) return true;
    if (typeof value === 'string' && MADE_UP_ADDRESS.test(value)) return true;
    // Of these two, a verification takes any value for the rule's own.
    if (rule.method === 'redact' || rule.method === 'shuffle') return false;
    return asItsRuleWrites(rule, value);
  });
}

/** How a resume reads again the records of one object. */
export interface LeftBeforeReads {
  /** The fields its rules mask of the object, and the rules each record takes. */
  fields(): Promise<{ select: string; rulesOf: (row: Row) => readonly DataOpsAnonymizationRule[] }>;
  rows(soql: string): Promise<Row[]>;
  /** Whether the run is to make no call more. */
  stopped(): boolean;
  log(line: string): void;
}

/**
 * Of the records `ids` of an object, those that hold nothing to mask any
 * more. The rest is taken to hold its values: read so, or not read.
 */
export async function noLongerToMask(
  objectApiName: string,
  ids: readonly string[],
  reads: LeftBeforeReads,
): Promise<string[]> {
  const settled: string[] = [];
  try {
    if (ids.length === 0 || reads.stopped()) return settled;
    const { select, rulesOf } = await reads.fields();
    for (let i = 0; i < ids.length && !reads.stopped(); i += IDS_PER_READ) {
      const part = ids.slice(i, i + IDS_PER_READ);
      const named = part.map((id) => `'${id}'`).join(', ');
      const rows = await reads.rows(
        `SELECT ${select} FROM ${objectApiName} WHERE Id IN (${named})`,
      );
      const held = new Map(rows.map((row) => [idKey(String(row.Id)), row]));
      for (const id of part) {
        const row = held.get(idKey(id));
        if (row === undefined || holdsNothingToMask(row, rulesOf(row))) settled.push(id);
      }
    }
  } catch (err: unknown) {
    reads.log(
      `[WARN] dataops:anonymize: the ${objectApiName} record(s) an earlier run left for want of ` +
        `a copy were not read again, and stay counted: ${extractErrorMessage(err)}`,
    );
  }
  return settled;
}
