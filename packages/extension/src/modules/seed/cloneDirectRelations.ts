/**
 * The relations the platform makes of the contacts "Copy records from another
 * org" creates with their accounts, taken for the source's by the rule every
 * module follows (`core/common/directRelations.ts`): linked to, given by an
 * update the source's fields they lack, and never sent.
 *
 * Sent beside them, each was refused — "This contact already has a
 * relationship with this account" —, a failure on a relation the target held,
 * and its role and its inactivity were never written.
 *
 * That of a contact the target held already is linked and left as it is: the
 * clone writes nothing to a record it found, and its removal takes only what
 * it created.
 */

import {
  findDirectRelations,
  fixedFieldsOf,
  givenFieldsOf,
  giveRelationsOfItsContacts,
  relationFieldsBut,
  RelationsUpdateStopped,
  type DirectRelationsSaid,
  type RelationAnswer,
  type RelationRow,
} from '../../core/common/directRelations.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import type { OrgClock } from '../../core/common/orgClock.js';
import { CONTACT_FIELD, type SoqlQuery } from '../../core/common/platformRecords.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';

/** The relations of a clone the target holds already, by their place among the rows about to go. */
export interface ClonedDirectRelations {
  /** The target's record each is linked to. */
  linked: ReadonlyMap<number, string>;
  /** Whether the clone created the contact of the relation at this place, which it then writes to. */
  isOfTheClone: (at: number) => boolean;
  /**
   * Give those of the contacts the clone created the fields they lack.
   *
   * @param update - Updates relations, and answers for those sent before a stop.
   * @param wrote - Told each row whose relation took the update, and what of it was sent last.
   */
  give: (
    update: (
      records: Record<string, unknown>[],
      condition?: WriteCondition,
    ) => Promise<readonly RelationAnswer[]>,
    wrote?: (row: Record<string, unknown>, sent: Readonly<Record<string, unknown>>) => void,
  ) => Promise<DirectRelationsSaid>;
}

/**
 * Of the relations about to be written, their lookups at the target's
 * records, those the target holds as the direct relation of the same contact
 * and account, or, of a contact it held before, as its relation with another
 * account, which is linked as it is.
 *
 * @param input.created - Whether the clone created the contact of this id.
 * @param input.clock - The target's, which their update is held to what was read of them by.
 * @param input.fixed - The relation's fields no update sets, as the target describes it.
 * @throws What the target answered a read it refused.
 */
export async function directRelationsOfTheClone(input: {
  rows: ReadonlyArray<Record<string, unknown>>;
  created: (contactId: string) => boolean;
  query: SoqlQuery;
  clock: OrgClock;
  fixed: ReadonlySet<string>;
}): Promise<ClonedDirectRelations> {
  // The rows themselves, not copies: what the clone takes out of them or
  // makes unreachable before the update holds for it too.
  const rows = input.rows.map((payload, at): RelationRow => ({ at, payload }));
  const target = relationFieldsBut(rows, input.fixed);
  const fields = givenFieldsOf(rows, target);
  const fixedFields = fixedFieldsOf(rows, target);
  const others = new Map<number, string>();
  if (rows.some(({ payload }) => input.created(String(payload[CONTACT_FIELD])))) {
    await input.clock.pastNowOnce();
  }
  const began = monotonicNow();
  const found = await findDirectRelations({
    rows,
    others,
    fields: [...fields, ...fixedFields],
    contactOf: (contactId) => ({ created: input.created(contactId) }),
    query: input.query,
  });
  return {
    linked: new Map([
      ...others,
      ...[...found].map(([at, relation]) => [at, String(relation.id)] as const),
    ]),
    isOfTheClone: (at) => found.get(at)?.ofItsContact === true,
    give: (update, wrote) =>
      giveRelationsOfItsContacts({
        rows,
        found,
        fields,
        fixedFields,
        ...(wrote ? { wrote: ({ at }, sent) => wrote(input.rows[at], sent) } : {}),
        heldTo: { query: input.query, clock: input.clock, began },
        update: async (records, condition) => {
          const answers = await update(records, condition);
          if (answers.length < records.length) {
            throw new RelationsUpdateStopped(
              'the clone was stopped before they were updated',
              answers,
            );
          }
          return answers;
        },
      }),
  };
}
