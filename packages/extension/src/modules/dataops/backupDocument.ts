/**
 * The file a backup leaves the machine as: the one the Backups tab's Export
 * writes, `sandforgeBackupVersion` 1.
 */

import type { BackupExportObject } from '@sandforge/shared';
import type { BackupRecord } from './BackupRecordStore.js';

/**
 * Write a backup's export document through `append`, a batch of records at a
 * time: never more than one batch of the backup in memory.
 *
 * @param backup - The backup's id and the org it was taken from.
 * @param meta - The backup's metadata.
 * @param batches - The records the backup holds of an object, a batch at a time.
 * @returns Per object, the records written.
 */
export async function writeBackupDocument(
  backup: { operationId: string; orgId: string },
  meta: {
    timestamp?: string;
    totalRecords?: number;
    objects?: ReadonlyArray<{ objectApiName: string }>;
  },
  append: (text: string) => Promise<void>,
  batches: (objectApiName: string) => Promise<AsyncIterable<BackupRecord[]>>,
): Promise<BackupExportObject[]> {
  const header: Array<[string, string | number]> = [
    ['sandforgeBackupVersion', 1],
    ['operationId', backup.operationId],
    ['orgId', backup.orgId],
    ['timestamp', meta.timestamp ?? ''],
    ['totalRecords', meta.totalRecords ?? 0],
  ];
  const fields = header.map(([key, value]) => `  "${key}": ${JSON.stringify(value)},\n`);
  await append(`{\n${fields.join('')}  "objects": {`);
  const written: BackupExportObject[] = [];
  for (const { objectApiName } of meta.objects ?? []) {
    // One key per object, as the document built whole had it.
    if (written.some((w) => w.objectApiName === objectApiName)) continue;
    await append(`${written.length > 0 ? ',' : ''}\n    ${JSON.stringify(objectApiName)}: [`);
    let records = 0;
    for await (const batch of await batches(objectApiName)) {
      if (batch.length === 0) continue;
      await append(
        batch
          .map((record, i) => `${records + i > 0 ? ',' : ''}\n      ${JSON.stringify(record)}`)
          .join(''),
      );
      records += batch.length;
    }
    await append(records > 0 ? '\n    ]' : ']');
    written.push({ objectApiName, records });
  }
  await append(`${written.length > 0 ? '\n  ' : ''}}\n}\n`);
  return written;
}
