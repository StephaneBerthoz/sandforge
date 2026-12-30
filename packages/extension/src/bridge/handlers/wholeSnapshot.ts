/**
 * The read of a snapshot that holds every row of its objects or is not kept:
 * a checkpoint's, and a masking's before its first write.
 */

import type { Connection, QueryOptions, QueryResult } from 'jsforce';

import { endedBeforeDone } from '../../modules/dataops/backupErrors.js';
import type { BackupRecord } from '../../modules/dataops/BackupRecordStore.js';

/**
 * Every row `soql` selects, page after page, through the recycle bin when
 * `scanAll` says so.
 *
 * @throws {BackupNotWholeError} When the org stops before it says the read
 *   is done: some rows would be missing.
 */
export async function everyRow(
  conn: Pick<Connection, 'query' | 'queryMore'>,
  soql: string,
  scanAll: boolean,
  objectApiName: string,
): Promise<BackupRecord[]> {
  const options: QueryOptions = {
    headers: {},
    maxFetch: 10_000,
    autoFetch: false,
    scanAll,
    responseTarget: 'QueryResult',
  };
  let page: QueryResult<BackupRecord> = await conn.query<BackupRecord>(soql, options);
  const rows = [...page.records];
  while (!page.done) {
    if (!page.nextRecordsUrl) {
      throw endedBeforeDone(objectApiName, rows.length);
    }
    page = await conn.queryMore<BackupRecord>(page.nextRecordsUrl, options);
    rows.push(...page.records);
  }
  return rows;
}
