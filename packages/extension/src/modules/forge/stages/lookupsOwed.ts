/**
 * The lookups a run could not set and still owes.
 *
 * The second pass of a clone sets the lookups its inserts left empty. The
 * network may break the call that carries some each time it goes, and a record
 * may stay locked through every send: the target refused none of them, and
 * they can be set later. Counted with those it refused, they were left empty
 * for good: the run ended naming no record, and its journal, which held them
 * all, was refused to `--resume` as one with nothing to take up.
 */
import type { ForgeLookupsOwed } from '@sandforge/shared';
import type { PendingFkUpdate } from './BatchWriter.js';

/** The record of the target an owed lookup is to name; none while the run has written none for it. */
export function recordToName(
  { sourceRefId, asRead }: Pick<PendingFkUpdate, 'sourceRefId' | 'asRead'>,
  remapper: { get(sourceId: string): string | undefined },
): string | undefined {
  return asRead ? sourceRefId : remapper.get(sourceRefId);
}

/** The records a run names of one lookup it owes. */
export const RECORDS_NAMED = 20;

/** The lookups owed, counted by object and field, the first records of each named. */
export class LookupsOwed {
  private readonly byField = new Map<string, ForgeLookupsOwed>();
  /** How many are owed. */
  count = 0;

  /** Owe every lookup the update of a record of `objectApiName` carries. */
  add(objectApiName: string, update: Readonly<Record<string, unknown>>): void {
    for (const field of Object.keys(update)) {
      if (field === 'Id') continue;
      this.addAll({ objectApiName, field, count: 1, recordIds: [String(update['Id'])] });
    }
  }

  /** Owe those of `owed` too. */
  addAll({ objectApiName, field, count, recordIds }: ForgeLookupsOwed): void {
    const key = `${objectApiName}.${field}`;
    const of = this.byField.get(key) ?? { objectApiName, field, count: 0, recordIds: [] };
    this.byField.set(key, of);
    of.count += count;
    this.count += count;
    of.recordIds.push(...recordIds.slice(0, RECORDS_NAMED - of.recordIds.length));
  }

  /** What is owed, a lookup each, in the order first owed. */
  list(): ForgeLookupsOwed[] {
    return [...this.byField.values()];
  }
}

/** The lookups, or the fields, the reports of a run name under `kind`, added up. */
function namedIn<K extends 'lookupsOwed' | 'lookupsSetSince' | 'valuesSetSince'>(
  kind: K,
  reports: ReadonlyArray<Partial<Record<K, readonly ForgeLookupsOwed[]>>> | undefined,
): ForgeLookupsOwed[] {
  const named = new LookupsOwed();
  for (const report of reports ?? []) report[kind]?.forEach((one) => named.addAll(one));
  return named.list();
}

/** The lookups the reports of a run say it owes, added up. */
export function lookupsOwedIn(
  reports: ReadonlyArray<{ lookupsOwed?: readonly ForgeLookupsOwed[] }> | undefined,
): ForgeLookupsOwed[] {
  return namedIn('lookupsOwed', reports);
}

/** The lookups the reports of a run say someone set since a part of it left them owed, added up. */
export function lookupsSetSinceIn(
  reports: ReadonlyArray<{ lookupsSetSince?: readonly ForgeLookupsOwed[] }> | undefined,
): ForgeLookupsOwed[] {
  return namedIn('lookupsSetSince', reports);
}

/** The fields that are no lookup the reports of a run say someone set since it wrote their record, added up. */
export function valuesSetSinceIn(
  reports: ReadonlyArray<{ valuesSetSince?: readonly ForgeLookupsOwed[] }> | undefined,
): ForgeLookupsOwed[] {
  return namedIn('valuesSetSince', reports);
}

/** The records a lookup is owed on, in words: their ids, and how many more there are. */
export function recordsOwing({ count, recordIds }: ForgeLookupsOwed): string {
  const more = count - recordIds.length;
  return `${recordIds.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
}
