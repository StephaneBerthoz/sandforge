/**
 * What the checkpoint holds of the fields a replay links records by, where
 * the replay writes something else: an address made unreachable, a name
 * masked. The other org holds the record a link names under the checkpoint's
 * value (`--link Contact=Email`), and the load looks it up by what it would
 * write: found by none, each contact the org holds was created a second time,
 * and nothing said so.
 *
 * The values stay in memory, beside the dataset and out of it, which holds
 * what the replay writes: the load reads them (`lookupsOf`) and keeps none.
 */

import type { KeyAsHeld } from '../../frozendataset/keyedLookup.js';

/** A record of the replay, by its key. */
interface Keyed {
  referenceId: string;
  fields: Readonly<Record<string, unknown>>;
}

/** The identity keys of a replay's records, as the checkpoint holds them. */
export class KeysAsHeld {
  private readonly held = new Map<string, Record<string, unknown>>();
  private readonly masked = new Map<string, ReadonlySet<string>>();

  /** @param identityKeys - Per object, the fields its records are linked by. */
  constructor(private readonly identityKeys: Readonly<Record<string, readonly string[]>>) {}

  /** Keep the keys of an object's records, nothing of them changed yet. */
  note(objectApiName: string, records: readonly Keyed[]): void {
    const keys = this.identityKeys[objectApiName];
    if (keys === undefined) return;
    for (const { referenceId, fields } of records) {
      this.held.set(referenceId, Object.fromEntries(keys.map((name) => [name, fields[name]])));
    }
  }

  /** The fields of an object the replay masks, or reads for the personal data they hold. */
  masks(objectApiName: string, fields: ReadonlyArray<{ name: string }>): void {
    if (this.identityKeys[objectApiName] === undefined) return;
    this.masked.set(objectApiName, new Set(fields.map(({ name }) => name)));
  }

  /** By key, what the checkpoint holds of each record whose key the replay changed. */
  changedIn(
    objects: ReadonlyArray<{ objectApiName: string; records: readonly Keyed[] }>,
  ): Map<string, KeyAsHeld> {
    const changed = new Map<string, KeyAsHeld>();
    for (const { objectApiName, records } of objects) {
      const masked = this.masked.get(objectApiName);
      for (const { referenceId, fields } of records) {
        const names = Object.entries(this.held.get(referenceId) ?? {}).filter(
          ([name, value]) => value !== undefined && value !== fields[name],
        );
        if (names.length === 0) continue;
        changed.set(referenceId, {
          fields: Object.fromEntries(names),
          masked: names.some(([name]) => masked?.has(name) === true),
        });
      }
    }
    return changed;
  }
}
