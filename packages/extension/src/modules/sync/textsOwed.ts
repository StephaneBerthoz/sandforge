/**
 * The texts a delta configuration that anonymizes left out of what it wrote,
 * said until a run writes them.
 *
 * A text that may say a name the source did not give is not written
 * (`textsLeftOut`), and the watermark then moves past its record: found
 * unread again at each run, the names are not worth writing every record
 * again (`namesAwaited`). The run that left it out says so. The runs after it
 * read only what changed, found nothing amiss, and ended in success, the
 * target still without the text. It is kept on the object's watermark, and
 * said by each of these runs, a dry run's too, by a schedule, a pipeline step
 * and beside the saved configuration, until the object is read whole with
 * every name given.
 */

import type { SyncDeltaOutcome, SyncTextsOwed } from '@sandforge/shared';
import { logger } from '../../logger.js';
import type { SyncDeltaLoad, SyncDeltaStore, SyncWatermark } from './SyncDelta.js';

/** The orgs of a run. */
type Orgs = Pick<SyncWatermark, 'sourceOrgId' | 'targetOrgId'>;

/**
 * The texts an object is owed once its run is over: those the run read past,
 * and those it left out itself.
 *
 * @param before - What a delta read passed over; none for an object read whole.
 * @param names - The objects whose names left texts out of this run's write.
 * @param at - When the watermark is recorded.
 */
export function textsOwedAfter(
  before: SyncTextsOwed | undefined,
  names: readonly string[],
  at: string,
): SyncTextsOwed | undefined {
  if (names.length === 0) return before;
  return {
    since: before?.since ?? at,
    names: [...new Set([...(before?.names ?? []), ...names])],
  };
}

/** The texts several objects are owed, as one: the earliest date, every name and every object. */
function together(
  objects: ReadonlyArray<{ objectApiName: string; textsOwed?: SyncTextsOwed }>,
): (SyncTextsOwed & { objects: string[] }) | undefined {
  let all: (SyncTextsOwed & { objects: string[] }) | undefined;
  for (const { objectApiName, textsOwed } of objects) {
    if (!textsOwed) continue;
    all = {
      since: all && all.since < textsOwed.since ? all.since : textsOwed.since,
      names: [...new Set([...(all?.names ?? []), ...textsOwed.names])],
      objects: [...(all?.objects ?? []), objectApiName],
    };
  }
  return all;
}

/** The texts a saved configuration owes between its two orgs, for the list of configurations. */
export function textsOwedOf(
  load: SyncDeltaLoad,
  { sourceOrgId, targetOrgId }: Orgs,
): (SyncTextsOwed & { objects: string[] }) | undefined {
  if (load.kind !== 'stored') return undefined;
  return together(
    load.state.entries.filter(
      (entry) => entry.sourceOrgId === sourceOrgId && entry.targetOrgId === targetOrgId,
    ),
  );
}

/**
 * The texts a run, or its simulation, read past, in a sentence with what
 * writes them: for a surface that shows no more of a run than its outcome.
 * Nothing when it read past none.
 */
export function textsOwedSaid(
  objects: ReadonlyArray<{ objectApiName: string; delta?: SyncDeltaOutcome }>,
): string | undefined {
  const owed = together(
    objects.map(({ objectApiName, delta }) => ({ objectApiName, textsOwed: delta?.textsOwed })),
  );
  if (!owed) return undefined;
  const names = owed.names.join(', ');
  return (
    `texts of ${owed.objects.join(', ')} that may say a name of ${names} are not written since ` +
    `${owed.since}, as these names could not be read, and a delta run reads only what changed: ` +
    `give the user read access to ${names}, to their fields and to their records, then have the ` +
    'texts written by a full run: "Run full next time" beside the configuration, or its mode ' +
    'set to full'
  );
}

/**
 * Forget the texts an object is owed, once a run of the configuration set to
 * full wrote every record of it: such a run records no watermark.
 */
export function settleTextsOwed(
  store: Pick<SyncDeltaStore, 'settleTexts'> | undefined,
  config: Orgs & { id: string },
  objectApiName: string,
): void {
  try {
    store?.settleTexts?.(config.id, config, objectApiName);
  } catch (err: unknown) {
    // What the run wrote stands: the next delta run says again what is written.
    logger.warn(`Sync: the texts written could not be noted as such: ${String(err)}`);
  }
}
