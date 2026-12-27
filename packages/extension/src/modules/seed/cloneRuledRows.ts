/**
 * Whether a record the target refused as a duplicate, in a copy of records
 * from another org, is the one the target names: linked to it, its children
 * go in under it.
 *
 * A call of several records says that a duplicate rule refused one, never
 * which record it matched: the account the target held was left out, and
 * every contact, opportunity and case under it with it. Sent again on its own
 * (`rowsSentAlone.ts`), it is refused with the record's id and the fields the
 * rule compared, and is linked when those hold what the source holds.
 *
 * The copy writes most fields as read, and draws a fictional number for every
 * phone unless told to keep them. A rule, or a unique index, that met one of
 * those names whoever holds the same number by chance: such a record stays
 * refused, and says what would have it linked. One refused on nothing but a
 * number of the range kept for fiction, written as read from an org a run
 * filled before, is linked to the record that carries its name alone
 * (`uniqueNumberLinks.ts`): two people may hold that number.
 */

import { lookupsAmong } from '../../core/common/ruleMatchedFields.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { namedFields } from '../forge/refusalWaysOut.js';
import { unreachableFieldsOf } from '../forge/stages/ContactPointNeutralizer.js';
import {
  contactPointsDrawn,
  refusedOnAValueWritten,
  writtenUnderAnUnnamedRefusal,
} from '../forge/uniquePersonalFields.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { WriterCalls } from '../sync/BulkDataWriter.js';
import { ruledRowLink, type RuledSyncRow } from '../sync/ruledRowLink.js';
import { rowLinksOf } from '../sync/uniqueNumberLinks.js';

type Row = Readonly<Record<string, unknown>>;

/** The option of the copy's page that writes the emails and phone numbers as read. */
const KEEP_THEM = 'tick Keep emails and phone numbers as they are';

/** What has a record whose number another person shares written: the copy leaves no field out. */
const ANOTHER_NUMBER = 'To have it written, give it another number in the source.';

/** The records one object's write of the copy sends. */
export interface CloneRowsRead {
  objectApiName: string;
  /** The records as the source holds them. */
  read: readonly Row[];
  /** The target's fields of the object. */
  fields: readonly FieldInfo[];
  /** Whether the copy makes the emails and phone numbers unreachable. */
  neutralized: boolean;
}

/** What links the refused records of one write to those the target holds. */
export interface CloneRowLinks {
  /**
   * What the writer is given with `rows`, their contact points already made
   * unreachable: a record a rule refused goes again on its own.
   *
   * @param at - The place of each row among the records read.
   */
  calls(rows: readonly Row[], at: readonly number[]): WriterCalls;
  /** The outcomes of the write, each refused record linked or saying why it is not. */
  settled(outcomes: readonly OperationOutcome[]): OperationOutcome[];
}

/** The links of the records of one write: see {@link CloneRowLinks}. */
export function cloneRowLinks(rows: CloneRowsRead): CloneRowLinks {
  const unreachable = rows.neutralized ? unreachableFieldsOf(rows.fields) : () => undefined;
  const contactPoint = (field: string): boolean => unreachable(field) !== undefined;
  const described = new Set(rows.fields.map(({ name }) => name.toLowerCase()));
  /** The fields that name a record: a lookup holds the id of the copy, not the source's. */
  const lookups = lookupsAmong(rows.fields);
  /** The contact points a record may be sent with, which a refused form of one leaves out. */
  const contactFields = rows.fields
    .filter((field) => field.createable && contactPoint(field.name))
    .map(({ name }) => name);

  /** Each record as it was last sent, by its place. */
  const lastSent = new Map<number, Row>();
  /** The record at a place, from what the source holds to what the target was sent last. */
  const rowOf = (at: number): RuledSyncRow => {
    const sent = lastSent.get(at) ?? {};
    const source = rows.read[at] ?? {};
    // As the copy made the row before its lookups named copies and its
    // contact points were drawn: what differs from the source there, a
    // status written as a draft, is a value of the copy's own.
    const made: Record<string, unknown> = Object.fromEntries(
      Object.entries(sent).map(([field, value]) => [
        field,
        lookups.has(field.toLowerCase()) || contactPoint(field) ? source[field] : value,
      ]),
    );
    for (const field of contactFields) made[field] = source[field];
    return {
      sent,
      made,
      source,
      mappings: [],
      contactPoint,
      described,
      lookups,
      keepThem: KEEP_THEM,
    };
  };
  const link = (at: number, answer: OperationOutcome): OperationOutcome => {
    if (answer.success) return answer;
    if (answer.duplicateMatch) return ruledRowLink(rowOf(at), answer);
    if (!answer.existingId) return answer;
    const { sent, made } = rowOf(at);
    return uniqueRowLink(sent, made, contactPoint, answer);
  };

  /** The rows a call of their own answered, already linked or not. */
  const alone = new Set<number>();
  return {
    calls: (sent, at) => {
      at.forEach((place, i) => {
        lastSent.set(place, sent[i]);
        alone.delete(place);
      });
      const named = rowLinksOf(rows.objectApiName, (i) => rowOf(at[i]), ANOTHER_NUMBER);
      return {
        sending: () => undefined,
        answered: () => undefined,
        linksTaken: named.linksTaken,
        readNamed: named.readNamed,
        ruledAlone: (i, answer) => {
          alone.add(at[i]);
          return answer.duplicateMatch ? named.ruledAlone(i, answer) : link(at[i], answer);
        },
      };
    },
    settled: (outcomes) =>
      outcomes.map((outcome, at) => (alone.has(at) ? outcome : link(at, outcome))),
  };
}

/**
 * The answer of a record a unique index refused, naming the record that holds
 * its value: linked to it, unless that value is a number or an address the
 * copy drew, or the refusal names no field and the copy drew one.
 */
function uniqueRowLink(
  sent: Row,
  made: Row,
  contactPoint: (field: string) => boolean,
  answer: OperationOutcome,
): OperationOutcome {
  const contacts = (of: Row): Row =>
    Object.fromEntries(Object.entries(of).filter(([field]) => contactPoint(field)));
  const drawn = contactPointsDrawn(contacts(made), contacts(sent));
  if (drawn.size === 0) return answer;
  // Every other field as sent, its value the target's own terms for the source's.
  const read: Record<string, unknown> = { ...sent };
  for (const field of drawn) read[field] = made[field];
  const named = refusedOnAValueWritten(answer.errors, sent, read, drawn);
  const fields =
    named === undefined ? writtenUnderAnUnnamedRefusal(answer.errors, sent, read, drawn) : [named];
  if (!fields) return answer;
  const [first = '', ...rest] = answer.errors;
  const why =
    named === undefined
      ? `the refusal names no field, and the copy drew ${namedFields(fields)} itself`
      : `the copy drew ${namedFields(fields)} itself, a contact point that reaches no one`;
  return {
    ...answer,
    existingId: undefined,
    errors: [
      `${first} Not linked to the record the target names, which may be another one: ${why}. ` +
        `With the emails and phone numbers written as read (${KEEP_THEM}), it is linked to the ` +
        'record that holds its own value, or written when none does.',
      ...rest,
    ],
  };
}
