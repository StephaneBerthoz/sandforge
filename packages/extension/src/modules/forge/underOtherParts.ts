/**
 * What a removal of one part of a run takes from under the records of its
 * other parts someone changed since.
 *
 * A run cut and taken up is removed part by part from the panel, or by the
 * summary of one part. The part taken up removed first, the items it had
 * written went from under an order of the first part a colleague had changed,
 * which that part's own removal then keeps: only the rule was said, never how
 * many. The other part's records are read as its own removal would read them,
 * and what hangs from the changed ones is counted under the objects that go.
 */
import {
  LOCKED_PAST_DRAFT,
  STATUS_LIFECYCLES,
  statusCategories,
} from '../../core/common/platformRecords.js';
import { queryOf } from '../../core/removal/deleteRecords.js';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import {
  relationshipsOf,
  underKeptRead,
  type RecordsOfTheRun,
  type TakenUnderKept,
  type UnderKept,
} from './underKept.js';

/** The records of a run's other parts that rows of the part removed may hang from. */
export interface OtherPartsParents {
  /** Their objects, each with those of the rows that may hang from it: nothing else of the other parts is asked. */
  readonly objects: ReadonlyMap<string, ReadonlySet<string>>;
  /** Those changed since their own part, by object, as the read of the other parts finds them. */
  readonly changed: Map<string, string[]>;
  /** The objects whose changes could not be read: what goes from under them is not counted. */
  readonly unread: Set<string>;
}

/** Of `objects`, those a record of `children` hangs from by a relationship a delete follows or is refused by. */
export async function parentsAmong(
  org: Pick<OrgSession, 'describe'>,
  objects: Iterable<string>,
  children: ReadonlySet<string>,
): Promise<OtherPartsParents> {
  const parents = new Map<string, Set<string>>();
  for (const objectApiName of new Set(objects)) {
    const hanging = await relationshipsOf(org, objectApiName, children);
    if (hanging.length > 0) {
      parents.set(objectApiName, new Set(hanging.map(({ childSObject }) => childSObject)));
    }
  }
  return { objects: parents, changed: new Map(), unread: new Set() };
}

/**
 * The records of the part removed that hang from the changed ones of the
 * others, by object of these. What the platform locks under one past Draft —
 * the items of an activated order — stays with it, and is not among them.
 */
export async function underOtherPartsRead(
  org: Pick<OrgSession, 'query' | 'describe'>,
  { changed }: Pick<OtherPartsParents, 'changed'>,
  run: RecordsOfTheRun,
  stopped: () => boolean,
): Promise<UnderKept> {
  const under = new Map<string, Map<string, string>>();
  for (const [objectApiName, ids] of changed) {
    const locked = new Set((LOCKED_PAST_DRAFT[objectApiName] ?? []).map(({ object }) => object));
    const pastDraft =
      locked.size > 0 && run.objects.some((of) => locked.has(of.objectApiName))
        ? await pastDraftAmong(org, objectApiName, ids)
        : new Set<string>();
    const found = new Map<string, string>();
    for (const [parents, objects] of [
      [ids.filter((id) => !pastDraft.has(id)), run.objects],
      [[...pastDraft], run.objects.filter((of) => !locked.has(of.objectApiName))],
    ] as const) {
      const read = await underKeptRead(
        org,
        new Map([[objectApiName, parents]]),
        { has: (key) => run.has(key), objects },
        stopped,
      );
      for (const [key, object] of read.get(objectApiName) ?? []) found.set(key, object);
    }
    if (found.size > 0) under.set(objectApiName, found);
  }
  return under;
}

/** Of the records of `under`, those `goes` says go, counted by their own object, with what they hang from. */
export function takenUnderOthers(
  under: UnderKept,
  goes: (key: string) => boolean,
): Map<string, TakenUnderKept> {
  const rows = new Map<string, { keys: Set<string>; parents: Set<string> }>();
  for (const [parent, from] of under) {
    for (const [key, object] of from) {
      if (!goes(key)) continue;
      const of = rows.get(object) ?? { keys: new Set<string>(), parents: new Set<string>() };
      of.keys.add(key);
      of.parents.add(parent);
      rows.set(object, of);
    }
  }
  return new Map(
    [...rows].map(([object, { keys, parents }]) => [
      object,
      { count: keys.size, objects: [...parents].sort() },
    ]),
  );
}

/**
 * What is said of the rows whose parents could not be read for a change, by
 * their object: with no count and no word, a reader took none to go.
 */
export function notCountedUnderOthers({
  objects,
  unread,
}: Pick<OtherPartsParents, 'objects' | 'unread'>): Map<string, string[]> {
  const notes = new Map<string, string[]>();
  for (const parent of unread) {
    for (const child of objects.get(parent) ?? []) {
      const note =
        `Not counted: how many of them go from under ${parent} records of another part of the ` +
        'run changed since it, whose changes could not be read.';
      notes.set(child, [...(notes.get(child) ?? []), note]);
    }
  }
  return notes;
}

/** Of `ids`, those whose status is past Draft; none when the org does not say it, as nothing is then known locked. */
async function pastDraftAmong(
  org: Pick<OrgSession, 'query'>,
  objectApiName: string,
  ids: readonly string[],
): Promise<Set<string>> {
  const lifecycle = STATUS_LIFECYCLES[objectApiName];
  const categories = lifecycle ? await statusCategories(queryOf(org), lifecycle) : undefined;
  if (!categories) return new Set();
  try {
    const statuses = new Map(
      (await readRecordsById(org, objectApiName, ['Status'], ids)).map((row) => [
        String(row.Id).slice(0, 15),
        categories.categoryOf.get(String(row.Status)),
      ]),
    );
    return new Set(
      ids.filter((id) => {
        const category = statuses.get(id.slice(0, 15));
        return category !== undefined && category !== 'Draft';
      }),
    );
  } catch {
    return new Set();
  }
}
