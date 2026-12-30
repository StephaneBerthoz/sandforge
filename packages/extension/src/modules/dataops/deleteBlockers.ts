/**
 * What stands in the way of a delete, read before it is asked for.
 *
 * An account with an entitlement was said to take it along, which its describe
 * says too (`cascadeDelete`), and the org then refused the account: a person
 * whose erasure was due stayed there for a reason that could be read
 * beforehand. A parent's describe also names the lookups that hold it back
 * (`restrictedDelete`); some are flagged both ways, and what the org was seen
 * to do of those is one table (`deleteMeets`). What was not seen is said as
 * what may happen.
 */
import type { RemovalBlocker, RemovalPlanObject } from '@sandforge/shared';
import { SUBJECT_SEARCH_LIMIT } from '@sandforge/shared';

import { ACCOUNT, ACCOUNT_CONTACT_RELATION, CONTACT } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { deleteMeets } from '../../core/removal/refusingCascades.js';
import { askedWithArchived } from './archivedActivities.js';
import type { DescribedObject } from './DataQualityScanner.js';
import {
  countExcept,
  countRelated,
  idLists,
  inPool,
  recordKeyOf,
  RECORDS_PER_CALL,
  RELATED_COUNT_CONCURRENCY,
  RELATED_COUNT_LIMIT,
  type OrgSession,
  type RelatedRecords,
} from './RecordRemoval.js';

/** A lookup whose records may keep a deleted record in the org, as it is read. */
interface BlockingLookup {
  child: string;
  label: string;
  /** What names the record deleted: the lookup, or a path up to it. */
  names: string;
  /** Which of its records name one of a list of those deleted. */
  naming: (list: string) => string;
  how: RemovalBlocker['how'];
}

/** The user who signs in as a contact: an object no layout lists, and no delete takes. */
const PORTAL_USER = 'User';

/**
 * The lookups whose records may keep one of `object`'s from being deleted, of
 * the objects people work with, and a contact's portal user.
 */
function blockingLookups(
  object: DescribedObject,
  worked: ReadonlyMap<string, string>,
): BlockingLookup[] {
  const found: BlockingLookup[] = [];
  for (const relationship of object.childRelationships ?? []) {
    const { childSObject: child, field } = relationship;
    if (object.name === ACCOUNT && child === ACCOUNT_CONTACT_RELATION && field === 'AccountId') {
      // Not the account's own relations, which go with it: those its contacts
      // hold to other accounts, for which the org refuses it ("one or more of
      // its direct contacts are related to other accounts").
      found.push({
        child,
        label: worked.get(child) ?? child,
        names: `${CONTACT}.AccountId`,
        naming: (list) =>
          `IsDirect = false AND ContactId IN (SELECT Id FROM ${CONTACT} WHERE AccountId IN (${list}))`,
        how: 'refused',
      });
    }
    const { refusal } = deleteMeets(relationship, object.name);
    if (!refusal) continue;
    const portalUser = object.name === CONTACT && child === PORTAL_USER;
    if (!portalUser && !worked.has(child)) continue;
    const rows = refusal.rows !== undefined ? ` AND ${refusal.rows}` : '';
    found.push({
      child,
      label: worked.get(child) ?? child,
      names: field,
      naming: (list) => `${assertSoqlIdentifier(field)} IN (${list})${rows}`,
      how: portalUser ? 'portalUser' : refusal.how,
    });
  }
  return found;
}

/**
 * Whether records of `child` may keep one of `object`'s from being deleted, as
 * a review says of them ({@link readHolders}): they are deleted before it.
 */
export function mayHoldBack(object: DescribedObject, child: string): boolean {
  return blockingLookups(object, new Map([[child, child]])).some((each) => each.child === child);
}

/** What one record's path names: `Contact.AccountId` of a relation, or a lookup of its own. */
function namedBy(row: unknown, path: string): string | undefined {
  let value: unknown = row;
  for (const step of path.split('.')) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = (value as Record<string, unknown>)[step];
  }
  return typeof value === 'string' ? value : undefined;
}

/** What the org was asked of one lookup. */
interface BlockersRead {
  lookup: BlockingLookup;
  records: number;
  /** The records of the delete they name, by {@link recordKeyOf}: every one, however many name them. */
  holds: Set<string>;
  /** The blockers' Ids: absent past what one read returns. */
  ids?: string[];
}

/** Blockers one read asks for: the most rows a page of the org's answer holds. */
export const HOLDERS_PER_READ = 2_000;

/**
 * Read the records of one lookup that name some of `ids`, those of `gone`
 * left out, and which of `ids` they name.
 *
 * What names more than one read returns is read on, of the records not known
 * to be named yet alone: an account with ten thousand cases costs two reads,
 * and the one beside it with a single case is still told from one with none.
 */
async function readBlockers(
  ask: (soql: string) => Promise<{ totalSize: number; records: unknown[] }>,
  lookup: BlockingLookup,
  ids: readonly string[],
  gone: readonly string[],
): Promise<BlockersRead> {
  const child = assertSoqlIdentifier(lookup.child);
  const goneKeys = new Set(gone.map(recordKeyOf));
  const holds = new Set<string>();
  let blockers: string[] | undefined = [];
  let records = 0;
  for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
    const asked = ids.slice(at, at + RECORDS_PER_CALL);
    const found: string[] = [];
    let paged = false;
    let open = asked;
    let after = '';
    while (open.length > 0) {
      const answer = await ask(
        `SELECT Id, ${lookup.names} FROM ${child} WHERE ${lookup.naming(idLists(open)[0])}${after} ` +
          `ORDER BY Id LIMIT ${HOLDERS_PER_READ}`,
      );
      let last: string | undefined;
      for (const row of answer.records) {
        const id = namedBy(row, 'Id');
        const held = namedBy(row, lookup.names);
        if (id === undefined || held === undefined) throw new Error('A row names no record.');
        last = id;
        if (goneKeys.has(recordKeyOf(id))) continue;
        found.push(id);
        holds.add(recordKeyOf(held));
      }
      const read = answer.records.length;
      if (last === undefined || !(read >= HOLDERS_PER_READ || read < answer.totalSize)) break;
      paged = true;
      open = open.filter((id) => !holds.has(recordKeyOf(id)));
      after = ` AND Id > '${sanitizeSoqlValue(last)}'`;
    }
    if (paged) blockers = undefined;
    blockers?.push(...found);
    records += paged
      ? await countExcept(ask, child, lookup.naming(idLists(asked)[0]), gone)
      : found.length;
  }
  return { lookup, records, holds, ...(blockers ? { ids: blockers } : {}) };
}

/** What holds a delete back, as far as it was read. */
export interface DeleteHolders {
  /** Those the org is sure to refuse a delete for first, then the most records. */
  blocking: RemovalBlocker[];
  /** The records the org is sure to refuse, as things stand, by {@link recordKeyOf}. */
  held: Set<string>;
  /** Labels of the objects that may hold some back, and were not counted. */
  blockingUncounted: string[];
}

/** What a delete meets: what goes along with the records, and what holds some back. */
export interface DeletePlan extends RelatedRecords, Omit<DeleteHolders, 'held'> {
  /** How many of the records the org is sure to refuse, as things stand. */
  heldBack: number;
}

/**
 * The records that keep, or may keep, some of `ids` from being deleted.
 *
 * @param conn - The org.
 * @param object - The describe of the object whose records are deleted.
 * @param ids - The records to delete.
 * @param worked - The objects people work with, by name (`workedObjects`).
 * @param before - Per object, the records the same act deletes before these:
 *   they hold nothing back any more, and are no news.
 */
export async function readHolders(
  conn: Pick<OrgSession, 'query'>,
  object: DescribedObject,
  ids: readonly string[],
  worked: ReadonlyMap<string, string>,
  before: ReadonlyMap<string, readonly string[]> = new Map(),
): Promise<DeleteHolders> {
  const lookups = blockingLookups(object, worked);
  const unread = new Set(lookups.slice(RELATED_COUNT_LIMIT).map(({ label }) => label));
  const ask = askedWithArchived((soql, options) => conn.query(soql, options));

  const reads = await inPool(
    lookups.slice(0, RELATED_COUNT_LIMIT).map((lookup) => async () => {
      try {
        return await readBlockers(ask, lookup, ids, before.get(lookup.child) ?? []);
      } catch {
        // Not taken for none: named with what was not counted.
        unread.add(lookup.label);
        return undefined;
      }
    }),
    RELATED_COUNT_CONCURRENCY,
  );

  const held = new Set<string>();
  const byObject = new Map<string, BlockersRead[]>();
  for (const read of reads) {
    if (read === undefined || read.records === 0) continue;
    if (read.lookup.how !== 'maybe') read.holds.forEach((key) => held.add(key));
    // Two lookups of one object may name the same record, an order's bill-to
    // and ship-to contact: said once, by what the org does of it.
    const key = `${read.lookup.child}\n${read.lookup.how}`;
    byObject.set(key, [...(byObject.get(key) ?? []), read]);
  }
  return {
    blocking: [...byObject.values()]
      .map((same) => blockerOf(same))
      .sort(
        (a, b) =>
          Number(a.how === 'maybe') - Number(b.how === 'maybe') ||
          b.records - a.records ||
          a.label.localeCompare(b.label),
      ),
    held,
    blockingUncounted: [...unread].sort(),
  };
}

/**
 * Plan the delete of `ids`: what the org deletes along with them
 * ({@link countRelated}), leaving out what hangs from a record it is sure to
 * refuse, and the records that keep, or may keep, some of them there
 * ({@link readHolders}, whose parameters these are).
 */
export async function planDelete(
  conn: Pick<OrgSession, 'query'>,
  object: DescribedObject,
  ids: readonly string[],
  worked: ReadonlyMap<string, string>,
  before: ReadonlyMap<string, readonly string[]> = new Map(),
): Promise<DeletePlan> {
  if (ids.length === 0) {
    return { related: [], uncounted: [], blocking: [], heldBack: 0, blockingUncounted: [] };
  }
  const { held, ...holders } = await readHolders(conn, object, ids, worked, before);
  // What hangs from a record the org refuses stays with it.
  const goes = ids.filter((id) => !held.has(recordKeyOf(id)));
  const along = await countRelated(conn, object, goes, worked, before);
  return { ...along, ...holders, heldBack: ids.length - goes.length };
}

/** What a delete's plan says of it, as the page is sent it: what holds nothing back is left out. */
export function deletePlanSaid(
  plan: DeletePlan,
): Pick<
  RemovalPlanObject,
  'related' | 'uncounted' | 'blocking' | 'heldBack' | 'blockingUncounted'
> {
  return {
    related: plan.related,
    uncounted: plan.uncounted,
    ...(plan.blocking.length > 0 ? { blocking: plan.blocking } : {}),
    ...(plan.heldBack > 0 ? { heldBack: plan.heldBack } : {}),
    ...(plan.blockingUncounted.length > 0 ? { blockingUncounted: plan.blockingUncounted } : {}),
  };
}

/** What several lookups of one object read, as one blocker: each record counted once where they were all read. */
function blockerOf(reads: readonly BlockersRead[]): RemovalBlocker {
  const { child, label, how } = reads[0].lookup;
  const read = reads.flatMap((each) => (each.ids ? [each.ids] : []));
  const ids = read.length === reads.length ? [...new Set(read.flat())] : undefined;
  const holds = new Set(reads.flatMap((each) => [...each.holds]));
  // An activated order refuses its own delete, and Salesforce deletes no user.
  const deletable = how === 'refused' || how === 'maybe';
  return {
    objectApiName: child,
    label,
    records: ids ? ids.length : reads.reduce((sum, each) => sum + each.records, 0),
    how,
    holds: holds.size,
    ...(ids && deletable && ids.length <= SUBJECT_SEARCH_LIMIT ? { ids } : {}),
  };
}
