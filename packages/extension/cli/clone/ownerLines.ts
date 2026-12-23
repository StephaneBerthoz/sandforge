/** The lines of a clone's summary that say whose its records went in as. */

import type { ForgeOwnersReport } from '@sandforge/shared';
import { envWords } from '../relayWords.js';

/** The most owners a line names. */
const NAMED = 5;

/**
 * Whose the records went in as (`--owners`): how many kept their owner — the
 * same user or queue, or the one `--owner-map` gives — and how many went to
 * the user the clone writes as, with why when that was not the choice; under
 * `same`, the other lookups at a user kept and left empty; under `me`, those
 * left empty, which a clone of records empties whatever the target holds; and
 * the owners mapped that no record had.
 */
export function ownerLines(report: ForgeOwnersReport, dryRun: boolean): string[] {
  const { kept, byUsername, toRunningUser, reasons, userLookups, mappedNotMet } = report;
  const why = [
    reasons.notInTarget > 0 ? `${reasons.notInTarget} whose user the target does not hold` : '',
    reasons.inactive > 0
      ? `${reasons.inactive} whose user it holds inactive, or not as a standard user`
      : '',
    reasons.queueMissing > 0
      ? `${reasons.queueMissing} whose queue it holds none of by that name taking the object`
      : '',
  ].filter(Boolean);
  const chosen = envWords(`--owners ${report.choice}`, `owners: ${report.choice}`);
  const same = envWords('--owners same', 'owners: same');
  const other =
    report.choice === 'me' ? `; ${same} keeps the owners the target holds the same of` : '';
  return [
    `owners (${chosen}${other}): ${kept} kept` +
      (byUsername > 0 ? ` (${byUsername} found by username)` : '') +
      `, ${toRunningUser} to the user the clone writes as` +
      (why.length > 0 ? ` — ${why.join('; ')}` : '') +
      (dryRun ? ' (dry run, nothing written)' : ''),
    ...(userLookups && userLookups.kept + userLookups.leftEmpty > 0
      ? [
          report.choice === 'me'
            ? `  other lookups at a user: ${userLookups.leftEmpty} left empty; ` +
              `${same} fills in those whose user the target holds`
            : `  other lookups at a user: ${userLookups.kept} kept for the same user, ` +
              `${userLookups.leftEmpty} left empty, the target holding no such active user`,
        ]
      : []),
    ...(mappedNotMet && mappedNotMet.length > 0
      ? [
          `  ${envWords('--owner-map', 'ownerMappings')}: no record of this clone is owned by ` +
            `${mappedNotMet.slice(0, NAMED).join(', ')}` +
            (mappedNotMet.length > NAMED ? ` and ${mappedNotMet.length - NAMED} more` : '') +
            ': check those ids if you expected one',
        ]
      : []),
  ];
}
