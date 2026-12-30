/**
 * What the page is told of the loads the sas of this machine records, read
 * from its files alone: nothing is asked of an org.
 */

import type {
  FrozenLastVerifyInfo,
  FrozenLoadCutShort,
  FrozenLoadRecordsInfo,
} from '@sandforge/shared';
import type { StoppedByFile } from '../audit/stoppedByFile.js';
import { callInfoOf } from './loadCallSettle.js';
import { loadForItsCall, loadRecordsInfo, loadToRemove } from './loadRecords.js';
import {
  mappedOrgIds,
  SasReferenceIdMappingStore,
  type LoadCutShort,
  type RecordedLoad,
} from './SasReferenceIdMappingStore.js';
import type { ToldOfKey } from './sasOrgKey.js';
import type { SasPathGuard } from './SasPathGuard.js';

/** What became of a load since it was verified: nothing while its verdict still stands. */
export type SinceVerified = Pick<FrozenLastVerifyInfo, 'loadRemovedAt' | 'loadedSince'>;

/** What the status says of the loads of a sas: see `FrozenStatusInfo`. */
export interface LoadsOfStatus {
  /** Per org, the load a removal takes next there, and one a call alone is left of: see {@link loadsShown}. */
  loadRecords: FrozenLoadRecordsInfo[];
  /** Per org, the newest load into it that stopped before its end. */
  loadsCutShort: FrozenLoadCutShort[];
  /** What became since of the load a verification of `orgId` measured then: see {@link sinceVerified}. */
  since: (orgId: string, measuredAt: string) => SinceVerified;
}

/**
 * What became of the load a verification measured. It is the newest that had
 * ended by then: a verification is of the last load into its org.
 *
 * A removal says when it took records of it, as long as the file names it.
 * The next load that writes drops from the file a load left with no record,
 * and takes some or all of its records when it is a reload; one that ends is
 * verified in its turn, one that stops part way is not, and the verdict of
 * before came back as the org's, of records that had left it. So does a load
 * killed part way, which says nothing of what it had purged by then.
 *
 * @param loads - The loads the org's file records, the newest first.
 * @param cutShort - Those that stopped before their end, the newest first.
 */
export function sinceVerified(
  loads: ReadonlyArray<Pick<RecordedLoad, 'startedAt' | 'endedAt' | 'removal' | 'takenOverAt'>>,
  cutShort: ReadonlyArray<Pick<LoadCutShort, 'startedAt'>>,
  measuredAt: string,
): SinceVerified {
  const measured = Date.parse(measuredAt);
  const after = (at: string | undefined): at is string =>
    at !== undefined && Date.parse(at) >= measured;
  const verified = loads.find((load) => Date.parse(load.endedAt) <= measured);
  const removedAt = verified?.removal?.removedAt;
  if (after(removedAt)) return { loadRemovedAt: removedAt };
  const [newest] = loads;
  const loadedSince = [
    cutShort[0]?.startedAt,
    verified ? verified.takenOverAt : (newest?.startedAt ?? newest?.endedAt),
  ].find(after);
  return loadedSince === undefined ? {} : { loadedSince };
}

/**
 * The loads of an org the page shows, of those a removal may be asked of
 * (`loadsToTakeBack`): the one a removal takes next, then the newest a call no
 * answer came for is all that is left of, marked as such (`forItsCall`).
 */
export function loadsShown(
  loads: readonly RecordedLoad[],
  bulkThreshold: number,
): FrozenLoadRecordsInfo[] {
  const shown = (load: RecordedLoad): FrozenLoadRecordsInfo => ({
    ...loadRecordsInfo(load),
    ...callInfoOf(load, bulkThreshold),
  });
  const next = loadToRemove(loads);
  const forItsCall = loadForItsCall(loads);
  return [
    ...(next ? [shown(next)] : []),
    ...(forItsCall ? [{ ...shown(forItsCall), forItsCall: true as const }] : []),
  ];
}

/**
 * The loads a sas records, per org, for the status: a mapping that cannot be
 * read hides no other org's, and a sas that cannot be read has none.
 *
 * @param byFile - What tells a load its own journal stopped from one whose
 *   window closed: the journal the disk refused cannot.
 * @param orgsOf - The orgs the files of a key of the sas are told of, by the
 *   ids their reader knows them by (`orgsOfSasKeys`): the key itself by default.
 */
export async function loadsOfStatus(
  sasDir: string,
  guard: SasPathGuard,
  bulkThreshold: number,
  byFile?: Pick<StoppedByFile, 'load'>,
  orgsOf: (key: string) => readonly ToldOfKey[] = (key) => [{ orgId: key, alsoIn: [] }],
): Promise<LoadsOfStatus> {
  const loadRecords: FrozenLoadRecordsInfo[] = [];
  const loadsCutShort: FrozenLoadCutShort[] = [];
  const byOrg = new Map<string, { loads: RecordedLoad[]; cutShort: LoadCutShort[] }>();
  try {
    const sas = guard.assertOutsideRepo(sasDir);
    const told = (await mappedOrgIds(sas, guard)).flatMap((key) =>
      orgsOf(key).map(({ orgId, alsoIn }) => ({ key, orgId, alsoIn })),
    );
    for (const { key, orgId, alsoIn } of told) {
      try {
        const files = { orgId: key, alsoIn, toldAs: orgId };
        const store = new SasReferenceIdMappingStore(sas, { guard, ...files });
        const { loads, cutShort, toTakeBack } = await store.loadsAndCutShort();
        byOrg.set(orgId, { loads, cutShort });
        loadRecords.push(...loadsShown(toTakeBack, bulkThreshold));
        const [newest] = cutShort;
        if (newest) {
          const { call, ...cut } = newest;
          loadsCutShort.push({
            orgId,
            ...cut,
            ...(call ? { call: { objectApiName: call.objectApiName, rows: call.rows } } : {}),
            ...(byFile?.load(orgId, cut.startedAt) ? { stoppedByFile: true as const } : {}),
          });
        }
      } catch {
        continue;
      }
    }
  } catch {
    return { loadRecords: [], loadsCutShort: [], since: () => ({}) };
  }
  return {
    loadRecords,
    loadsCutShort,
    since: (orgId, measuredAt) => {
      const { loads, cutShort } = byOrg.get(orgId) ?? { loads: [], cutShort: [] };
      return sinceVerified(loads, cutShort, measuredAt);
    },
  };
}
