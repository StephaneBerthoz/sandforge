/**
 * The parents a run may still copy once its rows are read, with "Auto-fetch
 * parents" (`--expand-orphans`): those a row cannot be written without and
 * the run does not hold (`OrphanExpander`).
 *
 * They go in as the object of the row is written, past the gate that asks
 * about what the target runs. Told only of the rows in hand, that gate let a
 * retry of the contacts through, and the accounts it then copied started the
 * target's flows with nobody asked.
 */

import { ACCOUNT, CONTACT, PERSON_ACCOUNT_FLAG } from '../../../core/common/platformRecords.js';
import { isExcludedFromCopy } from '../excludedObjects.js';
import { PLATFORM_PAIRS } from '../sample/sampleFit.js';

/** What a lookup says of itself in a describe. */
export interface LookupField {
  name: string;
  isReference: boolean;
  nillable?: boolean;
  referenceTo?: readonly string[];
}

/** The object among those given that the record of `id` is of, as the run tells it by the id's prefix. */
export type ObjectOfId = (id: string, candidates: readonly string[]) => Promise<string | undefined>;

/**
 * The lookups of an object through which a missing parent is copied: those a
 * row may not leave empty, and is written with. Copied for one the user left
 * out of the write (`leftOut`), the parent went in and no row named it.
 */
export function lookupsFetchedThrough<F extends LookupField>(
  fields: readonly F[],
  leftOut: readonly string[] = [],
): F[] {
  return fields.filter(
    (f) =>
      f.isReference &&
      f.nillable === false &&
      f.name !== 'RecordTypeId' &&
      !leftOut.includes(f.name),
  );
}

/** The objects of `field` a copy writes: see {@link isExcludedFromCopy}. */
function objectsCopied(field: LookupField): string[] {
  return (field.referenceTo ?? []).filter((target) => !isExcludedFromCopy(target));
}

/**
 * The object of the record `id` names through `field` of `objectApiName`,
 * when it is one a missing parent is copied of: not the object itself, and
 * not one no copy writes — User, RecordType, Group, the job and log tables,
 * the history, feed, share and change-event variants, which would only burn
 * calls and fill the error report. The list is discovery's, so the two
 * cannot drift.
 *
 * A lookup that can point at several objects names none of them: the parent's
 * object is the one its id's key prefix stands for, as the run tells it
 * (`objectOf`). Fetched from the first object the lookup named, the parent of
 * a feed item was looked for among the accounts whatever it was — a real org
 * describes `ParentId` with 216 objects, the account first — and one of any
 * other object could not be found there. Nothing when the run cannot tell.
 */
export async function objectFetchedFor(
  objectApiName: string,
  field: LookupField,
  id: string,
  objectOf: ObjectOfId | undefined,
): Promise<string | undefined> {
  const copied = objectsCopied(field);
  let object: string | undefined;
  if ((field.referenceTo ?? []).length === 1) object = copied[0];
  else if (copied.length > 0) object = await objectOf?.(id, copied);
  return object === objectApiName ? undefined : object;
}

/** What an object at the gate says of its rows: those in hand, or their count. */
interface ObjectAtTheGate {
  objectApiName: string;
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
  counted?: { rows: number };
}

/** The parents an object's write may still copy, as its gate is told them. */
export interface ParentsAtTheGate {
  /** Their objects, and those the platform writes with them. */
  mayFetch?: readonly string[];
  /** How many, at most: each counted with the first object whose rows name it. */
  parents?: number;
  /**
   * Of rows in hand, those of them the run copies, by object, each once and
   * within the most it copies (`maxOrphanParentExpansions`): at most, one the
   * target refuses or holds already not being created.
   */
  missingParents?: ReadonlyArray<{ objectApiName: string; rows: number }>;
}

/** What the run knows as its gate is asked. */
export interface ParentsOfARun {
  sourceOrgId: string;
  config: {
    expandOrphanParents: boolean;
    maxOrphanParentExpansions: number;
    /** The fields the user left out of the write, by object. */
    fieldExclusions?: Readonly<Record<string, readonly string[]>>;
  };
  /** The records the target holds of the source's, by their source ids. */
  remapper: { get(sourceId: string): string | undefined };
  /** The rows left to the platform, which nothing is copied for. */
  leftToThePlatform: { has(sourceId: string): boolean };
}

/**
 * `objects`, each whose rows may make the run copy a parent it does not hold
 * told of the objects of those parents (`mayFetch`), for its gate to ask of
 * them what it asks of the rows, and of how many they are at most (`parents`),
 * for it to price their writes, and of how many of each object the run copies
 * (`missingParents`), for it to count them with the records it writes.
 * Nothing is told of a run that copies none.
 *
 * Of rows in hand, a parent among them, or that the target holds already, is
 * not fetched. One its own object's write then loses is not either, and its
 * child is held back (`rowsThatNeedOne`) — but for rows an upsert may find in
 * the target, which go: it is tried again for them, and its object is the
 * gate's already. Of an object counted rather than read, any row may name
 * one the run does not hold: every object its lookups name is told. So is
 * what the platform may write with such a parent: the contact of a person
 * account, and {@link PLATFORM_PAIRS}. An object whose describe cannot be read
 * is told of none: its write says so itself.
 */
export async function withParentsFetched<O extends ObjectAtTheGate>(
  objects: readonly O[],
  run: ParentsOfARun,
  describe: (orgId: string, objectApiName: string) => Promise<readonly LookupField[]>,
  objectOf: ObjectOfId,
): Promise<ReadonlyArray<O & ParentsAtTheGate>> {
  if (!run.config.expandOrphanParents) return objects;
  const atTheGate = new Set(objects.map((object) => object.objectApiName));
  // Through a lookup that names several objects, a row whose parent is of one
  // of the run's own is held back, not its parent copied.
  const heldBack = (field: LookupField, parent: string): boolean =>
    (field.referenceTo ?? []).length > 1 && atTheGate.has(parent);
  const inHand = new Set(objects.flatMap(({ rows }) => rows.map((row) => row['Id'])));
  const held = (id: string): boolean =>
    inHand.has(id) || run.remapper.get(id) !== undefined || run.leftToThePlatform.has(id);
  const describeInSource = (objectApiName: string): Promise<readonly LookupField[]> =>
    describe(run.sourceOrgId, objectApiName).catch(() => []);
  const told: Array<O & ParentsAtTheGate> = [];
  /** The missing parents told of an object already. */
  const missing = new Set<string>();
  /** What is left of the most the run copies. */
  let left = run.config.maxOrphanParentExpansions;
  for (const object of objects) {
    const { objectApiName, rows, counted } = object;
    const fetched = new Set<string>();
    const copied = new Map<string, number>();
    const before = missing.size;
    if (counted ? counted.rows > 0 : rows.length > 0) {
      const leftOut = run.config.fieldExclusions?.[objectApiName];
      for (const field of lookupsFetchedThrough(await describeInSource(objectApiName), leftOut)) {
        if (counted) {
          objectsCopied(field)
            .filter((name) => !heldBack(field, name))
            .forEach((name) => fetched.add(name));
          continue;
        }
        const named = new Set(rows.map((row) => row[field.name]));
        for (const id of named) {
          if (typeof id !== 'string' || id === '' || held(id)) continue;
          const name = await objectFetchedFor(objectApiName, field, id, objectOf);
          if (name === undefined || heldBack(field, name)) continue;
          fetched.add(name);
          if (!missing.has(id) && left > 0) {
            left--;
            copied.set(name, (copied.get(name) ?? 0) + 1);
          }
          missing.add(id);
        }
      }
    }
    fetched.delete(objectApiName);
    if (
      fetched.has(ACCOUNT) &&
      (await describeInSource(ACCOUNT)).some((f) => f.name === PERSON_ACCOUNT_FLAG)
    ) {
      fetched.add(CONTACT);
    }
    for (const pair of PLATFORM_PAIRS) {
      if (fetched.has(pair.objectApiName)) fetched.add(pair.writes);
    }
    if (fetched.size === 0) {
      told.push(object);
      continue;
    }
    told.push({
      ...object,
      mayFetch: [...fetched],
      parents: counted ? counted.rows : missing.size - before,
      ...(copied.size > 0
        ? {
            missingParents: [...copied].map(([name, most]) => ({
              objectApiName: name,
              rows: most,
            })),
          }
        : {}),
    });
  }
  return told;
}
