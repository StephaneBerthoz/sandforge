/**
 * Whose are the records that hang from what a reload keeps in place: its
 * loads', deactivated by a reload, or someone's.
 *
 * A reload deactivates the records of an object the configuration declares
 * undeletable, and keeps what they hang from. It told an inactive one of no
 * load by its state alone: a contact a user made by hand and deactivated read
 * as one an earlier reload had. The sas now names those its reloads
 * deactivated (`DeactivatedByReloads`), and what it does not name is counted
 * as someone's; where it cannot name them all, as not told.
 */

import type { FrozenOthersUnderKept } from '@sandforge/shared';
import type { DeactivatedByReloads } from './types.js';

/** A record of a declared object, as read under the record it hangs from. */
export interface DeclaredRecord {
  objectApiName: string;
  /** The first fifteen characters of its Id. */
  key: string;
  /** False when its field says a purge, or someone, deactivated it. */
  active: boolean;
}

/** Counts, per object, the records a purge reads under what it keeps and that no load of the sas holds. */
export class OthersUnderKept {
  /** Each once, whichever of its lookups names a record kept. */
  private readonly found = new Map<string, { objectApiName: string; someones: boolean }>();

  /**
   * @param ofALoad - Whether a load the sas records, or the one under way,
   *   holds the record of this key.
   * @param deactivated - What the sas names of what its reloads deactivated.
   */
  constructor(
    private readonly ofALoad: (key: string) => boolean,
    private readonly deactivated: DeactivatedByReloads,
  ) {}

  /** Take in one record read under a record the purge keeps. */
  see({ objectApiName, key, active }: DeclaredRecord): void {
    if (this.ofALoad(key) || (!active && this.deactivated.keys.has(key))) return;
    this.found.set(key, { objectApiName, someones: active || this.deactivated.whole });
  }

  /** What was found, per object; undefined when every record was the loads' or a reload's. */
  said(): FrozenOthersUnderKept | undefined {
    if (this.found.size === 0) return undefined;
    const others: FrozenOthersUnderKept = { someones: {}, untold: {} };
    for (const { objectApiName, someones } of this.found.values()) {
      const counts = someones ? others.someones : others.untold;
      counts[objectApiName] = (counts[objectApiName] ?? 0) + 1;
    }
    return others;
  }
}

/** What the reload's line, its plan and its report say of them on the command line. */
export function othersUnderKeptLines(others: FrozenOthersUnderKept | undefined): string[] {
  const named = (counts: Readonly<Record<string, number>>): string =>
    Object.entries(counts)
      .map(([objectApiName, count]) => `${objectApiName} (${count})`)
      .join(', ');
  const someones = named(others?.someones ?? {});
  const untold = named(others?.untold ?? {});
  return [
    ...(someones
      ? [`of what hangs from them, written by no load of the sas, someone's: ${someones}`]
      : []),
    ...(untold
      ? [
          `of what hangs from them, inactive and written by no load the sas still names: ${untold} ` +
            '— an earlier reload deactivated them, or someone did: the sas holds loads from ' +
            'before it was recorded',
        ]
      : []),
  ];
}
