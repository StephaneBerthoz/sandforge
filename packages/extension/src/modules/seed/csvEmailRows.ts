/**
 * The rows of a CSV import of emails that name, by its Id, a record the org
 * does not hold: kept back, each with its row and its column.
 *
 * A file exported from another org holds that org's ids. Salesforce refuses
 * such an id in most lookups, and says so of the row; it takes the task of an
 * email (`ActivityId`) whatever it is, and nobody can then delete the email,
 * nor its case (`lookupsTaken.ts`).
 */

import type { CsvColumnMapping } from '@sandforge/shared';
import {
  objectOfId,
  standardObjectOfId,
  type KeyPrefixesRead,
} from '../../core/common/keyPrefixes.js';
import { EMAIL_LOOKUPS_HELD_ONLY, takesLookupsUnchecked } from '../../core/common/lookupsTaken.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { rowNotSent, type CsvRowsToSend } from './csvCells.js';

/** The object each lookup names, where it is one: what an email is related to is told by its id. */
const NAMED: Readonly<Partial<Record<string, string>>> = {
  ActivityId: 'Task',
  ReplyToEmailMessageId: 'EmailMessage',
  EmailTemplateId: 'EmailTemplate',
};

/** A Salesforce id, 15 or 18 characters: anything else, the org refuses itself. */
const SALESFORCE_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** What {@link withoutEmailsNamingNothing} reads. */
export interface EmailRowsAsked {
  readonly objectApiName: string;
  /** Every row of the file, in its order. */
  readonly records: readonly Record<string, string>[];
  readonly mappings: readonly CsvColumnMapping[];
  /** A read of the org, its archived tasks among the rows. */
  readonly query: (soql: string) => Promise<readonly Record<string, unknown>[]>;
  /** The org's key prefixes: what tells which of its custom objects an email is related to. */
  readonly keyPrefixes: KeyPrefixesRead;
}

/**
 * `sending`, less the emails that name a record the org does not say it holds;
 * as it is, nothing read, for any other object.
 */
export async function withoutEmailsNamingNothing(
  sending: CsvRowsToSend,
  { objectApiName, records, mappings, query, keyPrefixes }: EmailRowsAsked,
): Promise<CsvRowsToSend> {
  const lookups = mappings.filter(({ sfFieldApiName }) =>
    EMAIL_LOOKUPS_HELD_ONLY.some((field) => field === sfFieldApiName),
  );
  if (!takesLookupsUnchecked(objectApiName) || lookups.length === 0) return sending;
  const asked = new Map<string, Set<string>>();
  /** Read for the first id that is of no standard object. */
  let prefixes: ReadonlyMap<string, string> | undefined;
  for (const row of sending.rows) {
    for (const { csvHeader, sfFieldApiName } of lookups) {
      const id = row[csvHeader] ?? '';
      if (!SALESFORCE_ID.test(id)) continue;
      let object = NAMED[sfFieldApiName] ?? standardObjectOfId(id);
      if (object === undefined) {
        prefixes ??= (await keyPrefixes()) ?? new Map<string, string>();
        object = objectOfId(id, prefixes);
      }
      // Of none the org has, or would list: not said to be held.
      if (object) asked.set(object, (asked.get(object) ?? new Set<string>()).add(id));
    }
  }
  const held = new Set<string>();
  for (const [object, ids] of asked) {
    try {
      for (const list of idLists([...ids])) {
        for (const { Id: id } of await query(`SELECT Id FROM ${object} WHERE Id IN (${list})`)) {
          held.add(String(id).slice(0, 15));
        }
      }
    } catch {
      // Not said to be held: a row that names one of them is kept back.
    }
  }
  const place = new Map(records.map((record, index) => [record, index]));
  const rows: CsvRowsToSend['rows'] = [];
  const refused = [...sending.refused];
  for (const row of sending.rows) {
    const naming = lookups.find(({ csvHeader }) => {
      const cell = row[csvHeader] ?? '';
      return SALESFORCE_ID.test(cell) && !held.has(cell.slice(0, 15));
    });
    if (naming) refused.push(rowNotSent(place.get(row) ?? 0, naming.csvHeader, 'heldRecord'));
    else rows.push(row);
  }
  return { rows, refused: refused.sort((a, b) => a.notSent.row - b.notSent.row) };
}
