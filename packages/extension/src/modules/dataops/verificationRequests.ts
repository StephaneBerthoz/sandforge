/**
 * What a verification at the end of a masking sends (`verifyMasking`), said
 * with the plan of the run: `--max-requests` holds both, and a run given what
 * its plan said masked every record, then had nothing left to read them again
 * with. 450 contacts took 40 requests, and their verification five more.
 */

import type { MaskingTiedObject } from '@sandforge/shared';

import { ENCRYPTED_FIELD_TYPE } from '../sync/encryptedFields.js';
import { readsOfCompanies } from './companiesOfTheRows.js';
import { feedOf } from './maskingFeed.js';
import { historyFieldNames, historyOf, namesPerStatement } from './maskingHistory.js';
import { mayHoldAValueKept, readGroups, VERIFIED_TEXT_TYPES } from './maskingVerification.js';
import { readsOfPeopleNotMasked, readsOfPeopleThrough } from './peopleNotMasked.js';
import { fieldsSomeoneWrites } from './runFullNames.js';
import { lookupsAtPeople } from './peoplePointedAt.js';
import { mayBePeople } from './personObjects.js';
import { fieldsOfAPerson } from './personRecords.js';
import { RECORDS_PER_CALL } from './RecordRemoval.js';
import { tiedRequests } from './tiedRecordsHeld.js';

/** An object a masking writes, as a verification of it would read it. */
export interface ObjectToVerify {
  objectApiName: string;
  /** Its describe, as the org gave it. */
  described: unknown;
  /** The fields the masking writes there, as its snapshot names them: its `Id` is no column more. */
  masked: readonly string[];
  /** The records each of its slices holds: read again a slice at a time. */
  slices: readonly number[];
  /** The filter of the records it masks; absent, every one. */
  where?: string | undefined;
}

interface DescribedField {
  name: string;
  type?: string;
  referenceTo?: readonly string[] | null;
}

/**
 * The records each slice of an object holds: those a set holds already, then
 * those left past its last one, cut as the run cuts them.
 */
export function slicesHeld(
  held: ReadonlyArray<{ rows: number }>,
  past: number,
  size: number,
): number[] {
  const slices = held.map(({ rows }) => rows);
  for (let left = past; left > 0; left -= size) slices.push(Math.min(left, size));
  return slices;
}

/** Whom a record others are on names, of an object the masking has no describe of: a case, its contact and its owner. */
const WHOM_IT_NAMES: readonly DescribedField[] = [
  { name: 'ContactId', referenceTo: ['Contact'] },
  { name: 'OwnerId', referenceTo: ['User'] },
];

/**
 * The requests that read those records again, about: two hundred records of a
 * slice each, once more for each hundred of the columns read — the fields
 * masked, the text fields, and the lookups at the objects of the run, whose
 * people their texts may name —; the count of the lines of field history, two
 * hundred records each, of an object whose history may hold those fields, and
 * the read of the posts of its feed, where the org follows it; and whether the user reads encrypted fields in clear, when one is read. The
 * connection and the describes are the run's own.
 *
 * @param everyone - Whether the masking replaces the recognized personal
 *   fields: whom the records point at and it does not mask is read too, for
 *   the texts someone writes: whom a relation ties to them past its first page
 *   is not counted. So are those the records they are on point at, and the
 *   companies they are tied to, looked for in the texts of any masking that
 *   writes over the names of the accounts.
 * @param tied - The records of other objects tied to those, as the plan
 *   counted them: read for the values the masking takes away (`tiedRequests`).
 */
export function verificationRequests(
  objects: readonly ObjectToVerify[],
  { everyone = false, tied = [] }: { everyone?: boolean; tied?: readonly MaskingTiedObject[] } = {},
): number {
  const names = new Set(objects.map((o) => o.objectApiName.toLowerCase()));
  const whole = new Set(objects.filter((o) => !o.where?.trim()).map((o) => o.objectApiName));
  const masksNamesOfAccounts = objects.some(
    ({ objectApiName, masked }) => objectApiName === 'Account' && masked.includes('Name'),
  );
  const describedAs = new Map(
    objects.map(({ objectApiName, described }) => [
      objectApiName,
      (described as { fields?: readonly DescribedField[] } | undefined)?.fields ?? [],
    ]),
  );
  for (const [name, fields] of describedAs) {
    // Of an object whose records are nobody, no one is read.
    if (mayBePeople(name) && !fieldsOfAPerson(name, fields)) whole.add(name);
  }
  let sent = 0;
  let encrypted = false;
  for (const { objectApiName, described, masked, slices } of objects) {
    const fields = (described as { fields?: readonly DescribedField[] } | undefined)?.fields ?? [];
    const isText = ({ type = '' }: DescribedField): boolean =>
      VERIFIED_TEXT_TYPES.has(type.toLowerCase());
    const read = fields.filter(
      (field) =>
        mayHoldAValueKept(field) ||
        (field.referenceTo ?? []).some((to) => names.has(to.toLowerCase())),
    );
    const written = masked.filter((name) => name !== 'Id');
    const byPeople = fieldsSomeoneWrites(described);
    const people =
      everyone && fields.some((field) => isText(field) && byPeople.has(field.name.toLowerCase()));
    const pointed = people ? lookupsAtPeople(fields, true) : [];
    const columns = new Set([...written, ...[...read, ...pointed].map(({ name }) => name)]);
    const batches = slices.reduce((sum, rows) => sum + Math.ceil(rows / RECORDS_PER_CALL), 0);
    sent += batches * Math.max(1, readGroups([...columns]).length);
    if (people) sent += batches * readsOfPeopleNotMasked(objectApiName, fields, whole);
    // The companies its texts may name: those of the accounts a lookup names are read with the people.
    const companies = everyone || masksNamesOfAccounts;
    if (companies && fields.some((field) => isText(field) && written.includes(field.name))) {
      const { through, accounts } = readsOfCompanies(
        fields,
        everyone && !whole.has('Account') ? 1 : 0,
      );
      sent += batches * (through > 0 ? through + accounts : 0);
    }
    if (people) {
      sent +=
        batches * readsOfPeopleThrough(fields, (name) => describedAs.get(name) ?? WHOM_IT_NAMES);
    }
    encrypted ||= batches > 0 && fields.some(({ type }) => type === ENCRYPTED_FIELD_TYPE);
    const rows = slices.reduce((sum, each) => sum + each, 0);
    if (historyOf(described)) {
      const read = namesPerStatement(historyFieldNames(objectApiName, written, described)).length;
      sent += read * Math.ceil(rows / RECORDS_PER_CALL);
    }
    // A long text, which a history keeps no value of, is read there all the same.
    if (feedOf(described) !== undefined && written.length > 0) {
      sent += Math.ceil(rows / RECORDS_PER_CALL);
    }
  }
  const read = objects.map(({ objectApiName, described, slices }) => ({
    objectApiName,
    described,
    rows: slices.reduce((sum, each) => sum + each, 0),
  }));
  return sent + (encrypted ? 1 : 0) + tiedRequests(read, tied);
}
