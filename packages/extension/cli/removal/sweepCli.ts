/**
 * What a removal of the command line reads of the run it takes back, and what
 * it says of its sweep: the summary and its journal, the plan of the removal,
 * the other runs of this machine a sweep must leave alone, the classes a
 * sweep takes, and the automation of the target that held records back.
 *
 * Every command that takes a run back reads them: the clone's removal, Seed's,
 * Sync's, Frozen's and Autopilot's, the recovery of an environment and the
 * reaction of the org a run reads (`orgReactionCli.ts`). Those commands still
 * import them from `sandforge-clone.ts`, which gives them on, and so still
 * load the clone script whole; what this module spares is the edit: a change
 * to one removal no longer touches the clone script.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join as joinPath, resolve as resolvePath } from 'node:path';
import type { Connection } from 'jsforce';
import { z } from 'zod';
import { journalDirOf } from '../journalDir.js';
import { ownOptionWords, relayTakes, relayedBy } from '../relayWords.js';
import { heldLines, keptForThoseThatStay } from './keptWords.js';
import { organizationIdOfJournal } from './otherOrgWords.js';
import { reasonLines } from './reasonLines.js';
import { idsOf, runPartName, type RunPart } from '../cloneRunParts.js';
import type {
  ForgeLastModified,
  ForgeRemovalLeftCount,
  ForgeRemovalSpan,
  ForgeRunObjectRecords,
  ForgeSweepClasses,
  ForgeSweepHandWork,
  ForgeSweepLeftClass,
  ForgeSweepListing,
  ForgeSweepResult,
  ForgeTargetAutomation,
  ForgeUndoObjectResult,
} from '@sandforge/shared';
import { forgeRunCreatedRecords, redatedInAll, withUnattributed } from '@sandforge/shared';
import {
  removalOrg,
  type AutomationHeld,
  type RunRemovalOptions,
} from '../../src/modules/forge/ForgeRunRemoval.js';
import { lastModifiedSchema } from '../../src/modules/forge/changedWhileWriting.js';
import { notesFileOf, storageWrittenDirIn } from '../../src/modules/forge/storageWritten.js';
import { changedAsItWroteSchema } from '../../src/modules/forge/journalChanges.js';
import { unansweredShape } from '../../src/modules/forge/updatesSent.js';
import { DUPLICATE_SET_OBJECT } from '../../src/modules/forge/duplicateRecordSets.js';
import { handWorkCounts } from '../../src/modules/forge/handWorkOfCalls.js';
import { openWritesOfClone } from '../../src/modules/forge/clonesBeside.js';
import {
  spansMeet,
  withLastCall,
  type Span,
  type UnansweredWrite,
} from '../../src/modules/forge/runsBesideCalls.js';
import { filesNotRead, keptRunsRead, runNotRead } from '../../src/modules/forge/runsNotRead.js';
import { runsBesideWords } from '../../src/modules/forge/runsBesideWords.js';
import { callRecordLines, callWindowLines, recordLines, recordNamed } from './recordLines.js';
import { actionOfRun, openWritesOf } from '../../src/modules/sync/openWrites.js';
import { unfinishedWords } from '../../src/modules/forge/sweepReads.js';
import {
  SWEEP_LEAD_MS,
  SWEEP_LOOK_BOUND,
  SWEEP_TRAIL_MS,
  sweepAutomationOf,
  sweepCountsOf,
  type SweepInput,
  type SweepOptions,
  type SweepOrg,
  type SweepParts,
  type SweepTies,
} from '../../src/modules/forge/ForgeRunSweep.js';
import {
  auditedRunsOf,
  inSweepWindow,
  notedRunsOn,
} from '../../src/bridge/handlers/removalSweep.js';
import { diskAuditTrail } from '../../src/modules/audit/diskAuditTrail.js';
import type { EarlierRemovals } from '../../src/modules/forge/cloneRunRemovals.js';
import {
  compositeConnectionOf,
  compositeReader,
} from '../../src/modules/checkpoint/compositeQueries.js';
import { nodeSyncRunCreations, type SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { SEED_RUNS_DIR } from '../../src/modules/seed/SeedRunCreations.js';
import {
  TargetAutomationReader,
  answerOf,
  targetAutomationQueries,
  toolingAnswersOf,
  toolingCompositeBody,
  toolingRetrievesOver,
} from '../../src/modules/forge/TargetAutomationReader.js';
import {
  ForgeRunJournal,
  nodeRunJournal,
  type ForgeRunJournalRead,
} from '../../src/modules/forge/ForgeRunJournal.js';
import { headOrSaid, saySetupUnread } from '../../src/modules/forge/journalUnread.js';
import { heardAnswersOf, type HeardAnswers } from '../../src/modules/forge/ForgeInFlight.js';
import { createdTogether, unattributedTogether } from '../../src/modules/forge/idsTogether.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import { homeOfRunFile } from '../homeOfRunFile.js';
import type { AuditAction, MutedAutomation } from '@sandforge/shared';
import { refusalOfSummary, refusedSummaryWords } from '../runRefused.js';
import { commandOf } from '../invocation.js';
import {
  KEPT_ONCE_CHANGED_AGAIN,
  namedIn,
  redatedByAutomationLines,
} from './redatedByAutomation.js';
import {
  callWritesOf,
  unansweredCallsOf,
  windowOfItsJournal,
  writtenOverOf,
} from './writtenOver.js';
import { writtenSince } from '../../src/modules/seed/seedRunSweep.js';

/** A 15- or 18-character Salesforce ID. */
const SF_ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;

/** An SObject or field API name — the pattern the ForgeConfig schema enforces. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/**
 * What reads the target's automation through its connection, as Review reads
 * it in the extension: the flows over the regular API, the triggers and the
 * start conditions over the Tooling API. Exported so it can be tested.
 */
export function targetAutomationReader(conn: Connection): TargetAutomationReader {
  return new TargetAutomationReader({
    query: async (_orgId, soql) =>
      answerOf(
        {
          query: async (q) => conn.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
    toolingQuery: async (_orgId, soql) =>
      answerOf(
        {
          query: async (q) => conn.tooling.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.tooling.queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
    // The start conditions and definitions, many a request, as the panel reads them.
    toolingQueries: async (_orgId, soqls) =>
      toolingAnswersOf(
        await conn.request({
          method: 'POST',
          url: '/tooling/composite',
          body: JSON.stringify(toolingCompositeBody(`/services/data/v${conn.version}`, soqls)),
          headers: { 'Content-Type': 'application/json' },
        }),
        soqls.length,
      ),
    // The flow versions and rules themselves, retrieved many more a request.
    toolingRetrieves: (_orgId, reads) => toolingRetrievesOver(conn)(reads),
    // What of a sandbox still names production, as the panel reads it.
    readEndpoints: targetAutomationQueries(async () => conn).readEndpoints,
  });
}

/** A Salesforce id, as every id of a summary is. */
const summaryIdSchema = z.string().regex(SF_ID_RE, 'not a Salesforce id');

/** A date as the command writes one, `toISOString()`. */
const summaryDateSchema = z.iso.datetime();

/** An automation a run's mute named, as its summary keeps it: words only, said back. */
const mutedEntrySchema = z.object({
  objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
  kind: z.enum(['flow', 'trigger', 'process', 'workflowRule']),
  name: z.string().max(255),
});

/**
 * What a run's mute kept quiet and what still ran, as its summary keeps it
 * (`MutedAutomation`): a sweep says it with what it found, since what still
 * ran may have made it. The rest of the mute is not read. Exported for the
 * removals of Sync and Seed, whose summaries keep it in their result.
 */
export const runMuteSchema = z.object({
  silenced: z.array(mutedEntrySchema.extend({ permission: z.string().max(255) })),
  stillRan: z.array(
    mutedEntrySchema.extend({
      why: z.enum(['noBypass', 'managedPackage', 'notRead', 'noPermissionSet']),
    }),
  ),
});

/**
 * The first of `values` that is a Salesforce id: the user a run wrote as,
 * wherever its summary or its file keeps it. It goes into a sweep's queries:
 * anything else is left out, and the removal reads the user from the run's
 * records. Exported so it can be tested.
 */
export function runUserIdOf(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && SF_ID_RE.test(value)) return value;
  }
  return undefined;
}

/**
 * What a removal reads of a `--json` summary. The file is external input,
 * anyone may have edited it, and its ids end up in the removal's queries and
 * deletes: each is checked for an id, and each object for an API name, before
 * any org is contacted.
 */
const runSummarySchema = z.object({
  tool: z.literal('sandforge-clone'),
  version: z.literal(1),
  source: z.string(),
  target: z.string().min(1),
  targetOrgId: summaryIdSchema.optional(),
  // The record a clone of one record started from, or the tables a clone of
  // whole tables read: what its lines call the run.
  record: z.string().optional(),
  objects: z
    .array(
      z.object({
        objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
        where: z.string().max(512).optional(),
      }),
    )
    // As many as a graph holds nodes: a clone of the whole org read back from
    // its journal names every object it copied.
    .max(2_000)
    .optional(),
  // A clone of the whole org: its removal says the sweep is off unless asked.
  wholeOrg: z.literal(true).optional(),
  // A clone from records: the object of its roots, and whether a query chose
  // them or the line named them. One that does not read is left unsaid.
  roots: z
    .object({
      objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
      from: z.enum(['query', 'records']),
    })
    .optional()
    .catch(undefined),
  dryRun: z.literal(false),
  // Below none in a summary a clone wrote across a clock the machine set
  // back (`elapsedSince`): read as a run that took none, never refused.
  elapsedMs: z.number().transform((ms) => Math.max(0, ms)),
  finishedAt: summaryDateSchema.optional(),
  // The journal of the run, and which part of it this summary is of: where a
  // summary past the bound keeps the ids.
  journal: z.string().min(1).max(4096).optional(),
  part: z.number().int().nonnegative().optional(),
  result: z.object({
    remapInJournal: z.literal(true).optional(),
    // Of a clone from records, its roots as the run read them: what its
    // lines count it by.
    roots: z.object({ read: z.number().int().nonnegative() }).optional().catch(undefined),
    remapTable: z.record(summaryIdSchema, summaryIdSchema),
    existingSourceIds: z.array(summaryIdSchema),
    updatedSourceIds: z.array(summaryIdSchema),
    // Of `existingSourceIds`, what --upsert wrote over, per object, as the
    // run's journal names it: what a sweep ties a record to beside what the
    // run created.
    updatedByObject: z
      .array(
        z.object({
          objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
          sourceIds: z.array(summaryIdSchema),
        }),
      )
      .optional(),
    createdByObject: z.array(
      z.object({
        objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
        sourceIds: z.array(summaryIdSchema),
      }),
    ),
    withTheirRecordSourceIds: z.array(summaryIdSchema).optional(),
    // The relations of contacts the target held whose empty fields the run
    // filled, which its removal empties again. One that does not read refuses
    // the removal of none of its records.
    directRelations: z
      .object({
        filled: z
          .object({
            relations: z.array(
              z.object({
                id: summaryIdSchema,
                fields: z.array(z.string().regex(API_NAME_RE, 'not an API name')),
                found: z.object({ at: summaryDateSchema, by: summaryIdSchema }).optional(),
              }),
            ),
            sentAt: summaryDateSchema.optional(),
          })
          .optional(),
      })
      .optional()
      .catch(undefined),
    // The records a Bulk API job of the run wrote that no row was matched to,
    // by target id, as its journal keeps them: the run's, which its removal
    // takes with the rest of their object.
    unattributed: z
      .array(
        z.object({
          objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
          ids: z.array(summaryIdSchema),
        }),
      )
      .optional(),
    writtenBetween: z
      .object({
        first: summaryDateSchema,
        last: summaryDateSchema,
        // One that does not read tells nothing, and refuses no removal.
        lastModified: lastModifiedSchema.optional().catch(undefined),
        changedAsItWrote: changedAsItWroteSchema.optional().catch(undefined),
        ...unansweredShape,
      })
      .optional(),
    // Of a run whose dates could not be read back, which says no window.
    changedAsItWrote: changedAsItWroteSchema.optional().catch(undefined),
    mayHaveBeenWritten: z
      .array(
        z.object({
          objectApiName: z.string().regex(API_NAME_RE, 'not an API name'),
          sourceIds: z.array(summaryIdSchema),
        }),
      )
      .optional(),
    // The user the run wrote as: what the target's automation made for it
    // was created as that user. Absent from a run that did not keep it, whose
    // removal reads it from the run's own records.
    runUserId: summaryIdSchema.optional(),
  }),
  // What the run's mute kept quiet, and what still ran: the sweep says it
  // with what it found, as what still ran may have made it.
  mutedAutomation: runMuteSchema
    .optional()
    // A mute that does not read is left unsaid; the run's records still go.
    .catch(undefined),
});

/** A summary a removal can take its run back from. */
export type RunSummary = z.infer<typeof runSummarySchema>;

/**
 * The summary `--remove` and `--verify` take a run back from, read from the
 * file they are given: a summary as `parseRunSummary` reads it, its ids read
 * from the part of the journal it names whenever that journal is there; or
 * the journal of a run itself, every part of it, as one run. Exported so it
 * can be tested.
 *
 * The journal is written call by call, and the summary of a run of whole
 * tables object by object: killed part way, one said 60 records written
 * while its journal held 5 400, and a removal from the summary would have
 * left 5 340 behind. Read from the journal, the summary's ids are what the
 * run wrote, and what a reconciliation found since of the calls it had under
 * way; the summary's own stand when the journal is gone, and beside the
 * journal's where the disk filled up before the journal took them
 * ({@link namedByTheSummaryAlone}).
 *
 * @param target - The org the command was told to reach: what a journal,
 *   which names its org by id, is reached by.
 */
export async function runSummaryOfFile(
  filePath: string,
  text: string,
  target: string,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<{ summary: RunSummary } | { refusal: string }> {
  const newline = text.indexOf('\n');
  const first = newline >= 0 ? text.slice(0, newline) : text;
  if (/^\{"run":/.test(first)) return runSummaryOfJournal(filePath, target, journals);
  const read = parseRunSummary(text);
  if ('refusal' in read) return read;
  const { journal, part } = read.summary;
  const kept =
    journal !== undefined && part !== undefined ? await journals.readAt(journal, part) : undefined;
  if (!kept) {
    if (!read.summary.result.remapInJournal) return read;
    const objects = (read.summary.objects ?? []).map((object) => object.objectApiName);
    if (journal === undefined || part === undefined) {
      return {
        refusal:
          'keeps the ids of its records in a journal it does not name. ' +
          journalGoneWords(target, objects),
      };
    }
    return {
      refusal:
        `keeps the ids of its records in ${journal}, which cannot be read. ` +
        journalGoneWords(target, objects),
    };
  }
  return {
    summary: {
      ...read.summary,
      result: {
        ...read.summary.result,
        remapTable: kept.remap.table,
        existingSourceIds: kept.remap.linked,
        updatedSourceIds: [],
        updatedByObject: kept.remap.updatedByObject,
        createdByObject: kept.remap.createdByObject,
        ...(kept.remap.withTheirRecord
          ? { withTheirRecordSourceIds: kept.remap.withTheirRecord }
          : {}),
        ...(kept.unattributed ? { unattributed: kept.unattributed } : {}),
        ...namedByTheSummaryAlone(kept, read.summary.result, () => journals.sourceIdsAt(journal!)),
        ...filledOf(kept),
      },
    },
  };
}

/**
 * What a summary names itself that the part of its journal it is of, `kept`,
 * does not, with the ids of `kept`: nothing when that part names it all. The
 * disk full as the target answered a call, the journal names none of the
 * call's records and the summary printed after it names them all: read from
 * the journal alone, a removal left them there, said the run had created
 * nothing, and ended well.
 *
 * What the run linked to or wrote over is added only when no line of the
 * journal names it: a record matched by its name is on a line that says no
 * object, which `kept` leaves out.
 *
 * @param named - The source ids every line of the journal names, read only
 *   when the summary names one `kept` does not.
 */
function namedByTheSummaryAlone(
  kept: Pick<ForgeRunJournalRead, 'remap' | 'unattributed'>,
  own: RunSummary['result'],
  named: () => ReadonlySet<string>,
): Partial<RunSummary['result']> {
  const { table, linked, withTheirRecord, createdByObject } = kept.remap;
  const unsaid = (id: string): boolean =>
    table[id] === undefined && own.remapTable[id] !== undefined;
  let onALine: ReadonlySet<string> | undefined;
  const onNoLine = (id: string): boolean => unsaid(id) && !(onALine ??= named()).has(id);
  const created = own.createdByObject.flatMap(({ sourceIds }) => sourceIds.filter(unsaid));
  const held = own.existingSourceIds.filter(onNoLine);
  const updated = own.updatedSourceIds.filter(onNoLine);
  const added = [...created, ...held, ...updated];
  const remapTable = {
    ...table,
    ...Object.fromEntries(added.map((id) => [id, own.remapTable[id]])),
  };
  const heldNow = new Set(held);
  return {
    ...(added.length > 0
      ? {
          remapTable,
          existingSourceIds: [...linked, ...held],
          updatedSourceIds: updated,
          createdByObject: createdTogether(createdByObject, own.createdByObject, unsaid),
          withTheirRecordSourceIds: [
            ...(withTheirRecord ?? []),
            ...(own.withTheirRecordSourceIds ?? []).filter((id) => heldNow.has(id)),
          ],
        }
      : {}),
    ...(own.unattributed
      ? {
          unattributed: unattributedTogether(kept.unattributed ?? [], own.unattributed, remapTable),
        }
      : {}),
  };
}

/** What the summary of a run says of the records it wrote, for the calls its journal names no answer of. */
function heardOf({ result }: Pick<RunSummary, 'result'>): HeardAnswers {
  return heardAnswersOf({
    table: result.remapTable,
    created: result.createdByObject,
    existing: result.existingSourceIds,
    mayHaveBeenWritten: result.mayHaveBeenWritten,
    unattributed: result.unattributed,
  });
}

/**
 * The run whose summary `file` holds, as `--resume` and `--remove` are given
 * it: its journal, and what the summary says of the records that journal
 * could not take. Nothing for a journal, or a file that is no summary of a
 * run that kept one.
 */
export function runOfSummary(file: string): { journal: string; heard: HeardAnswers } | undefined {
  if (file.endsWith('.ndjson') || !existsSync(file)) return undefined;
  const read = parseRunSummary(readFileSync(file, 'utf8'));
  if ('refusal' in read || read.summary.journal === undefined) return undefined;
  return { journal: resolvePath(read.summary.journal), heard: heardOf(read.summary) };
}

/**
 * What still takes back the records of a run whose ids were kept in a
 * journal that is gone, as the panel says it (`JOURNAL_GONE`) in the
 * command's words: the checkpoint taken before the run, or the emptying of
 * its objects — every record of them, not only the run's. It said the
 * journal could not be read, and nothing more. Exported so it can be tested.
 *
 * @param objects - The objects the run read, when its summary names them.
 */
export function journalGoneWords(target: string, objects: readonly string[] = []): string {
  const named = objects.length > 0 ? objects.join(',') : '<its objects>';
  return (
    'Its records can no longer be deleted or verified from here. A checkpoint taken before the ' +
    `run rewinds ${target}: ${commandOf('checkpoint')} list --org ${target} names them, ` +
    `${commandOf('checkpoint')} rewind --org ${target} --checkpoint <id> rewinds to one. Without ` +
    `one, ${commandOf('empty')} --target ${target} --objects ${named} --dry-run says what ` +
    "emptying its objects would delete: every record of them, not only the run's."
  );
}

/** The relations whose empty fields a run filled, as its journal names every one of them. */
function filledOf({
  relationsFilled: relations,
  relationsFilledAt: sentAt,
}: Pick<ForgeRunJournalRead, 'relationsFilled' | 'relationsFilledAt'>): Pick<
  RunSummary['result'],
  'directRelations'
> {
  return relations
    ? { directRelations: { filled: { relations, ...(sentAt !== undefined ? { sentAt } : {}) } } }
    : {};
}

/** The summary of every part of the run the journal at `filePath` keeps: see `runSummaryOfFile`. */
async function runSummaryOfJournal(
  filePath: string,
  target: string,
  journals: ForgeRunJournal,
): Promise<{ summary: RunSummary } | { refusal: string }> {
  const read = await journals.readAt(filePath, 'all');
  if (!read) {
    const unread = await journals.headUnread(filePath);
    return { refusal: `is not the journal of a run${unread === undefined ? '' : `: ${unread}`}.` };
  }
  saySetupUnread(filePath, read);
  const end = await journals.lastEndAt(filePath);
  // A run a killed process left has no end, and the one a window gives a run
  // it finds interrupted is when it found it: its last call is when it
  // stopped, or, in a journal that says when none went, its start. Never when
  // the file was last written: a removal keeps there what it finds of the
  // calls, and what a colleague had changed since the run went as the run's.
  // One that says no date at all is dated by none.
  const recordedAt = [
    end?.status === 'interrupted' ? undefined : end?.at,
    journals.writeBoundsAt(filePath).stoppedAt,
    read.startedAt,
  ].find((date) => summaryDateSchema.safeParse(date).success);
  const elapsed = Date.parse(recordedAt ?? '') - Date.parse(read.startedAt);
  const startedWith = read.resume?.startedWith;
  const record = read.resume?.recordId ?? startedWith?.config.recordId;
  // A clone from records names its roots, as its journal does once it read
  // them: their object, and whether a query chose them.
  const fromRecords = read.roots ?? (startedWith?.config.queryScope === 'records' ? {} : undefined);
  const rootObject =
    read.roots?.objectApiName ??
    startedWith?.graph.nodes.find((node) => node.level === 0)?.objectApiName;
  const roots =
    fromRecords && rootObject !== undefined
      ? {
          objectApiName: rootObject,
          from:
            startedWith?.config.inputMode === 'soql' || read.roots?.query !== undefined
              ? ('query' as const)
              : ('records' as const),
        }
      : undefined;
  // A clone of whole tables names the tables its graph took, each under its
  // filter; a clone of the whole org, the objects it copied.
  const wholeOrg = !record && startedWith?.config.inputMode === 'org';
  const objects =
    !record && !fromRecords && startedWith && (startedWith.config.inputMode === 'soql' || wholeOrg)
      ? startedWith.graph.nodes
          .filter((node) => node.included)
          .map(({ objectApiName }) => {
            const where = startedWith.config.objectSoqlFilters?.[objectApiName];
            return where !== undefined ? { objectApiName, where } : { objectApiName };
          })
      : undefined;
  const parsed = runSummarySchema.safeParse({
    tool: 'sandforge-clone',
    version: 1,
    source: read.resume?.sourceOrgId ?? '',
    target,
    targetOrgId: organizationIdOfJournal(read),
    record: record ?? (objects ? undefined : ''),
    ...(objects ? { objects } : {}),
    ...(wholeOrg ? { wholeOrg: true } : {}),
    ...(roots ? { roots } : {}),
    dryRun: false,
    elapsedMs: Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0,
    ...(recordedAt !== undefined ? { finishedAt: recordedAt } : {}),
    journal: filePath,
    result: {
      ...(read.roots ? { roots: { read: read.roots.ids.length } } : {}),
      remapTable: read.remap.table,
      existingSourceIds: read.remap.linked,
      updatedSourceIds: [],
      updatedByObject: read.remap.updatedByObject,
      createdByObject: read.remap.createdByObject,
      // What the platform wrote with the run's records goes with them, as a
      // summary says it: said to stay, it was ten person accounts' contacts.
      ...(read.remap.withTheirRecord
        ? { withTheirRecordSourceIds: read.remap.withTheirRecord }
        : {}),
      // The user it wrote as, which the journal keeps: what the target made
      // for the run is told by it, as from a summary.
      ...(read.runUserId ? { runUserId: read.runUserId } : {}),
      ...(read.unattributed ? { unattributed: read.unattributed } : {}),
      ...filledOf(read),
    },
  });
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.map(String).join('.') || 'the journal'}: ${issue.message}`);
    return {
      refusal: `is a journal the command cannot read the records of a run from: ${issues.join('; ')}.`,
    };
  }
  return { summary: parsed.data };
}

/**
 * The summary a `--json` run printed, read for a removal, or why it cannot be
 * one, said after the file's name: not JSON, not this command's, a dry run's,
 * which wrote nothing to take back, one printed before the summary said which
 * records the run created, or one whose ids or names are not what they should
 * be. Exported so it can be tested.
 */
export function parseRunSummary(text: string): { summary: RunSummary } | { refusal: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err: unknown) {
    return {
      refusal:
        `is not JSON (${err instanceof Error ? err.message : String(err)}): give the file a run ` +
        'wrote with --summary, the output of --json saved whole, or the journal the run named as it began.',
    };
  }
  const header = z.object({ tool: z.literal('sandforge-clone'), dryRun: z.boolean() });
  const run = header.safeParse(raw);
  if (!run.success) return { refusal: 'is not a summary sandforge clone printed with --json.' };
  if (run.data.dryRun) {
    return {
      refusal:
        'is the summary of a dry run, which wrote nothing to the target: there is nothing of it to delete.',
    };
  }
  const refused = refusalOfSummary(raw, 'sandforge-clone');
  if (refused) return { refusal: refusedSummaryWords(refused) };
  const recorded = z.object({ result: z.object({ createdByObject: z.array(z.unknown()) }) });
  if (!recorded.safeParse(raw).success) {
    return {
      refusal:
        'does not say which records the run created (createdByObject): it was printed before ' +
        'the summary said so, and the records the run created cannot be told from those the ' +
        'target already held. sandforge cleanup remains for such a run.',
    };
  }
  const parsed = runSummarySchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.map(String).join('.') || 'the summary'}: ${issue.message}`);
    return { refusal: `is not a summary a removal can read: ${issues.join('; ')}.` };
  }
  return { summary: parsed.data };
}

/**
 * What removing a run's records takes from its target, read from its summary
 * as the wizard reads a run's history entry (`forgeRunCreatedRecords`): per
 * object, the records the run created, children before their parents, the
 * last written first. A record the target held before the run — linked to,
 * matched by name, or written over by `--upsert` — is never the run's to
 * remove, whichever row maps to it. Exported so it can be tested.
 */
export function removalPlan(summary: Pick<RunSummary, 'result'>): ForgeRunObjectRecords[] {
  const { result } = summary;
  const plan = forgeRunCreatedRecords({
    idRemapTable: result.remapTable,
    idRemapExisting: [...result.existingSourceIds, ...result.updatedSourceIds],
    idRemapCreated: result.createdByObject,
  });
  return withUnattributed(plan, result.unattributed);
}

/**
 * Of an object's records, those the platform copied as the run wrote — the
 * lines of a quote the run synced with its opportunity, which the id map does
 * not hold —, said beside its counts: a plan of 2 quote lines once ended in
 * 4 deleted of 4, and nothing said where the other 2 came from. Of the
 * duplicate record sets the target's duplicate rules made of the run's
 * records, which the run never wrote, said so. Empty when there were none.
 * Exported so it can be tested.
 *
 * @param of - What wrote the records, as the command calls it.
 */
export function platformCopiesWords(
  object: { objectApiName?: string; planned: number; platformCopies?: number },
  of = 'run',
): string {
  const copies = object.platformCopies ?? 0;
  if (copies <= 0) return '';
  const wrote = object.planned - copies;
  if (object.objectApiName === DUPLICATE_SET_OBJECT) {
    return (
      ` (${wrote > 0 ? `${wrote} the ${of} wrote, and ` : ''}${copies} the target's duplicate ` +
      `rules made of the ${of}'s records)`
    );
  }
  return (
    ` (${wrote} the ${of} wrote, and ${copies} the platform copied between the ` +
    `quote the ${of} synced and its opportunity)`
  );
}

/**
 * What a removal took along that was not the run's, said under its object's
 * counts: the records added or changed since that the org deleted with the
 * ones the removal deleted, as a removal including changes asks. Taken unsaid,
 * a contact made by hand under an account of a Frozen load went with the
 * account, and the removal said "Contact: 4 deleted of 4", the load's four.
 * So is what came with the run's records that it did not write, made by the
 * platform or the target's automation as it wrote: the contact a trigger
 * made with an account of a load, unsaid, went with the account the same
 * way. Empty when it took none. Exported so it can be tested.
 *
 * @param of - What the removal takes back, as the command calls it.
 * @param deleted - What it says it did with them: a preview, what it would do.
 */
export function tookAlongLines(
  object: Pick<ForgeUndoObjectResult, 'tookAlong' | 'cameAlong' | 'tookOfOtherParts'>,
  of = 'run',
  deleted: 'also deleted' | 'would also delete' = 'also deleted',
): string[] {
  const taken = object.tookAlong;
  const came = object.cameAlong;
  const theirs = object.tookOfOtherParts;
  return [
    ...(taken && taken.count > 0
      ? [
          `      ${deleted} ${taken.count} record(s) that were not the ${of}'s, added or changed ` +
            `since it: ${taken.objects.join(', ')}`,
        ]
      : []),
    ...(came && came.count > 0
      ? [
          `      ${deleted} ${came.count} record(s) the ${of} did not write that came with its ` +
            `records, made as it wrote: ${came.objects.join(', ')}`,
        ]
      : []),
    ...(theirs && theirs.count > 0
      ? [
          `      ${deleted} ${theirs.count} record(s) another part of the ${of} wrote under them, ` +
            `which the org deletes only with them: ${theirs.objects.join(', ')}`,
        ]
      : []),
  ];
}

/** What a sweep could not tell of the target's automation, said in a line or two. */
function sweepGapLines(listing: Pick<ForgeSweepListing, 'automationGaps'>): string[] {
  const gaps = listing.automationGaps;
  if (!gaps) return [];
  return [
    ...(gaps.error
      ? [
          `  the target's automation could not all be read (${gaps.error}): what it creates may be missed`,
        ]
      : []),
    ...(gaps.flowsNotRead > 0
      ? [
          `  ${gaps.flowsNotRead} flow(s) on the run's objects not read: what they create is not looked at`,
        ]
      : []),
    ...(gaps.triggers > 0
      ? [
          `  ${gaps.triggers} Apex trigger(s) on the run's objects: what they create no metadata says`,
        ]
      : []),
  ];
}

/**
 * What a sweep could not look at, with what to do when another may, the hand
 * work that refuses it, and what it leaves whatever it is asked.
 */
function sweepNoteLines(
  listing: Pick<
    ForgeSweepListing,
    'unread' | 'handWork' | 'leftInPlace' | 'refusal' | 'automationGaps'
  >,
): string[] {
  const unfinished = unfinishedWords(listing);
  return [
    ...listing.unread.map((unread) => `  not looked at: ${unread.objectApiName}: ${unread.reason}`),
    ...(unfinished !== undefined ? [`  ${unfinished}`] : []),
    ...listing.handWork.map(
      (count) =>
        "  created by the run's user in the window, tied to nothing of the run: " +
        `${handWorkCounts([count])} (left): ` +
        (!count.ofCalls
          ? 'hand work, likely'
          : 'hand work, or what the run wrote in a call no answer came for: look at them in the ' +
            "org, and delete there the run's own"),
    ),
    ...(listing.leftInPlace
      ? [
          '  left, whatever the sweep is asked — records of an object the configuration ' +
            'deactivates and never deletes, and what hangs from them alone: ' +
            countsOfObjects(listing.leftInPlace),
        ]
      : []),
  ];
}

/** Objects named in one line at most; the rest are counted. */
const OBJECTS_NAMED = 10;

/**
 * Which records the hand work a list names is, for a person to look at them
 * in the org before they say whose they are: each by name and Id, two hundred
 * of an object at most, all of them under `--json`. Told to look at eight
 * cases, "--sweep-list lists them", the list named none. Which of what came
 * late, or is tied to nothing, is named the same way under the refusal that
 * says to delete there what is the run's.
 */
function handWorkRecordLines(
  objects: ReadonlyArray<Pick<ForgeSweepHandWork, 'objectApiName' | 'records'>> = [],
): string[] {
  return objects.flatMap(({ objectApiName, records = [] }) =>
    recordLines(
      objectApiName,
      records.map(
        (record) =>
          recordNamed(record) + (record.alike ? ' with the values of a row the call sent' : ''),
      ),
    ),
  );
}

/**
 * An option of a sweep, as a line names it to whoever reads it: the option
 * itself on this script's own output, or relayed by a command that takes it
 * (`sandforge-env destroy`, its `--sweep`); relayed by a command whose line
 * does not take it (an apply of `sandforge-env`, the MCP server's
 * `run_remove`), this script's own removal given it. Exported so it can be
 * tested.
 */
export function sweepOptionWords(option: string): string {
  if (relayTakes(option)) return option;
  const sweep = option === '--sweep-list' || option === '--sweep' ? '' : '--sweep ';
  return `this script's own removal with ${sweep}${option}`;
}

/**
 * What takes what a sweep kept, as a line says it: the option, or, relayed
 * by `sandforge-env`, which keeps what came late and what is tied to nothing,
 * that it keeps them and what takes them.
 */
function takenByWords(option: string): string {
  const by = relayedBy();
  return by === undefined
    ? `${option} deletes them`
    : `${by} keeps them; ${sweepOptionWords(option)} deletes them`;
}

/** `names`, the first {@link OBJECTS_NAMED} of them, and how many more. */
function someOf(names: readonly string[]): string {
  const more = names.length - OBJECTS_NAMED;
  return `${names.slice(0, OBJECTS_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Records per object, as a line says them: `Task: 2, Asset: 1`. */
function countsOfObjects(counts: readonly ForgeRemovalLeftCount[]): string {
  return counts.map((count) => `${count.objectApiName}: ${count.count}`).join(', ');
}

/**
 * What of one object's records falls in each class of a sweep, in words.
 * What changed since the run is said changed since the run: "by someone
 * else" was said of a task the run's own user had changed.
 */
function classWords(classes: ForgeSweepClasses, take: SweepClassArgs): string {
  const during = classes.changedDuring ?? 0;
  const changed = (classes.changed ?? 0) - during;
  const kept = take.includeChanged === true ? '' : ', kept';
  const ofCall = classes.ofCall ?? 0;
  const made = classes.made - ofCall;
  return [
    ofCall > 0
      ? `${ofCall} written by the run's call that got no answer, known by the values it sent`
      : '',
    made > 0
      ? `${made} made for the run` +
        ((classes.sameSave ?? 0) > 0 ? ` (${classes.sameSave} in the same save)` : '')
      : '',
    classes.madeOver > 0 ? `${classes.madeOver} under records the run wrote over` : '',
    classes.late > 0 ? `${classes.late} late` : '',
    classes.untied > 0 ? `${classes.untied} tied to nothing of the run` : '',
    changed > 0 ? `${changed} of them changed since the run${kept}` : '',
    during > 0
      ? `${during} of them changed by someone else while the run was still writing${kept}`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The classes of a sweep, as `ForgeSweepClasses` counts them. */
type SweepClassName = keyof NonNullable<ForgeSweepClasses['changedIn']>;

/**
 * Of one object's records in `name`, those a sweep that takes the class
 * deletes: all but what changed since the run, unless it includes what
 * changed, which it keeps.
 */
function goingIn(classes: ForgeSweepClasses, name: SweepClassName, take: SweepClassArgs): number {
  return classes[name] - (take.includeChanged === true ? 0 : (classes.changedIn?.[name] ?? 0));
}

/** The classes a sweep takes, as it is asked: each beside what is made for the run only where it is not refused. */
function classesTaken(listing: ForgeSweepListing, take: SweepClassArgs): SweepClassName[] {
  return [
    'made',
    'madeOver',
    ...(take.sweepLate === true && listing.lateRefusal === undefined ? ['late' as const] : []),
    ...(take.sweepUntied === true && listing.untied?.refusal === undefined
      ? ['untied' as const]
      : []),
  ];
}

/**
 * What a sweep takes of what it found, as it is asked: what is made for the
 * run, what came late with `--sweep-late`, what is tied to nothing with
 * `--sweep-untied`, each unless that is refused; of each, what changed since the
 * run only with `--include-changed`. A reload's list said "would delete 31"
 * of 31 tasks, and the reload kept the one changed since.
 */
function takenOf(listing: ForgeSweepListing, take: SweepClassArgs): number {
  const taken = classesTaken(listing, take);
  return listing.found.reduce((sum, { classes }) => {
    // An object past the bound has no class, and none of its records goes.
    if (!classes) return sum;
    return taken.reduce((all, name) => all + goingIn(classes, name, take), sum);
  }, 0);
}

/**
 * Per object, what a class a list read before a sweep is asked to take would
 * delete: what changed since the run in it stays, unless it is included.
 */
function goingOfClass(
  listing: ForgeSweepListing,
  name: 'late' | 'untied',
  counts: readonly ForgeRemovalLeftCount[],
  take: SweepClassArgs,
): ForgeRemovalLeftCount[] {
  return counts.flatMap((count) => {
    const classes = listing.found.find(
      (object) => object.objectApiName === count.objectApiName,
    )?.classes;
    const going = classes ? Math.min(count.count, goingIn(classes, name, take)) : count.count;
    return going > 0 ? [{ objectApiName: count.objectApiName, count: going }] : [];
  });
}

/**
 * What a sweep lists and keeps, said with what it takes: what came late, what
 * is tied to nothing — and why taking either is refused, when it is —, the objects
 * past the most it looks at, what the run's mute kept quiet and what still ran,
 * and, to whoever reads the list before a sweep, what it cannot tell from the
 * automation's (`handWorkTakenLines`). A list read before a sweep asked to
 * take what came late or is tied to nothing (`--sweep-list --sweep-late`)
 * says what each would take, of what it already counted it would delete:
 * said as "it would delete too", the one late item of a replay read as two.
 *
 * @param before - Whether the list is read before a sweep, not as one begins.
 */
function sweepClassLines(
  listing: ForgeSweepListing,
  take: SweepClassArgs,
  before: boolean,
): string[] {
  const lines: string[] = [];
  const late = listing.late ?? [];
  if (late.length > 0 && (take.sweepLate !== true || listing.lateRefusal !== undefined)) {
    lines.push(
      `kept, made late — tied to the run but created more than a minute after the record it ` +
        `hangs from, or by the org's Automated Process user: ${countsOfObjects(late)} ` +
        (listing.lateRefusal !== undefined
          ? `— --sweep-late is refused: ${listing.lateRefusal}`
          : `(${takenByWords('--sweep-late')})`),
      ...handWorkRecordLines(listing.refusedRecords?.late),
    );
  } else if (before && take.sweepLate === true) {
    const going = goingOfClass(listing, 'late', late, take);
    lines.push(
      'of what it would delete, made late, which --sweep-late deletes: ' +
        (going.length > 0 ? countsOfObjects(going) : late.length > 0 ? 'none' : 'none found'),
    );
  }
  const untied = listing.untied;
  if (untied && untied.objects.length > 0) {
    if (untied.refusal !== undefined) {
      lines.push(
        `kept, tied to nothing of the run: ${countsOfObjects(untied.objects)} — ` +
          `--sweep-untied is refused: ${untied.refusal}`,
        ...handWorkRecordLines(listing.refusedRecords?.untied),
      );
    } else if (take.sweepUntied !== true) {
      lines.push(
        `kept, created as the run's user in its window but tied to nothing of it: ` +
          `${countsOfObjects(untied.objects)} (${takenByWords('--sweep-untied')})`,
      );
    } else if (before) {
      const going = goingOfClass(listing, 'untied', untied.objects, take);
      lines.push(
        'of what it would delete, tied to nothing of the run, which --sweep-untied deletes: ' +
          (going.length > 0 ? countsOfObjects(going) : 'none'),
      );
    }
  } else if (before && take.sweepUntied === true) {
    lines.push(
      untied?.refusal !== undefined
        ? `with --sweep-untied, it would delete nothing tied to nothing of the run: ` +
            `--sweep-untied is refused: ${untied.refusal}`
        : 'of what it would delete, tied to nothing of the run, which --sweep-untied deletes: ' +
            'none found',
    );
  }
  if (listing.notLooked && listing.notLooked.length > 0) {
    lines.push(
      `not looked at, past the ${SWEEP_LOOK_BOUND} objects a sweep counts: ` +
        someOf(listing.notLooked),
    );
  }
  if (listing.muted) {
    const { silenced, stillRan } = listing.muted;
    lines.push(
      `the run's mute kept ${silenced.length} automation(s) quiet; ` +
        (stillRan.length > 0
          ? `what still ran may have made what is listed: ${someOf(
              stillRan.map((entry) => `${entry.name} (${entry.objectApiName})`),
            )}`
          : 'nothing of what the run fired still ran'),
    );
  }
  if (before) lines.push(...handWorkTakenLines(listing, take));
  return lines;
}

/**
 * What a sweep cannot tell from the automation's among what it would take,
 * said to whoever reads its list before it: a record made by hand as the
 * run's user where the automation makes them — under the run's records within
 * a minute of them, within a quarter of an hour with `--sweep-late`, anywhere
 * in the window with `--sweep-untied` — and one changed by hand before the
 * run's last write, which reads as unchanged. Run for real on the trap org, a
 * reload's list with --sweep-untied said none of it, and counted among what
 * it deletes a task the load's user had edited. Nothing when it takes none of
 * those classes.
 */
function handWorkTakenLines(listing: ForgeSweepListing, take: SweepClassArgs): string[] {
  // An object past the most a sweep counts is not swept: the page says
  // nothing of it either.
  const holds = (name: 'made' | 'madeOver' | 'late' | 'untied'): boolean =>
    listing.found.some(
      ({ overBound, classes }) =>
        !overBound &&
        // A record of a call is told by its values, never by what it hangs from.
        (classes?.[name] ?? 0) - (name === 'made' ? (classes?.ofCall ?? 0) : 0) > 0,
    );
  const made = holds('made') || holds('madeOver');
  const where = [
    made ? MADE_WHERE : '',
    // Said alone, what came late names the records it is made under.
    take.sweepLate === true && listing.lateRefusal === undefined && holds('late')
      ? `under ${made ? 'them' : "the run's records"} within a quarter of an hour with --sweep-late`
      : '',
    take.sweepUntied === true && listing.untied?.refusal === undefined && holds('untied')
      ? "anywhere in the run's window with --sweep-untied"
      : '',
  ].filter(Boolean);
  const ofCall = listing.found.some(({ classes }) => (classes?.ofCall ?? 0) > 0)
    ? [LOADED_AGAIN]
    : [];
  if (where.length === 0) return ofCall;
  return [
    ...ofCall,
    `${handWorkWords(`${where.join(', or ')}${where.length > 1 ? ',' : ''}`)}: check the ` +
      'names before a --sweep',
  ];
}

/** What a sweep cannot tell from the records of a call it knows by their values. */
const LOADED_AGAIN =
  "a record is known as the call's by its values and by when it was created, once no other run " +
  'of SandForge on this machine may have written it: the same rows loaded again with another ' +
  "tool, from another machine or by a CI, as the run's user, within ten minutes of the call read " +
  'the same: check the records listed as written by that call before a --sweep';

/** Where a sweep takes what the target's automation made for the run, asked nothing more. */
const MADE_WHERE = "under the run's records within a minute of them";

/**
 * What a sweep cannot tell from the automation's work among what it takes,
 * in words: said by the list read before a sweep (`handWorkTakenLines`), and
 * by a removal whose advice is a sweep (`automationHeldLines`).
 *
 * @param where - Where the sweep takes what it takes: {@link MADE_WHERE}, and
 *   what more it is asked to take.
 */
function handWorkWords(where: string): string {
  return (
    `a record made by hand as the run's user ${where} reads as the automation's, and one ` +
    "changed by hand before the run's last write as unchanged"
  );
}

/**
 * What a sweep would delete, said before anything is: the window and the
 * objects looked at, per object the records found with a few of their names
 * and how many fall in each class; those of a call no answer came for each by
 * name and Id, to be checked before a sweep; what it lists and keeps, and why;
 * what could not be looked at, and why the sweep would be refused. Exported so
 * it can be tested.
 *
 * @param take - What the removal asks the sweep to take beside what is made
 *   for the run (`--sweep-late`, `--sweep-untied`), said as the sweep begins;
 *   absent, the list is read before one.
 * @param before - Whether the list is read before a sweep: by default, when
 *   nothing is asked of it. A `--sweep-list` asked what came late or is tied
 *   to nothing is read before one, and counts and names what each would take.
 */
export function sweepListingLines(
  listing: ForgeSweepListing,
  target: string,
  take?: SweepClassArgs,
  before = take === undefined,
): string[] {
  const found = takenOf(listing, take ?? {});
  // Asked to take what changed, a sweep takes them for that.
  const taken = take?.includeChanged === true ? [] : classesTaken(listing, take ?? {});
  const automations = ({ classes }: ForgeSweepListing['found'][number]) =>
    redatedInAll(taken.map((name) => classes?.redatedByAutomation?.[name]));
  // The counts under it are of what it found: 4 tasks listed under "it would
  // delete 2 record(s)" read as 4 going, when 2 were late and stayed.
  const all = listing.found.reduce((sum, object) => sum + object.count, 0);
  const atLeast = listing.found.some((object) => object.overBound) ? ' or more' : '';
  return [
    listing.window
      ? `a sweep looks in ${target} for what the run's user created from ${listing.window.from} ` +
        `to ${listing.window.to} that the run's id map does not hold, in: ${someOf(listing.looked)}`
      : `a sweep of ${target} cannot tell the window the run wrote in`,
    ...callWindowLines(listing),
    ...(listing.found.length > 0
      ? [
          `it found ${all}${atLeast} record(s) and would delete ` +
            (found > 0 ? `${found} of them, children first` : 'none of them') +
            '; per object, all it found:',
          ...listing.found.flatMap((object) => [
            `  ${object.objectApiName}: ${object.count}` +
              (object.overBound ? ' or more (over the bound: none would be deleted)' : '') +
              (object.classes ? ` — ${classWords(object.classes, take ?? {})}` : '') +
              (object.ofCalls
                ? `; at most ${object.ofCalls} of ${object.classes?.ofCall ? 'the others' : 'them'} ` +
                  "the run's own, written in a call no answer came for"
                : '') +
              // All of a call's are named below, each.
              (object.names.length > 0 && object.count > (object.callRecords?.length ?? 0)
                ? ` (${object.names.join(', ')}${object.count > object.names.length ? ', …' : ''})`
                : ''),
            ...callRecordLines(object),
            ...redatedByAutomationLines(automations(object), namedIn(listing.userNames)),
          ]),
          ...(before && listing.found.some(automations) ? [KEPT_ONCE_CHANGED_AGAIN] : []),
        ]
      : listing.window
        ? ['it finds nothing to delete']
        : []),
    ...sweepClassLines(listing, take ?? {}, before),
    ...sweepGapLines(listing),
    ...sweepNoteLines(listing),
    ...runsBesideWords(listing),
    ...handWorkRecordLines(listing.handWork),
    ...(listing.refusal ? [`sweep refused: ${listing.refusal}`] : []),
  ];
}

/**
 * The listing of a sweep whose command said nothing of it yet: one that takes
 * nothing asks nothing (`SweepOptions.approve`), and a `--sweep` that kept all
 * it found, late or tied to nothing, did not say so. Undefined once it was
 * said, for a sweep stopped before it read, and for one refused, whose result
 * says why. Exported so it can be tested.
 *
 * @param said - What the sweep's question said, when it asked one.
 */
export function sweepUnsaid(
  parts: Pick<SweepParts, 'listing'> | undefined,
  said: ForgeSweepListing | undefined,
): ForgeSweepListing | undefined {
  const listing = parts?.listing;
  return said === undefined && listing?.refusal === undefined ? listing : undefined;
}

/**
 * Why a removal that kept records of the run for records hanging from them
 * kept them, when those records are likely the target's automation's —
 * created under the run's records during the run, as its user, and changed
 * since by no one else (`ForgeUndoObjectResult.heldByAutomation`) —, and
 * what takes them. Its one advice was `--include-changed`, which takes a
 * colleague's work too. Nothing when no record was so kept. Exported so it
 * can be tested.
 *
 * A removal whose run the target can no longer date — its summary built from
 * its journal, whose records that dated it this removal deleted, or one that
 * never said when it wrote — offers no sweep: a sweep of it is refused, for
 * want of the window to look in. Live, the removal of a run's journal said
 * "--sweep takes them first" of a contact role made by hand between its two
 * parts, and `--sweep-list` of the same journal was refused.
 *
 * What holds them is said as the org dated it: a record created after the
 * last write of the run, or of its part that wrote them, is the automation
 * run late or a person working as the run's user, never "during the run". A
 * sweep it offers is said with what that sweep takes that may not be the
 * run's, in the words of the list read before one (`handWorkWords`): live, a
 * cut part's removal offered `--sweep` for a contact role made by hand five
 * seconds after the part, which that sweep would have deleted. The records
 * of another part of the run, which an earlier removal of that part left and
 * this one took up (`part`), are its sweep's to take, never this summary's:
 * live, the resume's removal said "--sweep takes them first" of the cut
 * part's records, and its own sweep, looking in the resume's window, found
 * nothing.
 *
 * What a sweep does with them is said as it does it: one that hangs from a
 * record of the run through a relationship the org deletes along is not
 * deleted first, it holds that record no more, and goes with it as the
 * removal deletes it (`heldByAutomationAlong`). Live, a removal said
 * "--sweep takes them first" of a contact role made by hand under the run's
 * contact, which went with the contact.
 *
 * Before them, those it kept for anything else, and what takes them, or the
 * refusal to settle first (`heldLines`), in the word of what wrote them (`of`).
 *
 * @param asked - Whether the removal had a sweep: what it left of them, it
 *   left for a reason its listing says; whether a sweep could not tell the
 *   window the run wrote in now (`windowUntold`); whether the run was cut and
 *   taken up (`inParts`); and, for the records of another part than the
 *   summary's, that part (`part`).
 */
export function automationHeldLines(
  objects: ReadonlyArray<
    AutomationHeld &
      Partial<
        Pick<
          ForgeUndoObjectResult,
          'keptDependents' | 'heldBy' | 'heldUnread' | 'heldByRefused' | 'refusedHolders'
        >
      >
  >,
  asked: AskedOfHeld & { includeChanged?: boolean; of?: string },
): string[] {
  return [
    ...(asked.includeChanged === undefined
      ? []
      : heldLines(objects, { of: asked.of, includeChanged: asked.includeChanged })),
    ...byAutomationLines(objects, asked),
  ];
}

/**
 * `automationHeldLines` of a removal whose run was cut and taken up: what it
 * kept for anything else once, of the whole run's records, then what the
 * automation holds part by part, as each part's own sweep takes its own.
 *
 * @param byPart - What the automation holds of the summary's own part, and of
 *   each other part this removal took up; nothing of a run in one part.
 */
export function heldByPartsLines(
  objects: ReadonlyArray<AutomationHeld & Partial<ForgeUndoObjectResult>>,
  byPart: HeldByPart | undefined,
  asked: AskedOfHeld & { includeChanged: boolean },
): string[] {
  if (!byPart) return automationHeldLines(objects, asked);
  return [
    ...heldLines(objects, { includeChanged: asked.includeChanged }),
    ...byAutomationLines(byPart.own, asked),
    ...byPart.others.flatMap(({ part, objects: ofPart }) =>
      byAutomationLines(ofPart, { ...asked, part }),
    ),
  ];
}

/** What the automation alone held of a run's records a removal took, by the part that wrote them. */
export interface HeldByPart {
  own: readonly AutomationHeld[];
  others: ReadonlyArray<{ part: number; objects: readonly AutomationHeld[] }>;
}

/** What the lines of the records the automation holds read of the removal. */
interface AskedOfHeld {
  sweep?: boolean;
  windowUntold?: boolean;
  inParts?: boolean;
  part?: number;
}

/** The lines of {@link automationHeldLines} for the records the automation likely holds. */
function byAutomationLines(objects: readonly AutomationHeld[], asked: AskedOfHeld): string[] {
  const held = objects.reduce((sum, object) => sum + (object.heldByAutomation ?? 0), 0);
  if (held === 0) return [];
  const after = Math.min(
    held,
    objects.reduce((sum, object) => sum + (object.heldByAutomationAfterRun ?? 0), 0),
  );
  const along = Math.min(
    held,
    objects.reduce((sum, object) => sum + (object.heldByAutomationAlong ?? 0), 0),
  );
  const takes = sweepTakesWords(held, along);
  const holders = [...new Set(objects.flatMap((object) => object.automationHolders ?? []))];
  const named = holders.length > 0 ? ` (${someOf(holders)})` : '';
  const by = `likely by the target's automation${named}`;
  const byHand =
    `delete them by hand, then run the removal again; ${ownOptionWords('--preview', 'removal')} ` +
    'says what of it their delete leaves changed since, which ' +
    `${ownOptionWords('--include-changed', 'removal')} deletes`;
  if (asked.part === undefined && asked.sweep !== true && asked.windowUntold === true) {
    return [
      `${held} record(s) of the run kept for records created under them as its user, within a ` +
        `minute of them, ${by}: a sweep cannot delete them, as it cannot tell the window the run ` +
        `wrote in now — ${byHand}`,
    ];
  }
  const end =
    asked.part !== undefined
      ? "that part's last write"
      : asked.inParts === true
        ? "the last write of the run's part that wrote them"
        : "the run's last write";
  const when =
    after === 0
      ? 'during the run, as its user'
      : after === held
        ? `as its user after ${end}, within a minute of them`
        : `as its user during the run or, under ${after} of them, after ${end}, within a ` +
          'minute of them';
  const whose =
    asked.part === undefined
      ? 'of the run'
      : `of the run's part ${asked.part} (its summary's "part")`;
  const what =
    `${held} record(s) ${whose} kept for records created under them ${when}, ` +
    (after === 0 ? by : `by the target's automation or by hand${named}`);
  const handWork = handWorkWords(MADE_WHERE);
  if (asked.part !== undefined) {
    const ofPart = (option: string): string =>
      `${relayedBy() === undefined ? '--remove' : "this script's own removal"} of part ` +
      `${asked.part}'s summary with ${option}`;
    return [
      `${what}: ` +
        (asked.sweep === true
          ? "this removal's sweep looked in its own part's window alone, and did not see them; "
          : "a sweep of this summary looks in its own part's window alone, and leaves them; ") +
        `${ofPart('--sweep')} ${takes} (${ofPart('--sweep-list')} shows them; ` +
        `${handWork}: check the names before it), or ${byHand}`,
    ];
  }
  return [
    asked.sweep === true
      ? `${what}: the sweep left them — ${sweepOptionWords('--sweep-list')} says why; ` +
        `${sweepOptionWords('--sweep-late')} deletes those it lists as late, ` +
        `${ownOptionWords('--include-changed', 'removal')} those changed after the run's last ` +
        'write'
      : `${what}: ${sweepOptionWords('--sweep')} ${takes} ` +
        `(${sweepOptionWords('--sweep-list')} shows them); ${handWork}: check the names before ` +
        (relayTakes('--sweep') ? 'a --sweep' : sweepOptionWords('--sweep')),
  ];
}

/**
 * What a sweep does with what holds `held` records of the run, `along` of
 * them held only by records that hang from them through a relationship the
 * org deletes along: it deletes the others first; those, it lets go with the
 * records they hang from, which then hold nothing back.
 */
function sweepTakesWords(held: number, along: number): string {
  const withThem = 'the removal deletes those, and the org deletes them along';
  if (along <= 0) return 'deletes them first';
  if (along >= held) return `deletes them with the run's records they hang from: ${withThem}`;
  return (
    `deletes them first, but for those under ${along} of the run's records, deleted with them: ` +
    `${withThem}`
  );
}

/** What a sweep's result calls each class of what it left. */
const SWEEP_LEFT_WORDS: Readonly<Record<ForgeSweepLeftClass['class'], string>> = {
  late: 'made late',
  untied: 'tied to nothing of the run',
};

/**
 * What a sweep found and left, by class, with the option that takes each or
 * why that option takes nothing: its status stays what it did to what it was
 * asked to take, and a `success` with five tasks left said so only in the line
 * before the first delete.
 */
function sweepLeftLines(left: readonly ForgeSweepLeftClass[]): string[] {
  return left.map(({ class: kept, objects, option, refusal }) => {
    const what = `  left, ${SWEEP_LEFT_WORDS[kept]}: ${countsOfObjects(objects)}`;
    return refusal !== undefined
      ? `${what} — ${option} is refused: ${refusal}`
      : `${what} (${takenByWords(option)})`;
  });
}

/**
 * What a sweep did: how it ended, per object what became of the records it
 * found — deleted, and of those, what waited for the run's records; already
 * gone, and of those, what went with the run's records it left to go along
 * with them; kept as changed since the run, or for records that stay under
 * them; refused with the org's words — what it found and left, by class, what
 * it could not look at, and why it was refused when it was. Exported so it
 * can be tested.
 *
 * @param userNames - The names of the users it says it read as the target's automation, by Id.
 */
export function sweepLines(
  result: ForgeSweepResult,
  userNames?: Readonly<Record<string, string>>,
): string[] {
  return [
    `sweep: ${result.status.toUpperCase()}`,
    ...result.objects.flatMap((object) => {
      const after = object.afterRemoval ?? 0;
      // Of those, what hung from a record of the run the org did not take
      // along: no record of the run pointed at them.
      const under = Math.min(object.afterRemovalUnder ?? 0, after);
      const along = object.withRemoval ?? 0;
      const during = object.keptChangedDuring ?? 0;
      const changed = object.keptChanged - during;
      const afterWords = [
        after - under > 0
          ? `${after - under} once the records of the run that point at them were gone`
          : '',
        under > 0
          ? `${under} once the removal was through: the org had not deleted them along with the ` +
            'records of the run they hung from'
          : '',
      ].filter(Boolean);
      const counts = [
        object.deleted > 0
          ? `${object.deleted} deleted` +
            (afterWords.length > 0 ? ` (${afterWords.join('; ')})` : '')
          : '',
        object.alreadyGone > 0
          ? `${object.alreadyGone} already gone` +
            (along > 0
              ? ` (${along} with the records of the run they hung from, as the removal deleted ` +
                'those: the org deleted them along)'
              : '')
          : '',
        changed > 0 ? `${changed} kept, changed since the run` : '',
        during > 0 ? `${during} kept, changed by someone else while the run was still writing` : '',
        keptForThoseThatStay(object),
        object.refused > 0 ? `${object.refused} refused` : '',
      ]
        .filter(Boolean)
        .join(', ');
      return [
        `  ${object.objectApiName}: ${counts || 'nothing'} of ${object.found}`,
        ...redatedByAutomationLines(object.redatedByAutomation, namedIn(userNames)),
        ...reasonLines(object.reasons),
      ];
    }),
    ...sweepLeftLines(result.left ?? []),
    // Kept, then read back gone once the run's records were: never left.
    ...(result.goneAlong ?? []).map(
      ({ class: kept, objects }) =>
        `  ${SWEEP_LEFT_WORDS[kept]}, no longer in the org once the records of the run were ` +
        `gone: ${countsOfObjects(objects)}`,
    ),
    ...sweepGapLines(result),
    ...sweepNoteLines(result),
    ...(result.refusal ? [`  ${result.refusal}`] : []),
  ];
}

/**
 * Of a run cut and taken up, the records its journal names of the parts other
 * than the summary's, by target id: what each created, and what each linked
 * to. A sweep of one part's summary leaves them, as the run's own: the
 * removal of each part takes its records. Live, a resume that wrote 51 s
 * after the cut part's opportunity had its lines, quote and prices listed by
 * the cut part's --sweep-list as made for the run, to delete, and listed as
 * made late, which --sweep-late takes, when it wrote later; that part's
 * removal said they went with the resume's. Empty for a run of one part and
 * for the journal itself. Exported so it can be tested.
 */
export function otherPartIdsOf(run: Pick<RunInParts, 'parts' | 'part'> | undefined): string[] {
  return partsBeside(run).flatMap((other) => [...idsOf(other.created), ...other.linked]);
}

/** Of a run cut and taken up, its parts other than the summary's; none for the journal itself. */
function partsBeside(run: Pick<RunInParts, 'parts' | 'part'> | undefined): RunPart[] {
  const part = run?.part;
  return part === undefined ? [] : (run?.parts ?? []).filter((other) => other.part !== part);
}

/**
 * What a sweep of a summary's run is told of it: when the target dated its
 * writes, what it created, every record its id map holds — written, linked
 * to, matched or written over — the user it kept it wrote as, and what the
 * target's automation creates as the run's objects are written, read now;
 * and what ties a record to the run (`SweepTies`), so that the sweep takes
 * only what is tied to it: to what --upsert wrote over too, whose window is
 * then that of the run's calls (`callWritesOf`). Of a run cut and taken up
 * (`ofTheRun`), its id map is every part's (`otherPartIdsOf`), and what
 * points at a record another part created is that part's
 * (`SweepInput.otherParts`). The journal is read through `journals`, this
 * machine's unless told: a preview's hold more. Exported so it can be tested.
 */
export async function cliSweepInput(
  conn: Connection,
  target: string,
  summary: RunSummary,
  created: readonly ForgeRunObjectRecords[],
  ties: SweepTies,
  {
    signal,
    ofTheRun,
    user,
    automation: read,
    journals = nodeRunJournal(journalDirOf()),
  }: {
    signal?: AbortSignal;
    ofTheRun?: Pick<RunInParts, 'parts' | 'part'>;
    /** The user `--sweep-user` names: the run's when its summary keeps none. */
    user?: string;
    /** What the target runs on the run's objects, read already: the run's gate's, read again otherwise. */
    automation?: ForgeTargetAutomation;
    journals?: ForgeRunJournal;
  } = {},
): Promise<SweepInput> {
  let writtenOver: Awaited<ReturnType<typeof writtenOverOf>> = [];
  /** Why the records it wrote over could not be told by object, once they could not. */
  let untold: string | undefined;
  try {
    writtenOver = await writtenOverOf(conn, summary, journals);
  } catch (err: unknown) {
    untold = `the objects of what the run wrote over: ${extractErrorMessage(err)}`;
  }
  let automation: ForgeTargetAutomation | { error: string };
  try {
    automation =
      read ??
      (await targetAutomationReader(conn).read(target, [
        ...new Set([...created, ...writtenOver].map((object) => object.objectApiName)),
      ]));
  } catch (err: unknown) {
    automation = { error: extractErrorMessage(err) };
  }
  const runUserId = summary.result.runUserId ?? user;
  const window =
    summary.result.writtenBetween ?? (await windowOfItsJournal(conn, summary, journals));
  const otherParts = partsBeside(ofTheRun).map(({ part, created: theirs }) => ({
    part,
    created: theirs,
  }));
  const told = sweepAutomationOf(automation);
  return {
    // What the run wrote over, it may have written before its first creation
    // or after its last, which the target's dates of its creations do not say.
    writtenBetween:
      writtenOver.length > 0
        ? await writtenSince(window, callWritesOf(conn, summary, journals))
        : window,
    created,
    ...unansweredCallsOf(summary, journals),
    remap: new Set(
      [...Object.values(summary.result.remapTable), ...otherPartIdsOf(ofTheRun)].map((id) =>
        id.slice(0, 15),
      ),
    ),
    ...(otherParts.length > 0 ? { otherParts } : {}),
    automation:
      untold === undefined
        ? told
        : {
            ...told,
            gaps: {
              flowsNotRead: 0,
              triggers: 0,
              ...told.gaps,
              error: [told.gaps?.error, untold].filter(Boolean).join('; '),
            },
          },
    ...(runUserId ? { runUserId } : {}),
    readWhoChanged: true,
    ...(ofTheRun?.part !== undefined ? { ofPart: runPartName(ofTheRun.part) } : {}),
    ties: writtenOver.length > 0 ? { ...ties, writtenOver } : ties,
    ...(signal ? { signal } : {}),
  };
}

// ─── What a removal's sweep is told of the run, and what it says ─────────────

/** The flags that have a sweep take more of what it lists, each only beside `--sweep`. */
export const SWEEP_CLASS_FLAGS: readonly string[] = ['--sweep-late', '--sweep-untied'];

/** What a removal's command line asks its sweep to take beside what is tied to the run. */
export interface SweepClassArgs {
  /** Take too what the sweep lists as made late (`--sweep-late`). */
  sweepLate?: true;
  /** Take too what it lists as tied to nothing of the run (`--sweep-untied`), unless that is refused. */
  sweepUntied?: true;
  /**
   * Take too, of what it takes, what changed since the run
   * (`--include-changed`): kept otherwise, and counted so by its list.
   */
  includeChanged?: boolean;
}

/**
 * `--sweep-late` and `--sweep-untied` as a removal's command line gives
 * them, or why they cannot be read: each takes more of what the sweep lists,
 * and a removal without `--sweep` takes none of it. Read without it, a CI
 * line that meant to take what came late would have taken nothing, and said
 * so nowhere. Beside `--sweep-list`, the list says what each would take: it
 * refused them, and could not show what a `--sweep --sweep-untied` would
 * delete. Exported so it can be tested.
 */
export function sweepClassArgsOf(args: readonly string[]): SweepClassArgs | { refusal: string } {
  const given = SWEEP_CLASS_FLAGS.filter((flag) => args.includes(flag));
  if (given.length > 0 && !args.includes('--sweep') && !args.includes('--sweep-list')) {
    return {
      refusal:
        `${given.join(' and ')} ${given.length === 1 ? 'takes' : 'take'} more of what --sweep ` +
        `lists: give ${given.length === 1 ? 'it' : 'them'} with --sweep, or with --sweep-list to ` +
        `see what ${given.length === 1 ? 'it' : 'they'} would delete.`,
    };
  }
  return {
    ...(args.includes('--sweep-late') ? { sweepLate: true as const } : {}),
    ...(args.includes('--sweep-untied') ? { sweepUntied: true as const } : {}),
  };
}

/** What a sweep is asked to take beside what is tied to the run, as `SweepOptions` takes it. */
export function sweepClassOptions(
  args: SweepClassArgs,
): Pick<SweepOptions, 'sweepLate' | 'sweepUntied'> {
  return {
    ...(args.sweepLate ? { sweepLate: true } : {}),
    ...(args.sweepUntied ? { sweepUntied: true } : {}),
  };
}

/**
 * A sweep in parts as the removal is handed it (`RunRemovalOptions`): its
 * first part made once the removal has read the run's records, before its
 * first delete; what it takes, which holds none of the run's records back;
 * its last part once they are deleted. Nothing without a sweep. Exported so
 * it can be tested.
 */
export function sweepPartsOptions(
  parts: SweepParts | undefined,
): Pick<RunRemovalOptions, 'sweep' | 'automationMade' | 'afterRemoval'> {
  if (!parts) return {};
  return {
    // The removal's sizes and smaller calls, which the sweep spends with it.
    sweep: (splitting) => parts.first(splitting),
    automationMade: parts.automationMade,
    afterRemoval: (splitting) => parts.afterRemoval(splitting),
  };
}

/**
 * The org a removal's sweep works on: the removal's, its counts sent five to
 * a composite (`sweepCountsOf`), which costs the org one request of its day
 * as one query does. Sent one by one, the counts of a sweep that looks at the
 * children of an account, some 165 objects on a scratch org, would take a
 * request each. Exported so it can be tested.
 */
export function sweepOrgOf(conn: Connection, context: string, signal?: AbortSignal): SweepOrg {
  const org = removalOrg(conn, context);
  // Built over the removal's org rather than copied from it, so that an org
  // whose methods live on its prototype keeps them.
  const counted = Object.create(org) as SweepOrg;
  counted.counts = sweepCountsOf(compositeReader(compositeConnectionOf(conn), signal));
  return counted;
}

/** A span on this machine's clock, in epoch milliseconds. */
export interface MachineSpan {
  from: number;
  to: number;
}

/** The run a removal takes back, as the other runs of this machine are told from it. */
export interface OwnRun {
  /** Its journal, for a clone. */
  journal?: string;
  /** Its run id, for a Sync or a Seed run. */
  runId?: string;
  /** Its file, for a Sync or a Seed run: the runs kept beside it are read as its journal's are. */
  runFile?: string;
  /**
   * The actions of the audit trail its caller tells itself of, its own among
   * them: a Frozen load's or a replay's, which the sas each wrote to tells
   * apart (`LOADS_OF_A_SAS`).
   */
  actions?: readonly AuditAction[];
  /** The records it created: a run that created one of them is the same run. */
  ids: readonly string[];
  /**
   * Of a clone cut and taken up, its parts other than the one removed, each
   * with what it created and when it wrote, on this machine's clock: the
   * run's own, its id map holds them, but what is tied to nothing of the part
   * removed may be theirs, as the panel reads the run's other entries.
   */
  otherParts?: ReadonlyArray<{ ids: readonly string[]; from: number; to: number }>;
}

/** A run {@link otherRunsOf} found, as a sweep is told of it. */
export type OtherRunKept = NonNullable<SweepTies['otherRuns']>[number];

/** What {@link otherRunsOf} looks for. */
export interface OtherRunsInput {
  /** The org the run wrote to, by its Organization Id. */
  organizationId: string;
  /** Its alias, for a Sync or a Seed run file that names its org by it alone. */
  alias?: string;
  /**
   * When the run wrote, on this machine's clock; undefined when it cannot be
   * told, and every run of the org is then taken for one of its window.
   */
  span: MachineSpan | undefined;
  own: OwnRun;
  /**
   * The run's own calls no answer came for: the org may have run one after
   * the run's last write, and a run that wrote then counts, as one outside
   * its window.
   */
  calls?: readonly Span[];
  /** The folder the runs are kept in (`SANDFORGE_JOURNAL_DIR`): {@link journalDirOf} unless told. */
  journalDir?: string;
}

/**
 * When a Sync or a Seed run wrote, on this machine's clock, as its file keeps
 * it: its first write — its start, for a file written before it kept that —
 * to its end, or its last write for a run that never ended. Undefined when
 * the file says neither end. Exported so it can be tested.
 */
export function syncRunSpanOf(
  run: Pick<SyncRunKept, 'startedAt' | 'firstWrittenAt' | 'lastWriteAt' | 'lastWrittenAt' | 'end'>,
): MachineSpan | undefined {
  const from = Date.parse(run.firstWrittenAt ?? run.startedAt);
  const to = Date.parse(run.end?.at ?? run.lastWriteAt ?? run.lastWrittenAt ?? '');
  return Number.isFinite(from) && Number.isFinite(to)
    ? { from, to: Math.max(from, to) }
    : undefined;
}

/** Whether two org ids name the same org, an 18-character id and its first 15 alike. */
function sameOrgId(a: string | undefined, b: string): boolean {
  return a !== undefined && a.length >= 15 && a.slice(0, 15) === b.slice(0, 15);
}

/**
 * The records of the runs of this machine's command lines that wrote to the
 * same org while the run did, or in the quarter of an hour after it a sweep
 * reads for what came late (`inSweepWindow`, as the panel's sweeps bound it),
 * each run's ids together (`SweepTies.otherRuns`): the clones whose journals
 * are kept in the journal folder, the Sync and Seed runs whose files are, and
 * what the audit trail alone names. A sweep never takes them, and while one wrote in the run's window it takes
 * nothing tied to nothing of the run, whose it is cannot be told: on an org
 * every session writes to as one user, two runs a minute apart, or the
 * resources of one environment applied back to back, swept each other's
 * records. Bounded to the window alone, a seed made minutes later under the
 * run's records was deleted as what the run's automation made late. The runs
 * beside the file or the journal of the run removed are read too: given one of
 * the extension, those of the extension's storage, whose records a sweep would
 * have taken as made for it. Without it, a run of the extension counts without
 * its records (`notedRunsOn`); the runs of another machine or of a CI are not
 * seen. Each run is told by the span this machine's clock gave it. A file that
 * does not read is told beside a call no answer came for alone, whose records
 * may be its own (`runsNotRead.ts`). Exported so it can be tested.
 */
export async function otherRunsOf(input: OtherRunsInput): Promise<OtherRunKept[]> {
  const dir = input.journalDir ?? journalDirOf();
  const ownKeys = new Set(input.own.ids.map((id) => id.slice(0, 15)));
  const { span } = input;
  const written = span && {
    first: new Date(span.from).toISOString(),
    last: new Date(span.to).toISOString(),
  };
  const calls = input.calls ?? [];
  /** Whether a run counts for the sweep; one that cannot be dated does. */
  const inReach = (run: Span & Pick<OtherRunKept, 'lastCallUntold'>): boolean =>
    !written ||
    !Number.isFinite(run.from) ||
    !Number.isFinite(run.to) ||
    inSweepWindow(written, run) ||
    calls.some((call) => spansMeet(call, withLastCall(run)));
  /** A run that does not read may have written the records of one of the run's calls. */
  const addUnread = (run: OtherRunKept & Span): void => {
    if (calls.some((call) => spansMeet(call, withLastCall(run)))) others.push(run);
  };
  /** Whether it wrote only outside the window what is tied to nothing is read in. */
  const outside = (from: number, to: number): boolean =>
    span !== undefined &&
    (from > span.to + SWEEP_TRAIL_MS || Math.max(from, to) < span.from - SWEEP_LEAD_MS);
  const others: OtherRunKept[] = [];
  const add = (
    wrote: {
      created: readonly string[];
      over?: readonly string[];
      /** What it does, and its calls and jobs that name no record (`OtherRun.unanswered`). */
      action?: string;
      unanswered?: readonly UnansweredWrite[];
      /** Set when its calls and jobs could not be read. */
      idsUntold?: true;
      lastCallUntold?: true;
    },
    from: number,
    to: number,
  ): void => {
    // What it wrote over counts: a run that only updated wrote in the window
    // as much as one that created. A record of the run it wrote over does not
    // make it the run itself.
    const { action, over: wroteOver = [], unanswered = [], idsUntold, lastCallUntold } = wrote;
    const ids = [...wrote.created, ...wroteOver];
    if (ids.length === 0 && unanswered.length === 0 && !idsUntold) return;
    if (wrote.created.some((id) => ownKeys.has(id.slice(0, 15)))) return;
    others.push({
      ids,
      ...(wroteOver.length > 0 ? { wroteOver } : {}),
      ...([{ from, to }, ...unanswered].every((one) => outside(one.from, one.to))
        ? { outsideWindow: true }
        : {}),
      ...(idsUntold ? { idsUntold } : {}),
      ...(lastCallUntold ? { lastCallUntold } : {}),
      ...(unanswered.length > 0 || idsUntold
        ? { ...(action !== undefined ? { action } : {}), from, to, unanswered }
        : {}),
    });
  };

  // Where the runs are kept: this folder, and the one the run removed is in.
  const ownFile = input.own.journal ?? input.own.runFile;
  const beside = ownFile === undefined ? undefined : homeOfRunFile(ownFile);
  const homes = [...new Set([resolvePath(dir), ...(beside !== undefined ? [beside] : [])])];

  // The clones, each by its journal.
  const journals = nodeRunJournal(dir);
  const paths = homes.flatMap((home) => {
    const forgeRuns = joinPath(home, 'forge-runs');
    try {
      return readdirSync(forgeRuns)
        .filter((name) => name.endsWith('.ndjson'))
        .map((name) => joinPath(forgeRuns, name));
    } catch (err: unknown) {
      // No clone kept a journal here, or none of those that did can be read.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') addUnread(runNotRead(forgeRuns));
      return [];
    }
  });
  // A copy of the run's journal is the run: what it names is not another's.
  const itsJournal =
    input.own.journal !== undefined
      ? (await journals.headAt(input.own.journal).catch(() => undefined))?.journalId
      : undefined;
  for (const path of paths) {
    if (input.own.journal !== undefined && resolvePath(input.own.journal) === resolvePath(path)) {
      continue;
    }
    try {
      const head = await headOrSaid(journals, path);
      if (!head) {
        addUnread(runNotRead(path));
        continue;
      }
      if (!sameOrgId(organizationIdOfJournal(head), input.organizationId)) continue;
      if (itsJournal !== undefined && head.journalId === itsJournal) continue;
      const end = await journals.lastEndAt(path);
      const from = Date.parse(head.startedAt);
      const to = Date.parse(end?.at ?? '') || statSync(path).mtimeMs;
      // A call it stopped during may have run on past the last line of its journal.
      const reach = { from, to, ...(end ? {} : { lastCallUntold: true as const }) };
      if (!inReach(withLastCall(reach))) continue;
      const read = await journals.readAt(path, 'all');
      if (!read) {
        addUnread(runNotRead(path));
        continue;
      }
      const over = (read.remap.updatedByObject ?? []).flatMap((object) => object.sourceIds);
      add(
        {
          // Those of a Bulk API job no row was matched to are its own too.
          created: [...read.created, ...(read.unattributed ?? [])].flatMap(({ ids }) => ids),
          over: over.flatMap((id) => read.remap.table[id] ?? []),
          ...(read.linesUnread ? { action: 'forge_execute', idsUntold: true } : {}),
          ...openWritesOfClone(journals, path),
        },
        from,
        to,
      );
    } catch (err: unknown) {
      // Removed between the listing and now, it is no run any more.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') addUnread(runNotRead(path));
    }
  }

  // The run's other parts, each as a run of its own: see `OwnRun.otherParts`.
  for (const part of input.own.otherParts ?? []) {
    if (inReach(part)) add({ created: part.ids }, part.from, part.to);
  }

  // The Sync and Seed runs, each by its file.
  for (const runs of homes.flatMap((home) => [
    nodeSyncRunCreations(home),
    nodeSyncRunCreations(home, SEED_RUNS_DIR),
  ])) {
    const { kept, notRead } = await keptRunsRead(runs);
    const itsFile = input.own.runId !== undefined ? runs.pathOf(input.own.runId) : undefined;
    for (const run of notRead) if (run.notRead !== itsFile) addUnread(run);
    for (const run of kept) {
      if (input.own.runId !== undefined && run.runId === input.own.runId) continue;
      const toTheOrg =
        sameOrgId(run.targetOrganizationId, input.organizationId) ||
        (run.targetOrganizationId === undefined &&
          (sameOrgId(run.targetOrgId, input.organizationId) ||
            (input.alias !== undefined && run.targetOrgId === input.alias)));
      if (!toTheOrg) continue;
      const from = Date.parse(run.firstWrittenAt ?? run.startedAt);
      // A run with no end stopped as it wrote, at its last write, or is
      // writing still: up to now.
      const to = run.end
        ? Date.parse(run.end.at)
        : Date.parse(run.lastWriteAt ?? run.lastWrittenAt ?? '') || Date.now();
      const unanswered = openWritesOf(run);
      if (![{ from, to }, ...unanswered].some(inReach)) continue;
      const idsOf = (objects: SyncRunKept['created'] = []): string[] =>
        objects.flatMap((object) => object.ids);
      add(
        {
          created: idsOf(run.created),
          over: idsOf(run.overwritten),
          action: actionOfRun(run),
          unanswered,
          ...(run.linesUnread ? { idsUntold: true } : {}),
        },
        from,
        to,
      );
    }
  }

  // What this machine's audit trail alone names — a Frozen load, a replay of a
  // checkpoint, an Autopilot run, a restore, a rewind —, from its start to its end: its records are not
  // named, and it counts all the same, as the panel counts it. So does a run
  // neither it nor a file here names: still writing, killed, or the extension's.
  // One filed by an earlier version under an alias is the org's unless the
  // alias named another org before it and after it, or its entry says another.
  const trail = diskAuditTrail(joinPath(dir, 'audit'), () => undefined);
  const entries = trail.ofOrg([input.organizationId], input.alias);
  const notes = notesFileOf(input.organizationId, { dir: storageWrittenDirIn(dir) });
  for (const run of filesNotRead([notes, trail.unread()?.file])) addUnread(run);
  // The run removed may be the extension's, given by its journal or its file.
  const itself = input.own.runId ?? itsJournal;
  const unnamed = [
    ...auditedRunsOf(entries, input.own.actions, itself),
    ...notedRunsOn(
      input.organizationId,
      {
        ...(input.own.actions ? { own: input.own.actions } : {}),
        ...(itself !== undefined ? { itself } : {}),
      },
      { dir: storageWrittenDirIn(dir) },
    ),
  ];
  for (const { from, to, action, objects, createsNone, lastCallUntold, unended } of unnamed) {
    if (inReach({ from, to, ...(lastCallUntold ? { lastCallUntold } : {}) })) {
      others.push({
        ids: [],
        idsUntold: true,
        ...(createsNone ? { createsNone } : {}),
        ...(action !== undefined ? { action } : {}),
        ...(objects ? { objects } : {}),
        ...(lastCallUntold ? { lastCallUntold } : {}),
        from,
        to,
        // One an earlier version dated by its end alone may have written in the window before it.
        ...(from < to && outside(from, to) ? { outsideWindow: true } : {}),
        ...(unended ? { unended } : {}),
      });
    }
  }
  return others;
}

/**
 * What tells a sweep the records tied to the run from the rest, beside the
 * records it created (`SweepTies`): the other runs of this machine in its
 * window, what its mute kept quiet and what still ran, when its first
 * removal began, and what an earlier sweep found made for it, and made late.
 * Exported so it can be tested.
 *
 * @param removalSpans - When the earlier removals of the run that wrote ran:
 *   the first one's start ends what can be the run's.
 * @param made - The ids an earlier sweep of the run found made for it, as
 *   its removals keep them.
 * @param late - The ids an earlier sweep found made late for it and left.
 * @param counted - Who had last modified what its first sweep found.
 */
export function commandSweepTies(input: {
  otherRuns: readonly OtherRunKept[];
  muted?: Pick<MutedAutomation, 'silenced' | 'stillRan'>;
  removalSpans?: readonly ForgeRemovalSpan[];
  made?: readonly string[];
  late?: readonly string[];
  counted?: readonly ForgeLastModified[];
}): SweepTies {
  const began = input.removalSpans
    ?.map((span) => span.first)
    .filter((first) => Number.isFinite(Date.parse(first)))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return {
    otherRuns: input.otherRuns,
    ...(input.muted
      ? { muted: { silenced: input.muted.silenced, stillRan: input.muted.stillRan } }
      : {}),
    ...(began !== undefined ? { removalBegan: began } : {}),
    ...(input.made && input.made.length > 0 ? { madeEarlier: input.made } : {}),
    ...(input.late && input.late.length > 0 ? { lateEarlier: input.late } : {}),
    ...(input.counted ? { countedEarlier: input.counted } : {}),
  };
}

/**
 * What tells the records tied to a summary's run from the rest of what its
 * user created in its window (`commandSweepTies`): the other runs of this
 * machine that wrote to the org meanwhile, its mute, its earlier removals,
 * and what their sweeps found made for it, and made late. Read for a sweep,
 * its listing, a preview asked with one, and the read a run makes as it
 * ends (`orgReactionCli.ts`). Exported for that read.
 */
export async function summarySweepTies(
  organizationId: string,
  target: string,
  summary: RunSummary,
  created: readonly ForgeRunObjectRecords[],
  earlier: EarlierRemovals | undefined,
  ofTheRun: Pick<RunInParts, 'parts' | 'part'> | undefined,
): Promise<SweepTies> {
  const finished = Date.parse(summary.finishedAt ?? '');
  // A call the run was killed during, or a job, wrote on after it stopped.
  const wroteUntil = Date.parse(summary.result.writtenBetween?.last ?? '');
  const otherParts = partsBeside(ofTheRun).map((other) => ({
    ids: idsOf(other.created),
    from: Date.parse(other.startedAt ?? ''),
    to: Date.parse(other.endedAt ?? ''),
  }));
  return commandSweepTies({
    otherRuns: await otherRunsOf({
      organizationId,
      alias: target,
      span: Number.isFinite(finished)
        ? {
            from: finished - summary.elapsedMs,
            to: wroteUntil > finished ? wroteUntil : finished,
          }
        : undefined,
      own: {
        ...(summary.journal !== undefined ? { journal: summary.journal } : {}),
        ids: created.flatMap((object) => object.ids),
        ...(otherParts.length > 0 ? { otherParts } : {}),
      },
    }),
    ...(summary.mutedAutomation ? { muted: summary.mutedAutomation } : {}),
    ...(earlier ? { removalSpans: earlier.removalSpans } : {}),
    ...(earlier?.made ? { made: earlier.made } : {}),
    ...(earlier?.late ? { late: earlier.late } : {}),
    ...(earlier?.sweep?.lastModified ? { counted: earlier.sweep.lastModified } : {}),
  });
}

/** A run cut and taken up, as a removal of one of its summaries, or of its journal, reads it. */
export interface RunInParts {
  /** Its parts, as its journal says them. */
  parts: RunPart[];
  /** The part the summary is of; undefined for the journal itself, every part. */
  part?: number;
  /** What the removals of the run keep beside its journal, read by each. */
  file: string;
  /** The {@link runKey} of every record the run created, its parts together. */
  key: string;
  /** Those records, per object. */
  created: ForgeRunObjectRecords[];
  /** What that file says the removals of the run left. */
  earlier?: EarlierRemovals;
}

// Read by the clone, by the reading of its command line and by its removal as well.
export { SF_ID_RE, API_NAME_RE, summaryIdSchema, partsBeside };
