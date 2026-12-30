import type { ForgeGraphNode } from '@sandforge/shared';

/**
 * A node the run adds to the graph discovery built, for an object its records
 * cannot be written, or given their status back, without that discovery never
 * reached. Unmeasured: what the run reads of it is what it counts.
 *
 * @param fields - The object's source fields, as far as they were described.
 * @param level - One past the node whose records need it.
 */
export function nodeTheRunAdds(
  objectApiName: string,
  fields: ReadonlyArray<{ createable?: boolean }>,
  level: number,
): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 0,
    fieldCount: fields.length,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: fields.filter((f) => f.createable).length,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
  };
}
