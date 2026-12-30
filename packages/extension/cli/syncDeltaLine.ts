/**
 * The line `sandforge sync` prints of how it read an object of a delta
 * configuration, in a run and in a dry run alike.
 */

import type { SyncDeltaOutcome } from '@sandforge/shared';

/**
 * How an object of a delta configuration was read, as the line the command
 * prints: from the point the read started at, and the watermark when that
 * point is earlier. It said the watermark alone, and a record saved a minute
 * before it read as one changed since.
 *
 * @param simulated - A dry run's line: what it would delete, and no watermark recorded.
 */
export function deltaLine(delta: SyncDeltaOutcome, simulated = false): string {
  const from = delta.readFrom ?? delta.since;
  const earlier =
    delta.readFrom !== undefined &&
    delta.since !== undefined &&
    Date.parse(delta.readFrom) < Math.floor(Date.parse(delta.since) / 1000) * 1000;
  const read =
    delta.read === 'delta'
      ? `delta: ${delta.changed} record(s) changed since ${from ?? 'the last run'}` +
        (earlier
          ? `, before the watermark ${delta.since} to catch saves that landed during the last read`
          : '')
      : `delta: read whole (${[delta.reason ?? 'no watermark', ...(delta.otherReasons ?? [])].join(', ')}), ` +
        `${delta.changed} record(s)`;
  const deletions = delta.deletionsChecked
    ? `, ${delta.deleted} ${simulated ? 'would be deleted' : 'deleted'} as the source deleted them` +
      (delta.deleteFailed > 0 ? `, ${delta.deleteFailed} refused` : '')
    : delta.deletionsNotLooked === 'noPoint'
      ? ", the source's deletions not looked for: no earlier run says since when"
      : delta.deletionsNotLooked === 'notReached'
        ? ", the source's deletions not looked for: the run ended first"
        : '';
  const mark = simulated
    ? '; a dry run records no watermark'
    : delta.recorded !== undefined
      ? '; watermark recorded'
      : '; watermark kept as it was: the next run reads from the same point';
  // Why it stayed, when the run left records without a lookup it was to set:
  // past them, the next run would not read them again, and the lookup stayed
  // unset for good.
  const owed =
    (delta.lookupsOwed ?? 0) > 0
      ? `, ${delta.lookupsOwed} record(s) left without a lookup this run was to set among them`
      : '';
  const filter = delta.filterNotFollowed
    ? `; its filter reads ${delta.filterNotFollowed.join(', ')}, which can change without the ` +
      'record being edited: a record that came under it that way was not read, run the ' +
      'configuration in full to copy it'
    : '';
  const since = delta.fieldsSince;
  const fields = since
    ? `; it writes ${since.fields.join(', ')}, which it did not when it last read the object in ` +
      `full: ${since.records !== undefined ? `${since.records} record(s)` : 'records'} not ` +
      `changed since ${since.records !== undefined ? 'hold' : 'may hold'} a value there that no ` +
      'delta run writes, run the configuration in full to copy it'
    : '';
  return `${read}${deletions}${mark}${owed}${filter}${fields}`;
}
