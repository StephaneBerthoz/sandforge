/**
 * The lookups of a cycle a Sync run left unset on records it created, owed
 * by the next run of its configuration.
 *
 * An account names its primary contact, the contact its account: the
 * accounts go first without their contact, and the run's pass of the cycle
 * sets it once the contacts are in. A run stopped, or failed, before that
 * pass — or whose pass the target refused — kept the accounts' pairs, so
 * that the next run would not copy them a second time. That next run, an
 * insert, left them as already copied, their contact empty, and said
 * `success`: run between two orgs, an account copied that way never got its
 * primary contact.
 *
 * Each such lookup is now kept with the pair of its record, in the same line
 * of the configuration's store (`SyncIdMap`), as the record that lacks it,
 * the field and the source id of the record it names. An upsert or an update
 * owes nothing: its next run writes the record again, with the copy its
 * pairs name.
 */

import type { PendingLookup } from './DataSync.js';
import type { SyncIdMapStore, SyncLinkPair, SyncOwedLookup } from './SyncIdMap.js';
import type { SyncOperation } from '@sandforge/shared';

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The lookups a run leaves owed, by the record that lacks them, until the
 * pair of that record is noted: the store {@link storeOf} gives writes them
 * in the line of the pair, and forgets them here.
 */
export class LookupsOwedByRun {
  private readonly byRecord = new Map<string, SyncOwedLookup[]>();

  /**
   * Owe `pending`, lookups the run did not set on records an object's write
   * created: an insert's alone, see the module's comment.
   */
  owe(operation: SyncOperation, pending: readonly PendingLookup[]): void {
    if (operation !== 'insert') return;
    for (const { id, field, parent } of pending) {
      const list = this.byRecord.get(idKey(id)) ?? [];
      if (list.some((debt) => debt.field.toLowerCase() === field.toLowerCase())) continue;
      list.push({ target: id, field, parent });
      this.byRecord.set(idKey(id), list);
    }
  }

  /** The lookups owed of the records of `pairs`, given once. */
  private take(pairs: readonly SyncLinkPair[]): SyncOwedLookup[] {
    return pairs.flatMap(([, target]) => {
      const owed = this.byRecord.get(idKey(target)) ?? [];
      this.byRecord.delete(idKey(target));
      return owed;
    });
  }

  /**
   * `store`, each pair of a record the run created that owes lookups noted
   * with them, in one line: see the module's comment.
   */
  storeOf(store: SyncIdMapStore): SyncIdMapStore;
  storeOf(store: SyncIdMapStore | undefined): SyncIdMapStore | undefined;
  storeOf(store: SyncIdMapStore | undefined): SyncIdMapStore | undefined {
    if (!store) return undefined;
    return {
      load: (configId, orgs) => store.load(configId, orgs),
      record: (configId, orgs, objectApiName, pairs, linked, owed) => {
        const carried = linked === true ? [] : this.take(pairs);
        const all = [...(owed ?? []), ...carried];
        return all.length > 0
          ? store.record(configId, orgs, objectApiName, pairs, linked, all)
          : store.record(configId, orgs, objectApiName, pairs, linked);
      },
      ...(store.linked ? { linked: store.linked.bind(store) } : {}),
      ...(store.forget ? { forget: store.forget.bind(store) } : {}),
      ...(store.owed ? { owed: store.owed.bind(store) } : {}),
      ...(store.settleOwed ? { settleOwed: store.settleOwed.bind(store) } : {}),
    };
  }
}
