/**
 * The relations the platform makes of an Autopilot run's contacts with their
 * accounts, taken for the source's by the rule every module follows
 * (`core/common/directRelations.ts`): linked to, given by an update the
 * source's fields they lack, and never inserted.
 *
 * A run linked to them and gave them nothing: the copy of a "Decision Maker"
 * had no role and that of a former employee was active, in a run that ended
 * in success.
 */

import {
  findDirectRelations,
  fixedFieldsOf,
  giveRelationsTheirFields,
  givenFieldsOf,
  idKey,
  RelationsUpdateStopped,
  type DirectRelationsSaid,
  type RelationFields,
  type RelationRow,
} from '../../core/common/directRelations.js';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import {
  ACCOUNT_CONTACT_RELATION,
  directAccountContactRelations,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';

/** What a page of relations about to be written comes to. */
export interface DirectRelationsLinked {
  /** The target's record each is linked to, by its place in the page. */
  linked: Map<number, string>;
  /** What the target's records were given; absent when none was linked, or the run updates none. */
  said?: DirectRelationsSaid;
}

/** The contacts a run created in its target, which a relation is read against. */
export class ContactsCreated {
  private readonly ids = new Set<string>();

  /** Note a contact the run created, by its id in the target. */
  add(id: string): void {
    this.ids.add(idKey(id));
  }

  has(id: string): boolean {
    return this.ids.has(idKey(id));
  }
}

/**
 * Of a page of relations about to be written, those the target holds as the
 * direct relation of the same contact and account, once each was given what
 * it lacks: every field of the source's when the run created its contact,
 * and only those it holds empty when the target held the contact before.
 *
 * The page is given as the write would send it: its lookups at the target's
 * records, its emails and phone numbers already made unreachable.
 *
 * @param input.fixed - The fields no update of the target sets, as its
 *   describe says; without them the target says what it refuses.
 * @param input.update - Updates relations, and answers for those sent before
 *   the run was stopped. A run that updates nothing only links.
 * @throws What the target answered a read it refused.
 */
export async function linkDirectRelations(input: {
  page: ReadonlyArray<Readonly<Record<string, unknown>>>;
  created: Pick<ContactsCreated, 'has'>;
  query: SoqlQuery;
  fixed?: ReadonlySet<string>;
  update?: (records: Record<string, unknown>[]) => Promise<readonly SaveOutcome[]>;
}): Promise<DirectRelationsLinked> {
  const { page, created, query, fixed, update } = input;
  if (!update) return { linked: await directAccountContactRelations(query, [...page]) };
  const rows = page.map((payload, at): RelationRow => ({ at, payload }));
  const target: RelationFields | null = fixed ? fieldsOfThePage(rows, fixed) : null;
  const fields = givenFieldsOf(rows, target);
  const fixedFields = fixedFieldsOf(rows, target);
  const found = await findDirectRelations({
    rows,
    fields: [...fields, ...fixedFields],
    contactOf: (contactId) => ({ created: created.has(contactId) }),
    query,
  });
  const linked = new Map<number, string>();
  for (const [at, { id }] of found) if (id !== undefined) linked.set(at, id);
  if (linked.size === 0) return { linked };
  const said = await giveRelationsTheirFields({
    rows,
    found,
    fields,
    fixedFields,
    update: async (records) => {
      const answers = await update(records);
      if (answers.length < records.length) {
        throw new RelationsUpdateStopped('the run was stopped before they were updated', answers);
      }
      return answers;
    },
  });
  return { linked, said };
}

/** The fields the page carries, told as those the target takes on an insert, and on an update. */
function fieldsOfThePage(rows: readonly RelationRow[], fixed: ReadonlySet<string>): RelationFields {
  const creatable = new Set(rows.flatMap(({ payload }) => Object.keys(payload)));
  return { creatable, updatable: new Set([...creatable].filter((field) => !fixed.has(field))) };
}

/**
 * What a plan says of the relations it copies, before the run: how many of
 * them are direct is known once their contacts are written, so none is
 * counted. Nothing for a plan that copies none.
 */
export function directRelationsPlanLines(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
): string[] {
  const relations = objects.some(
    ({ objectApiName, rows }) => objectApiName === ACCOUNT_CONTACT_RELATION && rows > 0,
  );
  if (!relations) return [];
  return [
    `  ${ACCOUNT_CONTACT_RELATION}: the relation of a contact with its own account is the one ` +
      "the target makes with the contact. The run links to it, and an update gives it the source's " +
      'fields it lacks; that of a contact the target held already keeps what it holds.',
  ];
}
