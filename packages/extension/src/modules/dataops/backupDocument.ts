/**
 * The file a backup leaves the machine as: the one the Backups tab's Export
 * writes, `sandforgeBackupVersion` 1.
 *
 * Of a masking's snapshot, `objects` holds what a restore gives back: of a
 * record someone changed before it was masked, the values it held last. What
 * it held first, and what nothing tells typed from written by a masking, are
 * then under `changedSince`, by object: nothing the backup keeps is left out.
 */

import type { BackupExportObject } from '@sandforge/shared';
import { idKey } from '../forge/sample/sampleRank.js';
import type { BackupRecord } from './BackupRecordStore.js';
import { withLatest, type KeptSince } from './keptSince.js';

/** What a backup keeps of an object. */
export interface DocumentRecords {
  /** Its records as they were first read, a batch at a time. */
  first: (objectApiName: string) => Promise<AsyncIterable<BackupRecord[]> | BackupRecord[][]>;
  /** What is kept of those that changed since. */
  since: (objectApiName: string) => Promise<KeptSince>;
}

/**
 * Write a backup's export document through `append`, a batch of records at a
 * time: never more than one batch of the backup in memory.
 *
 * @param backup - The backup's id and the org it was taken from.
 * @param meta - The backup's metadata.
 * @param of - The records the backup holds of an object.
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
  of: DocumentRecords,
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
  const changed: Record<string, BackupRecord[]> = {};
  for (const { objectApiName } of meta.objects ?? []) {
    // One key per object, as the document built whole had it.
    if (written.some((w) => w.objectApiName === objectApiName)) continue;
    await append(`${written.length > 0 ? ',' : ''}\n    ${JSON.stringify(objectApiName)}: [`);
    let records = 0;
    const kept = await of.since(objectApiName);
    for await (const batch of await of.first(objectApiName)) {
      if (batch.length === 0) continue;
      const lines = batch.flatMap((record) => changedLine(record, kept));
      if (lines.length > 0) (changed[objectApiName] ??= []).push(...lines);
      await append(
        withLatest(batch, kept)
          .map((record, i) => `${records + i > 0 ? ',' : ''}\n      ${JSON.stringify(record)}`)
          .join(''),
      );
      records += batch.length;
    }
    await append(records > 0 ? '\n    ]' : ']');
    written.push({ objectApiName, records });
  }
  await append(`${written.length > 0 ? '\n  ' : ''}}`);
  if (Object.keys(changed).length > 0) {
    await append(`,\n  "changedSince": ${JSON.stringify(changed)}`);
  }
  await append('\n}\n');
  return written;
}

/** What `objects` does not say of a record that changed: its first values, and those in doubt. */
function changedLine(record: BackupRecord, kept: KeptSince): BackupRecord[] {
  const { now, unsure } = kept.get(idKey(String(record.Id))) ?? {};
  if (!now && !unsure) return [];
  const fields = Object.keys(now ?? {}).filter((field) => field in record);
  return [
    {
      Id: record.Id,
      ...(now ? { first: Object.fromEntries(fields.map((f) => [f, record[f]])) } : {}),
      ...(unsure ? { unsure } : {}),
    },
  ];
}
