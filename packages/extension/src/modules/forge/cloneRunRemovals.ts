/**
 * What the removals of a clone of the command line keep beside the summary or
 * the journal they took the run back from (`sandforge clone --remove`): what
 * they left on the run's records, when each ran, and the records still to
 * take. In a module of its own, out of the clone script: what this machine
 * left in an org is read from the journals and these files by `sandforge
 * audit --left` and by Reports in the editor (`orgInventory.ts`), where the
 * script, and all it loads, has no place.
 */

import { createHash } from 'node:crypto';
import * as z from 'zod';
import {
  forgeRunCreatedRecords,
  withUnattributed,
  type ForgeJobUnderway,
  type ForgeRemovalSpan,
  type ForgeRunObjectRecords,
} from '@sandforge/shared';
import { lastModifiedSchema, removalCountSchema } from './changedWhileWriting.js';
import type { ForgeRunJournalRead } from './ForgeRunJournal.js';
import { changedAsItWroteSchema } from './journalChanges.js';
import { spansOf } from './removalOutcome.js';
import { MADE_KEPT_PER_OBJECT } from './sweepTies.js';

/** A Salesforce id, as every id of a summary is. */
const summaryIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/, 'not a Salesforce id');

/** A date as the command writes one, `toISOString()`. */
const summaryDateSchema = z.iso.datetime();

/**
 * Where a removal keeps what it left on the run's records, beside the summary
 * it took the run back from — `clone-summary.removals.json` for
 * `clone-summary.json` — and never the summary itself. Exported so it can be
 * tested.
 */
export function removalsPath(summaryPath: string): string {
  return /\.json$/i.test(summaryPath)
    ? summaryPath.replace(/\.json$/i, '.removals.json')
    : `${summaryPath}.removals.json`;
}

/**
 * The run a removals file is of, by the records it created: no two runs
 * create the same record, so the same records are the same run, however its
 * summary was saved or laid out since. Exported so it can be tested.
 */
export function runKey(plan: readonly ForgeRunObjectRecords[]): string {
  const keys = plan.flatMap((object) => object.ids.map((id) => id.slice(0, 15))).sort();
  return createHash('sha256').update(keys.join(',')).digest('hex');
}

/**
 * A date as the org writes one and a removal reads it back: a record's
 * `LastModifiedDate` comes as `2026-10-01T10:00:05.000+0000`, an offset
 * `z.iso.datetime()` refuses.
 */
const orgDateSchema = z
  .string()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value)),
    'not a date',
  );

/**
 * What a removal keeps beside the summary for the next one: what the
 * removals of the run left on records they did not delete, by record id, and
 * when each that wrote to the org ran and as which user — what the wizard
 * keeps in a run's history entry (`removalStamps`, `removalSpans`) — and the
 * run's records they have not taken (`removalLeft`). External input as the
 * summary is: every id is checked for an id, every date for a date. A file
 * written before removals kept `removalLeft` reads all the same: the next
 * removal sets out to take every record the run created.
 */
const runRemovalsSchema = z.object({
  tool: z.literal('sandforge-clone'),
  version: z.literal(1),
  /** The run's {@link runKey}. */
  run: z.string(),
  removalStamps: z.record(summaryIdSchema, orgDateSchema),
  removalSpans: z.array(
    z.object({
      first: orgDateSchema,
      last: orgDateSchema,
      userId: summaryIdSchema,
      // One that does not read tells nothing, and refuses no removal.
      counted: removalCountSchema.optional().catch(undefined),
      changedAsItWrote: changedAsItWroteSchema.optional().catch(undefined),
    }),
  ),
  removalLeft: z.array(summaryIdSchema).optional(),
  /**
   * Of the relations of contacts the target held whose empty fields the run
   * filled, those its last removal left filled (`relationsGivenBack.ts`): none
   * once every one was given back. Absent, no removal set out to empty them.
   */
  relationsLeft: z.number().int().nonnegative().optional().catch(undefined),
  /**
   * The Bulk API jobs of the run its last removal found the org still
   * writing: what they wrote after it is in no list here, and the run is not
   * taken back while one is named. Absent once a removal found none.
   */
  jobsUnderway: z
    .array(
      z.object({
        objectApiName: z.string(),
        jobId: summaryIdSchema,
        rows: z.number().int().nonnegative(),
      }),
    )
    .optional()
    .catch(undefined),
  /** What the sweeps run with its removals took (`ForgeSweepMark`). */
  sweep: z
    .object({
      sweptAt: summaryDateSchema,
      deleted: z.number().int().nonnegative(),
      keptChanged: z.number().int().nonnegative(),
      keptChangedDuring: z.number().int().nonnegative().optional(),
      refused: z.number().int().nonnegative(),
      notRead: z.number().int().positive().optional().catch(undefined),
      lastModified: lastModifiedSchema.optional().catch(undefined),
    })
    .optional(),
  /**
   * What the sweeps of the run found made for it, by id (`SweepParts.made`):
   * the next sweep takes them as made still, though the record of the run
   * they were tied to is gone and the lookup that told it with it.
   */
  made: z
    .array(summaryIdSchema)
    .max(MADE_KEPT_PER_OBJECT * 100)
    .optional(),
  /**
   * What the sweeps of the run found made late for it, by id
   * (`SweepParts.late`): late still for the next sweep, which takes them with
   * `--sweep-late`. Left by a sweep that did not take them, their tie went
   * with the run's record, and the next sweep found them in no class.
   */
  late: z
    .array(summaryIdSchema)
    .max(MADE_KEPT_PER_OBJECT * 100)
    .optional(),
  /**
   * Of a run cut and taken up, kept beside its journal: the parts a removal
   * was asked for, by their place in the journal — the journal's own removal
   * asks for every one. What such a removal left, the removal of another
   * part takes once that part's own records are gone.
   */
  partsRemoved: z.array(z.number().int().nonnegative()).max(10_000).optional(),
  /**
   * How the last removal of the run's records ended when it kept records of
   * the run changed since the run, and how many: what a removal with
   * `--include-changed` takes, which the line that takes the run back then
   * asks for. Absent once a removal kept none. Live, a removal ended
   * PARTIAL, an account kept as changed since the run, and `sandforge audit
   * --left` gave the same line as before it, without `--include-changed`.
   */
  lastRemoval: z
    .object({
      status: z.enum(['partial', 'failure', 'cancelled']),
      keptChanged: z.number().int().positive(),
    })
    .optional(),
  /**
   * The records of the run found neither in the org nor in its recycle bin
   * that a person said are gone, and when: `removalLeft` names them no more at
   * their word alone, not because the org said so.
   */
  acceptedGone: z
    .array(
      z.object({
        at: summaryDateSchema,
        objects: z.array(
          z.object({ objectApiName: z.string(), count: z.number().int().positive() }),
        ),
      }),
    )
    // One that does not read tells nothing, and refuses no removal.
    .optional()
    .catch(undefined),
});

/** What a removal keeps beside the summary for the next one. */
export type RunRemovals = z.infer<typeof runRemovalsSchema>;

/** What earlier removals of a run left on its records, for the next removal to be told. */
export type EarlierRemovals = Pick<
  RunRemovals,
  | 'removalStamps'
  | 'removalSpans'
  | 'removalLeft'
  | 'relationsLeft'
  | 'jobsUnderway'
  | 'sweep'
  | 'made'
  | 'late'
  | 'partsRemoved'
  | 'lastRemoval'
  | 'acceptedGone'
>;

/** What one removal took for gone at a person's word. */
export type AcceptedGone = NonNullable<RunRemovals['acceptedGone']>[number];

/** What a removal that ended at `at` took for gone at a person's word; nothing when it took none so. */
export function acceptedGoneOf(
  objects: ReadonlyArray<{ objectApiName: string; acceptedGone?: number }>,
  at: Date,
): AcceptedGone | undefined {
  const accepted = objects.flatMap(({ objectApiName, acceptedGone }) =>
    acceptedGone ? [{ objectApiName, count: acceptedGone }] : [],
  );
  return accepted.length > 0 ? { at: at.toISOString(), objects: accepted } : undefined;
}

/** That, with what the removals before it took so, as a removals file keeps both. */
export function acceptedGoneKept(
  earlier: Pick<EarlierRemovals, 'acceptedGone'> | undefined,
  accepted: AcceptedGone | undefined,
): Pick<RunRemovals, 'acceptedGone'> {
  const all = [...(earlier?.acceptedGone ?? []), ...(accepted ? [accepted] : [])];
  return all.length > 0 ? { acceptedGone: all } : {};
}

/** The relations left filled once a removal ran: those it left, or, asked for none, as it found them. */
export function relationsLeftAfter(
  earlier: Pick<EarlierRemovals, 'relationsLeft'> | undefined,
  taken: { relationsLeft?: number },
): Pick<RunRemovals, 'relationsLeft'> {
  const left = taken.relationsLeft ?? earlier?.relationsLeft;
  return left !== undefined ? { relationsLeft: left } : {};
}

/**
 * The jobs still writing once a removal ran: those it found, or, of one that
 * could not look for them, as the removal before it found them.
 */
export function jobsUnderwayAfter(
  earlier: Pick<EarlierRemovals, 'jobsUnderway'> | undefined,
  taken: { jobs?: readonly ForgeJobUnderway[] },
): Pick<RunRemovals, 'jobsUnderway'> {
  const jobs =
    taken.jobs?.map(({ objectApiName, jobId, rows }) => ({ objectApiName, jobId, rows })) ??
    earlier?.jobsUnderway ??
    [];
  return jobs.length > 0 ? { jobsUnderway: jobs } : {};
}

/** Whether what a removal keeps of the relations and the jobs it left is what the one before it kept. */
export function leavesAsBefore(
  now: Pick<RunRemovals, 'relationsLeft' | 'jobsUnderway'>,
  earlier: Pick<EarlierRemovals, 'relationsLeft' | 'jobsUnderway'> | undefined,
): boolean {
  return (
    now.relationsLeft === earlier?.relationsLeft &&
    JSON.stringify(now.jobsUnderway) === JSON.stringify(earlier?.jobsUnderway)
  );
}

/** What a removal with `--include-changed` does, as its plan says it and the line that takes a run back. */
export const INCLUDE_CHANGED_WORDS =
  'records changed since the run are deleted too, and what was added to them since';

/**
 * What a removal keeps of how it ended (`RunRemovals.lastRemoval`): its
 * status and the records of the run it kept as changed since the run; nothing
 * when it kept none, or ended a success.
 */
export function lastRemovalOf(
  status: 'success' | 'partial' | 'failure' | 'cancelled',
  objects: ReadonlyArray<{ keptChanged: number }>,
  relations?: { keptChanged: number },
): RunRemovals['lastRemoval'] {
  const keptChanged = [...objects, ...(relations ? [relations] : [])].reduce(
    (sum, object) => sum + Math.max(0, object.keptChanged),
    0,
  );
  return status !== 'success' && keptChanged > 0 ? { status, keptChanged } : undefined;
}

/**
 * What the removals file beside a summary says of the earlier removals of
 * its run: nothing when there is no file; nothing either from the file of
 * another run, as when another run's summary was saved under the same name
 * since, which the next removal replaces; or why it cannot be read, said after
 * the file's name — a file there that the command did not write, which it
 * will not overwrite, or one whose ids or dates are not what they should be.
 * Exported so it can be tested.
 *
 * @param text - The file's content; undefined when there is none.
 * @param run - The {@link runKey} of the summary's run.
 */
export function readEarlierRemovals(
  text: string | undefined,
  run: string,
): { earlier?: EarlierRemovals; otherRun?: true } | { refusal: string } {
  if (text === undefined) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Not JSON: not a file the command wrote, which the header below refuses.
  }
  const header = z.object({ tool: z.literal('sandforge-clone'), run: z.string() }).safeParse(raw);
  if (!header.success) {
    return {
      refusal:
        'is not the record of removals sandforge clone keeps there, and is not overwritten: ' +
        'move it, as the removal keeps there what it leaves on the records of the run.',
    };
  }
  if (header.data.run !== run) return { otherRun: true };
  const parsed = runRemovalsSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.map(String).join('.') || 'the file'}: ${issue.message}`);
    return { refusal: `is not a record of removals a removal can read: ${issues.join('; ')}.` };
  }
  const {
    removalStamps,
    removalSpans,
    removalLeft,
    relationsLeft,
    jobsUnderway,
    sweep,
    made,
    late,
    partsRemoved,
    lastRemoval,
    acceptedGone,
  } = parsed.data;
  return {
    earlier: {
      removalStamps,
      removalSpans,
      ...(removalLeft ? { removalLeft } : {}),
      ...(relationsLeft !== undefined ? { relationsLeft } : {}),
      ...(jobsUnderway ? { jobsUnderway } : {}),
      ...(sweep ? { sweep } : {}),
      ...(made ? { made } : {}),
      ...(late ? { late } : {}),
      ...(partsRemoved ? { partsRemoved } : {}),
      ...(lastRemoval ? { lastRemoval } : {}),
      ...(acceptedGone ? { acceptedGone } : {}),
    },
  };
}

/**
 * What the file beside a run's journal holds once a removal of one of the
 * run's summaries has run, for a run of one part: what earlier removals of
 * the run kept there, with this one's stamps over theirs, when it ran, the
 * run's records still to take — those they left, or every record the run
 * created, less what this one deleted or found gone, told by the first
 * fifteen letters of their ids — and how it ended (`lastRemovalOf`). The
 * removal of the journal reads it, and so does what lists what this machine
 * left in the org (`orgInventory.ts`), which read the journal's file alone: a
 * run taken back from its summary, saved anywhere, read as left, every record
 * of it. Nothing when this removal stamped nothing, took nothing, did not say
 * when it ran and ended as the last one did. A run cut and taken up keeps it
 * there as its removals take each part (`runRemovalsAfter`).
 *
 * @param journal - The run as its journal names it: the {@link runKey} of the
 *   journal's plan ({@link journalRemovalPlan}), that plan, and what the file
 *   beside the journal says earlier removals left, when it is the run's.
 * @param taken - What the removal of the summary stamped, when it ran, what
 *   it deleted or found gone, and how it ended.
 */
export function journalRemovalsAfter(
  journal: {
    key: string;
    created: readonly ForgeRunObjectRecords[];
    earlier?: EarlierRemovals;
  },
  taken: {
    stamps: Readonly<Record<string, string>>;
    span?: ForgeRemovalSpan;
    gone: readonly string[];
    lastRemoval: RunRemovals['lastRemoval'];
    /** Of `gone`, what it took for gone at a person's word. */
    accepted?: AcceptedGone;
    /** Of a run cut and taken up, the parts it was asked for. */
    parts?: readonly number[];
    /** The relations it left with what the run filled, when it set out to empty some. */
    relationsLeft?: number;
    /** The jobs of the run it found the org still writing; absent when it could not look. */
    jobs?: readonly ForgeJobUnderway[];
  },
): RunRemovals | undefined {
  const earlier = journal.earlier;
  const leaves = { ...relationsLeftAfter(earlier, taken), ...jobsUnderwayAfter(earlier, taken) };
  if (
    Object.keys(taken.stamps).length === 0 &&
    !taken.span &&
    taken.gone.length === 0 &&
    leavesAsBefore(leaves, earlier) &&
    JSON.stringify(taken.lastRemoval) === JSON.stringify(earlier?.lastRemoval)
  ) {
    return undefined;
  }
  const gone = new Set(taken.gone.map((id) => id.slice(0, 15)));
  const left = (earlier?.removalLeft ?? journal.created.flatMap((object) => object.ids)).filter(
    (id) => !gone.has(id.slice(0, 15)),
  );
  return {
    tool: 'sandforge-clone',
    version: 1,
    run: journal.key,
    removalStamps: { ...earlier?.removalStamps, ...taken.stamps },
    removalSpans: spansOf(earlier?.removalSpans, taken.span ? [taken.span] : []),
    removalLeft: left,
    ...leaves,
    ...(earlier?.sweep ? { sweep: earlier.sweep } : {}),
    ...(earlier?.made ? { made: earlier.made } : {}),
    ...(earlier?.late ? { late: earlier.late } : {}),
    ...(earlier?.partsRemoved || taken.parts
      ? { partsRemoved: [...new Set([...(earlier?.partsRemoved ?? []), ...(taken.parts ?? [])])] }
      : {}),
    ...(taken.lastRemoval ? { lastRemoval: taken.lastRemoval } : {}),
    ...acceptedGoneKept(earlier, taken.accepted),
  };
}

/**
 * The records a removal of the journal `read` sets out to take, before what
 * earlier removals took: what `sandforge clone --remove <journal>` plans
 * from the summary it reads the journal as (`runSummaryOfJournal`, then
 * `removalPlan`) — every part's records in the order a removal takes them,
 * and those a Bulk API job wrote that no row was matched to, with the rest
 * of their object. What {@link runKey} names the run's removals file by.
 *
 * @param read - The journal, every part of it (`ForgeRunJournal.readAt(path, 'all')`).
 */
export function journalRemovalPlan(
  read: Pick<ForgeRunJournalRead, 'remap' | 'unattributed'>,
): ForgeRunObjectRecords[] {
  const plan = forgeRunCreatedRecords({
    idRemapTable: read.remap.table,
    idRemapExisting: read.remap.linked,
    idRemapCreated: read.remap.createdByObject,
  });
  return withUnattributed(plan, read.unattributed);
}
