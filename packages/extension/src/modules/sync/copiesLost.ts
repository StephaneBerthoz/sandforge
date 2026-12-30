/**
 * Of the records a Real-Time session would create, those a run of Sync copied
 * to the same target and whose copy no longer holds the key the session looks
 * by: written, each was a second record (`EarlierKeys.lostAmong`).
 *
 * A session lasts for hours, and a run may copy records while it goes on: read
 * once, with the first record the session created, the runs kept later were not
 * known and what they copied was written a second time. Read again for every
 * batch, half a million records of earlier runs took more than a second each
 * time. So the runs' files are read again when one was added or went on since,
 * or when a run wrote the key with values of its own; nothing is held between
 * two batches but the names of the objects none did it to.
 */

import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { EarlierKeys, type EarlierKeysReads } from './earlierKeys.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Readonly<Record<string, unknown>>;

/** What a session asks of the runs kept, batch after batch. */
export class CopiesLost {
  /** What the runs' files were at the last batch. */
  private stamp: string | undefined;
  /** The objects whose key no run kept then wrote with values of its own. */
  private readonly untouched = new Set<string>();

  /**
   * @param config - The source the session reads.
   * @param stampOf - What the runs' files are now, without reading them: the
   *   same as long as none is added, goes on or is removed
   *   (`SyncRunCreations.stamp`).
   */
  constructor(
    private readonly config: Pick<SyncConfig, 'id' | 'sourceOrgId'>,
    private readonly reads: EarlierKeysReads,
    private readonly stampOf: () => Promise<string>,
  ) {}

  /**
   * The source ids of the records left unwritten.
   *
   * @param records - What each would write, under its source id (`Id`).
   * @param describe - The target's describe of the object, asked for once at most.
   */
  async among(
    object: SyncObjectConfig,
    records: readonly Row[],
    describe: () => Promise<TargetWriteFields | null | undefined>,
  ): Promise<ReadonlySet<string>> {
    const { objectApiName } = object;
    // Taken before the files are read: one that goes on meanwhile is read again.
    const stamp = await this.stampOf().catch(() => undefined);
    if (stamp === undefined || stamp !== this.stamp) this.untouched.clear();
    this.stamp = stamp;
    if (this.untouched.has(objectApiName)) return new Set();

    let described: ReturnType<typeof describe> | undefined;
    let undescribed = false;
    const once = (): ReturnType<typeof describe> =>
      (described ??= describe().then(
        (target) => {
          undescribed = !target;
          return target;
        },
        () => {
          undescribed = true;
          return undefined;
        },
      ));
    const keys = new EarlierKeys(this.config, this.reads);
    if (!(await keys.rewroteKeyOf(object, once))) {
      // Not when the target did not say which fields are emails and phone
      // numbers, nor when another batch has seen the files change since.
      const known = stamp !== undefined && stamp === this.stamp && !undescribed;
      if (known) this.untouched.add(objectApiName);
      return new Set();
    }
    const lost = await keys.lostAmong(object, records, records, once);
    return new Set(
      records.flatMap(({ Id: id }) =>
        typeof id === 'string' && lost.has(id.slice(0, 15)) ? [id] : [],
      ),
    );
  }
}
