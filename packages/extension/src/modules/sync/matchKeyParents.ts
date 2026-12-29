/**
 * The rows of an upsert matched on a relation whose record the target does
 * not hold: refused, by the run and by its simulation alike.
 *
 * A key may hold a lookup, an account and a last name. Where the run settled
 * it neither at a record it wrote nor at one it found, the row holds the id of
 * the source. The key then finds no record, and the row went as one to
 * create: the target refused it for the id, while the simulation counted it
 * created without its account. Created so, it would be worse: its key names
 * another account the next time, or none, finds no record again, and a second
 * one is created. So the target is asked of those ids before the first row
 * goes, and a row that names one it does not hold is refused, as a row whose
 * key is empty is. An id the target holds, as a sandbox holds those of its
 * source, stays in; so does one it could not be asked of, which it refuses
 * itself if it lacks it: the simulation, which promised those records, and the
 * run say so.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { onOneLine } from '../../core/common/onOneLine.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { LookupsDescribed } from './lookupsNotHeld.js';
import {
  MatchKeyReadCancelled,
  type MatchKeyResolution,
  type ParentsNotAsked,
} from './syncMatchKeys.js';
import type { MatchKeyField } from './targetWriteFields.js';

/** The ids one statement asks the target about. */
const IDS_PER_STATEMENT = 200;

/**
 * The most objects a lookup may name for each to be asked of every id. An
 * activity's `WhatId` names forty or more: the target is asked first which of
 * them the prefix of each id is of.
 */
const OBJECTS_ASKED_OF_EACH_ID = 5;

/** The one lookup of a key the run settles itself, at the target's record type. */
const RECORD_TYPE = 'RecordTypeId';

/**
 * The prefix of a user's id, the same in every org: asked with the others, it
 * tells an answer without a prefix from one that says nothing.
 */
const USER_PREFIX = '005';

/** What tells the rows an upsert would create from those whose parent is missing. */
export interface MatchKeyCreates {
  /** Per row, the lookups the run settled: at a record it wrote or found, or a record type. */
  settled: readonly ReadonlySet<string>[];
  /** The target's describe: the objects each lookup of the key may name. */
  target: LookupsDescribed | null;
}

/** What {@link refuseParentsNotHeld} is given. */
export interface ParentsNotHeldInput extends MatchKeyCreates {
  objectApiName: string;
  fields: readonly MatchKeyField[];
  rows: readonly Readonly<Record<string, unknown>>[];
  /** What the read of the key found of each row. */
  resolution: MatchKeyResolution;
  query: (soql: string) => Promise<readonly unknown[]>;
  /** The run's cancel, asked before each read. */
  cancelled?: () => boolean;
}

/** An id by the characters that name it, in either form. */
const nameOf = (id: string): string => id.slice(0, 15);

/** The lookups of a key, record type aside, with the objects each may name. */
function lookupsOfKey(
  fields: readonly MatchKeyField[],
  target: LookupsDescribed | null,
): Array<{ field: string; objects: readonly string[] }> {
  return fields.flatMap(({ name, kind }) => {
    if (kind !== 'reference' || name === RECORD_TYPE) return [];
    const objects = target?.fields?.find((field) => field.name === name)?.referenceTo ?? [];
    return objects.length > 0 ? [{ field: name, objects }] : [];
  });
}

/**
 * The statements that ask of the parents of `rows` rows of an upsert, as its
 * gate counts them: a statement for two hundred rows and each object a lookup
 * of the key may name; of a lookup that names many, one for the prefixes and
 * one for two hundred rows, which ids of several objects exceed by one each.
 *
 * @param lookups - The lookups the write carries, by the target's names.
 */
export function parentReadsOf(
  rows: number,
  key: readonly string[],
  lookups: ReadonlyArray<{ field: string; referenceTo: readonly string[] }> = [],
): number {
  const named = new Set(key.map((field) => field.toLowerCase()));
  const statements = Math.ceil(Math.max(0, rows) / IDS_PER_STATEMENT);
  if (statements === 0) return 0;
  return lookups
    .filter(({ field }) => field !== RECORD_TYPE && named.has(field.toLowerCase()))
    .reduce(
      (requests, { referenceTo }) =>
        requests +
        (referenceTo.length > OBJECTS_ASKED_OF_EACH_ID
          ? 1 + statements
          : statements * referenceTo.length),
      0,
    );
}

/**
 * The sentence such a row is refused with: the lookup, the object it names
 * when it names one alone, and the two ways out. Never the id.
 *
 * A lookup at the row's own object is set once the object's rows have copies:
 * copied in the same run, the record it names leaves the key empty as written
 * (`MATCH_KEY_EMPTY`), so the External ID is the second way out there.
 */
export function parentNotHeldMessage(
  objectApiName: string,
  fields: readonly MatchKeyField[],
  field: string,
  objects: readonly string[],
): string {
  const [object, ...others] = objects;
  const alone = others.length === 0;
  return (
    `MATCH_KEY_PARENT_NOT_FOUND: its key (${fields.map(({ name }) => name).join(', ')}) names ` +
    `by ${field} a record ${alone ? `of ${object} ` : ''}the target does not hold. Created ` +
    `without its ${field}, no later run would find this ${objectApiName} record by that key, ` +
    'and each would create it again. ' +
    (objects.includes(objectApiName)
      ? `Take ${field} out of the key, or match ${objectApiName} on an External ID field.`
      : `Copy that ${alone ? `${object} ` : ''}record in the same run, or take ${field} out of ` +
        'the key.') +
    ' Not written.'
  );
}

/** What the simulation and the run say of the rows whose parent the target could not be asked about. */
export function parentsNotAskedNotes(
  fields: readonly MatchKeyField[],
  { parentsNotAsked = [] }: Pick<MatchKeyResolution, 'parentsNotAsked'>,
): string[] {
  const key = fields.map(({ name }) => name).join(', ');
  return parentsNotAsked.map(
    ({ field, rows, why }) =>
      `${rows} record(s) hold a key (${key}) whose ${field} names a record the target could not ` +
      `be asked about (${why}): sent as they are, they may be refused for it. Simulate again ` +
      `once the target answers that read, or take ${field} out of the key.`,
  );
}

/**
 * Of the rows the key found no record for, those one of whose lookups names
 * an id the target does not hold, refused; the others as they were, those
 * whose parent it could not be asked about counted.
 *
 * Asked a statement for two hundred ids and each object the lookup may name.
 * Past {@link OBJECTS_ASKED_OF_EACH_ID} of them, the target is asked which
 * object the prefix of each id is of, and each id is asked of that one alone;
 * were that read refused, of every one of them.
 *
 * @throws {@link MatchKeyReadCancelled} when the run's cancel came.
 */
export async function refuseParentsNotHeld(
  input: ParentsNotHeldInput,
): Promise<MatchKeyResolution> {
  const { fields, rows, settled, resolution, objectApiName } = input;
  const lookups = lookupsOfKey(fields, input.target);
  const unfound = resolution.rows.flatMap((row, at) => ('notFound' in row ? [at] : []));
  if (lookups.length === 0 || unfound.length === 0) return resolution;

  let requests = 0;
  const ask = (soql: string): Promise<readonly unknown[]> => {
    if (input.cancelled?.()) throw new MatchKeyReadCancelled(objectApiName);
    requests++;
    return input.query(soql);
  };
  /** The rows refused so far, each with the lookup that names no record. */
  const lacking = new Map<number, { field: string; objects: readonly string[] }>();
  /** The rows a lookup of which names a record the target could not be asked about. */
  const notTold = new Map<number, Pick<ParentsNotAsked, 'field' | 'why'>>();
  for (const { field, objects } of lookups) {
    const ids = new Map<string, string>();
    for (const at of unfound) {
      const id = rows[at]?.[field];
      if (lacking.has(at) || settled[at]?.has(field) || typeof id !== 'string') continue;
      ids.set(nameOf(id), id);
    }
    if (ids.size === 0) continue;
    const { notHeld, notAsked } = await idsNotHeld([...ids.values()], objects, ask);
    for (const at of unfound) {
      const id = rows[at]?.[field];
      if (lacking.has(at) || settled[at]?.has(field) || typeof id !== 'string') continue;
      if (notHeld.has(nameOf(id))) lacking.set(at, { field, objects });
      const why = notAsked.get(nameOf(id));
      if (why !== undefined && !notTold.has(at)) notTold.set(at, { field, why });
    }
  }
  const parentsNotAsked = new Map<string, ParentsNotAsked>();
  for (const [at, { field, why }] of notTold) {
    if (lacking.has(at)) continue;
    const counted = parentsNotAsked.get(field) ?? { field, rows: 0, why };
    parentsNotAsked.set(field, { ...counted, rows: counted.rows + 1 });
  }
  const read = {
    requests: resolution.requests + requests,
    ...(parentsNotAsked.size > 0 ? { parentsNotAsked: [...parentsNotAsked.values()] } : {}),
  };
  if (lacking.size === 0) return { ...resolution, ...read };
  return {
    rows: resolution.rows.map((row, at) => {
      const parent = lacking.get(at);
      if (!parent) return row;
      return {
        refused: 'MATCH_KEY_PARENT_NOT_FOUND',
        message: parentNotHeldMessage(objectApiName, fields, parent.field, parent.objects),
        field: parent.field,
        ...(parent.objects.includes(objectApiName) ? { ofItself: true } : {}),
      };
    }),
    counts: {
      ...resolution.counts,
      notFound: resolution.counts.notFound - lacking.size,
      parentNotFound: lacking.size,
    },
    ...read,
  };
}

/** What the target answered a read with, without the statement it quotes first, with the ids asked. */
const whyNotAsked = (err: unknown): string =>
  onOneLine(
    extractErrorMessage(err).replace(/^([A-Z_]+: )?[\s\S]*ERROR at Row:\d+:Column:\d+\s*/, '$1'),
  );

/**
 * Of `ids`, those no record of `objects` has in the target, and those it could
 * not be asked about with what it answered, by their first fifteen characters.
 */
async function idsNotHeld(
  ids: readonly string[],
  objects: readonly string[],
  ask: (soql: string) => Promise<readonly unknown[]>,
): Promise<{ notHeld: Set<string>; notAsked: Map<string, string> }> {
  const owners =
    objects.length > OBJECTS_ASKED_OF_EACH_ID ? await objectsByPrefix(ids, ask) : undefined;
  /** The ids each set of objects is asked of. */
  const together = new Map<string, { objects: readonly string[]; ids: string[] }>();
  for (const id of ids) {
    const named = owners?.get(id.slice(0, 3)) ?? [];
    const asked = owners ? objects.filter((object) => named.includes(object)) : objects;
    const group = together.get(asked.join()) ?? { objects: asked, ids: [] };
    group.ids.push(id);
    together.set(asked.join(), group);
  }
  const notHeld = new Set<string>();
  const notAsked = new Map<string, string>();
  for (const group of together.values()) {
    for (const [at, list] of idLists(group.ids, IDS_PER_STATEMENT).entries()) {
      const held = new Set<string>();
      let refused: string | undefined;
      for (const object of group.objects) {
        try {
          for (const row of await ask(
            `SELECT Id FROM ${assertSoqlIdentifier(object)} WHERE Id IN (${list})`,
          )) {
            const { Id } = row as { Id?: unknown };
            if (typeof Id === 'string') held.add(nameOf(Id));
          }
        } catch (err: unknown) {
          if (err instanceof MatchKeyReadCancelled) throw err;
          refused ??= whyNotAsked(err);
        }
      }
      const from = at * IDS_PER_STATEMENT;
      for (const id of group.ids.slice(from, from + IDS_PER_STATEMENT)) {
        if (held.has(nameOf(id))) continue;
        // A read the org refused says nothing of the ids: they stay in.
        if (refused === undefined) notHeld.add(nameOf(id));
        else notAsked.set(nameOf(id), refused);
      }
    }
  }
  return { notHeld, notAsked };
}

/**
 * The objects of the target each prefix of `ids` is of, several of them
 * sharing one at times, or undefined when the target would not say. A prefix
 * no object of the target has is one no record of it can be of.
 */
async function objectsByPrefix(
  ids: readonly string[],
  ask: (soql: string) => Promise<readonly unknown[]>,
): Promise<ReadonlyMap<string, readonly string[]> | undefined> {
  const prefixes = [...new Set([USER_PREFIX, ...ids.map((id) => id.slice(0, 3))])];
  const owners = new Map<string, string[]>();
  try {
    for (const list of idLists(prefixes, IDS_PER_STATEMENT)) {
      for (const row of await ask(
        `SELECT QualifiedApiName, KeyPrefix FROM EntityDefinition WHERE KeyPrefix IN (${list})`,
      )) {
        const { QualifiedApiName: object, KeyPrefix: prefix } = row as Record<string, unknown>;
        if (typeof object !== 'string' || typeof prefix !== 'string') continue;
        owners.set(prefix, [...(owners.get(prefix) ?? []), object]);
      }
    }
  } catch (err: unknown) {
    if (err instanceof MatchKeyReadCancelled) throw err;
    return undefined;
  }
  return owners.has(USER_PREFIX) ? owners : undefined;
}
