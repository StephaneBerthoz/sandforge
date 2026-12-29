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
  /**
   * Set when the platform wrote it with the record it hangs from: a person
   * account's contact, a contact's direct relation to its account.
   */
  ofItsParent?: true;
}

/** Counts, per object, the records a purge reads under what it keeps and that no load of the sas holds. */
export class OthersUnderKept {
  /** Each once, whichever of its lookups names a record kept. */
  private readonly found = new Map<string, { objectApiName: string; someones: boolean }>();
  /** Those the platform wrote with a record a load created, whichever other record they hang from too. */
  private readonly writtenWithOne = new Set<string>();

  /**
   * @param ofALoad - Whether a load the sas records created the record of
   *   this key, or the platform wrote it with one the load created. A record a
   *   load only linked, or the one under way matches, was someone's already.
   * @param deactivated - What the sas names of what its reloads deactivated.
   */
  constructor(
    private readonly ofALoad: (key: string) => boolean,
    private readonly deactivated: DeactivatedByReloads,
  ) {}

  /**
   * Take in one record read under a record the purge keeps. A person
   * account's contact a reload deactivated and that is active was brought
   * back by someone.
   */
  see({ objectApiName, key, active, ofItsParent }: DeclaredRecord): void {
    if (ofItsParent && !(active && this.deactivated.keys.has(key))) {
      this.writtenWithOne.add(key);
      this.found.delete(key);
      return;
    }
    if (this.writtenWithOne.has(key) || this.ofALoad(key)) return;
    if (!active && this.deactivated.keys.has(key)) return;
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
