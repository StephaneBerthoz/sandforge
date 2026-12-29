/**
 * What a discovery of the source found, kept in the sas for the next step.
 *
 * Selection and extraction each discovered the root object's graph again:
 * the describes a discovery makes are held by the process that made them,
 * and every step of the command line is a process of its own. Counted on the
 * Developer Edition source, a selection sent 420 requests and the extraction
 * after it 409, two hundred describes and nearly as many counts each time —
 * the same graph twice.
 *
 * The graph is kept with the describes the step read through it and the
 * key prefixes of the org, under the source org, the root object and the cap
 * it was discovered at, and with the org's own clock when it began — the
 * stamp a later step asks the org whether its schema changed since. Kept a
 * day at most: the graph counts whole tables. An object empty when it was
 * discovered is left out of it, so those are counted again before a reuse
 * ({@link filledSince}).
 *
 * The file is written by the extension and read back as external input: an
 * envelope it does not recognise is no graph kept.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Connection } from 'jsforce';
import * as z from 'zod';
import { sanitizeSoqlObjectName, type ForgeGraph } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { compositeConnectionOf, compositeReader } from '../checkpoint/compositeQueries.js';
import { sweepCountsOf } from '../forge/ForgeRunSweep.js';
import type { ObjectDescribe } from '../forge/GraphDiscoveryService.js';
import { SasPathGuard } from './SasPathGuard.js';
import { SAS_FILE_WRITE, makeSasFolder } from './sasFolder.js';

/** File name of the kept discovery inside the sas directory. */
export const DISCOVERY_FILE_NAME = 'discovery.json';

/** How long a kept graph is reused at most, whatever the org says of its schema. */
export const DISCOVERY_MAX_AGE_MS = 24 * 60 * 60_000;

/** The steps that discover a graph. */
export type DiscoveringStep = 'select' | 'extract';

/** A discovery kept in the sas. */
export interface KeptDiscovery {
  /** Envelope format version. */
  fileVersion: 1;
  /** The registered id of the org the graph is of. */
  sourceOrgId: string;
  /** The root object it was discovered from. */
  rootObject: string;
  /** The object cap it was discovered at. */
  maxNodes: number;
  /** The step that discovered it. */
  step: DiscoveringStep;
  /** When the step discovered it, by this machine's clock, ISO 8601. */
  discoveredAt: string;
  /**
   * The org's own clock as the discovery began, ISO 8601: what a later step
   * asks the org whether its schema changed since. Absent when the org did
   * not say, and the graph is then not reused.
   */
  schemaStamp?: string;
  /** The graph as discovery answered it, before the configuration's exclusions. */
  graph: ForgeGraph;
  /** The describes the step read, by object. */
  describes: Record<string, ObjectDescribe>;
  /** The objects of the org and the key prefix of each. */
  objects: Array<{ name: string; keyPrefix: string | null }>;
}

const describeSchema = z
  .object({
    name: z.string(),
    fields: z.array(
      z.object({ name: z.string(), type: z.string(), referenceTo: z.array(z.string()) }).loose(),
    ),
    childRelationships: z.array(
      z
        .object({ childSObject: z.string(), field: z.string(), relationshipName: z.string() })
        .loose(),
    ),
  })
  .loose();

const keptDiscoverySchema = z.object({
  fileVersion: z.literal(1),
  sourceOrgId: z.string().min(1),
  rootObject: z.string().min(1),
  maxNodes: z.number().int().positive(),
  step: z.enum(['select', 'extract']),
  discoveredAt: z.iso.datetime(),
  schemaStamp: z.iso.datetime().optional(),
  graph: z
    .object({
      nodes: z.array(z.object({ objectApiName: z.string(), included: z.boolean() }).loose()),
      edges: z.array(z.object({ sourceObject: z.string(), targetObject: z.string() }).loose()),
    })
    .loose(),
  describes: z.record(z.string(), describeSchema),
  objects: z.array(z.object({ name: z.string(), keyPrefix: z.string().nullable() })),
});

/** What reading the kept discovery gave: the discovery, or why there is none to reuse. */
export type KeptDiscoveryRead = { kept: KeptDiscovery } | { none: string };

/**
 * Write a discovery to `<sasDir>/discovery.json`, in place of the one kept.
 *
 * @returns The absolute path written.
 */
export async function writeDiscoveryToSas(
  sasDir: string,
  kept: KeptDiscovery,
  guard: SasPathGuard = new SasPathGuard(),
): Promise<string> {
  const dir = guard.assertOutsideRepo(sasDir);
  await makeSasFolder(dir);
  const filePath = guard.assertOutsideRepo(path.join(dir, DISCOVERY_FILE_NAME));
  await fs.writeFile(filePath, `${JSON.stringify(kept)}\n`, SAS_FILE_WRITE);
  return filePath;
}

/** Read the discovery kept in the sas, or say why there is none to reuse. */
export async function readDiscoveryFromSas(
  sasDir: string,
  guard: SasPathGuard = new SasPathGuard(),
): Promise<KeptDiscoveryRead> {
  const filePath = guard.assertOutsideRepo(path.join(sasDir, DISCOVERY_FILE_NAME));
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch {
    return { none: 'no graph kept in the sas' };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return { none: 'the graph kept in the sas could not be read' };
  }
  const parsed = keptDiscoverySchema.safeParse(payload);
  if (!parsed.success) return { none: 'the graph kept in the sas could not be read' };
  // Checked above as far as a reuse reads it; the rest is the graph and the
  // describes the extension wrote.
  return { kept: parsed.data as unknown as KeptDiscovery };
}

/**
 * Why a kept discovery would not do for a step, or `undefined` when it would
 * as far as the sas tells: of the same org, root object and cap, younger than
 * {@link DISCOVERY_MAX_AGE_MS}, and stamped with the org's clock — whether the
 * schema changed since is the org's to say.
 */
export function whyNotReused(
  kept: KeptDiscovery,
  wanted: { sourceOrgId: string; rootObject: string; maxNodes: number },
  now: Date = new Date(),
): string | undefined {
  if (kept.sourceOrgId !== wanted.sourceOrgId) return 'the graph kept is of another org';
  if (kept.rootObject !== wanted.rootObject) {
    return `the graph kept is of ${kept.rootObject}, not ${wanted.rootObject}`;
  }
  if (kept.maxNodes !== wanted.maxNodes) {
    return `the graph kept was discovered at a cap of ${kept.maxNodes}, not ${wanted.maxNodes}`;
  }
  const age = now.getTime() - Date.parse(kept.discoveredAt);
  if (!(age >= 0 && age <= DISCOVERY_MAX_AGE_MS)) {
    return `the graph kept was discovered on ${kept.discoveredAt}, more than a day ago`;
  }
  if (!kept.schemaStamp) {
    return 'the org did not give its clock when the graph kept was discovered';
  }
  return undefined;
}

/** Why a graph is discovered again when the counts of what it holds as empty were not given. */
const notSaid = (why: string): string =>
  `the source could not say whether the objects empty then still are: ${why}`;

/** How many of the objects filled since a reason names. */
const FILLED_NAMED = 3;

/**
 * Why a kept graph would leave records out: an object it holds as empty has
 * some now. Discovery leaves an empty table out of the graph, and a record
 * created in it changes no schema: reused as it was, the graph left the new
 * records out of every selection and extraction for a day, and nothing said
 * so. `undefined` when every one is still empty; a count the org would not
 * give is a reason too, a discovery being what then tells.
 *
 * The counts go five to a composite, which costs the org one request, and
 * hold the activities the org archived, as those of a discovery do.
 *
 * @param connect - The connection to the source, asked for only when the
 *   graph left an object out as empty.
 */
export async function filledSince(
  kept: KeptDiscovery,
  connect: () => Promise<Connection>,
  signal?: AbortSignal,
): Promise<string | undefined> {
  // An object the org refused to describe or count was not found empty.
  const empty = kept.graph.nodes
    .filter(
      (node) =>
        !node.included &&
        node.recordCount === 0 &&
        node.status !== 'error' &&
        node.recordCountUnknown !== true,
    )
    .map((node) => node.objectApiName);
  if (empty.length === 0) return undefined;
  try {
    const counts = await sweepCountsOf(
      compositeReader(compositeConnectionOf(await connect()), signal),
    )(empty.map((name) => `SELECT COUNT() FROM ${sanitizeSoqlObjectName(name)}`));
    const filled = empty.filter((_, i) => {
      const count = counts[i];
      return typeof count === 'number' && count > 0;
    });
    if (filled.length > 0) {
      const named = filled.slice(0, FILLED_NAMED).join(', ');
      const more = filled.length - FILLED_NAMED;
      return (
        `${named}${more > 0 ? ` and ${more} more` : ''} held no record when the graph kept was ` +
        `discovered, on ${kept.discoveredAt}, and ${filled.length === 1 ? 'holds' : 'hold'} some now`
      );
    }
    const refused = counts.flatMap((count, i) =>
      typeof count === 'number' ? [] : [`${empty[i]}: ${count.reason}`],
    );
    return refused.length > 0 ? notSaid(refused[0]) : undefined;
  } catch (err: unknown) {
    return notSaid(extractErrorMessage(err));
  }
}

/**
 * The stamp of a discovery from the org's clock as it began: to the second
 * below, and a second before it. The org compares a schema change with it to
 * the second, and a change in the second the discovery began may have come
 * after it: taken for one before, the graph would be reused without it.
 */
export function schemaStampOf(orgTime: string): string | undefined {
  const at = Date.parse(orgTime);
  if (Number.isNaN(at)) return undefined;
  return new Date(Math.floor(at / 1000) * 1000 - 1000).toISOString();
}
