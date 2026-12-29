/**
 * The reads of an org that archives its tasks and events: a plain query leaves
 * out the rows it archived, and `queryAll` (`scanAll`) answers with them and
 * with those in the recycle bin, which a statement keeps out by naming the
 * live rows. A condition is not read: what the org holds answers it. A column
 * the object does not have is refused, as the org refuses it.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
import { vi } from 'vitest';

import { readAsTheOrg } from './realReads.js';

export type ArchivingRow = Record<string, unknown> & {
  Id: string;
  IsArchived?: boolean;
  IsDeleted?: boolean;
};

export function archivingOrg(rows: Record<string, readonly ArchivingRow[]>) {
  return vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
    const refused = readAsTheOrg(soql, {}, { fake: 'archiving' });
    if (refused) throw refused;
    const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
    const scanAll = options?.scanAll === true;
    const liveOnly = !scanAll || /\bIsDeleted = false\b/.test(soql);
    const records = (rows[object] ?? []).filter(
      (row) => (scanAll || row.IsArchived !== true) && !(liveOnly && row.IsDeleted === true),
    );
    return {
      totalSize: records.length,
      records: soql.startsWith('SELECT COUNT()') ? [] : records.map((row) => ({ ...row })),
    };
  });
}
