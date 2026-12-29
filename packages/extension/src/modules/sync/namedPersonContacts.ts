/**
 * The contacts of person accounts that a run's records name, and the run does
 * not read.
 *
 * A Sync ties each contact of a person account it reads to the one the target
 * holds with the account (`personContacts`). One its filter leaves out, or
 * that a delta run had no change to read of, it never met: on a real org, a
 * case of such a contact named an id the target does not hold, went without
 * its contact, and the run was a success. An insert leaves the case as it is
 * from then on, so it never got it, while the target held that contact.
 *
 * So the contacts an object's rows name and no copy is known of are asked of
 * the source before those rows are written: those of person accounts are tied
 * as if the run had read them. And the first run of a saved configuration to
 * know this looks once for the records its earlier runs left without theirs,
 * which it owes them from then on (`owedLookups`).
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { CONTACT, PERSON_ACCOUNT_FLAG } from '../../core/common/platformRecords.js';
import { notSentAsRead } from './FieldMapping.js';
import {
  PERSON_CONTACT_READS_PER_STATEMENT,
  isContact,
  notLookedUp,
  personContactsOf,
} from './personContacts.js';
import type { SyncLinkPair, SyncOwedLookup } from './SyncIdMap.js';
import type { SyncRunLinks } from './syncRowPreparation.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Readonly<Record<string, unknown>>;
type Query = (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;

/** An id of a contact: every org gives its contacts this prefix. */
const CONTACT_ID = /^003[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** How many records one statement of {@link personLookupsLeftEmpty} returns at most. */
export const NAMING_ROWS_PER_STATEMENT = 10_000;

const idKey = (id: string): string => id.slice(0, 15);
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What reads the contacts of person accounts of both orgs. */
export interface PersonContactReads {
  source: Query;
  target: Query;
  sourceHasPersonAccounts: () => Promise<boolean>;
}

/**
 * The contacts `rows` name in a lookup, each once, but those the run reads
 * with them (`among`).
 *
 * @param references - The lookups of the object, by the target's names.
 */
export function contactsNamed(
  rows: readonly Row[],
  references: ReadonlySet<string>,
  among: ReadonlyArray<string | undefined> = [],
): string[] {
  const own = new Set(among.flatMap((id) => (id === undefined ? [] : [idKey(id)])));
  const named = new Map<string, string>();
  for (const row of rows) {
    for (const [field, value] of Object.entries(row)) {
      if (typeof value !== 'string' || !CONTACT_ID.test(value) || !references.has(field)) continue;
      if (!own.has(idKey(value))) named.set(idKey(value), value);
    }
  }
  return [...named.values()];
}

/** Whether an org refused a statement for an object or a field its user does not see. */
function notSeen(err: unknown): boolean {
  const code = (err as { errorCode?: unknown } | undefined)?.errorCode;
  return /INVALID_FIELD|INVALID_TYPE/.test(`${typeof code === 'string' ? code : ''} ${words(err)}`);
}

/** Whether an org refused a statement for this very field, which its user does not see. */
function fieldNotSeen(err: unknown, field: string): boolean {
  const column = /No such column '([^']+)'/i.exec(words(err))?.[1];
  return notSeen(err) && column?.toLowerCase() === field.toLowerCase();
}

/**
 * The contacts `ids` as the source holds them: their account, and whether it
 * is a person account where the source's user reads it.
 *
 * @throws What the source answered a read it refused.
 */
async function contactsOfTheSource(ids: readonly string[], source: Query): Promise<Row[]> {
  const contacts: Row[] = [];
  let columns = ['Id', 'AccountId', PERSON_ACCOUNT_FLAG];
  for (let from = 0; from < ids.length; from += PERSON_CONTACT_READS_PER_STATEMENT) {
    const list = ids
      .slice(from, from + PERSON_CONTACT_READS_PER_STATEMENT)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const ask = (): ReturnType<Query> =>
      source(`SELECT ${columns.join(', ')} FROM ${CONTACT} WHERE Id IN (${list})`);
    try {
      contacts.push(...(await ask()));
    } catch (err: unknown) {
      if (!notSeen(err) || columns.length === 2) throw err;
      columns = ['Id', 'AccountId'];
      contacts.push(...(await ask()));
    }
  }
  return contacts;
}

/**
 * Tie the contacts `ids` of the source that are of person accounts to those
 * the target holds with their accounts, for the run's links to name: those no
 * copy is known of, and the run did not refuse. One whose account the run
 * could not write, or that could not be looked up, is held by the links
 * (`SyncRunLinks.holdPersonContact`), and what names it with it. One whose
 * account the target does not hold is left: what names it goes without it, as
 * with any record the target lacks.
 *
 * @param input.simulated - Whether nothing is written: the contact of an
 *   account the run would write stands for its own.
 * @returns The contacts tied, each with the target's.
 */
export async function tiePersonContactsNamed(input: {
  ids: readonly string[];
  links: SyncRunLinks;
  reads: PersonContactReads;
  simulated?: boolean;
}): Promise<SyncLinkPair[]> {
  const { links, reads, simulated = false } = input;
  const ids = input.ids.filter(
    (id) =>
      CONTACT_ID.test(id) &&
      links.targetOf(id) === undefined &&
      links.refusedObjectOf(id) === undefined &&
      links.personContactHeld(id) === undefined,
  );
  if (ids.length === 0) return [];
  let contacts: Row[];
  try {
    contacts = await contactsOfTheSource(ids, reads.source);
  } catch (err: unknown) {
    // A user who reads no contact in the source: no later run could tell either.
    if (notSeen(err)) return [];
    for (const id of ids) links.holdPersonContact(id, notLookedUp(words(err)));
    return [];
  }
  const { ties, held, untold } = await personContactsOf({
    config: { objectApiName: CONTACT, operation: 'insert' },
    rows: contacts.map((source) => ({ source, record: {} })),
    links,
    sourceHasPersonAccounts: reads.sourceHasPersonAccounts,
    query: reads.target,
    simulated,
  });
  for (const { at, why } of held) {
    // The target holds no such account: nothing to wait for.
    if (why.named) links.holdPersonContact(String(contacts[at]['Id']), why);
  }
  for (const { at, why } of untold) {
    links.holdPersonContact(String(contacts[at]['Id']), notLookedUp(why));
  }
  return ties.map(({ at, contactId }) => {
    const id = String(contacts[at]['Id']);
    links.noteMatched(id, contactId);
    return [id, contactId] as const;
  });
}

/** The mapping types that carry a source field's value onto the target field as it is. */
const CARRIES_THE_ID: ReadonlySet<string> = new Set(['direct', 'rename']);

/** The source field a write of `config` takes a lookup of the target from, as read; undefined for none. */
function sourceOf(config: SyncObjectConfig, field: string): string | undefined {
  const name = field.toLowerCase();
  if (config.addOnFields.some((addOn) => addOn.fieldApiName.toLowerCase() === name))
    return undefined;
  if (config.transformRules.some((rule) => rule.field?.toLowerCase() === name)) return undefined;
  const mapping = config.fieldMappings.find((one) => one.targetField.toLowerCase() === name);
  if (mapping) {
    const asRead = CARRIES_THE_ID.has(mapping.type) && (mapping.transformRules ?? []).length === 0;
    return asRead ? mapping.sourceField : undefined;
  }
  return notSentAsRead(config.fieldMappings, config.excludedFields).has(name) ? undefined : field;
}

/** Records of the source that name a contact, and whether each is a person account's. */
interface RecordsNaming {
  rows: ReadonlyArray<Record<string, unknown>>;
  /** Unset where the source would not say: they name a contact, of either kind. */
  ofPersons?: true;
}

/**
 * The records of the source whose lookup `field` names the contact of a
 * person account: a slice after the other, by id, however many there are.
 * Where its user does not see what tells such a contact, those that name any.
 *
 * @throws What the source answered a read it refused, but for a lookup its
 *   user does not see: no run wrote it either.
 */
async function* recordsNaming(
  objectApiName: string,
  field: string,
  source: Query,
): AsyncGenerator<RecordsNaming> {
  const object = assertSoqlIdentifier(objectApiName);
  const lookup = assertSoqlIdentifier(field);
  // A statement over contacts takes no subquery over contacts: there, the
  // lookup is followed by its relationship.
  const ofAPerson = isContact({ objectApiName })
    ? `${lookup.replace(/__c$/i, '__r').replace(/Id$/, '')}.${PERSON_ACCOUNT_FLAG} = true`
    : `${lookup} IN (SELECT Id FROM ${CONTACT} WHERE ${PERSON_ACCOUNT_FLAG} = true)`;
  let after = '';
  let ofPersons = true;
  for (;;) {
    const past = after === '' ? '' : ` AND Id > '${sanitizeSoqlValue(after)}'`;
    let rows: ReadonlyArray<Record<string, unknown>>;
    try {
      rows = await source(
        `SELECT Id, ${lookup} FROM ${object} ` +
          `WHERE ${ofPersons ? ofAPerson : `${lookup} != null`}${past} ` +
          `ORDER BY Id LIMIT ${NAMING_ROWS_PER_STATEMENT}`,
      );
    } catch (err: unknown) {
      if (fieldNotSeen(err, field)) return;
      if (!ofPersons || !notSeen(err)) throw err;
      ofPersons = false;
      continue;
    }
    if (rows.length > 0) yield ofPersons ? { rows, ofPersons } : { rows };
    if (rows.length < NAMING_ROWS_PER_STATEMENT) return;
    after = String(rows[rows.length - 1]['Id']);
  }
}

/**
 * Of these lookups at contacts the source does not say the kind of, those at
 * the contact of a person account, told by the account the source holds.
 *
 * @throws Why it could not be told.
 */
async function namingAPerson(
  lookups: readonly SyncOwedLookup[],
  source: Query,
): Promise<SyncOwedLookup[]> {
  if (lookups.length === 0) return [];
  const parents = new Map(lookups.map(({ parent }) => [idKey(parent), parent]));
  const contacts = await contactsOfTheSource([...parents.values()], source);
  const { ties, untold } = await personContactsOf({
    config: { objectApiName: CONTACT, operation: 'insert' },
    rows: contacts.map((contact) => ({ source: contact, record: {} })),
    // The source's own accounts: each is its own copy.
    links: {
      targetOf: (id) => id,
      refusedObjectOf: () => undefined,
      accountWritten: () => undefined,
    },
    sourceHasPersonAccounts: () => Promise.resolve(true),
    query: source,
  });
  if (untold.length > 0) throw new Error(untold[0].why);
  const persons = new Set(ties.map(({ at }) => idKey(String(contacts[at]['Id']))));
  return lookups.filter(({ parent }) => persons.has(idKey(parent)));
}

/** What {@link personLookupsLeftEmpty} found. */
export interface PersonLookupsLeftEmpty {
  /** The lookups the records earlier runs wrote lack, by object. */
  owed: Map<string, SyncOwedLookup[]>;
  /** The objects looked at to the end. */
  looked: string[];
  /** Why the others were not, by object. */
  unread: Map<string, string>;
}

/**
 * The records earlier runs of a configuration wrote without the contact of a
 * person account their source names, and which hold none since: what those
 * runs, which did not tie these contacts, left them without. Told from both
 * orgs, as those runs kept no word of it: the records of the source that name
 * such a contact, and, of their copies, those whose lookup is empty.
 *
 * A record an earlier run linked to one the target held is not among them:
 * no run wrote it.
 *
 * @param input.earlier - The copies earlier runs made, by source id.
 * @param input.linked - Of them, those linked to a record the target held.
 */
export async function personLookupsLeftEmpty(input: {
  objects: readonly SyncObjectConfig[];
  earlier: ReadonlyMap<string, string>;
  linked?: ReadonlySet<string>;
  describe: (objectApiName: string) => Promise<TargetWriteFields>;
  reads: Pick<PersonContactReads, 'source' | 'target'>;
}): Promise<PersonLookupsLeftEmpty> {
  const { earlier, linked, reads } = input;
  const found: PersonLookupsLeftEmpty = { owed: new Map(), looked: [], unread: new Map() };
  for (const config of input.objects) {
    const name = config.objectApiName;
    try {
      const target = await input.describe(name);
      const settable = target.updatable ?? target.creatable;
      const owed: SyncOwedLookup[] = [];
      for (const { name: field, referenceTo } of target.fields ?? []) {
        if (!referenceTo?.includes(CONTACT) || !settable.has(field)) continue;
        const from = sourceOf(config, field);
        if (from === undefined) continue;
        const copiesOf = (rows: readonly Row[]): SyncOwedLookup[] =>
          rows.flatMap((row): SyncOwedLookup[] => {
            const [source, parent] = [row['Id'], row[from]];
            if (typeof source !== 'string' || typeof parent !== 'string') return [];
            const copy = linked?.has(idKey(source)) ? undefined : earlier.get(idKey(source));
            return copy === undefined ? [] : [{ target: copy, field, parent, source }];
          });
        const naming = recordsNaming(name, from, reads.source);
        for (let next = await naming.next(); !next.done; next = await naming.next()) {
          const { rows, ofPersons } = next.value;
          const empty = await stillEmpty(name, field, copiesOf(rows), reads.target);
          owed.push(...(ofPersons ? empty : await namingAPerson(empty, reads.source)));
        }
      }
      if (owed.length > 0) found.owed.set(name, owed);
      found.looked.push(name);
    } catch (err: unknown) {
      found.unread.set(name, words(err));
    }
  }
  return found;
}

/** Of these lookups, those the target holds empty. */
async function stillEmpty(
  objectApiName: string,
  field: string,
  lookups: readonly SyncOwedLookup[],
  target: Query,
): Promise<SyncOwedLookup[]> {
  const empty = new Set<string>();
  for (let from = 0; from < lookups.length; from += PERSON_CONTACT_READS_PER_STATEMENT) {
    const list = lookups
      .slice(from, from + PERSON_CONTACT_READS_PER_STATEMENT)
      .map((lookup) => `'${sanitizeSoqlValue(lookup.target)}'`)
      .join(', ');
    for (const row of await target(
      `SELECT Id, ${assertSoqlIdentifier(field)} FROM ${assertSoqlIdentifier(objectApiName)} ` +
        `WHERE Id IN (${list})`,
    )) {
      if (row[field] === null) empty.add(idKey(String(row['Id'])));
    }
  }
  return lookups.filter((lookup) => empty.has(idKey(lookup.target)));
}
