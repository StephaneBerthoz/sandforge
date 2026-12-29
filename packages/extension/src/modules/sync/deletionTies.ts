/**
 * What ties the records a run deletes to one another in the target, and what
 * the recycle bin then gives back of them.
 *
 * A delete takes along what hangs from the record by a lookup that cascades,
 * and is refused while a record names it by one that restricts it, as the
 * describes say (`emptyRelations.ts`). The bin gives back a record with the
 * one it went with. It never gives back one deleted before a record it hangs
 * from or names by such a lookup, once that one is deleted too: seen live on a
 * contact and on a case deleted before their account, and on an opportunity
 * gone with its account before its price book (`emptyOrder.ts`). Nor one of
 * an object it restores only with another, deleted on its own.
 */

import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ACCOUNT, ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import { REFUSING_CASCADES } from '../../core/removal/refusingCascades.js';
import { emptyOrderOf } from '../dataops/empty/emptyOrder.js';
import {
  affectedBy,
  relationKindOf,
  type EmptyDescribe,
  type Relation,
} from '../dataops/empty/emptyRelations.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { relatesContacts, relationsTaken } from './relationsTaken.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** Records asked about in one statement. */
const RECORDS_PER_STATEMENT = 200;

/** The part of an id both of its forms share. */
export const idKey = (id: string): string => id.slice(0, 15);

/** What the target's describe of an object says of the lookups at it, and of its own. */
type TyingFields = Pick<TargetWriteFields, 'deletedWith' | 'heldBy' | 'fields' | 'undeletable'>;

/** The lookups between the objects deleted from, and what their describes name. */
export interface DeletionRelations {
  relations: readonly Relation[];
  /** Per object described, the names of its fields; an object whose describe names none is absent. */
  named: ReadonlyMap<string, ReadonlySet<string>>;
  /** Those whose records the recycle bin gives back only with another (`undeletable: false`). */
  onlyWithAnother: ReadonlySet<string>;
}

/**
 * The lookups between `names` as the target's describes list them. An object
 * it would not describe ties nothing: its records go on their own.
 */
export async function relationsAmong(
  names: readonly string[],
  describe: ((objectApiName: string) => Promise<TyingFields>) | undefined,
): Promise<DeletionRelations> {
  const described = new Map<string, TyingFields>();
  for (const name of names) {
    const fields = await describe?.(name).catch(() => undefined);
    if (fields) described.set(name, fields);
  }
  const relations = new Map<string, Relation>();
  const add = (relation: Relation): void => {
    const key = `${relation.child}.${relation.field} ${relation.parent}`;
    if (!relations.has(key)) relations.set(key, relation);
  };
  for (const [parent, { deletedWith, heldBy }] of described) {
    for (const lookup of new Set([...(deletedWith ?? []), ...(heldBy ?? [])])) {
      const at = lookup.indexOf('.');
      const [child, field] = [lookup.slice(0, at), lookup.slice(at + 1)];
      if (!names.includes(child)) continue;
      // An account lists its person contact's children too, whose lookup names a contact.
      const to = described.get(child)?.fields?.find(({ name }) => name === field)?.referenceTo;
      if (to && to.length > 0 && !to.includes(parent)) continue;
      const kind = relationKindOf(
        {
          childSObject: child,
          field,
          cascadeDelete: deletedWith?.has(lookup) === true,
          restrictedDelete: heldBy?.has(lookup) === true,
        },
        parent,
      );
      add({ parent, child, field, kind });
    }
  }
  for (const [child, { fields }] of described) {
    for (const { name: field, referenceTo } of fields ?? []) {
      for (const parent of referenceTo ?? []) {
        if (described.has(parent)) add({ parent, child, field, kind: 'lookup' });
      }
    }
  }
  return {
    relations: [...relations.values()],
    named: new Map(
      [...described].flatMap(([name, { fields }]) =>
        fields ? [[name, new Set(fields.map((field) => field.name))] as const] : [],
      ),
    ),
    onlyWithAnother: new Set(
      names.filter(
        (name) => name === ACCOUNT_CONTACT_RELATION || described.get(name)?.undeletable === false,
      ),
    ),
  };
}

/**
 * `names` in the order their deletions are sent, the emptying's own
 * (`emptyOrderOf`): what takes others along first, what keeps another from
 * being deleted before it, the order given where neither says.
 */
export function sendingOrder(names: readonly string[], relations: readonly Relation[]): string[] {
  const describes = new Map<string, EmptyDescribe>(
    names.map((name) => [
      name,
      {
        name,
        fields: [],
        childRelationships: relations
          .filter(({ parent }) => parent === name)
          .map(({ child, field, kind }) => ({
            childSObject: child,
            field,
            cascadeDelete: kind === 'cascade',
            restrictedDelete: kind === 'restricted',
          })),
      },
    ]),
  );
  const { passes } = emptyOrderOf(affectedBy(names, names, describes), relations, names);
  return passes.map(({ objectApiName }) => objectApiName);
}

/** A record to delete, and what ties it to others the run deletes: every id by {@link idKey}. */
export interface RecordTies {
  id: string;
  objectApiName: string;
  /** The records it hangs from: the platform deletes it with each. */
  goesWith: ReadonlySet<string>;
  /** The records whose delete it keeps the platform from while it lives. */
  keeps: ReadonlySet<string>;
  /** Whether the org may refuse to delete it with the one it hangs from: an opportunity closed won. */
  mayRefuse: boolean;
  /** Whether the recycle bin gives it back only with one it hangs from: gone on its own, it is lost. */
  onlyWithAnother?: true;
  /**
   * Whether no deletion of the source names it: the platform takes it along
   * with one it hangs from, the relation a person made between a contact and
   * another account.
   */
  unnamed?: true;
  /** Whether what it holds was kept before it went: the removal of the run makes it again. */
  valuesKept?: true;
}

/** A record tied to none. */
export const untied = (objectApiName: string, id: string): RecordTies => ({
  id,
  objectApiName,
  goesWith: new Set(),
  keeps: new Set(),
  mayRefuse: false,
});

/** What {@link tiesOf} read. */
export interface TiesRead {
  /** Of every record asked about: one the target would not read, or no longer holds, is tied to none. */
  records: RecordTies[];
  /** Those the target would not read, and why. */
  unread?: { ids: string[]; why: string };
}

/**
 * What each of `ids`, records of an object, hangs from and names among the
 * objects of `among`, read in the target by its lookups that take it along or
 * keep the one they name.
 */
export async function tiesOf(
  objectApiName: string,
  ids: readonly string[],
  { relations, named, onlyWithAnother }: DeletionRelations,
  query: ((soql: string) => Promise<readonly unknown[]>) | undefined,
  signal?: AbortSignal,
): Promise<TiesRead> {
  const tying = relations.filter(({ child, kind }) => child === objectApiName && kind !== 'lookup');
  const alone = onlyWithAnother.has(objectApiName) ? { onlyWithAnother: true as const } : {};
  if (tying.length === 0 || !query) {
    return { records: ids.map((id) => ({ ...untied(objectApiName, id), ...alone })) };
  }
  const refuses = REFUSING_CASCADES.flatMap(({ child, field, parent, rows }) =>
    child === objectApiName &&
    rows !== undefined &&
    named.get(child)?.has(rows.field) === true &&
    tying.some((relation) => relation.field === field && relation.parent === parent)
      ? [rows]
      : [],
  );
  const columns = new Set([
    'Id',
    ...tying.map(({ field }) => field),
    ...refuses.map(({ field }) => field),
  ]);
  const read = new Map<string, RecordTies>();
  const unread: string[] = [];
  let why = '';
  for (let from = 0; from < ids.length; from += RECORDS_PER_STATEMENT) {
    if (signal?.aborted) break;
    const asked = ids.slice(from, from + RECORDS_PER_STATEMENT);
    let rows: ReadonlyArray<Record<string, unknown>>;
    try {
      rows = (await query(
        `SELECT ${[...columns].map((column) => assertSoqlIdentifier(column)).join(', ')} ` +
          `FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${idLists(asked, asked.length)[0]})`,
      )) as ReadonlyArray<Record<string, unknown>>;
    } catch (err: unknown) {
      unread.push(...asked);
      why ||= extractErrorMessage(err);
      continue;
    }
    for (const row of rows) {
      if (typeof row.Id !== 'string') continue;
      const own = idKey(row.Id);
      const naming = (of: 'cascade' | 'restricted'): Set<string> =>
        new Set(
          tying.flatMap(({ field, kind }) => {
            const parent = row[field];
            const names = typeof parent === 'string' && parent !== '' && idKey(parent) !== own;
            return kind === of && names ? [idKey(parent)] : [];
          }),
        );
      read.set(own, {
        id: row.Id,
        objectApiName,
        goesWith: naming('cascade'),
        keeps: naming('restricted'),
        mayRefuse: refuses.some(({ field, value }) => row[field] === value),
      });
    }
  }
  return {
    records: ids.map((id) => {
      const ties = read.get(idKey(id)) ?? untied(objectApiName, id);
      return { ...ties, id, ...alone };
    }),
    ...(unread.length > 0 ? { unread: { ids: unread, why } } : {}),
  };
}

/** The records that went, in turn, and those the recycle bin gives back no more. */
export class DeletionsGone {
  private readonly ties = new Map<string, RecordTies>();
  /** Per record, those that hang from it or keep it. */
  private readonly naming = new Map<string, string[]>();
  /** When each went: one delete after the other, what it took along with it. */
  private readonly goneAt = new Map<string, number>();
  private readonly lost = new Set<string>();
  private deletes = 0;

  /** How many deletes went so far. */
  get now(): number {
    return this.deletes;
  }

  /** Whether a record was taken in. */
  knows(id: string): boolean {
    return this.ties.has(idKey(id));
  }

  /** Take in a record to delete. */
  tie(record: RecordTies): void {
    const key = idKey(record.id);
    this.ties.set(key, record);
    for (const other of [...record.goesWith, ...record.keeps]) {
      const naming = this.naming.get(other);
      if (naming) naming.push(key);
      else this.naming.set(other, [key]);
    }
  }

  /** The records that hang from one of `ids`, or from one that does, among those `left` holds. */
  under(ids: readonly string[], left: Pick<ReadonlyMap<string, RecordTies>, 'get'>): RecordTies[] {
    const met = new Set(ids.map(idKey));
    const under: RecordTies[] = [];
    const next = [...met];
    for (let key = next.pop(); key !== undefined; key = next.pop()) {
      for (const child of this.naming.get(key) ?? []) {
        const record = left.get(child);
        if (!record || met.has(child) || !record.goesWith.has(key)) continue;
        met.add(child);
        next.push(child);
        under.push(record);
      }
    }
    return under;
  }

  /**
   * A record was deleted, with those it took along.
   *
   * @returns The records gone before it that never come back for it.
   */
  went(id: string, along: readonly RecordTies[] = []): RecordTies[] {
    this.deletes++;
    const taken = [idKey(id), ...along.map((record) => idKey(record.id))];
    for (const key of taken) this.goneAt.set(key, this.deletes);
    const lost: RecordTies[] = [];
    const lose = (key: string): void => {
      const record = this.ties.get(key);
      if (!record || this.lost.has(key)) return;
      this.lost.add(key);
      lost.push(record);
      // What went with it comes back with it alone.
      for (const child of this.naming.get(key) ?? []) {
        if (this.goneAt.has(child) && this.ties.get(child)?.goesWith.has(key)) lose(child);
      }
    };
    for (const key of taken) {
      for (const other of this.naming.get(key) ?? []) {
        if ((this.goneAt.get(other) ?? this.deletes) < this.deletes) lose(other);
      }
    }
    if (this.ties.get(taken[0])?.onlyWithAnother) lose(taken[0]);
    return lost;
  }

  /** Whether a record of `left` keeps one of `records` from being deleted, and does not go with them. */
  kept(records: readonly RecordTies[], left: ReadonlyMap<string, RecordTies>): boolean {
    const going = new Set(records.map(({ id }) => idKey(id)));
    return [...going].some((key) =>
      (this.naming.get(key) ?? []).some(
        (other) => !going.has(other) && left.get(other)?.keeps.has(key) === true,
      ),
    );
  }

  /** Whether some record that kept `id`, or hung from it, however far down, went since `at`. */
  freedSince(id: string, at: number): boolean {
    const met = new Set([idKey(id)]);
    const next = [...met];
    for (let key = next.pop(); key !== undefined; key = next.pop()) {
      for (const other of this.naming.get(key) ?? []) {
        if (met.has(other)) continue;
        if ((this.goneAt.get(other) ?? 0) > at) return true;
        met.add(other);
        next.push(other);
      }
    }
    return false;
  }
}

/** The records of `left` that hang from none of them. */
export const rootsOf = (
  objectApiName: string,
  left: ReadonlyMap<string, RecordTies>,
): RecordTies[] =>
  [...left.values()].filter(
    (record) =>
      record.objectApiName === objectApiName &&
      !record.unnamed &&
      ![...record.goesWith].some((key) => left.has(key)),
  );

/**
 * Of the records a run would delete, those its removal would not bring back,
 * deleted in `order` as the run deletes them (`DeletionsCarried`): counted as
 * lost, an opportunity closed won under an account, which the org may yet let
 * go with it.
 */
export function neverBackOf(
  records: readonly RecordTies[],
  order: readonly string[],
): RecordTies[] {
  const gone = new DeletionsGone();
  const left = new Map(records.map((record) => [idKey(record.id), record]));
  for (const record of records) gone.tie(record);
  const lost: RecordTies[] = [];
  /** Those the org refuses while a record still names them, or one they would take along. */
  const refused = new Map<string, RecordTies>();
  const go = (record: RecordTies): void => {
    const key = idKey(record.id);
    if (!left.has(key)) return;
    for (const holding of gone.under([key], left)) if (holding.mayRefuse) go(holding);
    const along = gone.under([key], left);
    if (gone.kept([record, ...along], left)) {
      refused.set(key, record);
      return;
    }
    refused.delete(key);
    for (const each of [record, ...along]) left.delete(idKey(each.id));
    for (const each of gone.went(record.id, along)) lost.push(each);
  };
  const pass = (): void => {
    for (const objectApiName of order) {
      for (;;) {
        const roots = rootsOf(objectApiName, left).filter(({ id }) => !refused.has(idKey(id)));
        if (roots.length === 0) break;
        roots.forEach(go);
      }
    }
  };
  pass();
  for (let before = left.size + 1; refused.size > 0 && left.size < before;) {
    before = left.size;
    [...refused.values()].forEach(go);
  }
  // Those refused stay, and what hangs from them goes on its own; so does a ring.
  for (const key of refused.keys()) left.delete(key);
  pass();
  [...left.values()].filter(({ unnamed }) => !unnamed).forEach(go);
  return lost;
}

/** What a dry run says of the records of an object the removal of the run would not bring back. */
export const mayNotComeBackWords = (records: number, objectApiName: string): string =>
  `Up to ${records} record(s) of ${objectApiName} would be deleted before a record they hang ` +
  'from or name, which the run would delete too: Salesforce restores none of those from the ' +
  'recycle bin, so the removal of the run could not bring them back. Export them first to keep ' +
  'them.';

/** The same of an object whose records the recycle bin gives back only with another. */
export const mayNotComeBackAloneWords = (records: number, objectApiName: string): string =>
  `Up to ${records} record(s) of ${objectApiName} would be gone for good: Salesforce restores a ` +
  'record of this object only along with the one it hangs from, when it was deleted with it. ' +
  'The removal of the run could not bring them back. Export them first to keep them.';

/** The same of the relations of contacts to other accounts, which the removal makes again. */
export const relationsMadeAgainWords = (relations: number): string =>
  `Up to ${relations} relation(s) of contacts to other accounts would be gone for good: ` +
  'Salesforce restores none of them from the recycle bin. The removal of the run would make each ' +
  'again, with its role and its dates, under a new Id.';

/** What a dry run says of `records` records of an object, as {@link foreseeNeverBack} counts them. */
export async function foreseenWords(
  records: number,
  objectApiName: string,
  describe: DeletionsForeseen['describe'],
): Promise<string> {
  if (objectApiName === ACCOUNT_CONTACT_RELATION) return relationsMadeAgainWords(records);
  const { undeletable } = (await describe?.(objectApiName).catch(() => undefined)) ?? {};
  return undeletable === false
    ? mayNotComeBackAloneWords(records, objectApiName)
    : mayNotComeBackWords(records, objectApiName);
}

/** What {@link foreseeNeverBack} is asked with. */
export interface DeletionsForeseen {
  /** The objects the run may delete from, in the order it writes them. */
  written: readonly string[];
  /**
   * The records of the target it would delete of one: asked only where a
   * lookup ties the objects, or contacts may be related to the accounts.
   */
  named: (objectApiName: string) => Promise<readonly string[]>;
  describe?: (objectApiName: string) => Promise<TyingFields>;
  query?: (soql: string) => Promise<readonly unknown[]>;
  signal?: AbortSignal;
  /** Told why the relations of contacts to other accounts that go too could not all be read. */
  relationsUnread?: (why: string) => void;
}

/**
 * Per object, how many of the records a run would delete the recycle bin
 * would not give back to its removal, at most; an object with none is absent.
 * Those of the relations of contacts to other accounts that go with them are
 * counted under their own object, whether the source deleted them or a person
 * made them in the target: see `relationsTaken.ts`. One the target would not
 * read the lookups of goes on its own, and is not counted.
 */
export async function foreseeNeverBack({
  written,
  named,
  describe,
  query,
  signal,
  relationsUnread,
}: DeletionsForeseen): Promise<ReadonlyMap<string, number>> {
  const names = [...written].reverse();
  const among = await relationsAmong(names, describe);
  const counts = new Map<string, number>();
  const tied = among.relations.some(({ kind }) => kind !== 'lookup');
  if (!tied && among.onlyWithAnother.size === 0) {
    // Accounts alone may take a relation of a contact the run does not name.
    // Not told whether they do, the read of the relations says why.
    const related = names.includes(ACCOUNT) && (await relatesContacts(describe).catch(() => true));
    if (!related) return counts;
  }
  const records: RecordTies[] = [];
  for (const name of names) {
    const ids = await named(name);
    if (ids.length === 0) continue;
    for (const each of (await tiesOf(name, ids, among, query, signal)).records) records.push(each);
  }
  const { relations, unread } = await relationsTaken(records, {
    ...(describe ? { describe } : {}),
    ...(query ? { query } : {}),
    ...(signal ? { signal } : {}),
  });
  if (unread !== undefined) relationsUnread?.(unread);
  // One the source deleted too is counted once, as what is known of it now says.
  const beside = new Map(relations.map(({ ties }) => [idKey(ties.id), ties]));
  const going = records.map((record): RecordTies => {
    const ties = beside.get(idKey(record.id));
    if (!ties) return record;
    beside.delete(idKey(record.id));
    return { ...ties, unnamed: undefined };
  });
  for (const ties of beside.values()) going.push(ties);
  for (const { objectApiName } of neverBackOf(going, sendingOrder(names, among.relations))) {
    counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + 1);
  }
  return counts;
}
