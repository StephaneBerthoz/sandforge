/**
 * What Review's comparison of the two orgs reads beside their describes,
 * through each org's connection: the target's `FieldDefinition`, which tells
 * a field its describe leaves out deployed and hidden from the user the clone
 * writes as from one it does not have; and whether the user SandForge reads
 * the source as holds View All Data, without which what discovery counted and
 * the run copies is what that user sees.
 *
 * In a module of its own so that the handler only calls it.
 */

import type { ForgeMetadataDiffEntry, ReadAs } from '@sandforge/shared';

import type { DefinitionsReader } from '../../core/metadata/fieldDefinitions.js';
import { readAsOf, readAsSaid, type ReadAsConnection } from '../../core/metadata/readAs.js';
import type { ForgeMetadataDiff } from './ForgeMetadataDiff.js';

/** What the reads need of an org's connection: a query, and a query of its Tooling API. */
export interface ReviewReadConnection extends ReadAsConnection {
  tooling: { query(soql: string): PromiseLike<{ done: boolean; records: unknown[] }> };
}

/** Review's reads of the orgs `connect` opens. */
export interface ReviewOrgReads {
  /** The reads of the `FieldDefinition` of `orgId`, a page each, as the org answers it. */
  definitionsOf(orgId: string): DefinitionsReader;
  /** How `orgId` is read, in one query. Never throws: a read refused is permissions not read. */
  readAsOf(orgId: string): Promise<ReadAs>;
}

/** Review's reads of the orgs `connect` opens: see the module's comment. */
export function reviewOrgReads(
  connect: (orgId: string) => Promise<ReviewReadConnection>,
): ReviewOrgReads {
  return {
    definitionsOf: (orgId) => ({
      tooling: async (soql) => {
        const page = await (await connect(orgId)).tooling.query(soql);
        return { done: page.done, records: page.records };
      },
    }),
    readAsOf: (orgId) => readAsSaid(async () => readAsOf(await connect(orgId))),
  };
}

/** The orgs Review compares, and the objects it compares them on. */
export interface ReviewComparison {
  sourceOrgId: string;
  targetOrgId: string;
  objectApiNames: string[];
}

/**
 * Review's comparison of the two orgs' schemas, each field the target's
 * describe leaves out told by the target's `FieldDefinition`, and how the
 * source is read, read beside it. Throws what the comparison throws; the read
 * of the source never does.
 */
export async function compareForReview(
  diff: Pick<ForgeMetadataDiff, 'compare'>,
  { sourceOrgId, targetOrgId, objectApiNames }: ReviewComparison,
  connect: (orgId: string) => Promise<ReviewReadConnection>,
): Promise<{ diffs: ForgeMetadataDiffEntry[]; readAs: ReadAs }> {
  const reads = reviewOrgReads(connect);
  const [diffs, readAs] = await Promise.all([
    diff.compare(sourceOrgId, targetOrgId, objectApiNames, {
      definitions: reads.definitionsOf(targetOrgId),
    }),
    reads.readAsOf(sourceOrgId),
  ]);
  return { diffs, readAs };
}
