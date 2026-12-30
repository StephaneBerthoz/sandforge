/**
 * The relations the platform makes of a load's contacts with their accounts,
 * taken for the dataset's by the rule every module follows
 * (`core/common/directRelations.ts`): linked to, given by an update the
 * fields of the dataset's they lack, and never inserted.
 *
 * A load linked to them and gave them nothing: the copy of a "Decision Maker"
 * had no role and that of a former employee was active, in a load that ended
 * completed.
 *
 * That of a contact the load found in the target and reused is linked and
 * left as it is: a load writes nothing to a record it reuses, and its removal
 * would have nothing to give back. What it holds another value of is said.
 */

import {
  ACCOUNT_FIELD,
  directRelationsLines,
  fieldsGiven,
  findDirectRelations,
  fixedFieldsOf,
  givenFieldsOf,
  giveRelationsOfItsContacts,
  idKey,
  isFilled,
  relationFieldsBut,
  relationsGiven,
  RelationsUpdateStopped,
  type DirectRelation,
  type DirectRelationsSaid,
  type RelationRow,
} from '../../core/common/directRelations.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import type { OrgClock } from '../../core/common/orgClock.js';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT_FIELD,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import {
  currencyOfNewRelations,
  type RelationCurrencyAsked,
} from '../../core/common/relationCurrency.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import type { OperationOutcome } from '../sync/DataSync.js';

/** A record of the dataset, as the target takes it, its lookups by referenceId. */
export interface LoadRecord {
  referenceId: string;
  fields: Record<string, unknown>;
}

/** A lookup left to the pass after the inserts, its record not written yet. */
export interface OwedLookup {
  objectApiName: string;
  referenceId: string;
  field: string;
  targetReferenceId: string;
}

/** Why a relation keeps its own value: words of the load's lines. */
const LEFT_AS_IT_IS =
  'a load leaves a record it reuses as it is, and a relation someone has written to since';

const CANCELLED = 'the load was cancelled before the update';

/**
 * Link each relation of the dataset that joins a contact to its own account
 * to the one the target holds of them, and give those of the contacts the
 * load wrote the fields they lack. One of a contact it reuses with another
 * account is linked to the one the target holds, as it is.
 *
 * @param input.contacts - The dataset's contacts, which tell their account.
 * @param input.clock - The target's, which their update is held to what was read of them by.
 * @param input.update - Updates relations, judged by Production Guard first.
 *   What it throws before a write goes — a refusal of the guard — ends the load.
 * @returns What was linked and given; nothing when no relation is direct.
 * @throws What the target answered a read it refused.
 */
export async function linkDirectRelationsOfTheLoad(input: {
  relations: readonly LoadRecord[];
  contacts: readonly LoadRecord[];
  refIndex: ReadonlyMap<string, string>;
  mapping: Map<string, string>;
  reused: Set<string>;
  withTheirRecord: Map<string, string>;
  pendingFk: OwedLookup[];
  /** The relation's fields no update can set, as the target describes it. */
  fixedAtInsert: ReadonlySet<string>;
  query: SoqlQuery;
  clock: OrgClock;
  judge: (records: number) => Promise<void>;
  update: (
    records: Record<string, unknown>[],
    condition?: WriteCondition,
  ) => Promise<OperationOutcome[]>;
  cancelled: () => boolean;
}): Promise<DirectRelationsSaid | undefined> {
  const { relations, contacts, mapping, reused } = input;
  const accountOfContact = new Map(contacts.map((c) => [c.referenceId, c.fields[ACCOUNT_FIELD]]));
  /** The contacts the load wrote, by their id in the target. */
  const written = new Set<string>();
  const owed = new Map<number, OwedLookup[]>();
  const rows: RelationRow[] = [];
  for (const [at, relation] of relations.entries()) {
    const { [CONTACT_FIELD]: contact, [ACCOUNT_FIELD]: account } = relation.fields;
    if (typeof contact !== 'string' || typeof account !== 'string') continue;
    // Direct: it joins a contact to the account it was created with. Another
    // may be there already for a contact the load reuses.
    if (accountOfContact.get(contact) !== account && !reused.has(contact)) continue;
    const contactId = mapping.get(contact);
    if (contactId === undefined || !mapping.has(account)) continue;
    if (!reused.has(contact)) written.add(idKey(contactId));
    const { payload, waiting } = inTheTarget(ACCOUNT_CONTACT_RELATION, relation, input);
    rows.push({ at, payload });
    owed.set(at, waiting);
  }
  if (rows.length === 0) return undefined;

  const target = relationFieldsBut(rows, input.fixedAtInsert);
  const fields = givenFieldsOf(rows, target);
  const fixedFields = fixedFieldsOf(rows, target);
  const others = new Map<number, string>();
  if (written.size > 0) await input.clock.pastNowOnce();
  const began = monotonicNow();
  const found = await findDirectRelations({
    rows,
    fields: [...fields, ...fixedFields],
    contactOf: (contactId) => ({ created: written.has(idKey(contactId)) }),
    query: input.query,
    others,
  });
  for (const [at, id] of others) {
    mapping.set(relations[at].referenceId, id);
    reused.add(relations[at].referenceId);
  }
  if (found.size === 0) return undefined;
  for (const [at, relation] of found) {
    const { referenceId, fields: row } = relations[at];
    mapping.set(referenceId, String(relation.id));
    reused.add(referenceId);
    // Gone with its contact: "to remove a direct relationship between a
    // contact and an account, change the contact's primary account or delete
    // the contact" (Salesforce Help, "Considerations for Relating a Contact
    // to Multiple Accounts").
    input.withTheirRecord.set(referenceId, String(row[CONTACT_FIELD]));
    if (relation.ofItsContact) input.pendingFk.push(...(owed.get(at) ?? []));
  }

  let refusedByTheGuard: { cause: unknown } | undefined;
  const said = await giveRelationsOfItsContacts({
    rows,
    found,
    fields,
    fixedFields,
    heldTo: { query: input.query, clock: input.clock, began },
    update: async (records, condition) => {
      if (input.cancelled()) throw new RelationsUpdateStopped(CANCELLED, []);
      try {
        await input.judge(records.length);
      } catch (cause: unknown) {
        refusedByTheGuard = { cause };
        throw cause;
      }
      const answers = await input.update(records, condition);
      if (answers.length < records.length) throw new RelationsUpdateStopped(CANCELLED, answers);
      return answers;
    },
  });
  if (refusedByTheGuard) throw refusedByTheGuard.cause;
  return said;
}

/**
 * Of the relations a load would send, by referenceId, those it links to one
 * the target holds already of a contact the load reuses, as
 * {@link linkDirectRelationsOfTheLoad} links them once it writes: what its
 * simulation and its count gate take off what it would insert. Counted to
 * insert, a load that wrote none said it would write each.
 *
 * @param input.purged - The relations, by id, a reload's purge deletes first:
 *   the load writes them again. One of a contact with its own account stays.
 * @throws What the target answered a read it refused.
 */
export async function relationsHeldOfTheLoad(input: {
  relations: readonly LoadRecord[];
  mapping: ReadonlyMap<string, string>;
  reused: { has(referenceId: string): boolean };
  purged: ReadonlySet<string>;
  query: SoqlQuery;
}): Promise<Set<string>> {
  const { relations, mapping, reused, purged, query } = input;
  const rows = relations.flatMap(({ fields }, at): RelationRow[] => {
    const { [CONTACT_FIELD]: contact, [ACCOUNT_FIELD]: account } = fields;
    if (typeof contact !== 'string' || typeof account !== 'string') return [];
    if (!reused.has(contact) || !reused.has(account)) return [];
    const ids = { [CONTACT_FIELD]: mapping.get(contact), [ACCOUNT_FIELD]: mapping.get(account) };
    return [{ at, payload: ids }];
  });
  const others = new Map<number, string>();
  const found = await findDirectRelations({
    rows,
    fields: [],
    contactOf: () => undefined,
    query,
    others,
  });
  const linked = [...others].filter(([, id]) => !purged.has(idKey(id))).map(([at]) => at);
  return new Set([...found.keys(), ...linked].map((at) => relations[at].referenceId));
}

/** A record as an update gives it: its lookups at the target's records, those not written yet apart. */
export function inTheTarget(
  objectApiName: string,
  { referenceId, fields }: LoadRecord,
  {
    refIndex,
    mapping,
  }: { refIndex: ReadonlyMap<string, string>; mapping: ReadonlyMap<string, string> },
): { payload: Record<string, unknown>; waiting: OwedLookup[] } {
  const payload: Record<string, unknown> = {};
  const waiting: OwedLookup[] = [];
  for (const [field, value] of Object.entries(fields)) {
    // No value is left out, as of a record inserted: the target decides.
    if (!isFilled(value)) continue;
    if (typeof value !== 'string' || !refIndex.has(value)) {
      payload[field] = value;
      continue;
    }
    const id = mapping.get(value);
    if (id !== undefined) payload[field] = id;
    else {
      waiting.push({
        objectApiName,
        referenceId,
        field,
        targetReferenceId: value,
      });
    }
  }
  return { payload, waiting };
}

/**
 * The currency the platform makes the relations of a load's contacts in, for
 * the plan that counts those an update gives a field: nothing asked where the
 * dataset holds no currency of theirs.
 */
export function relationCurrencyOf(
  aligned: ReadonlyMap<string, readonly LoadRecord[]>,
  asked: Omit<RelationCurrencyAsked, 'fields'>,
): Promise<string | undefined> {
  const relations = aligned.get(ACCOUNT_CONTACT_RELATION) ?? [];
  const fields = [...new Set(relations.flatMap((relation) => Object.keys(relation.fields)))];
  return currencyOfNewRelations({ ...asked, fields });
}

/**
 * Of the relations a load would link to the ones the platform makes with the
 * contacts it inserts, those an update would give a field, and which:
 * nothing when none lacks one.
 *
 * @param currency - The currency the platform makes them in
 *   (`currencyOfNewRelations`).
 */
export function relationsToGiveOf(
  relations: readonly LoadRecord[],
  linked: { has(referenceId: string): boolean },
  fixedAtInsert: ReadonlySet<string>,
  currency?: string,
): { records: number; fields: string[] } | undefined {
  const rows = relations
    .filter(({ referenceId }) => linked.has(referenceId))
    .map(({ fields }, at): RelationRow => ({ at, payload: fields }));
  const made = new Map(
    rows.map(({ at }): [number, DirectRelation] => [
      at,
      { ofItsContact: true, ...(currency !== undefined ? { currency } : {}) },
    ]),
  );
  const { updates } = relationsGiven(
    rows,
    made,
    givenFieldsOf(rows, relationFieldsBut(rows, fixedAtInsert)),
  );
  return updates.length > 0 ? { records: updates.length, fields: fieldsGiven(updates) } : undefined;
}

/** The lines a load's output says its direct relations in. */
export function loadDirectRelationsLines(said: DirectRelationsSaid | undefined): string[] {
  return directRelationsLines(said, LEFT_AS_IT_IS);
}

/**
 * What the object's line says of them, in one run of words: nothing where the
 * load only linked, which its count of the records reused says.
 */
export function directRelationsNoteOf(said: DirectRelationsSaid | undefined): string | undefined {
  if (!said) return undefined;
  if (said.given === 0 && !said.refusal && !said.without && !said.kept) return undefined;
  return loadDirectRelationsLines(said)
    .map((line) => line.replace(/\.$/, ''))
    .join('; ');
}
