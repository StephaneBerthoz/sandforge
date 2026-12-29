/**
 * What a load of a Frozen dataset did, counted: per object for the audit
 * trail, and over all of them for its entry in Live Operations.
 */

import type { AuditObjectCounts } from '@sandforge/shared';
import { emptyCounts } from '../../modules/audit/auditTrail.js';
import type { FrozenLoadReport } from '../../modules/frozendataset/index.js';
import type { EndCount } from '../../modules/monitor/LiveOperationTracker.js';
import { wentThrough } from './liveRun.js';

/** What a load wrote before its end, or by the time it stopped. */
type Loaded = Pick<FrozenLoadReport, 'perObject' | 'placeholders' | 'purge'>;

/** The records a load wrote, removed or had refused, per object. */
export function frozenAuditObjects(report: Loaded): AuditObjectCounts[] {
  const byObject = new Map<string, AuditObjectCounts>();
  const countsOf = (objectApiName: string): AuditObjectCounts => {
    const counts = byObject.get(objectApiName) ?? emptyCounts(objectApiName);
    byObject.set(objectApiName, counts);
    return counts;
  };
  for (const object of report.perObject) {
    const counts = countsOf(object.objectApiName);
    counts.created += object.inserted;
    counts.failed += object.failed.length + object.skippedDuplicates.length;
    if (object.notInserted) counts.notSent = (counts.notSent ?? 0) + object.notInserted;
    if (object.writtenWithoutFields) {
      counts.writtenWithoutFields =
        (counts.writtenWithoutFields ?? 0) + object.writtenWithoutFields.rows;
    }
  }
  for (const placeholder of report.placeholders) {
    countsOf(placeholder.placeholderObjectApiName).created += 1;
  }
  for (const [objectApiName, deleted] of Object.entries(report.purge.deleted)) {
    countsOf(objectApiName).deleted += deleted;
  }
  for (const [objectApiName, deactivated] of Object.entries(report.purge.deactivated)) {
    countsOf(objectApiName).updated += deactivated;
  }
  for (const failure of report.purge.failures) {
    countsOf(failure.objectApiName).failed += 1;
  }
  return [...byObject.values()];
}

/** The records a load went through: those above, and those it found in the target and kept. */
export function loadedRecords(report: Loaded): EndCount {
  const reused = report.perObject.reduce((sum, object) => sum + object.reused, 0);
  return { records: wentThrough(frozenAuditObjects(report)).records + reused };
}
