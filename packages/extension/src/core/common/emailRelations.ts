/**
 * The relations of an email: one to each address it carries, and, for some of
 * them, the contact, the lead or the user of that address.
 *
 * The platform writes the first kind itself as it takes the email, from its
 * addresses, and looks nobody up: run for real, the clone of a case whose
 * email was tied to two contacts wrote the email with its four relations, all
 * by address alone, and neither contact showed it any more. An email already
 * sent takes a relation that names a record, and ties the one it holds of
 * that address to it rather than add a second.
 */

import type { EmailRelationMissing } from '@sandforge/shared';
import type { LeftToThePlatform, SoqlQuery } from './platformRecords.js';
import { sanitizeSoqlValue } from './soqlValidator.js';

/** The object of an email's relations. */
export const EMAIL_RELATION = 'EmailMessageRelation';

/** The lookup of a relation at the contact, the lead or the user it is tied to. */
export const TIED_TO = 'RelationId';

/** The address a relation is of, beside the record it is tied to. */
const ADDRESS = 'RelationAddress';

/** The lookup of a relation at its email. */
const EMAIL = 'EmailMessageId';

/** Ids per `IN` list when the target is asked what it holds. */
const ID_CHUNK = 200;

/** A Salesforce id: a dataset names its records otherwise. */
const SALESFORCE_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

/**
 * The relation of an email that cannot be tied to the contact, the lead or the
 * user it names, for what is missing: it is left with those by address alone,
 * which the platform writes, and said apart, as the email shows on no record.
 */
export const emailRelationUntied = (untied: EmailRelationMissing): LeftToThePlatform => ({
  rows: { field: TIED_TO, empty: true, noun: 'email relation', from: "the email's addresses" },
  untied,
});

/** {@link emailRelationUntied} for a record with no match in the target. */
export const EMAIL_RELATION_UNTIED: LeftToThePlatform = emailRelationUntied('target');

/** An id as it compares, whichever of its two lengths a row holds. */
const idKey = (value: unknown): string => String(value ?? '').slice(0, 15);

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

/** The endings a run makes an address unreachable with: the second, when a rule of the target refuses the first. */
const UNREACHABLE_ENDING = /\.(?:invalid|test)$/;

/** An address a run made unreachable without its ending; nothing of any other. */
const unreachableAddress = (value: unknown): string | undefined => {
  const address = text(value);
  return UNREACHABLE_ENDING.test(address) ? address.replace(UNREACHABLE_ENDING, '') : undefined;
};

/** The objects a relation can tie an email to, by the first characters of their ids. */
const TIED_OBJECTS: Readonly<Record<string, string>> = {
  '003': 'Contact',
  '00Q': 'Lead',
  '005': 'User',
};

/** A relation about to be sent, and whom the source tied it to. */
export interface RelationToTie {
  /** The payload: its {@link TIED_TO} is the target's id, the source's, or none. */
  readonly sent: Record<string, unknown>;
  /** The id the source's relation names. */
  readonly read: unknown;
}

/**
 * Tie each relation to a record the target holds, and say which cannot be,
 * by the index of each: not sent, they are the platform's as those by
 * address alone are.
 *
 * A relation names in the target the copy of whom it named in the source. One
 * whose contact, lead or user has no copy there keeps the source's id when
 * the target holds a record under it, as two sandboxes of one production do,
 * and is tied to nobody otherwise. An id the target could not be asked about
 * goes as read, for the target to answer.
 *
 * @param carried - Whether the run sends {@link TIED_TO} at all: left out by
 *   the user or not open to the user the run writes as, no relation is tied.
 */
export async function untiedRelations(
  relations: readonly RelationToTie[],
  query: SoqlQuery | undefined,
  carried = true,
): Promise<Map<number, LeftToThePlatform>> {
  const untied = new Map<number, LeftToThePlatform>();
  /** The source's ids with no copy, by the object they are of. */
  const asked = new Map<string, Set<string>>();
  const toAsk = new Map<number, string>();
  relations.forEach(({ sent, read }, index) => {
    if (!carried) {
      untied.set(index, { rows: EMAIL_RELATION_UNTIED.rows });
      return;
    }
    const named = text(sent[TIED_TO]);
    const source = typeof read === 'string' ? read : '';
    if (named !== '' && idKey(sent[TIED_TO]) !== idKey(source)) return;
    const objectApiName = TIED_OBJECTS[source.slice(0, 3)];
    if (objectApiName === undefined || !query || !SALESFORCE_ID.test(source)) {
      if (named === '') untied.set(index, EMAIL_RELATION_UNTIED);
      return;
    }
    toAsk.set(index, source);
    asked.set(objectApiName, (asked.get(objectApiName) ?? new Set()).add(source));
  });
  const lacking = new Set<string>();
  for (const [objectApiName, ids] of asked) {
    const all = [...ids];
    for (let i = 0; i < all.length; i += ID_CHUNK) {
      const chunk = all.slice(i, i + ID_CHUNK);
      const inList = chunk.map((id) => `'${id}'`).join(', ');
      try {
        const rows = await query?.(`SELECT Id FROM ${objectApiName} WHERE Id IN (${inList})`);
        const held = new Set((rows ?? []).map((row) => idKey(row['Id'])));
        for (const id of chunk) if (!held.has(idKey(id))) lacking.add(id);
      } catch {
        // Not read: each goes as read, and the target says what it makes of it.
      }
    }
  }
  for (const [index, source] of toAsk) {
    if (lacking.has(source)) untied.set(index, EMAIL_RELATION_UNTIED);
    else relations[index].sent[TIED_TO] = source;
  }
  return untied;
}

/**
 * The most requests settling so many relations sends the target: whom they
 * name, asked by object, and the relations it holds of their emails.
 */
export function emailRelationReads(relations: number): number {
  if (relations === 0) return 0;
  return 2 * Math.ceil(relations / ID_CHUNK) + Object.keys(TIED_OBJECTS).length - 1;
}

/**
 * {@link emailRelationReads} for relations in hand, as the source holds them:
 * the target is asked of none of the records the run copies, `copied`.
 */
export function readsOfRelations(
  relations: readonly Readonly<Record<string, unknown>>[],
  copied: ReadonlySet<unknown>,
): number {
  const asked = new Map<string, Set<unknown>>([[EMAIL, new Set()]]);
  for (const row of relations) {
    asked.get(EMAIL)?.add(row[EMAIL]);
    const named = row[TIED_TO];
    const objectApiName = TIED_OBJECTS[String(named ?? '').slice(0, 3)];
    if (objectApiName === undefined || copied.has(named)) continue;
    asked.set(objectApiName, (asked.get(objectApiName) ?? new Set()).add(named));
  }
  return [...asked.values()].reduce((sum, { size }) => sum + Math.ceil(size / ID_CHUNK), 0);
}

/**
 * Settle the relations about to be sent with what the target holds of their
 * emails: which it already ties to the same record, by the index of the
 * payload, linked to rather than sent; and, of the others, the address each
 * goes with. That is the one the target's email holds a relation of, which
 * the platform then ties, under the ending the email's went in with when a rule
 * of the target refused the first. Any other is taken out of the payload, the platform
 * giving the relation its record's own: an email already sent takes no
 * address it does not carry, and one an anonymization wrote otherwise in the
 * email's list of recipients is such a one.
 */
export async function settleEmailRelations(
  query: SoqlQuery,
  payloads: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  const emails = [
    ...new Set(
      payloads.flatMap((row) => {
        const email = row[EMAIL];
        return typeof email === 'string' && email !== '' ? [email] : [];
      }),
    ),
  ];
  const tied = new Map<string, string>();
  const byAddress = new Set<string>();
  /** The addresses held that reach nobody, by what they are but for their ending. */
  const unreachable = new Map<string, string>();
  const place = (row: Readonly<Record<string, unknown>>, of: string): string =>
    [idKey(row[EMAIL]), text(row['RelationType']), of].join('|');
  for (let i = 0; i < emails.length; i += ID_CHUNK) {
    const inList = emails
      .slice(i, i + ID_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const rows = await query(
      `SELECT Id, ${EMAIL}, ${TIED_TO}, RelationType, ${ADDRESS} FROM ${EMAIL_RELATION} ` +
        `WHERE ${EMAIL} IN (${inList})`,
    );
    for (const row of rows) {
      if (typeof row['Id'] !== 'string') continue;
      if (text(row[TIED_TO]) !== '') tied.set(place(row, idKey(row[TIED_TO])), row['Id']);
      else {
        byAddress.add(place(row, text(row[ADDRESS])));
        const address = unreachableAddress(row[ADDRESS]);
        if (address !== undefined) unreachable.set(place(row, address), String(row[ADDRESS]));
      }
    }
  }
  payloads.forEach((row, index) => {
    const id = tied.get(place(row, idKey(row[TIED_TO])));
    if (id !== undefined) found.set(index, id);
    else if (row[ADDRESS] !== undefined && !byAddress.has(place(row, text(row[ADDRESS])))) {
      const address = unreachableAddress(row[ADDRESS]);
      const held = address === undefined ? undefined : unreachable.get(place(row, address));
      if (held === undefined) delete row[ADDRESS];
      else row[ADDRESS] = held;
    }
  });
  return found;
}
