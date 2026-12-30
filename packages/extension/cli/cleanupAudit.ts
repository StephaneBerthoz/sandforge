/**
 * The entry `sandforge cleanup` adds to this machine's audit trail as it
 * ends, as every command that writes to an org adds its own
 * (`cli/auditTrail.ts`): Reports, Home, the launcher and `sandforge audit`
 * read it. The cleanup deleted records and recorded nothing: a bulk delete
 * from a terminal or a CI job was in no trail.
 *
 * The entry holds what any entry holds: per object, the records deleted and
 * those the target refused to delete, the org by its Organization Id and its
 * alias, the user as a hash, the `--since` window by its word. Never an id of
 * a record. A cleanup stopped before its first delete — the target's
 * automation not accepted, the mute refused — is recorded stopped, under the
 * refusal's code; one that found nothing to delete wrote nothing, and is not
 * recorded.
 */

import type { AuditOutcome, MutedAutomation } from '@sandforge/shared';
import { auditMutedOf } from '@sandforge/shared';
import { emptyCounts, noteRunWritten, type WriteRun } from '../src/modules/audit/auditTrail.js';
import { auditCliRun, type AuditedOrg } from './auditTrail.js';

/** What became of one object of a cleanup, as the command counts it. */
export interface CleanupCounts {
  objectApiName: string;
  found: number;
  deleted: number;
  failed: number;
  /** Left where they are for a record that stays and hangs from them. */
  kept?: number;
  /** The object could not be read or deleted. */
  error?: string;
  /** It holds more than `--max` of them: the rest is left. */
  pastMax?: true;
}

/** What the entry is made of. */
export interface CleanupRun {
  /** The org's own id, as its Organization record gives it. */
  orgId: string;
  operationId: string;
  /** The `--since` word, as the command line gave it. */
  since: string;
  objects: readonly CleanupCounts[];
  /** Why it deleted nothing, when it was stopped before its first delete. */
  refused?: { code: string };
  /** What it muted of the target's automation while it deleted, when it was asked to. */
  muted?: MutedAutomation;
}

/**
 * How a cleanup ended, from its counts: a success when it deleted every
 * record it found; partial when it deleted some and left others — refused by
 * the target, kept for one that stays, past `--max`, or of an object it could
 * not read or delete —; a failure when it deleted none of them.
 */
export function cleanupOutcome(objects: readonly CleanupCounts[]): AuditOutcome {
  const left = objects.some(
    (o) => o.failed + (o.kept ?? 0) > 0 || o.error !== undefined || o.pastMax === true,
  );
  if (!left) return 'success';
  return objects.some((o) => o.deleted > 0) ? 'partial' : 'failure';
}

/** The run a cleanup records, or nothing for one that found nothing to delete and was refused nothing. */
export function cleanupWriteRun(run: CleanupRun): WriteRun | undefined {
  const touched = run.objects.filter(
    (o) => o.found > 0 || o.deleted > 0 || o.failed > 0 || o.error !== undefined,
  );
  if (run.refused === undefined && !touched.some((o) => o.found > 0 || o.failed > 0)) {
    return undefined;
  }
  return {
    action: 'cleanup_delete',
    module: 'cleanup',
    operationId: run.operationId,
    orgId: run.orgId,
    ...(run.refused !== undefined
      ? { outcome: 'stopped', code: run.refused.code, objects: [] }
      : {
          outcome: cleanupOutcome(run.objects),
          objects: touched.map((o) => ({
            ...emptyCounts(o.objectApiName),
            deleted: o.deleted,
            failed: o.failed,
          })),
        }),
    ...(run.muted ? { muted: auditMutedOf(run.muted) } : {}),
    details: { since: run.since },
  };
}

/**
 * Add a cleanup's entry to this machine's trail, and note what it deleted for
 * the next storage gate of its org: freed, it is no longer counted. Nothing
 * for a cleanup that found nothing to delete. Never throws.
 *
 * @param target - The org as the command reached it: the alias the entry names, the user it hashes.
 */
export function auditCleanupRun(run: CleanupRun, target: AuditedOrg): void {
  const ended = cleanupWriteRun(run);
  if (ended === undefined) return;
  noteRunWritten(ended);
  auditCliRun(ended, { target });
}
