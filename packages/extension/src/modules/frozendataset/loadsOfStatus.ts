/**
 * What the page is told of the loads the sas of this machine records, read
 * from its files alone: nothing is asked of an org.
 */

import type { FrozenLoadCutShort, FrozenLoadRecordsInfo } from '@sandforge/shared';
import { callInfoOf } from './loadCallSettle.js';
import { loadRecordsInfo, loadToRemove } from './loadRecords.js';
import {
  mappedOrgIds,
  SasReferenceIdMappingStore,
  type RecordedLoad,
} from './SasReferenceIdMappingStore.js';
import type { SasPathGuard } from './SasPathGuard.js';

/** What the status says of the loads of a sas: see `FrozenStatusInfo`. */
export interface LoadsOfStatus {
  /** Per org, the load a removal takes next there. */
  loadRecords: FrozenLoadRecordsInfo[];
  /** Per org, the newest load into it that stopped before its end. */
  loadsCutShort: FrozenLoadCutShort[];
  /** When a removal took records of the load a verification of `orgId` measured, if one did. */
  removedSince: (orgId: string, measuredAt: string) => string | undefined;
}

/**
 * When a removal last took records of the load a verification measured, or
 * undefined while none did. The load is the newest that had ended by then:
 * a verification is of the last load into its org.
 */
export function loadRemovedSince(
  loads: ReadonlyArray<Pick<RecordedLoad, 'endedAt' | 'removal'>>,
  measuredAt: string,
): string | undefined {
  const measured = Date.parse(measuredAt);
  const removedAt = loads.find((load) => Date.parse(load.endedAt) <= measured)?.removal?.removedAt;
  return removedAt !== undefined && Date.parse(removedAt) >= measured ? removedAt : undefined;
}

/**
 * The loads a sas records, per org, for the status: a mapping that cannot be
 * read hides no other org's, and a sas that cannot be read has none.
 */
export async function loadsOfStatus(
  sasDir: string,
  guard: SasPathGuard,
  bulkThreshold: number,
): Promise<LoadsOfStatus> {
  const loadRecords: FrozenLoadRecordsInfo[] = [];
  const loadsCutShort: FrozenLoadCutShort[] = [];
  const byOrg = new Map<string, RecordedLoad[]>();
  try {
    const sas = guard.assertOutsideRepo(sasDir);
    for (const orgId of await mappedOrgIds(sas, guard)) {
      try {
        const store = new SasReferenceIdMappingStore(sas, { guard, orgId });
        const { loads, cutShort } = await store.loadsAndCutShort();
        byOrg.set(orgId, loads);
        const load = loadToRemove(loads);
        if (load)
          loadRecords.push({ ...loadRecordsInfo(load), ...callInfoOf(load, bulkThreshold) });
        const [newest] = cutShort;
        if (newest) {
          const { call, ...cut } = newest;
          loadsCutShort.push({
            orgId,
            ...cut,
            ...(call ? { call: { objectApiName: call.objectApiName, rows: call.rows } } : {}),
          });
        }
      } catch {
        continue;
      }
    }
  } catch {
    return { loadRecords: [], loadsCutShort: [], removedSince: () => undefined };
  }
  return {
    loadRecords,
    loadsCutShort,
    removedSince: (orgId, measuredAt) => loadRemovedSince(byOrg.get(orgId) ?? [], measuredAt),
  };
}
