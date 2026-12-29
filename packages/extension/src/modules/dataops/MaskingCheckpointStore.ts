import { createHash } from 'node:crypto';

import * as z from 'zod';
import type { AnonymizationTemplateRule, MaskingResumeObject } from '@sandforge/shared';
import { asOneChange, type ConfigStore } from '../../core/storage/ConfigStore.js';
import { compareIds, idKey } from '../forge/sample/sampleRank.js';
import { archivesRows } from './archivedActivities.js';
import { sliceDone, type BackupSet } from './slices/backupSet.js';

/** Key prefix for masking checkpoints in the config store. */
const CHECKPOINT_PREFIX = 'anonymization:checkpoint:';

/** Config store category for masking checkpoints. */
const CHECKPOINT_CATEGORY = 'anonymizationCheckpoints';

/**
 * Key prefix for the mark a masking run of whole objects leaves as it begins
 * writing, one per run: `<prefix><org>:<template>:<run>`.
 */
const WRITING_PREFIX = 'anonymization:writing:';

/** Key prefix for the last run of a template on an org that said where it got. */
const SETTLED_PREFIX = 'anonymization:settled:';

/** The most runs a settled entry names as taken the place of: the latest kept. */
const MAX_SUPERSEDED = 50;

/**
 * The last run of a template on an org that said where it got, as it ended,
 * by name, never by date: and the runs its word took the place of — the run
 * before it that had spoken, those that run had taken the place of, and,
 * of a whole run, the runs that died writing whose marks it took back. A
 * journal of any of them says no more where the org stands; a journal begun
 * since that run spoke names it (`maskingWriteAhead.ts`). Decided by dates, a
 * clock set back during a run, or a run that spoke while another was
 * writing, had a journal taken for where the org stood, or destroyed.
 */
const settledSchema = z.object({
  runId: z.string().min(1).max(200),
  superseded: z.array(z.string().min(1).max(200)).max(MAX_SUPERSEDED),
});

/**
 * The most record ids the org refused that a checkpoint keeps, over all its
 * objects. A run that leaves more cannot be resumed: past this, its ids would
 * weigh on every save of the window's state, and a resume that retried only
 * some of them would leave the rest holding their real values without a word.
 */
export const MAX_CHECKPOINT_REFUSED = 2_000;

/**
 * The most masked records of one object whose field history a checkpoint
 * keeps to delete: a run deletes it after each page it writes, so a stop
 * leaves a page's worth at most.
 */
export const MAX_HISTORY_PENDING = 10_000;

/**
 * The most Ids named per object of the records a masking left because its
 * snapshot holds no copy of them: past it, they are counted. They are kept
 * with the snapshot and with where the run stopped, written whole each time.
 */
export const MAX_NOT_IN_SNAPSHOT_NAMED = 2_000;

/** A record id, 15 or 18 letters and digits: what goes into a statement as it is. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** A field's API name, as an update sends it. */
const FIELD_NAME = z.string().min(1).max(255);

/**
 * A row of an update whose answer never came back: the org may hold what the
 * call sent, or the row's original values. What was sent is kept as a digest
 * ({@link sentValuesDigest}) of the masked values, never the values themselves
 * nor the originals.
 */
export const unconfirmedSchema = z.object({
  id: z.string().regex(RECORD_ID),
  /** The fields the call sent, by API name. */
  fields: z.array(FIELD_NAME).min(1).max(800),
  /** {@link sentValuesDigest} of what the call sent for them. */
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});

/** How far a masking run got through one object: what a journal's state line holds too. */
export const progressSchema = z.object({
  objectApiName: z.string().min(1).max(255),
  /** Whether the run read the object to its last row. */
  done: z.boolean(),
  /** The last row handled, in Id order: a resume reads after it. Absent before the first. */
  afterId: z.string().regex(RECORD_ID).optional(),
  /**
   * The rows the org refused, and, of a run that keeps no value, those created
   * while it went that it had read past: they hold their original values, and
   * a resume tries them first.
   */
  refused: z.array(z.string().regex(RECORD_ID)).max(MAX_CHECKPOINT_REFUSED),
  /**
   * The rows of the update the run ended on, whose answer never came back:
   * they lie behind `afterId`, and a resume reads them back before anything
   * else, so that a row the call masked is not masked a second time, another
   * way. Absent when there are none.
   */
  unconfirmed: z.array(unconfirmedSchema).max(MAX_CHECKPOINT_REFUSED).optional(),
  /**
   * Of a run in slices, the slice the run was masking: `afterId` is then the
   * last row of its snapshot's file the run handled, and a resume reads the
   * file on past it.
   */
  slice: z
    .object({ setId: z.string().min(1).max(200), index: z.number().int().positive() })
    .optional(),
  /**
   * The rows left as they are because the run's snapshot holds no copy of
   * them, over the run and the ones it carries on: how many, and the first of
   * them. A resume counts those that lie behind `afterId` without reading them
   * again, and meets the others, of a page the run stopped in. Kept beside the
   * position, so that a run killed says both or neither.
   */
  notInSnapshot: z
    .object({
      records: z.number().int().positive(),
      ids: z.array(z.string().regex(RECORD_ID)).max(MAX_NOT_IN_SNAPSHOT_NAMED),
    })
    .optional(),
  /**
   * What tells, as a run ends, the records created while it and the runs it
   * carries on went, and that none of them read (`createdMeanwhile.ts`): the
   * org's time as the first of them began, and, of a run that keeps no value,
   * how many created since they read, with the Ids of the first. Absent from
   * one kept before it was, and from a run in slices, whose set says it.
   */
  meanwhile: z
    .object({
      since: z.string().refine((at) => Number.isFinite(Date.parse(at))),
      records: z.number().int().nonnegative(),
      ids: z.array(z.string().regex(RECORD_ID)).max(MAX_NOT_IN_SNAPSHOT_NAMED),
    })
    .optional(),
});

/** The rules of a run no store holds: those the automatic template drew from the org, no value. */
const drawnRulesSchema = z
  .array(
    z.object({
      fieldPattern: z.string().min(1).max(600),
      ruleType: z.string().min(1).max(40),
      description: z.string().max(500),
      config: z.record(z.string(), z.unknown()).optional(),
    }),
  )
  .max(5_000);

/**
 * What a run of whole objects is, kept with its note and with its snapshot:
 * all a resume needs to mask its objects from their first record, when
 * nothing that reads says where it stopped (`maskingRebuilt.ts`). Names and
 * settings, no value.
 */
export const maskingRunSchema = z.object({
  /** {@link maskingFingerprint} of its rules and objects. */
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  objects: z.array(z.string().min(1).max(255)).max(1_000),
  /** Whether the first of its runs kept the values first: a resume holds to that snapshot. */
  snapshot: z.boolean(),
  /** Set when it deletes the field history of what it masks. */
  purge: z.literal(true).optional(),
  rules: drawnRulesSchema.optional(),
});

/** What a run of whole objects is: see {@link maskingRunSchema}. */
export type MaskingRunKept = z.infer<typeof maskingRunSchema>;

/**
 * Where a masking run that stopped short left off, read back through this
 * schema: an entry edited by hand or written by another version is no
 * checkpoint, and a resume from it is refused rather than guessed. A
 * journal's adoption holds the checkpoint it makes to it too, so that it
 * saves none a resume would not find (`maskingWriteAhead.ts`).
 */
export const checkpointSchema = z.object({
  /**
   * The run that stopped — of a resume of whole objects that stopped again,
   * the first run it carries on, whose snapshot holds what every resume
   * wrote over: the page names it when it asks to resume, and a resume's
   * verification reads that snapshot.
   */
  id: z.string().min(1).max(200),
  orgId: z.string().min(1).max(200),
  templateId: z.string().min(1).max(200),
  /** {@link maskingFingerprint} of the run's rules and objects. */
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  savedAt: z.string(),
  objects: z.array(progressSchema),
  /**
   * How many times each made-up name of the run was given, and those a text
   * gave to people whose own record comes later, compressed
   * (`AnonymizationEngine.namesGiven`): no value read or written. A resume
   * carries on from it, so that it gives no name and no address the run gave,
   * and those people the name the text did. Absent from a checkpoint kept before it was:
   * such a resume starts with none given, as every resume did.
   */
  namesGiven: z
    .string()
    .max(200_000)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    .optional(),
  /** Of a run in slices, its set: a resume carries on its slices with the key they were masked with. */
  setId: z.string().min(1).max(200).optional(),
  /**
   * Whether the run kept the values first, in the snapshot named after `id`: a
   * resume masks only what it holds, and none carries the run on once it is
   * gone. Absent from a checkpoint kept before it was, which does not say: with
   * no such snapshot kept, no resume carries that run on either. Absent from a
   * run in slices, whose set says it.
   */
  snapshot: z.boolean().optional(),
  /**
   * Of a run of the automatic template, the rules it drew from the org:
   * fields and methods, no value. A resume masks with them, where a plan
   * read again could find another field and match nothing.
   */
  rules: drawnRulesSchema.optional(),
  /**
   * Set when what the run kept of where it stopped did not say it, and this
   * was made again from what does (`maskingRebuilt.ts`): the run got here at
   * least, and records past it may be masked already, which a resume masks
   * again.
   */
  rebuilt: z.literal(true).optional(),
  /**
   * Of a run asked to delete the field history of what it masked: the
   * records it masked whose history it had not deleted when it stopped, per
   * object. A resume deletes it first, and deletes as it goes.
   */
  history: z
    .object({
      purge: z.literal(true),
      pending: z
        .array(
          z.object({
            objectApiName: z.string().min(1).max(255),
            ids: z.array(z.string().regex(RECORD_ID)).max(MAX_HISTORY_PENDING),
          }),
        )
        .max(200),
    })
    .optional(),
});

/**
 * The mark a masking run of whole objects leaves, before its first write, of
 * the template on the org it writes: what tells a resume that the run wrote
 * since the checkpoint it would carry on, whose position no longer says where
 * the org stands. Its end, or the adoption of its journal, takes it back.
 */
const writingMarkSchema = z.object({
  /** The run: its operation id. */
  runId: z.string().min(1).max(200),
  /** Of a resume, the first run it carries on: the id its checkpoint keeps. */
  carriesOn: z.string().min(1).max(200).optional(),
  orgId: z.string().min(1).max(200),
  templateId: z.string().min(1).max(200),
  /** When it began writing. */
  startedAt: z.string(),
  /** When it last said it still writes, once it has written for an hour or more (`FirstWrite`). */
  lastWriteAt: z.string().optional(),
  /** The process writing, as a journal's head names it. */
  writer: z.object({ pid: z.number().int(), hostStartedAt: z.string() }),
  /**
   * Whether it writes a journal (`maskingWriteAhead.ts`): `none` when it
   * began none, or gave it up on an error as it went — a journal of it left
   * on the disk then stops short of where it got.
   */
  journal: z.enum(['kept', 'none']),
  /**
   * Of a run of every record — no resume, not in slices — the runs that had
   * died writing as it wrote first: from its first write on, it reads every
   * record again, and what it says, or its journal, takes their place.
   */
  replaces: z.array(z.string().min(1).max(200)).max(50).optional(),
  /** What the run is, so that a resume can mask its objects from their first record. */
  run: maskingRunSchema.optional(),
});

/** How far a masking run got through one object, as a checkpoint keeps it. */
export type MaskingProgress = z.infer<typeof progressSchema>;

/** The mark a masking run leaves as it begins writing: see {@link MaskingCheckpointStore.markWriting}. */
export type MaskingWritingMark = z.infer<typeof writingMarkSchema>;

/** The last run that said where it got: see {@link MaskingCheckpointStore.lastSettled}. */
export type MaskingSettled = z.infer<typeof settledSchema>;

/** The marks kept of a template on an org, and whether one does not read as a mark. */
export interface MaskingWritingMarks {
  marks: MaskingWritingMark[];
  /** Kept entries that do not read as a mark: a read that fails is not taken for none. */
  unread: boolean;
  /** The runs those entries are of, by the keys they are under. */
  unreadRuns: string[];
}

/** A row of an update whose answer never came back, as a checkpoint keeps it. */
export type UnconfirmedRow = z.infer<typeof unconfirmedSchema>;

/** Where a masking run that stopped short left off. */
export type MaskingCheckpoint = z.infer<typeof checkpointSchema>;

/**
 * What a checkpoint is good for: the rules a run applied and the objects it
 * addressed, in that order. A template edited since, a rule's setting changed,
 * an object added, and the rows the first run masked are no longer masked the
 * way the rest would be: such a checkpoint matches nothing. A rule's
 * description is left out, as it masks nothing.
 *
 * So is the filter a run held its rows to: where a run over the contacts of
 * one account stopped says nothing of where a run over every contact stands,
 * and a resume of the one from the other's checkpoint would read on past rows
 * it never masked. A run with no filter keeps the fingerprint it always had,
 * so a checkpoint kept before filters were is still found.
 *
 * So are the slices a run masks in, by their size: a run in slices resumed
 * as a run of the whole object would read the org's rows past the slice it
 * stopped in, which no snapshot holds, and one of the whole object resumed
 * in slices would read a snapshot file with no position in it.
 *
 * And so are the tasks and events: a run kept before their archived records
 * were read left those behind where it stopped, and its resume would have
 * said it masked every one.
 *
 * @param where - The run's filter, as it was given; absent or blank for none.
 * @param slices - Of a run in slices, the rows a slice holds.
 */
export function maskingFingerprint(
  rules: readonly AnonymizationTemplateRule[],
  objects: readonly string[],
  where?: string,
  slices?: number,
): string {
  const masked = rules.map((r) => [r.fieldPattern, r.ruleType, r.config ?? null]);
  const filter = where?.trim();
  return createHash('sha256')
    .update(
      JSON.stringify({
        rules: masked,
        objects,
        ...(filter ? { where: filter } : {}),
        ...(slices !== undefined ? { slices } : {}),
        ...(objects.some(archivesRows) ? { archived: true } : {}),
      }),
    )
    .digest('hex');
}

/** A value as a row read back compares with the value an update sent: text without its edge spaces. */
function comparable(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/**
 * A digest of a row's values for some fields: of what an update sent, kept,
 * and of the same row read back, compared with it. Equal, the row holds what
 * the update sent. The fields in name order, so either side may list them in
 * any; text without its edge spaces, which the org may trim; a number or a
 * flag as text.
 *
 * @param row - The values, by field API name.
 * @param fields - The fields the digest covers.
 */
export function sentValuesDigest(
  row: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): string {
  const values = [...fields].sort().map((field) => [field, comparable(row[field])]);
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

/**
 * A row of an update whose answer never came back, as a checkpoint keeps it:
 * its id, the fields the update sent and a digest of what it sent for them —
 * masked values, never the originals. Nothing for a row without a usable id.
 */
export function unconfirmedRowOf(row: Readonly<Record<string, unknown>>): UnconfirmedRow[] {
  const id = row['Id'];
  if (typeof id !== 'string' || !RECORD_ID.test(id)) return [];
  const fields = Object.keys(row).filter((field) => field !== 'Id');
  return fields.length > 0 ? [{ id, fields, digest: sentValuesDigest(row, fields) }] : [];
}

/**
 * A checkpoint as a coverage names it, with what a resume of it does, object
 * by object (`MaskingResumeObject`): the page offers the resume by its id, and
 * a dry run of it says what it reads back, tries again and masks.
 *
 * @param countPast - The rows of an object past a row, as the run counts
 *   them; null when the org will not count them.
 * @param heldOf - Of the rows of the call the run stopped during, how many
 *   the org holds as the call sent them, read back by Id as the resume reads
 *   them (`maskingResume.ts`); null when the org would not read them. Without
 *   it, no count is said.
 * @param set - Of a run in slices, its set: what its slices left, the rows
 *   the org refused and those put back since, is on their lists, and an
 *   object read to its end by the run is not when they hold any.
 */
export async function resumeSaidOf(
  checkpoint: MaskingCheckpoint,
  countPast: (objectApiName: string, afterId: string | undefined) => Promise<number | null>,
  heldOf?: (objectApiName: string, rows: readonly UnconfirmedRow[]) => Promise<number | null>,
  set?: Pick<BackupSet, 'objects'>,
): Promise<{ id: string; savedAt: string; rebuilt?: true; objects: MaskingResumeObject[] }> {
  const objects: MaskingResumeObject[] = [];
  for (const o of checkpoint.objects) {
    // Of a run in slices, `afterId` is a row of a slice's file, not of the org.
    const counted = !o.done && checkpoint.setId === undefined;
    const unconfirmed = o.unconfirmed ?? [];
    const inSet = set?.objects.find((entry) => entry.objectApiName === o.objectApiName);
    const slices = inSet?.slices ?? [];
    const putBack = slices.reduce((sum, slice) => sum + (slice.putBack ?? 0), 0);
    const listed = slices.reduce((sum, slice) => sum + slice.refused, 0);
    objects.push({
      objectApiName: o.objectApiName,
      done: inSet
        ? inSet.done && slices.every((slice) => sliceDone(slice) && (slice.lateLeft ?? 0) === 0)
        : o.done,
      toReadBack: unconfirmed.length,
      ...(heldOf && unconfirmed.length > 0
        ? { alreadyMasked: await heldOf(o.objectApiName, unconfirmed) }
        : {}),
      toRetry: o.refused.length + Math.max(0, listed - putBack),
      ...(putBack > 0 ? { putBack } : {}),
      ...(counted ? { toRead: await countPast(o.objectApiName, o.afterId) } : {}),
    });
  }
  return {
    id: checkpoint.id,
    savedAt: checkpoint.savedAt,
    ...(checkpoint.rebuilt ? { rebuilt: true as const } : {}),
    objects,
  };
}

/**
 * Whether a record is one a run is done with, by where it stopped in its
 * object: read, and neither refused nor left without an answer, whose rows a
 * resume reads again by Id. By the order the org reads them in (`compareIds`).
 *
 * @param o - How far the run got; of a run in slices, in the slice it was masking.
 */
export function behindOf(
  o: Pick<MaskingProgress, 'done' | 'afterId' | 'refused' | 'unconfirmed'>,
): (id: string) => boolean {
  const again = new Set([...o.refused, ...(o.unconfirmed ?? []).map((row) => row.id)].map(idKey));
  return (id) =>
    !again.has(idKey(id)) &&
    (o.done || (o.afterId !== undefined && compareIds(id, o.afterId) <= 0));
}

/**
 * Whether a run that last did something at `activeAt` had stopped by the time
 * records were deleted: they come back as it left them. Two instants that do
 * not read as such say nothing.
 *
 * @param deletedAfter - An instant every one of the records was deleted after.
 */
export function endedBy(activeAt: string, deletedAfter: string | undefined): boolean {
  return deletedAfter !== undefined && Date.parse(activeAt) <= Date.parse(deletedAfter);
}

/** Rows the org refused that a set of objects' progress holds. */
export function refusedCount(objects: readonly MaskingProgress[]): number {
  return objects.reduce((sum, o) => sum + o.refused.length, 0);
}

/**
 * Persists, per org and template, where the last masking run that stopped
 * short left off, so that a resume masks only what it left: a run masks every
 * row it reads, and an address it already hashed is still an address, which a
 * second run hashes again.
 *
 * Thin facade over ConfigStore with a dedicated key prefix and category, the
 * pattern AnonymizationTemplateStore follows. One checkpoint per org and
 * template: the next run of the same template on the same org replaces it.
 *
 * It keeps beside it the marks of the runs of whole objects that began
 * writing and have not yet said where they got ({@link markWriting}), one
 * per run. A run killed with no journal — on a host that keeps no backups,
 * or once its journal was given up on an error — left the checkpoint of the
 * run before it, which a resume took up: it masked again, over what the
 * killed run had masked, the rows that run had left. One mark for all runs
 * let a run that began while another wrote take the other's mark away.
 */
export class MaskingCheckpointStore {
  /**
   * @param configStore - The configuration store backend.
   * @param by - The run whose checkpoint this store saves or clears: once it
   *   has, the run said where it got ({@link said}).
   * @param dead - Of that run, when it was a run of every record of its
   *   objects, no resume and not in slices, read to its end: the marks of
   *   the runs that died writing, which what it says takes the place of.
   *   Absent for any other run.
   */
  constructor(
    private readonly configStore: ConfigStore,
    private readonly by?: string,
    private readonly dead?: (marks: readonly MaskingWritingMark[]) => MaskingWritingMark[],
  ) {}

  /**
   * This store, as the store of the run `runId` saves or clears where it got
   * through ({@link said}).
   *
   * @param dead - Of a whole run, of the marks of other runs, those of runs
   *   that died writing.
   */
  of(
    runId: string,
    dead?: (marks: readonly MaskingWritingMark[]) => MaskingWritingMark[],
  ): MaskingCheckpointStore {
    return new MaskingCheckpointStore(this.configStore, runId, dead);
  }

  /**
   * The checkpoint of a run of this template on this org, when its rules and
   * objects are still those of the run about to start.
   *
   * @param orgId - The org the run writes to.
   * @param templateId - The template it applies.
   * @param fingerprint - {@link maskingFingerprint} of the run about to start.
   */
  load(orgId: string, templateId: string, fingerprint: string): MaskingCheckpoint | undefined {
    const parsed = checkpointSchema.safeParse(this.configStore.get(this.key(orgId, templateId)));
    if (!parsed.success) return undefined;
    const checkpoint = parsed.data;
    if (
      checkpoint.orgId !== orgId ||
      checkpoint.templateId !== templateId ||
      checkpoint.fingerprint !== fingerprint
    ) {
      return undefined;
    }
    return checkpoint;
  }

  /**
   * Where the last run of a template on an org stopped, whatever its rules,
   * its objects and its filter: what giving it up names.
   */
  stopped(orgId: string, templateId: string): MaskingCheckpoint | undefined {
    const parsed = checkpointSchema.safeParse(this.configStore.get(this.key(orgId, templateId)));
    return parsed.success && parsed.data.orgId === orgId && parsed.data.templateId === templateId
      ? parsed.data
      : undefined;
  }

  /**
   * The rules the checkpoint of a run of this template on this org keeps,
   * whatever its fingerprint: the rules a resume of the automatic template
   * masks with, and its fingerprint is then computed from. None when no
   * checkpoint is kept, or it keeps no rule.
   *
   * @param orgId - The org the run writes to.
   * @param templateId - The template it applies.
   */
  keptRules(orgId: string, templateId: string): AnonymizationTemplateRule[] | undefined {
    const rules = this.stopped(orgId, templateId)?.rules;
    return rules?.map((rule) => ({
      fieldPattern: rule.fieldPattern,
      ruleType: rule.ruleType,
      description: rule.description,
      ...(rule.config ? { config: rule.config as AnonymizationTemplateRule['config'] } : {}),
    }));
  }

  /**
   * Keep where a run left off, in place of the one kept before.
   *
   * @param checkpoint - Where the run left off; at most
   *   {@link MAX_CHECKPOINT_REFUSED} refused ids over all its objects.
   * @throws When it holds more refused ids than that: such a run is not resumed.
   */
  save(checkpoint: MaskingCheckpoint): void {
    if (refusedCount(checkpoint.objects) > MAX_CHECKPOINT_REFUSED) {
      throw new Error(
        `A checkpoint keeps at most ${MAX_CHECKPOINT_REFUSED} refused records; this run left ` +
          `${refusedCount(checkpoint.objects)}.`,
      );
    }
    this.configStore.set(
      this.key(checkpoint.orgId, checkpoint.templateId),
      checkpoint,
      CHECKPOINT_CATEGORY,
    );
    this.said(checkpoint.orgId, checkpoint.templateId);
  }

  /**
   * Forget where the last run of a template on an org left off: it finished,
   * or what it left cannot be resumed.
   */
  clear(orgId: string, templateId: string): void {
    this.configStore.delete(this.key(orgId, templateId));
    this.said(orgId, templateId);
  }

  /**
   * Keep where a run stopped, made again from what the machine holds
   * (`maskingRebuilt.ts`), in place of the notes that did not say it: kept
   * first, so that a stop between the two leaves them, and it is made again.
   * The run has said where it got then, as one that ended, and took the place
   * of those runs: a journal of theirs found since says no more.
   *
   * @param runId - The run it is of.
   * @param checkpoint - Where it stopped; none when it had nothing left.
   * @param alive - Whether the run a mark is of still writes.
   */
  remake(
    { orgId, templateId, runId }: { orgId: string; templateId: string; runId: string },
    checkpoint: MaskingCheckpoint | undefined,
    alive: (mark: MaskingWritingMark) => boolean,
  ): void {
    asOneChange(this.configStore, () => {
      if (checkpoint) this.save(checkpoint);
      else this.clear(orgId, templateId);
      const { marks, unreadRuns } = this.writingMarks(orgId, templateId);
      const dead = marks.filter((mark) => !alive(mark)).map((mark) => mark.runId);
      this.keepSettled(orgId, templateId, runId, [...dead, ...unreadRuns]);
      this.forgetMarks(orgId, templateId, alive);
    });
  }

  /**
   * The templates a run of which stopped on the org, or began writing it and
   * never said where it got: by what each entry says, or by its key when it
   * does not read as a mark.
   */
  templatesOf(orgId: string): string[] {
    const templates = new Set<string>();
    // A checkpoint is read by its key, a mark by what it names.
    for (const prefix of [`${CHECKPOINT_PREFIX}${orgId}:`, WRITING_PREFIX]) {
      for (const key of this.configStore.getKeysByPrefix(prefix)) {
        const kept = this.configStore.get<{ orgId?: unknown; templateId?: unknown }>(key);
        if (kept?.orgId === orgId && typeof kept.templateId === 'string') {
          templates.add(kept.templateId);
        }
      }
    }
    const marks = `${WRITING_PREFIX}${orgId}:`;
    for (const key of this.configStore.getKeysByPrefix(marks)) {
      if (writingMarkSchema.safeParse(this.configStore.get(key)).success) continue;
      const of = key.slice(marks.length);
      templates.add(of.slice(0, Math.max(of.lastIndexOf(':'), 0)));
    }
    templates.delete('');
    return [...templates];
  }

  /**
   * Forget where the last run of a template stopped once records of
   * `objectApiName` it is done with are put back: a resume would read on past
   * them, and leave them in clear. Records it has still to read, or to try
   * again by Id, are masked by its resume as they are, and it keeps its place
   * — as does a set of slices, which notes them slice by slice
   * (`restoredRuns.ts`).
   *
   * @param ids - The records about to be put back.
   * @param deletedAfter - Of records back from the recycle bin, an instant
   *   each was deleted after, when one is known.
   * @returns Whether there was such a place to forget.
   */
  forgetPutBack(
    orgId: string,
    templateId: string,
    objectApiName: string,
    ids: readonly string[],
    deletedAfter?: string,
  ): boolean {
    const parsed = checkpointSchema.safeParse(this.configStore.get(this.key(orgId, templateId)));
    if (!parsed.success || parsed.data.setId !== undefined) return false;
    if (endedBy(parsed.data.savedAt, deletedAfter)) return false;
    const wanted = objectApiName.toLowerCase();
    const behind = parsed.data.objects.some((o) => {
      if (o.objectApiName.toLowerCase() !== wanted) return false;
      const isBehind = behindOf(o);
      return ids.some(isBehind);
    });
    if (behind) this.clear(orgId, templateId);
    return behind;
  }

  /**
   * As {@link forgetPutBack}, once records of `objectApiName` are made again
   * under new Ids: they come after every record it holds, which a run that
   * is done with the object no longer reads, and one that is not does.
   */
  forgetMadeAgain(orgId: string, templateId: string, objectApiName: string): boolean {
    const parsed = checkpointSchema.safeParse(this.configStore.get(this.key(orgId, templateId)));
    if (!parsed.success || parsed.data.setId !== undefined) return false;
    const wanted = objectApiName.toLowerCase();
    const done = parsed.data.objects.some(
      (o) => o.done && o.objectApiName.toLowerCase() === wanted,
    );
    if (done) this.clear(orgId, templateId);
    return done;
  }

  /** How far the runs of whole objects that stopped on an org got, object by object. */
  progressOn(orgId: string): MaskingProgress[] {
    return this.templatesOf(orgId).flatMap((templateId) => {
      const parsed = checkpointSchema.safeParse(this.configStore.get(this.key(orgId, templateId)));
      return parsed.success && parsed.data.setId === undefined ? parsed.data.objects : [];
    });
  }

  /**
   * How far the last run in slices of set `setId` got through an object, as
   * its checkpoint keeps it: nothing when none is kept, or it is another's.
   */
  progressInSet(
    set: { orgId: string; templateId?: string; setId: string },
    objectApiName: string,
  ): MaskingProgress | undefined {
    if (set.templateId === undefined) return undefined;
    const parsed = checkpointSchema.safeParse(
      this.configStore.get(this.key(set.orgId, set.templateId)),
    );
    if (!parsed.success || parsed.data.setId !== set.setId) return undefined;
    const wanted = objectApiName.toLowerCase();
    return parsed.data.objects.find((o) => o.objectApiName.toLowerCase() === wanted);
  }

  /**
   * The run this store is of saved or cleared where it got, in place of what
   * the store held. First kept, by name: it spoke, and took the place of the
   * run that spoke before it, of the runs that one took the place of, and,
   * of a whole run, of the runs that died writing; no journal of any of them
   * is taken for where the org stands any more. Then its own mark goes, and
   * the marks of those dead runs. Kept in that order, a stop between the two
   * leaves the mark, never neither. Nothing for a store of no run.
   */
  private said(orgId: string, templateId: string): void {
    const runId = this.by;
    if (runId === undefined) return;
    asOneChange(this.configStore, () => this.saidBy(runId, orgId, templateId));
  }

  private saidBy(runId: string, orgId: string, templateId: string): void {
    const { marks, unread } = this.writingMarks(orgId, templateId);
    const dead = [
      ...(this.dead?.(marks.filter((mark) => mark.runId !== runId)).map((m) => m.runId) ?? []),
      ...this.replacedBy(orgId, templateId, runId),
    ];
    this.keepSettled(orgId, templateId, runId, dead);
    this.unmark(orgId, templateId, runId);
    for (const id of dead) this.unmark(orgId, templateId, id);
    // A whole run read every record since: an entry that does not read as a mark says no more.
    if (this.dead && unread) {
      for (const key of this.markKeys(orgId, templateId)) {
        if (!writingMarkSchema.safeParse(this.configStore.get(key)).success) {
          this.configStore.delete(key);
        }
      }
    }
  }

  /** Keep that run `runId` said where it got, in place of `dead` and of the run that spoke before it. */
  private keepSettled(
    orgId: string,
    templateId: string,
    runId: string,
    dead: readonly string[],
  ): void {
    const before = this.lastSettled(orgId, templateId);
    const took = [
      ...dead,
      ...(typeof before === 'object' ? [before.runId, ...before.superseded] : []),
    ];
    const superseded = [...new Set(took)].filter((id) => id !== runId).slice(0, MAX_SUPERSEDED);
    this.configStore.set(
      `${SETTLED_PREFIX}${orgId}:${templateId}`,
      { runId, superseded },
      CHECKPOINT_CATEGORY,
    );
  }

  /**
   * The last run of the template on the org that said where it got, by name,
   * and the runs it took the place of; `unread` for an entry that does not
   * read as one.
   */
  lastSettled(orgId: string, templateId: string): MaskingSettled | 'unread' | undefined {
    const key = `${SETTLED_PREFIX}${orgId}:${templateId}`;
    if (!this.configStore.has(key)) return undefined;
    const parsed = settledSchema.safeParse(this.configStore.get(key));
    return parsed.success ? parsed.data : 'unread';
  }

  /**
   * Note, before its first write, that a run of whole objects writes the org
   * with the template: its own mark, beside those of other runs.
   *
   * @throws When the store cannot keep it: the run then writes nothing.
   */
  markWriting(mark: MaskingWritingMark): void {
    this.configStore.set(
      this.markKey(mark.orgId, mark.templateId, mark.runId),
      writingMarkSchema.parse(mark),
      CHECKPOINT_CATEGORY,
    );
  }

  /**
   * The marks of the runs of the template on the org that began writing and
   * have not said where they got, and whether an entry kept among them does
   * not read as a mark. A mark is of the run it names, whatever key it is
   * under: one filed under the number of another run was refused every resume
   * and, taken back by its own, outlived it.
   */
  writingMarks(orgId: string, templateId: string): MaskingWritingMarks {
    const marks = new Map<string, MaskingWritingMark>();
    for (const { key, mark } of this.marksKept(orgId, templateId)) {
      // Kept twice, the one under its own number is the one its run dates.
      if (key === this.markKey(orgId, templateId, mark.runId) || !marks.has(mark.runId)) {
        marks.set(mark.runId, mark);
      }
    }
    const unreadRuns = this.markKeys(orgId, templateId)
      .filter((key) => !writingMarkSchema.safeParse(this.configStore.get(key)).success)
      .map((key) => key.slice(this.markKey(orgId, templateId, '').length));
    return { marks: [...marks.values()], unread: unreadRuns.length > 0, unreadRuns };
  }

  /**
   * Forget every mark kept of the template on the org, one that does not read
   * among them, but those of runs still writing.
   *
   * @param alive - Whether the run a mark is of still writes.
   */
  forgetMarks(
    orgId: string,
    templateId: string,
    alive: (mark: MaskingWritingMark) => boolean,
  ): void {
    for (const key of this.markKeys(orgId, templateId)) {
      const parsed = writingMarkSchema.safeParse(this.configStore.get(key));
      if (!parsed.success || !alive(parsed.data)) this.configStore.delete(key);
    }
  }

  /**
   * The mark of one run of the template on the org, whatever key it is under;
   * `unread` when what is kept under its own does not read as a mark — a read
   * that fails is not taken for none.
   */
  markOf(
    orgId: string,
    templateId: string,
    runId: string,
  ): MaskingWritingMark | 'unread' | undefined {
    const key = this.markKey(orgId, templateId, runId);
    if (
      this.configStore.has(key) &&
      !writingMarkSchema.safeParse(this.configStore.get(key)).success
    ) {
      return 'unread';
    }
    return this.writingMarks(orgId, templateId).marks.find((mark) => mark.runId === runId);
  }

  /**
   * The runs whose place run `runId` took at its first write, as its note
   * says (`replaces`): none when its note says none, or does not read.
   */
  replacedBy(orgId: string, templateId: string, runId: string): string[] {
    const mark = this.markOf(orgId, templateId, runId);
    return typeof mark === 'object' ? (mark.replaces ?? []) : [];
  }

  /**
   * Take back the mark of `runId` — by default the run this store is of —
   * once that run said where it got, or wrote nothing: every entry that names
   * it. The marks of other runs stay, one filed under its number among them.
   */
  unmark(orgId: string, templateId: string, runId: string | undefined = this.by): void {
    if (runId === undefined) return;
    const kept = this.marksKept(orgId, templateId);
    const own = this.markKey(orgId, templateId, runId);
    const keys = kept.filter(({ mark }) => mark.runId === runId).map(({ key }) => key);
    if (!kept.some(({ key }) => key === own)) keys.push(own);
    for (const key of keys) this.configStore.delete(key);
  }

  private key(orgId: string, templateId: string): string {
    return `${CHECKPOINT_PREFIX}${orgId}:${templateId}`;
  }

  private markKey(orgId: string, templateId: string, runId: string): string {
    return `${WRITING_PREFIX}${orgId}:${templateId}:${runId}`;
  }

  /** The marks that name the template and the org, each with the key it is under. */
  private marksKept(
    orgId: string,
    templateId: string,
  ): Array<{ key: string; mark: MaskingWritingMark }> {
    return this.configStore.getKeysByPrefix(WRITING_PREFIX).flatMap((key) => {
      const parsed = writingMarkSchema.safeParse(this.configStore.get(key));
      return parsed.success && parsed.data.orgId === orgId && parsed.data.templateId === templateId
        ? [{ key, mark: parsed.data }]
        : [];
    });
  }

  /**
   * The keys of the marks of the template on the org: of those that name it,
   * whatever key each is under, and of the entries under its keys that do not
   * read as a mark.
   */
  private markKeys(orgId: string, templateId: string): string[] {
    const under = this.configStore
      .getKeysByPrefix(this.markKey(orgId, templateId, ''))
      .filter((key) => !writingMarkSchema.safeParse(this.configStore.get(key)).success);
    return [...this.marksKept(orgId, templateId).map(({ key }) => key), ...under];
  }
}
