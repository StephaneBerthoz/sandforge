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
import { deleteMeets, refusedForItself } from '../../core/removal/refusingCascades.js';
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
    const portalUser = object.name === CONTACT && child === PORTAL_USER;
    if (!portalUser && !worked.has(child)) continue;
    // One each: a contact is kept by its draft orders, to delete first, and by
    // its activated ones, to set back to Draft before.
    for (const { how, rows } of deleteMeets(relationship, object.name).refusals) {
      found.push({
        child,
        label: worked.get(child) ?? child,
        names: field,
        naming: (list) =>
          `${assertSoqlIdentifier(field)} IN (${list})${rows !== undefined ? ` AND ${rows}` : ''}`,
        how: portalUser ? 'portalUser' : how,
      });
    }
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
 *
 * @returns What was read, or nothing where a row does not say what it names.
 */
async function readBlockers(
  ask: (soql: string) => Promise<{ totalSize: number; records: unknown[] }>,
  lookup: BlockingLookup,
  ids: readonly string[],
  gone: readonly string[],
): Promise<BlockersRead | undefined> {
  const child = assertSoqlIdentifier(lookup.child);
  const goneKeys = new Set(gone.map(recordKeyOf));
  const columns = [...new Set(['Id', lookup.names])].join(', ');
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
        `SELECT ${columns} FROM ${child} WHERE ${lookup.naming(idLists(open)[0])}${after} ` +
          `ORDER BY Id LIMIT ${HOLDERS_PER_READ}`,
      );
      let last: string | undefined;
      for (const row of answer.records) {
        const id = namedBy(row, 'Id');
        const held = namedBy(row, lookup.names);
        if (id === undefined || held === undefined) return undefined;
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

/** What one act deletes, object after object, as its review reads them in turn. */
export class DeletedBefore {
  /** Per object, the records that go: they hold nothing back any more, and are no news. */
  readonly gone = new Map<string, readonly string[]>();
  /** Per object, those the org refuses, by {@link recordKeyOf}: they keep what they name there. */
  readonly refused = new Map<string, ReadonlySet<string>>();

  /** `ids` of an object planned, those of `held` refused by the org. */
  add(objectApiName: string, ids: readonly string[], held: ReadonlySet<string> = new Set()): void {
    this.gone.set(
      objectApiName,
      ids.filter((id) => !held.has(recordKeyOf(id))),
    );
    this.refused.set(objectApiName, held);
  }
}

/** What holds a delete back, as far as it was read. */
export interface DeleteHolders {
  /** Those the org is sure to refuse a delete for first, then the most records. */
  blocking: RemovalBlocker[];
  /** How many of the records the org is sure to refuse for {@link blocking}. */
  heldBack: number;
  /** How many it refuses for what they are: activated orders, and their products. */
  activated: number;
  /** Labels of the objects that may hold some back, and were not counted. */
  blockingUncounted: string[];
}

/** What a delete meets: what goes along with the records, and what holds some back. */
export type DeletePlan = RelatedRecords & DeleteHolders;

/**
 * The records that keep, or may keep, some of `ids` from being deleted, and
 * those of `ids` the org refuses for what they are themselves.
 *
 * @param conn - The org.
 * @param object - The describe of the object whose records are deleted.
 * @param ids - The records to delete.
 * @param worked - The objects people work with, by name (`workedObjects`).
 * @param before - What the same act deletes before these; `ids` are added to it.
 */
export async function readHolders(
  conn: Pick<OrgSession, 'query'>,
  object: DescribedObject,
  ids: readonly string[],
  worked: ReadonlyMap<string, string>,
  before: DeletedBefore = new DeletedBefore(),
): Promise<DeleteHolders> {
  const itself = refusedForItself(object.name);
  const lookups: BlockingLookup[] = [
    ...(itself !== undefined
      ? [
          {
            child: object.name,
            label: object.label,
            names: 'Id',
            naming: (list: string) => `Id IN (${list}) AND ${itself}`,
            how: 'activated' as const,
          },
        ]
      : []),
    ...blockingLookups(object, worked),
  ];
  const unread = new Set(lookups.slice(RELATED_COUNT_LIMIT).map(({ label }) => label));
  const ask = askedWithArchived((soql, options) => conn.query(soql, options));

  const reads = await inPool(
    lookups.slice(0, RELATED_COUNT_LIMIT).map((lookup) => async () => {
      const read = await readBlockers(ask, lookup, ids, before.gone.get(lookup.child) ?? []).catch(
        () => undefined,
      );
      // Not taken for none: named with what was not counted.
      if (read === undefined) unread.add(lookup.label);
      return read;
    }),
    RELATED_COUNT_CONCURRENCY,
  );

  // The first read is of the records themselves, where some may be refused for what they are.
  const activated = (itself === undefined ? undefined : reads.shift())?.holds ?? new Set<string>();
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
  before.add(object.name, ids, new Set([...held, ...activated]));
  return {
    blocking: [...byObject.values()]
      .map((same) => blockerOf(same, before.refused.get(same[0].lookup.child)))
      .sort(
        (a, b) =>
          Number(a.how === 'maybe') - Number(b.how === 'maybe') ||
          b.records - a.records ||
          a.label.localeCompare(b.label),
      ),
    heldBack: held.size,
    activated: activated.size,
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
  before: DeletedBefore = new DeletedBefore(),
): Promise<DeletePlan> {
  const holders = await readHolders(conn, object, ids, worked, before);
  // What hangs from a record the org refuses stays with it.
  const goes = before.gone.get(object.name) ?? [];
  return { ...(await countRelated(conn, object, goes, worked, before.gone)), ...holders };
}

/** What a delete's plan says of it, as the page is sent it: what holds nothing back is left out. */
export function deletePlanSaid(
  plan: DeletePlan,
): Pick<RemovalPlanObject, 'related' | 'uncounted' | keyof HoldersSaid> {
  return { related: plan.related, uncounted: plan.uncounted, ...holdersSaid(plan) };
}

/** What holds a delete back, as a plan and `--json` say it. */
export type HoldersSaid = Pick<
  RemovalPlanObject,
  'blocking' | 'heldBack' | 'activated' | 'blockingUncounted'
>;

/** What holds a delete back, without what holds nothing. */
export function holdersSaid(holders: DeleteHolders): HoldersSaid {
  return {
    ...(holders.blocking.length > 0 ? { blocking: holders.blocking } : {}),
    ...(holders.heldBack > 0 ? { heldBack: holders.heldBack } : {}),
    ...(holders.activated > 0 ? { activated: holders.activated } : {}),
    ...(holders.blockingUncounted.length > 0
      ? { blockingUncounted: holders.blockingUncounted }
      : {}),
  };
}

/**
 * What several lookups of one object read, as one blocker: each record counted
 * once where they were all read.
 *
 * @param refused - Those of the object the same act names, and the org refuses too.
 */
function blockerOf(
  reads: readonly BlockersRead[],
  refused: ReadonlySet<string> = new Set(),
): RemovalBlocker {
  const { child, label, how } = reads[0].lookup;
  const read = reads.flatMap((each) => (each.ids ? [each.ids] : []));
  const ids = read.length === reads.length ? [...new Set(read.flat())] : undefined;
  const holds = new Set(reads.flatMap((each) => [...each.holds]));
  // An activated order refuses its own delete, and Salesforce deletes no user.
  const deletable = how === 'refused' || how === 'maybe';
  // One the act names already, and the org refuses, is not to be named again.
  const others = deletable ? (ids ?? []).filter((id) => !refused.has(recordKeyOf(id))) : [];
  const refusedToo = deletable ? (ids?.length ?? 0) - others.length : 0;
  return {
    objectApiName: child,
    label,
    records: ids ? ids.length : reads.reduce((sum, each) => sum + each.records, 0),
    how,
    holds: holds.size,
    ...(refusedToo > 0 ? { refusedToo } : {}),
    ...(others.length > 0 && others.length <= SUBJECT_SEARCH_LIMIT ? { ids: others } : {}),
  };
}
