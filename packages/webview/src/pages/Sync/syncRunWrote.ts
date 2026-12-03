import type { SyncRunCreated } from '@sandforge/shared';

/**
 * Whether a run created or wrote over records, files included: what its
 * verification reads back from the target. A delta run that only deleted
 * what the source had deleted wrote none, and Verify, offered under it,
 * could only answer that there was nothing to verify.
 */
export function syncRunWroteRecords(created: SyncRunCreated): boolean {
  return (
    created.objects.some((object) => object.count > 0) ||
    created.files > 0 ||
    (created.overwritten ?? 0) > 0
  );
}
