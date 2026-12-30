/**
 * Keeps, of the records of a run it writes to again once they are in — a
 * lookup its second pass fills in, the status of an order —, those someone
 * else had changed since it created them.
 *
 * Such a write leaves what they typed in the other fields, and the org then
 * names the run as the last to have modified the record. A removal of the run
 * read it as the run's own, and deleted with the rest the contact whose phone
 * a colleague had just corrected. What the write read of the record right
 * before it went tells them: kept in the journal as each call is about to go,
 * and with the count of who last modified the records of the run
 * (`changedWhileWriting`), which the removal tells a person from the target's
 * automation by.
 *
 * An automation that dates each record anew right after its creation is kept
 * no line of: it changed most of a call's records within seconds, which no
 * person does. A slower one is, record by record, for the removal to read
 * what it changed with the rest it changed.
 */
import type { ForgeChangeBefore, ForgeLastModified } from '@sandforge/shared';
import {
  automationAmong,
  byItsCreator,
  LastModifiedCount,
  lastChangeOf,
  lastModifiedLine,
  REACTS_WITHIN_MS,
  within,
  type LastChange,
} from './changedWhileWriting.js';
import { SAME_SAVE_MS } from './sweepTies.js';

/** A row of the org, read with who created and last modified it. */
type Row = Readonly<Record<string, unknown>>;

/** A record, or a user, by the first fifteen characters of its id. */
const keyOf = (id: string): string => id.slice(0, 15);

/** How far the org's clock is taken to stand behind this machine's at most: a record it dates before is not of the run. */
const CLOCK_BEHIND_MS = 10 * 60_000;

/** The changes a run found before it wrote to a record again, by object and by the key of the record. */
export type ChangesFound = ReadonlyMap<string, ReadonlyMap<string, readonly ForgeChangeBefore[]>>;

/** What keeps the changes {@link ChangedBefore} finds in the journal of a run, a line each time; nothing for a run without one. */
export function linesOf(
  journal: { keepStamps(line: string): void } | undefined,
): (found: ForgeLastModified) => void {
  return (found) => journal?.keepStamps(lastModifiedLine([found]));
}

/** See the module's comment: one for each run. */
export class ChangedBefore {
  private readonly held = new Map<string, Map<string, ForgeChangeBefore[]>>();
  private records = 0;

  /** From when a change is one made since the run began: one dated before holds the date of its source. */
  readonly since: number;

  /**
   * @param startedAt - When the run began, on this machine's clock.
   * @param keep - Told of them at once, before the call goes: writes them down
   *   where the run keeps what it created.
   * @param atMost - How many records are held for the run's result: past
   *   them, they are where `keep` puts them alone, as the ids of the run are.
   * @param withMatched - Whether those of the org's own the run wrote over are
   *   kept too: a removal of it gives them back their values from before.
   */
  constructor(
    startedAt: Date,
    private readonly keep?: (found: ForgeLastModified) => void,
    private readonly atMost = Number.POSITIVE_INFINITY,
    readonly withMatched = false,
  ) {
    this.since = startedAt.getTime() - CLOCK_BEHIND_MS;
  }

  /**
   * Keep those of `rows` someone changed, records of the org's own a key
   * matched, as the run finds them right before it writes to them again:
   * those whose last change since it began is not of `writer`, the user it
   * writes as. They are older than the run: when they were made tells nothing.
   */
  foundMatched(objectApiName: string, rows: readonly Row[], writer: string): void {
    const before = rows.flatMap((row): ForgeChangeBefore[] => {
      const { Id: id, LastModifiedDate: at, LastModifiedById: by } = row;
      if (typeof id !== 'string' || typeof at !== 'string' || typeof by !== 'string') return [];
      return Date.parse(at) >= this.since && keyOf(by) !== keyOf(writer) ? [{ id, at, by }] : [];
    });
    this.note(objectApiName, before);
  }

  /** Keep those of `rows`, the run's own as it finds them right before it writes to them, someone else had changed. */
  found(objectApiName: string, rows: readonly Row[]): void {
    const count = new LastModifiedCount();
    for (const row of rows) count.row(objectApiName, row, this.since);
    const { lastModified } = count.kept;
    if (!lastModified) return;
    const reacting = automationAmong(lastModified, false);
    const before = rows.flatMap((row): ForgeChangeBefore[] => {
      const change = lastChangeOf(row);
      const { Id: id, LastModifiedDate: at, LastModifiedById: by } = row;
      if (typeof id !== 'string' || typeof at !== 'string' || typeof by !== 'string') return [];
      if (!(change.modified >= this.since) || byItsCreator(change)) return [];
      if (within(change, SAME_SAVE_MS)) return [];
      if (within(change, REACTS_WITHIN_MS) && reacting.has(keyOf(by))) return [];
      return [{ id, at, by }];
    });
    this.note(objectApiName, before);
  }

  private note(objectApiName: string, before: ForgeChangeBefore[]): void {
    if (before.length === 0) return;
    this.keep?.({ objectApiName, records: 0, by: [], before });
    this.hold(objectApiName, before);
  }

  private hold(objectApiName: string, before: readonly ForgeChangeBefore[]): void {
    if (this.records > this.atMost) return;
    const held = this.held.get(objectApiName) ?? new Map<string, ForgeChangeBefore[]>();
    this.held.set(objectApiName, held);
    for (const change of before) {
      const known = held.get(keyOf(change.id));
      if (known === undefined) this.records++;
      // Read again for the same call: the same change.
      if (known?.some(({ at, by }) => at === change.at && by === change.by)) continue;
      held.set(keyOf(change.id), [...(known ?? []), change]);
    }
    if (this.records > this.atMost) this.held.clear();
  }

  /** `row`, read once the run has ended, as someone else had left it where the run alone wrote to it since. */
  asFound(objectApiName: string, row: Row): Row {
    const found = this.held
      .get(objectApiName)
      ?.get(keyOf(String(row['Id'])))
      ?.at(-1);
    if (!found || !byItsCreator(lastChangeOf(row))) return row;
    return { ...row, LastModifiedDate: found.at, LastModifiedById: found.by };
  }

  /**
   * `counted`, who last modified the records of the run as it ended, with the
   * changes held: those of whom it tells for the target's automation left
   * out. Of a run that counted nothing, all of them, with no count.
   */
  with(counted: readonly ForgeLastModified[] = []): { lastModified?: ForgeLastModified[] } {
    const automation = automationAmong(counted, true);
    const kept = counted.map((object) => ({ ...object }));
    for (const [objectApiName, records] of this.held) {
      const before = [...records.values()].flat().filter(({ by }) => {
        const of = automation.get(keyOf(by));
        return of !== 'everywhere' && !of?.has(objectApiName);
      });
      if (before.length === 0) continue;
      const known = kept.find((object) => object.objectApiName === objectApiName);
      if (known) known.before = before;
      else kept.push({ objectApiName, records: 0, by: [], before });
    }
    return kept.length > 0 ? { lastModified: kept } : {};
  }
}

/** By object and by the key of the record, the changes `counted` says a run found before it wrote to it again. */
export function changesBefore(counted: readonly ForgeLastModified[] = []): ChangesFound {
  const by = new Map<string, Map<string, ForgeChangeBefore[]>>();
  for (const { objectApiName, before = [] } of counted) {
    if (before.length === 0) continue;
    const records = by.get(objectApiName) ?? new Map<string, ForgeChangeBefore[]>();
    by.set(objectApiName, records);
    for (const change of before) {
      const known = records.get(keyOf(change.id)) ?? [];
      if (known.some(({ at, by: user }) => at === change.at && user === change.by)) continue;
      records.set(keyOf(change.id), [...known, change]);
    }
  }
  return by;
}

/** `change`, a record's as the org says it now, as it was at `before`: created when and by whom it was. */
export function asItWas(change: LastChange | undefined, before: ForgeChangeBefore): LastChange {
  return {
    ...(change?.creator === undefined ? {} : { creator: change.creator }),
    created: change?.created ?? Number.NaN,
    modifier: before.by,
    modified: Date.parse(before.at),
  };
}
