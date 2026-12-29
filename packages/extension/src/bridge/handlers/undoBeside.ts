/**
 * What the confirmation of a removal asks before one part of a run stopped
 * and taken up goes: what the removal takes from under the records of the
 * other parts changed since them. Read against what the removal reads them
 * against, by the same records, dates and stamps of the part. Read only.
 */

import type { Connection } from 'jsforce';
import * as z from 'zod';
import {
  forgeRemovalPlanLeft,
  forgeRunCountsCreated,
  forgeRunCreatedRecords,
  forgeRunRecordsLeft,
  type ForgeExecutionResult,
  type ForgeRemovalLeftCount,
  type ForgeRemovalPlan,
  type ForgeRemovalSpan,
  type ForgeRunObjectRecords,
  type ForgeWrittenBetween,
} from '@sandforge/shared';
import {
  underOtherPartsOf,
  type RemovalOrg,
  type RowsUnderOtherParts,
  type RunLaterPart,
  type RunPartAlongside,
  type RunRecords,
} from '../../modules/forge/ForgeRunRemoval.js';
import { spansOf } from '../../modules/forge/removalOutcome.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { TimeoutError, TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { validatePayload } from '../validatePayload.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

/** How long the count may take, in milliseconds. */
const BESIDE_TIMEOUT_MS = 60_000;

/** The part asked about, and what of its removal the question follows. */
export const undoBesidePayloadSchema = z.object({
  forgeId: z.string().min(1).max(200),
  again: z.boolean().optional(),
  includeChanged: z.boolean().optional(),
});

/** Where the ids of a run its history entry does not hold are kept. */
interface InJournal {
  journalId: string;
  part: number;
}

/** The records of a run, and what lets the file they are read from go. */
interface RecordsRead {
  records: ForgeRunObjectRecords[] | RunRecords;
  close: () => void;
}

/** How many records of each object the run of a plan kept with their ids created. */
export function forgeRemovalPlanCreated({ objects }: ForgeRemovalPlan): ForgeRemovalLeftCount[] {
  return objects.map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length }));
}

/** A part of a run whose removal is asked about. */
export interface PartAskedAbout {
  forgeId: string;
  /** Its history entry, or, once the history no longer lists it, the plan kept of it. */
  entry?: ForgeExecutionResult;
  kept?: ForgeRemovalPlan;
  /** Every record the run created, those an earlier removal took included. */
  again: boolean;
  /** The removal takes the records changed since the run too. */
  includeChanged: boolean;
  signal: AbortSignal;
  /** Where what is opened to read is left, to be let go once the count is made or given up. */
  closes: Array<() => void>;
}

/** What the removal of the part reads of it and of the others, as the handler reads them. */
export interface PartReads {
  org: RemovalOrg;
  /** The records a journal holds of a part, or why they are gone. */
  journalRecords(
    inJournal: InJournal,
    undo: ForgeRemovalPlan['undo'],
    again: boolean,
  ): Promise<RecordsRead | { gone: string }>;
  /** When the target dated the writes of a part, by its journal. */
  datedByJournal(of: {
    journalId?: string;
    part?: number;
  }): Promise<ForgeWrittenBetween | undefined>;
  /** The other parts of the run. */
  otherParts(): Promise<{
    parts: ReadonlyArray<{ alongside: RunPartAlongside }>;
    spans: ForgeRemovalSpan[];
    laterParts: RunLaterPart[];
    close: () => void;
  }>;
  /** The part with its dates and its stamps, as a removal takes it. */
  alongside(
    records: RecordsRead['records'],
    span: ForgeWrittenBetween | undefined,
    run: ForgeExecutionResult | ForgeRemovalPlan,
    inJournal: InJournal | undefined,
    laterParts: readonly RunLaterPart[],
  ): Promise<RunPartAlongside>;
}

/** The part of a journal the ids of the part asked about are in; undefined when its entry holds them. */
function journalOf({ entry, kept }: PartAskedAbout): InJournal | undefined {
  if (kept) return kept.inJournal;
  return entry?.remapInJournal && entry.journalId && entry.journalPart !== undefined
    ? { journalId: entry.journalId, part: entry.journalPart }
    : undefined;
}

/** The records its removal takes. */
async function recordsOf(
  asked: PartAskedAbout,
  inJournal: InJournal | undefined,
  reads: PartReads,
): Promise<RecordsRead> {
  const { entry, kept, again } = asked;
  if (inJournal) {
    const read = await reads.journalRecords(inJournal, (entry ?? kept)?.undo, again);
    if ('gone' in read) throw new Error(read.gone);
    return read;
  }
  const ofEntry = again ? forgeRunCreatedRecords : forgeRunRecordsLeft;
  return {
    records: entry ? ofEntry(entry) : kept ? forgeRemovalPlanLeft(kept) : [],
    close: () => {},
  };
}

/**
 * Count, by object, what the removal of the part would take from under the
 * records of the other parts changed since them.
 *
 * @returns Undefined when it was stopped while it read.
 * @throws When the ids of the part are gone, or the org refuses a read.
 */
export async function rowsUnderOtherParts(
  asked: PartAskedAbout,
  reads: PartReads,
): Promise<RowsUnderOtherParts | undefined> {
  const { entry, kept } = asked;
  const run = entry ?? kept;
  if (!run) return { under: [], unread: [] };
  const inJournal = journalOf(asked);
  const { records, close } = await recordsOf(asked, inJournal, reads);
  asked.closes.push(close);
  const others = await reads.otherParts();
  asked.closes.push(others.close);
  const journal = {
    journalId: entry?.journalId ?? inJournal?.journalId,
    part: entry?.journalPart ?? inJournal?.part,
  };
  const { plan, span, ...read } = await reads.alongside(
    records,
    run.writtenBetween ?? (await reads.datedByJournal(journal)),
    run,
    inJournal,
    others.laterParts,
  );
  const created = entry
    ? forgeRunCountsCreated(entry)
    : kept && !inJournal
      ? forgeRemovalPlanCreated(kept)
      : undefined;
  return underOtherPartsOf(reads.org, plan, {
    ...span,
    ...read,
    removalSpans: spansOf(run.removalSpans, others.spans),
    ...(entry?.runUserId ? { runUserId: entry.runUserId } : {}),
    readWhoChanged: true,
    ofPart: { part: asked.forgeId, ...(created ? { created } : {}) },
    otherParts: others.parts.map((part) => part.alongside),
    includeChanged: asked.includeChanged,
    signal: asked.signal,
  });
}

/** Where the runs a part is one of are kept, and what reads them in their target. */
export interface PartsKept {
  entryOf(forgeId: string): ForgeExecutionResult | undefined;
  keptPlan(forgeId: string): Promise<ForgeRemovalPlan | undefined>;
  /** The objects the other parts of the run left records of in the target. */
  otherPartObjects(forgeId: string, targetOrgId: string): Promise<string[]>;
  readsOn(conn: Connection, forgeId: string, targetOrgId: string): PartReads;
}

/**
 * Answer `forge:undo-beside:request`: the part taken up removed first, the
 * items it wrote go from under an order of the first a colleague changed. A
 * run of one part is answered without a read of the org.
 */
export async function answerUndoBeside(
  deps: HandlerDeps,
  msg: InboundRequest,
  runs: PartsKept,
): Promise<void> {
  const parsed = validatePayload(undoBesidePayloadSchema, msg, 'forge:undo-beside:error', deps);
  if (!parsed) return;
  const { forgeId, again = false, includeChanged = false } = parsed;
  const stop = new AbortController();
  const closes: Array<() => void> = [];
  try {
    const entry = runs.entryOf(forgeId);
    const kept = entry ? undefined : await runs.keptPlan(forgeId);
    const targetOrgId = (entry ?? kept)?.targetOrgId;
    const count = async (org: string) => {
      const conn = await getJsforceConnection(org, deps.orgRegistry, deps.orgManager);
      return rowsUnderOtherParts(
        { forgeId, entry, kept, again, includeChanged, signal: stop.signal, closes },
        runs.readsOn(conn, forgeId, org),
      );
    };
    const found =
      !targetOrgId || (await runs.otherPartObjects(forgeId, targetOrgId)).length === 0
        ? { under: [], unread: [] }
        : await new TimeoutManager(BESIDE_TIMEOUT_MS).withTimeout('forge:undo-beside', () =>
            count(targetOrgId),
          );
    if (!found) return;
    deps.broker.postToWebview(
      buildResponse(deps, msg, 'forge:undo-beside:response', { forgeId, ...found }),
    );
  } catch (error: unknown) {
    const isTimeout = error instanceof TimeoutError;
    sendHandlerError(deps, 'forge:undo-beside', 'forge:undo-beside:error', msg, error, {
      code: isTimeout ? 'TIMEOUT' : 'QUERY_ERROR',
      retryable: isTimeout,
    });
  } finally {
    stop.abort();
    for (const close of closes) close();
  }
}
