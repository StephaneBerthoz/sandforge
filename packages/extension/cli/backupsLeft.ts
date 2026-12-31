/**
 * What the command lines that keep DataOps snapshots say of those a masking
 * that did not end reads to go on: the ones the retention leaves for it, and
 * the deletion refused until it is accepted, each with the lines that end that
 * masking.
 */

import type { MaskingWaiting } from '@sandforge/shared';

import type { BackupExpired } from '../src/bridge/handlers/DataOpsBackupsHandler.js';
import { defaultBackupStoreOf, expiredLine } from './backupStore.js';
import { saidLine } from './saidLine.js';
import { waitingLines } from './stoppedMasking.js';

/** The lines that end each masking, of an org named by its alias, in the store that keeps them. */
function endings(waiting: readonly MaskingWaiting[], org: string, storeDir: string): string[] {
  const store = storeDir !== defaultBackupStoreOf() ? { store: storeDir } : {};
  return waitingLines(waiting, { org, ...store });
}

/**
 * Says on stderr what the retention did of each backup past it: deleted, or
 * left, with how the masking that reads it is carried on or given up.
 *
 * @param storeDir - The store, which those lines name when it is not the default one.
 * @param dryRun - Said of a dry run, which deletes none.
 */
export function sayExpired(storeDir: string, dryRun = false): (expired: BackupExpired) => void {
  return (expired) => {
    const { awaitedBy, orgId } = expired;
    const lines = awaitedBy && orgId !== undefined ? endings([awaitedBy], orgId, storeDir) : [];
    for (const line of [expiredLine(expired, dryRun), ...lines]) {
      process.stderr.write(`${saidLine(line)}\n`);
    }
  };
}

/**
 * How the maskings a refused deletion names are ended first: a line each, or
 * none when the refusal is of something else.
 *
 * @param refusal - What the handler answered.
 */
export function awaitedLines(refusal: unknown, org: string, storeDir: string): string[] {
  const { awaitedBy } = (refusal ?? {}) as { awaitedBy?: MaskingWaiting[] };
  return awaitedBy ? endings(awaitedBy, org, storeDir) : [];
}
