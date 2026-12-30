/**
 * What a load of a Frozen dataset did, counted: per object for the audit
 * trail, and over all of them for its entry in Live Operations.
 */

import type { AuditObjectCounts } from '@sandforge/shared';
import { emptyCounts } from '../../modules/audit/auditTrail.js';
import type { LoadWritten } from '../../modules/frozendataset/FrozenDatasetLoader.js';
import type { FrozenLoadReport } from '../../modules/frozendataset/index.js';
import type { EndCount } from '../../modules/monitor/LiveOperationTracker.js';
import { wentThrough } from './liveRun.js';

/** What a load wrote before its end, or by the time it stopped. */
type Loaded = Pick<FrozenLoadReport, 'perObject' | 'placeholders' | 'purge'> &
  Pick<LoadWritten, 'notReached'>;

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
    // One that holds another form of its address or its number lacks nothing.
    const { rows = 0, otherFormOnly = 0 } = object.writtenWithoutFields ?? {};
    if (rows > otherFormOnly) {
      counts.writtenWithoutFields = (counts.writtenWithoutFields ?? 0) + rows - otherFormOnly;
    }
  }
  for (const { objectApiName, records } of report.notReached ?? []) {
    countsOf(objectApiName).notSent = records;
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

/**
 * What became of the addresses and numbers the target refused as the dataset
 * holds them, every field together, under the names a clone's entry gives them
 * (`contactPointsAudit`): held in another form that reaches no one, and left
 * out once each form was refused. Nothing of a load it refused none of.
 */
export function frozenContactPointsAudit({
  perObject,
}: Pick<Loaded, 'perObject'>):
  | { contactPointOtherForm: number; contactPointWithoutField: number }
  | Record<string, never> {
  const fields = perObject.flatMap((object) => object.writtenWithoutFields?.fields ?? []);
  const rowsOf = (refused: typeof fields): number => refused.reduce((sum, f) => sum + f.rows, 0);
  const contactPointOtherForm = rowsOf(fields.filter((f) => f.otherForm));
  const contactPointWithoutField = rowsOf(fields.filter((f) => f.contactPoint));
  return contactPointOtherForm + contactPointWithoutField > 0
    ? { contactPointOtherForm, contactPointWithoutField }
    : {};
}

/**
 * The records a load went through: those above, and those it found in the
 * target and kept — out of those it was to go through, when a stop kept some.
 */
export function loadedRecords(report: Loaded): EndCount {
  const objects = frozenAuditObjects(report);
  const reused = report.perObject.reduce((sum, object) => sum + object.reused, 0);
  const notSent = objects.reduce((sum, object) => sum + (object.notSent ?? 0), 0);
  const records = wentThrough(objects).records + reused;
  return notSent > 0 ? { records, of: records + notSent } : { records };
}
