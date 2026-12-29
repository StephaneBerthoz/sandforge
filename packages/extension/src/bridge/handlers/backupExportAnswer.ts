/**
 * What the Backups page hears of an export: where the file went, with the
 * records of each object, that its dialog was dismissed, or why the disk
 * refused it.
 */

import type { BackupExportObject } from '@sandforge/shared';
import type { StreamedSaveOutcome } from '../../adapters/fs/SaveDialogAdapter.js';
import { SaveRefusedError } from '../../adapters/fs/saveRefusal.js';
import {
  buildResponse,
  sendHandlerError,
  type HandlerDeps,
  type InboundRequest,
} from './HandlerTypes.js';

/** Answer the export of the backup `operationId` with how its save went. */
export function answerBackupExport(
  deps: HandlerDeps,
  msg: InboundRequest,
  operationId: string,
  saved: StreamedSaveOutcome<BackupExportObject[]>,
): void {
  if (saved.status === 'error') {
    sendHandlerError(deps, 'backup:export', 'dataops:error', msg, new SaveRefusedError(saved));
    return;
  }
  const response = buildResponse(
    deps,
    msg,
    'backup:export:result',
    saved.status === 'saved'
      ? { operationId, status: 'saved' as const, path: saved.path, objects: saved.result }
      : { operationId, status: 'cancelled' as const },
  );
  deps.broker.postToWebview(response);
  // Not the path: where a person keeps an export is theirs.
  deps.log(`[TX] ${response.type} id=${response.id} ${saved.status}`);
}
