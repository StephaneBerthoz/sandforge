/**
 * The records a write's lookups name that the target does not hold, asked of
 * the target before it refuses a row for one — or takes it.
 *
 * A lookup the run did not settle goes with the id its source holds: the
 * target may hold the same one, a sandbox its source's. Where it does not, it
 * refuses the row (`INVALID_CROSS_REFERENCE_KEY`), and the write sends it
 * again without those lookups (`DataSync.retryRefused`). But not of every
 * lookup: it takes the task an email names whatever it is, and then lets
 * nobody delete that email, nor the case and the account it hangs from
 * (`leftOutUnlessHeld`). So a write asks here, before its first call, which
 * ids the target does not hold, and goes without the lookups at them; so does
 * a simulation, which sends nothing. It spares refused calls too: into a
 * target whose trigger let fifty rows a call through, 622 rows went as a job,
 * then as twenty-two REST calls, all refused for one lookup, before any went
 * without it.
 *
 * Kept apart from the orchestrator, so the gate prices these reads by the
 * bound the run holds them to.
 */

import { EMAIL_TASK_FIELD } from '../../core/common/emailTasks.js';
import { mayNeedKeyPrefixes, objectsNamedBy } from '../../core/common/keyPrefixes.js';
import { leftOutUnlessHeld, takesLookupsUnchecked } from '../../core/common/lookupsTaken.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { askedWithArchived } from '../dataops/archivedActivities.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** An id a lookup holds: 15 or 18 characters. */
const LOOKUP_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** The ids one statement asks the target about. */
const IDS_PER_STATEMENT = 200;

/**
 * Of a lookup that may name many objects, those the ids of one write are
 * counted to be of, and the most an id is asked of when nothing tells which.
 */
const OBJECTS_OF_A_LOOKUP = 5;

/** The lookups of an object, by how many objects each may name, as {@link lookupStatementsAllowed} counts them. */
export function lookupsCounted(
  lookups: ReadonlyArray<{ referenceTo: readonly string[] }> = [],
): number[] {
  return lookups.map(({ referenceTo }) => referenceTo.length);
}

/** What the gate is told of the lookups the write of an object carries (`SyncCountedObject`). */
export function lookupsToCount(lookups?: ReadonlyArray<{ referenceTo: readonly string[] }>): {
  lookupsAsked: number[];
  keyPrefixesAsked?: true;
} {
  const asksPrefixes = lookups?.some(({ referenceTo }) => mayNeedKeyPrefixes(referenceTo));
  return {
    lookupsAsked: lookupsCounted(lookups),
    ...(asksPrefixes ? { keyPrefixesAsked: true } : {}),
  };
}

/**
 * The statements a run sends at most to ask of the lookups of `rows` records
 * of an object ({@link lookupsCounted}): as many as the REST calls those
 * records would take, and one an object of each lookup at the least. What they
 * do not reach goes as it is, for the target to refuse. Of an object whose
 * lookups the target takes whatever they name, each is asked of every record,
 * and one that may name many objects may name another in each: what they do
 * not reach stays out.
 */
export function lookupStatementsAllowed(
  rows: number,
  lookups: readonly number[],
  objectApiName: string,
): number {
  const calls = Math.ceil(Math.max(0, rows) / IDS_PER_STATEMENT);
  const unchecked = takesLookupsUnchecked(objectApiName);
  const most = unchecked ? rows : OBJECTS_OF_A_LOOKUP;
  const objects = lookups.reduce((sum, count) => sum + Math.min(most, count), 0);
  if (calls === 0 || objects === 0) return 0;
  return unchecked ? (calls - 1) * lookups.length + objects : Math.max(calls, objects);
}

/** Of a describe, what tells the lookups and the objects each may name. */
export interface LookupsDescribed {
  references: TargetWriteFields['references'];
  fields?: ReadonlyArray<{ name: string; referenceTo?: readonly string[] }>;
  keyPrefixes?: TargetWriteFields['keyPrefixes'];
}

/** What {@link lookupsNotHeld} is given. */
export interface LookupsNotHeldInput {
  /** The object written: which of its lookups go only once the target said it holds what they name. */
  objectApiName?: string;
  /** The places, among `payloads`, of the records the write sends. */
  writes: readonly number[];
  payloads: readonly Readonly<Record<string, unknown>>[];
  /**
   * Per place, the lookups the run settled: neither asked of nor left out,
   * but the task of an email where `copies` is set.
   */
  settled: readonly ReadonlySet<string>[];
  /** The target's describe: which fields are lookups, and the objects each may name. */
  target: LookupsDescribed | null;
  /** Absent, the target answers of nothing. */
  query?: (soql: string, options?: { scanAll?: boolean }) => Promise<readonly unknown[]>;
  /** Set for a run, which sends as many statements at most as {@link lookupStatementsAllowed}. */
  bounded?: true;
  /**
   * Set where the lookups settled hold ids of the target: the copy an earlier
   * run made of an email's task may have been deleted there since, which the
   * target does not say either.
   */
  copies?: true;
  /** The run's cancel: nothing more is asked once it came. */
  signal?: AbortSignal;
}

/** What the target answered of them. */
export interface LookupsNotHeld {
  /**
   * Per place, of a record one of whose lookups names an id the target does
   * not hold, those lookups: what it goes without. With them those the target
   * would take whatever they name, unless it said it holds the record.
   */
  lacking: Map<number, string[]>;
  /** The ids the target said it does not hold, by their first fifteen characters. */
  notHeld: Set<string>;
}

/** What asks the target of the lookups of the rows a write is about to send. */
export type AsksLookupsNotHeld = (
  input: Pick<LookupsNotHeldInput, 'objectApiName' | 'writes' | 'payloads' | 'settled' | 'target'>,
) => Promise<LookupsNotHeld>;

/**
 * What a write that leaves its lookups to the target's refusals asks all the
 * same: of the objects whose lookups the target takes whatever they name.
 */
export function askedOfTheUnchecked(
  query: NonNullable<LookupsNotHeldInput['query']>,
): AsksLookupsNotHeld {
  return (input) =>
    takesLookupsUnchecked(input.objectApiName ?? '')
      ? lookupsNotHeld({ ...input, query })
      : Promise.resolve({ lacking: new Map(), notHeld: new Set() });
}

/** A lookup of a row, asked of the target. */
interface Asked {
  field: string;
  id: string;
  /** Whether it stays in where the target did not answer of it. */
  kept: boolean;
}

/** The ids to ask of the same objects. */
interface AskedTogether {
  objects: readonly string[];
  ids: Set<string>;
  /** Whether one of them stays out unless the target answers of it: asked first. */
  first: boolean;
}

/** An id by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/**
 * Of the records a write would send, the lookups that name an id the target
 * does not hold. Asked a statement per object and two hundred ids, never a
 * row: of a lookup that may name several objects, the one the id is of
 * (`objectsNamedBy`), a custom one told by the key prefixes of the target. An
 * id the target was not asked about, or whose read failed, is never said not
 * held: its lookup stays in, but one the target would take whatever it names.
 */
export async function lookupsNotHeld(input: LookupsNotHeldInput): Promise<LookupsNotHeld> {
  const { target, settled, payloads, objectApiName = '' } = input;
  const lacking = new Map<number, string[]>();
  const notHeld = new Set<string>();
  if (!target?.fields || target.references.size === 0) return { lacking, notHeld };
  const named = new Map(target.fields.map(({ name, referenceTo }) => [name, referenceTo ?? []]));
  /** Per row, the lookups asked about. */
  const askedOf = new Map<number, Asked[]>();
  /** The ids to ask about, by the objects they may be of. */
  const together = new Map<string, AskedTogether>();
  const lookups = new Map<string, { referenceTo: readonly string[] }>();
  /** The target's key prefixes, read for the first id the standard ones do not tell. */
  let prefixes: ReadonlyMap<string, string> | undefined;
  for (const place of input.writes) {
    const ofRow: Asked[] = [];
    for (const [field, value] of Object.entries(payloads[place] ?? {})) {
      if (field === 'RecordTypeId' || !target.references.has(field)) continue;
      if (typeof value !== 'string' || !LOOKUP_ID.test(value)) continue;
      const own = settled[place]?.has(field) === true;
      if (own && !(input.copies && field === EMAIL_TASK_FIELD)) continue;
      const first = leftOutUnlessHeld(objectApiName, field);
      if (own && !first) continue;
      ofRow.push({ field, id: value, kept: own || !first });
      const mayName = named.get(field) ?? [];
      lookups.set(field, { referenceTo: mayName });
      let objects = objectsNamedBy(value, mayName, prefixes);
      if (objects.length > 1 && prefixes === undefined) {
        prefixes = (await target.keyPrefixes?.()) ?? new Map<string, string>();
        objects = objectsNamedBy(value, mayName, prefixes);
      }
      if (objects.length === 0) {
        // Of an object the lookup does not name there: the target holds none.
        if (mayName.length > 0) notHeld.add(keyOf(value));
        continue;
      }
      // Of one of too many to ask each for it.
      if (objects.length > OBJECTS_OF_A_LOOKUP) continue;
      const asked = together.get(objects.join()) ?? { objects, ids: new Set<string>(), first };
      asked.ids.add(value);
      asked.first ||= first;
      together.set(objects.join(), asked);
    }
    if (ofRow.length > 0) askedOf.set(place, ofRow);
  }

  const held = new Set<string>();
  const query = input.query && askedWithArchived(input.query);
  let left = input.bounded
    ? lookupStatementsAllowed(
        input.writes.length,
        lookupsCounted([...lookups.values()]),
        objectApiName,
      )
    : Number.POSITIVE_INFINITY;
  const cost = ({ ids, objects }: AskedTogether): number => ids.size * objects.length;
  const inTurn = [...together.values()].sort(
    (a, b) => Number(b.first) - Number(a.first) || cost(a) - cost(b),
  );
  for (const { objects, ids } of query ? inTurn : []) {
    const all = [...ids];
    for (const [at, list] of idLists(all, IDS_PER_STATEMENT).entries()) {
      if (left < objects.length || input.signal?.aborted) break;
      left -= objects.length;
      let answered = true;
      for (const object of objects) {
        try {
          const found = await query!(
            `SELECT Id FROM ${assertSoqlIdentifier(object)} WHERE Id IN (${list})`,
          );
          for (const row of found) {
            const id = (row as { Id?: unknown }).Id;
            if (typeof id === 'string') held.add(keyOf(id));
          }
        } catch {
          answered = false;
        }
      }
      if (!answered) continue;
      const from = at * IDS_PER_STATEMENT;
      for (const id of all.slice(from, from + IDS_PER_STATEMENT)) {
        if (!held.has(keyOf(id))) notHeld.add(keyOf(id));
      }
    }
  }
  for (const [place, ofRow] of askedOf) {
    const without = ofRow.filter(
      ({ id, kept }) => notHeld.has(keyOf(id)) || (!kept && !held.has(keyOf(id))),
    );
    if (without.length > 0) lacking.set(place, without.map(({ field }) => field).sort());
  }
  return { lacking, notHeld };
}
