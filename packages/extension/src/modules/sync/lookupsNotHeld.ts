/**
 * The records a write's lookups name that the target does not hold, asked of
 * the target before it refuses a row for one.
 *
 * A lookup the run did not settle goes with the id its source holds: the
 * target may hold the same one, a sandbox its source's. Where it does not, it
 * refuses the row (`INVALID_CROSS_REFERENCE_KEY`), and the write sends it
 * again without those lookups (`DataSync.retryRefused`). A simulation, which
 * sends nothing, asks here what the target would refuse; so does a write past
 * the Bulk API threshold, before its first call: into a target whose trigger
 * let fifty rows a call through, 622 rows went as a job, then as twenty-two
 * REST calls, all refused for one lookup, out of the calls the run allows
 * itself for that limit, before any went without it.
 *
 * Kept apart from the orchestrator, so the gate prices these reads by the
 * bound the run holds them to.
 */

import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** An id a lookup holds: 15 or 18 characters. */
const LOOKUP_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** The ids one statement asks the target about. */
const IDS_PER_STATEMENT = 200;

/**
 * The most objects a lookup may name for a run to ask of its ids: each is
 * asked of every one of them. An activity's `WhatId` names forty or more,
 * whose statements would cost more than the refusals they spare.
 */
const OBJECTS_ASKED_OF_A_LOOKUP = 5;

/**
 * The statements a run sends at most to ask of the lookups of `rows` records:
 * as many as the REST calls those records would take. What they do not reach
 * goes as it is, for the target to refuse.
 */
export function lookupStatementsAllowed(rows: number): number {
  return Math.ceil(Math.max(0, rows) / IDS_PER_STATEMENT);
}

/** Of a describe, what tells the lookups and the objects each may name. */
export interface LookupsDescribed {
  references: TargetWriteFields['references'];
  fields?: ReadonlyArray<{ name: string; referenceTo?: readonly string[] }>;
}

/** What {@link lookupsNotHeld} is given. */
export interface LookupsNotHeldInput {
  /** The places, among `payloads`, of the records the write sends. */
  writes: readonly number[];
  payloads: readonly Readonly<Record<string, unknown>>[];
  /** Per place, the lookups the run settled: never asked of, never left out. */
  settled: readonly ReadonlySet<string>[];
  /** The target's describe: which fields are lookups, and the objects each may name. */
  target: LookupsDescribed | null;
  query: (soql: string) => Promise<readonly unknown[]>;
  /**
   * The statements it may send, and then only of lookups that name few
   * objects ({@link OBJECTS_ASKED_OF_A_LOOKUP}). Absent, it asks of them all.
   */
  statements?: number;
  /** The run's cancel: nothing more is asked once it came. */
  signal?: AbortSignal;
}

/** What the target answered of them. */
export interface LookupsNotHeld {
  /**
   * Per place, of a record one of whose lookups names an id the target does
   * not hold, every lookup of it the run did not settle: what
   * `DataSync.retryRefused` sends it again without, the refusal not always
   * naming which one was refused.
   */
  lacking: Map<number, string[]>;
  /** The ids the target said it does not hold, by their first fifteen characters. */
  notHeld: Set<string>;
}

/** A lookup of a row the run did not settle. */
interface Unsettled {
  field: string;
  id: string;
  /** The objects it may name, by name. */
  objects: readonly string[];
}

/** An id by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/**
 * Of the records a write would send, those a lookup the run did not settle
 * names an id the target does not hold. Asked a statement per object the
 * lookups name and two hundred ids, never a row; the lookups with the fewest
 * ids first, and nothing more of a record once one of its lookups is known
 * not held. An id the target was not asked about, or whose read failed, is
 * never said not held: its lookup stays in.
 */
export async function lookupsNotHeld(input: LookupsNotHeldInput): Promise<LookupsNotHeld> {
  const { target, settled, payloads } = input;
  const lacking = new Map<number, string[]>();
  const notHeld = new Set<string>();
  if (!target?.fields || target.references.size === 0) return { lacking, notHeld };
  const named = new Map(target.fields.map(({ name, referenceTo }) => [name, referenceTo ?? []]));
  /** Per row, the lookups the run did not settle. */
  const unsettled = new Map<number, Unsettled[]>();
  /** The ids to ask about, by the objects their lookups may name. */
  const asked = new Map<string, { objects: readonly string[]; ids: Set<string> }>();
  for (const place of input.writes) {
    const ofRow: Unsettled[] = [];
    for (const [field, value] of Object.entries(payloads[place] ?? {})) {
      if (field === 'RecordTypeId' || !target.references.has(field)) continue;
      if (settled[place]?.has(field) || typeof value !== 'string' || !LOOKUP_ID.test(value)) {
        continue;
      }
      const objects = named.get(field) ?? [];
      ofRow.push({ field, id: value, objects });
      if (objects.length === 0) continue;
      if (input.statements !== undefined && objects.length > OBJECTS_ASKED_OF_A_LOOKUP) continue;
      const together = asked.get(objects.join()) ?? { objects, ids: new Set<string>() };
      together.ids.add(value);
      asked.set(objects.join(), together);
    }
    if (ofRow.length > 0) unsettled.set(place, ofRow);
  }

  const held = new Set<string>();
  let left = input.statements ?? Number.POSITIVE_INFINITY;
  const inTurn = [...asked.values()].sort(
    (a, b) => a.ids.size * a.objects.length - b.ids.size * b.objects.length,
  );
  for (const { objects, ids } of inTurn) {
    // Of the rows no lookup of which is known not held yet: the others go
    // without theirs whatever these ids are.
    const still = new Set<string>();
    for (const [place, ofRow] of unsettled) {
      if (lacking.has(place)) continue;
      for (const { id } of ofRow) if (ids.has(id) && !held.has(keyOf(id))) still.add(id);
    }
    const all = [...still];
    for (const [at, list] of idLists(all, IDS_PER_STATEMENT).entries()) {
      if (left < objects.length || input.signal?.aborted) break;
      left -= objects.length;
      let answered = true;
      for (const object of objects) {
        try {
          const found = await input.query(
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
    for (const [place, ofRow] of unsettled) {
      if (lacking.has(place) || !ofRow.some(({ id }) => notHeld.has(keyOf(id)))) continue;
      lacking.set(place, ofRow.map(({ field }) => field).sort());
    }
  }
  return { lacking, notHeld };
}
