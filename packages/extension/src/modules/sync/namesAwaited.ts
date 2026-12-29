/**
 * What a delta run that anonymizes does of its watermarks when the source did
 * not give it all the names its texts are read for.
 *
 * A text written without them may hold a real name, and is read again by the
 * next run only if its object's watermark stays where it was. It stays when
 * the failure may pass, a connection dropped or the org's quota spent, and
 * once for an object: found unread again by the next run, or refused to the
 * user for good, the names are not worth writing every record again at every
 * run, over what was changed in the target since. The watermark is recorded,
 * the run is partial, and what it says is how to have the texts written again.
 */

import type { SyncConfig } from '@sandforge/shared';
import { logger } from '../../logger.js';
import type {
  SyncAwaitedNames,
  SyncDeltaLoad,
  SyncDeltaState,
  SyncDeltaStore,
} from './SyncDelta.js';

/** The names one run asked its source for, as far as its watermarks go. */
export interface NamesOfARun {
  /** Whether they were asked for: a run with nothing to write asks for none. */
  readonly namesAsked: boolean;
  /** Whether the source did not give them all. */
  readonly namesMissing: boolean;
  /** Of the objects it did not give those of, those the next run may be given. */
  readonly namesMissedForNow: ReadonlySet<string>;
}

/** Whether two states of a configuration are of runs between the same orgs. */
export function betweenSameOrgs(
  a: Pick<SyncAwaitedNames, 'sourceOrgId' | 'targetOrgId'>,
  b: Pick<SyncAwaitedNames, 'sourceOrgId' | 'targetOrgId'>,
): boolean {
  return a.sourceOrgId === b.sourceOrgId && a.targetOrgId === b.targetOrgId;
}

/** The names a configuration awaits, of each pair of orgs, those an earlier version kept among them. */
export function awaitedNamesOf(
  state: Pick<SyncDeltaState, 'awaitedNames' | 'namesAwaited'>,
): SyncAwaitedNames[] {
  const { awaitedNames = [], namesAwaited } = state;
  const known = !namesAwaited || awaitedNames.some((one) => betweenSameOrgs(one, namesAwaited));
  return known ? awaitedNames : [...awaitedNames, namesAwaited];
}

/** The names a saved delta configuration awaits from run to run: see the module's comment. */
export class NamesAwaited {
  /** The objects the run before this one could not read either, and awaited. */
  private readonly before: ReadonlySet<string>;

  /**
   * @param names - What the run asked its source for.
   * @param stored - What the store holds for the configuration.
   */
  constructor(
    private readonly config: Pick<SyncConfig, 'id' | 'sourceOrgId' | 'targetOrgId'>,
    private readonly names: NamesOfARun,
    private readonly store: Pick<SyncDeltaStore, 'awaitNames'>,
    stored: SyncDeltaLoad,
  ) {
    const awaited = stored.kind === 'stored' ? awaitedNamesOf(stored.state) : [];
    this.before = new Set(awaited.find((one) => betweenSameOrgs(one, config))?.objects);
  }

  /** Whether the watermarks stay where they are, for the next run to read the same records again. */
  get holds(): boolean {
    if (!this.store.awaitNames) return false;
    return [...this.names.namesMissedForNow].some((name) => !this.before.has(name));
  }

  /** What the next run does of the texts written without an object's names. */
  next(objectApiName: string): 'again' | 'changed' {
    return this.holds && this.names.namesMissedForNow.has(objectApiName) ? 'again' : 'changed';
  }

  /**
   * Keep, once the run is over, the objects the next run is awaited to read
   * the names of, or that it read them all.
   *
   * @param stopped - The run was cancelled: it read no more than a part of them.
   */
  keep(stopped: boolean): void {
    if (!this.names.namesAsked) return;
    const { id, sourceOrgId, targetOrgId } = this.config;
    const missed = this.names.namesMissedForNow;
    try {
      if (missed.size > 0) {
        const objects = [...new Set([...this.before, ...missed])];
        this.store.awaitNames?.(id, { sourceOrgId, targetOrgId, objects });
      } else if (!this.names.namesMissing && !stopped) {
        this.store.awaitNames?.(id, { sourceOrgId, targetOrgId, objects: [] });
      }
    } catch (err: unknown) {
      // What the run wrote stands; the next one may read the same records twice.
      logger.warn(`Sync: the objects whose names are awaited could not be kept: ${String(err)}`);
    }
  }
}
