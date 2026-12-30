/**
 * How the people the records of a clone point at are read in its source, by
 * what the clone is: whole tables, the records of a scope, a sample, or the
 * rest of a clone taken up again. See `PeoplePointedAt`.
 */

import { countedOnce } from '../dataops/peoplePointedAt.js';
import type { ForgeRunAnonymization } from './ForgeAnonymizer.js';
import { anonymizedAs, type PeopleOfTheRecords } from './namesOfTheRun.js';
import type { ForgeStageConfig } from './stages/ForgeStageConfig.js';

/** What is read of a run, which keeps its counts. */
export interface PeopleOfARun {
  config: Pick<ForgeStageConfig, 'isScoped' | 'objectSoqlFilters' | 'owners'> & {
    writtenBefore: { readonly size: number };
  };
  sourceOrgId: string;
  /** Whether the run reads every row before it writes one. */
  readsEverythingFirst: boolean;
  /** The objects the run writes records of. */
  writtenObjects: ReadonlySet<string>;
  /** The requests the run's reads take of the source, once every row is read. */
  readRequests?: number;
  /** Counts the people of the source's tables, each statement once a run: its gate asks before it does. */
  peopleCounts?: (soql: string) => Promise<number>;
}

/**
 * @param how.capped - Whether a cap holds each object to its first records.
 * @param how.few - Whether the run reads an object's records by their ids: the few of a sample.
 * @param how.hold - Holds one more read of an object to the bound of the run's reads.
 */
export function peopleOfTheRecords(
  run: PeopleOfARun,
  how: {
    anonymization: ForgeRunAnonymization;
    capped: boolean;
    few: (objectApiName: string) => boolean;
    countRecords?: (orgId: string, soql: string) => Promise<number>;
    hold: (objectApiName: string) => void;
  },
): PeopleOfTheRecords {
  const { config, sourceOrgId } = run;
  const { anonymization, few, countRecords, hold } = how;
  // Of a run that reads everything first, the names taken are those of its rows.
  const inPart = run.readsEverythingFirst && (how.capped || config.writtenBefore.size > 0);
  const whole = (name: string): boolean =>
    run.writtenObjects.has(name) &&
    !config.isScoped &&
    !config.objectSoqlFilters?.[name] &&
    !inPart &&
    !few(name);
  return {
    // Kept by their name, the owners are in the target under it.
    users: config.owners !== 'same',
    whole,
    held: whole,
    few,
    ...(countRecords
      ? { count: (soql) => (run.peopleCounts ??= countedOnce(countRecords, sourceOrgId))(soql) }
      : {}),
    // Of a parent fetched as the run writes, nothing is held to the bound of its reads.
    before: (name) => (run.readRequests === undefined ? hold(name) : undefined),
    as: (name, selected, described) => anonymizedAs(anonymization, name, selected, described, {}),
  };
}
