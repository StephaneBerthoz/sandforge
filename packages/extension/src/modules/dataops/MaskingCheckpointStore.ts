import { createHash, createHmac } from 'node:crypto';

import * as z from 'zod';
import type {
  AnonymizationTemplateRule,
  MaskingResumeObject,
  AnonymizationMethod,
  MaskedValueRefusal,
} from '@sandforge/shared';
import { PERSON_ACCOUNT_FLAG } from '../../core/common/platformRecords.js';
import { asOneChange, type ConfigStore } from '../../core/storage/ConfigStore.js';
import { readKept, setKeyAside } from '../../core/storage/unreadKept.js';
import { compareIds, idKey } from '../forge/sample/sampleRank.js';
import { archivesRows } from './archivedActivities.js';
import { maskingAskedSchema, maskingLineOf } from './maskingLine.js';
import { BackupSetStore, KEY_PREFIX, sliceDone, type BackupSet } from './slices/backupSet.js';
import { WithdrawnMaskings } from './withdrawnMaskings.js';

/**
 * Key prefix for masking checkpoints in the config store: the org, the
 * template and the line of the run (`maskingLine.ts`) after it. An earlier
 * version left the line out, and kept one checkpoint per org and template:
 * its entry is read as it is, beside those of each line.
 */
const CHECKPOINT_PREFIX = 'anonymization:checkpoint:';

/** Config store category for masking checkpoints. */
const CHECKPOINT_CATEGORY = 'anonymizationCheckpoints';

/**
 * Key prefix for the mark a masking run of whole objects leaves as it begins
 * writing, one per run: `<prefix><org>:<template>:<run>`.
 */
const WRITING_PREFIX = 'anonymization:writing:';

/**
 * The same, of a run that notes its line. An earlier version takes back, as
 * a run ends or is given up, the mark of every dead run of the template,
 * whatever it masked: it does not read these, and takes none of them.
 */
const LINE_WRITING_PREFIX = 'anonymization:writing-line:';

/**
 * Key prefix for the last run of a line of a template on an org that said
 * where it got; the line is left out as in {@link CHECKPOINT_PREFIX}.
 */
const SETTLED_PREFIX = 'anonymization:settled:';

/** The most runs a settled entry names as taken the place of: the latest kept. */
const MAX_SUPERSEDED = 50;

/** The key a backup's metadata is kept under, before its id. */
const BACKUP_PREFIX = 'backup:';

/**
 * The last run of a line on an org that said where it got, as it ended,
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
 * keeps to delete. A run deletes it after each page it writes, so a stop
 * leaves a page's worth at most; one the org would not read the history to
 * may leave more, and says as it ends what a resume does not take up.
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
  /**
   * {@link valueDigest} of each, in the order of `fields`: what tells, of a row
   * someone changed since, the fields the call wrote from the one they typed
   * in. Absent from a run an earlier version stopped.
   */
  each: z
    .string()
    .regex(/^(?:[0-9a-f]{8})+$/)
    .optional(),
  /** The fields the call went without, which the org takes no value in: the row keeps what it held there. */
  keeps: z.array(FIELD_NAME).max(800).optional(),
});

/** The methods and the reasons a field left as it was is said with. */
const METHOD = z.enum([
  'fake',
  'mask',
  'hash',
  'nullify',
  'redact',
  'shuffle',
  'truncate',
  'preserve_format',
  'age_band',
  'generalize',
  'constant',
] satisfies AnonymizationMethod[]);
const REFUSAL = z.enum([
  'repeats',
  'too-long',
  'duplicate',
  'rule',
  'picklist',
  'required',
  'format',
] satisfies MaskedValueRefusal[]);

/** How far a masking run got through one object: what a journal's state line holds too. */
export const progressSchema = z.object({
  objectApiName: z.string().min(1).max(255),
  /** Whether the run read the object to its last row. */
  done: z.boolean(),
  /** The last row handled, in Id order: a resume reads after it. Absent before the first. */
  afterId: z.string().regex(RECORD_ID).optional(),
  /** What the Ids of its records begin with, of an object the run found empty: no row says it. */
  keyPrefix: KEY_PREFIX.optional(),
  /**
   * The rows the org refused, and, of a run that keeps no value, those created
   * while it went that it had read past: they hold their original values, and
   * a resume tries them first.
   */
  refused: z.array(z.string().regex(RECORD_ID)).max(MAX_CHECKPOINT_REFUSED),
  /**
   * Of the rows the org refused, how many it would refuse again for what they
   * hold or what the run writes (`refusedToStay.ts`). Absent when none.
   */
  refusedToStay: z.number().int().positive().optional(),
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
   * The rows written but for a field the org takes no other value in, over the
   * run and the ones it carries on (`keptValues.ts`): how many, and by field
   * how many keep what they held there, with the first of them. A resume does
   * not write them again, and says them. Replaced whole, never changed in place.
   */
  keepsAValue: z
    .object({
      records: z.number().int().positive(),
      fields: z
        .array(
          z.object({
            field: FIELD_NAME,
            method: METHOD,
            by: REFUSAL,
            kept: z.number().int().positive(),
            untried: z.number().int().positive().optional(),
            methods: z.array(METHOD).max(METHOD.options.length),
            ids: z.array(z.string().regex(RECORD_ID)).max(MAX_NOT_IN_SNAPSHOT_NAMED),
          }),
        )
        .max(800),
    })
    .optional(),
  /**
   * The copies of events the run read and could not tell masked, over the run
   * and the ones it carries on (`copiesReadAgain.ts`): how many, and the last
   * of them, the last one first. A resume does not know what they held, and
   * says them; one it reads again itself, it counts itself.
   */
  copies: z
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
  .max(20_000);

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
  /** Set when it deletes the feed posts people commented on too. */
  commentedPosts: z.literal(true).optional(),
  rules: drawnRulesSchema.optional(),
  /** What it was asked for, its line among it: absent from one an earlier version kept. */
  asked: maskingAskedSchema.optional(),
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
  /** What the run was asked for, its line among it: absent from one an earlier version kept. */
  asked: maskingAskedSchema.optional(),
  savedAt: z.string(),
  objects: z.array(progressSchema),
  /**
   * How many records the run left holding their values, as it counted them
   * when it stopped, or its journal at its last answer. Absent when no count
   * said it, and from one an earlier version kept.
   */
  left: z.number().int().nonnegative().optional(),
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
   * Set when the run, and those it carries on, wrote no record: the org
   * refused each one they sent. Absent when one was written, or may have been.
   */
  wroteNothing: z.literal(true).optional(),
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
      /** Set when it deletes the feed posts people commented on too. */
      commentedPosts: z.literal(true).optional(),
      /**
       * Set when the run went through all of it before it ended: what is
       * pending, the org would not read. Absent of one a stop came before, and
       * of one a version up to 1.95 kept, which did not say.
       */
      wentThrough: z.literal(true).optional(),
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

const isCheckpoint = (value: unknown): boolean => checkpointSchema.safeParse(value).success;

/** What is kept under `key`, as a line about it names it. */
const checkpointNamed = (key: string): string => `Where a masking stopped, ${key},`;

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
export function comparable(value: unknown): string | null {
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

/** What a digest made under a key begins with: no hexadecimal digit. */
const KEYED = 'k';

/**
 * A row a restore sends, as the note of its call keeps it: its id, the fields
 * and a digest of their values. Those are the ones people typed, unlike a
 * masking's: the digest is made under `key`, which the note does not hold, or
 * left out without one. Trying addresses told whose a record is.
 */
export function restoredRowOf(
  row: Readonly<Record<string, unknown>>,
  key: string | undefined,
): Array<Omit<UnconfirmedRow, 'each'>> {
  return unconfirmedRowOf(row).map(({ id, fields, digest }) => ({
    id,
    fields,
    digest: key === undefined ? '' : underKey(digest, key),
  }));
}

/**
 * Whether a row read back holds what a call sent: `sent` as a checkpoint
 * keeps it, or as the note of a restore does, its digest under `key`. One
 * whose key is gone is not known to.
 */
export function holdsWhatWasSent(
  row: Readonly<Record<string, unknown>>,
  sent: Pick<UnconfirmedRow, 'fields' | 'digest'>,
  key?: string,
): boolean {
  const digest = sentValuesDigest(row, sent.fields);
  if (!sent.digest.startsWith(KEYED)) return digest === sent.digest;
  return key !== undefined && underKey(digest, key) === sent.digest;
}

/** `digest`, of values, made under `key`: nobody tries a value against it without that key. */
export const underKey = (digest: string, key: string): string =>
  KEYED + createHmac('sha256', Buffer.from(key, 'base64url')).update(digest).digest('base64url');

/** The first digits of a digest of one value, compared as {@link sentValuesDigest} compares it. */
export function valueDigest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify([comparable(value)]))
    .digest('hex')
    .slice(0, 8);
}

/**
 * A row of an update whose answer never came back, as a checkpoint keeps it:
 * its id, the fields the update sent and digests of what it sent for them —
 * masked values, never the originals. Nothing for a row without a usable id.
 */
export function unconfirmedRowOf(row: Readonly<Record<string, unknown>>): UnconfirmedRow[] {
  const id = row['Id'];
  if (typeof id !== 'string' || !RECORD_ID.test(id)) return [];
  const fields = Object.keys(row).filter((field) => field !== 'Id');
  if (fields.length === 0) return [];
  const each = fields.map((field) => valueDigest(row[field])).join('');
  return [{ id, fields, digest: sentValuesDigest(row, fields), each }];
}

/**
 * The records a run masked whose field history and posts it had still to
 * delete, as it was asked to: of one object, or of them all.
 */
export function historyToDeleteOf(
  { history }: Pick<MaskingCheckpoint, 'history'>,
  objectApiName?: string,
): number {
  return (history?.pending ?? [])
    .filter((one) => objectApiName === undefined || one.objectApiName === objectApiName)
    .reduce((sum, { ids }) => sum + ids.length, 0);
}

/**
 * Whether a run stopped as it deleted the field history of what it had
 * masked, every record read or not: it did not reach its end.
 */
export function stoppedInHistory(checkpoint: Pick<MaskingCheckpoint, 'history'>): boolean {
  return historyToDeleteOf(checkpoint) > 0 && checkpoint.history?.wentThrough !== true;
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
): Promise<{
  id: string;
  savedAt: string;
  rebuilt?: true;
  historyStopped?: true;
  objects: MaskingResumeObject[];
}> {
  const objects: MaskingResumeObject[] = [];
  for (const o of checkpoint.objects) {
    // Of a run in slices, `afterId` is a row of a slice's file, not of the org.
    const counted = !o.done && checkpoint.setId === undefined;
    const unconfirmed = o.unconfirmed ?? [];
    const inSet = set?.objects.find((entry) => entry.objectApiName === o.objectApiName);
    const slices = inSet?.slices ?? [];
    const putBack = slices.reduce((sum, slice) => sum + (slice.putBack ?? 0), 0);
    const listed = slices.reduce((sum, slice) => sum + slice.refused, 0);
    const toRetry = o.refused.length + Math.max(0, listed - putBack);
    const refusedToStay = Math.min(o.refusedToStay ?? 0, toRetry);
    const historyOf = historyToDeleteOf(checkpoint, o.objectApiName);
    objects.push({
      objectApiName: o.objectApiName,
      done: inSet
        ? inSet.done && slices.every((slice) => sliceDone(slice) && (slice.lateLeft ?? 0) === 0)
        : o.done,
      toReadBack: unconfirmed.length,
      ...(heldOf && unconfirmed.length > 0
        ? { alreadyMasked: await heldOf(o.objectApiName, unconfirmed) }
        : {}),
      toRetry,
      ...(refusedToStay > 0 ? { refusedToStay } : {}),
      ...(o.keepsAValue ? { keepAValue: o.keepsAValue.records } : {}),
      ...(o.copies ? { copiesLeft: o.copies.records } : {}),
      ...(putBack > 0 ? { putBack } : {}),
      ...(historyOf > 0 ? { historyOf } : {}),
      ...(counted ? { toRead: await countPast(o.objectApiName, o.afterId) } : {}),
    });
  }
  return {
    id: checkpoint.id,
    savedAt: checkpoint.savedAt,
    ...(checkpoint.rebuilt ? { rebuilt: true as const } : {}),
    ...(stoppedInHistory(checkpoint) ? { historyStopped: true as const } : {}),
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

/** A checkpoint as the store holds it. */
export interface MaskingPoint {
  /** The key it is under. */
  key: string;
  checkpoint: MaskingCheckpoint;
  /**
   * The line of its run (`maskingLine.ts`): kept with it or, of one an
   * earlier version kept, read from what else is kept of the run. Absent when
   * nothing says the filter it was held to.
   */
  line?: string;
}

/** What tells a run's own checkpoint: its line, and, of one that keeps none, its fingerprint. */
export interface MaskingRunLine {
  line: string;
  fingerprint: string;
}

/**
 * Whose marks are read: a line's, those of runs that do not say what they
 * masked (`null`), or every one of the template.
 */
export type MarksOfLine = string | null | undefined;

/** The rules a checkpoint keeps, as a run masks with them; none when it keeps none. */
export function rulesKeptWith(
  checkpoint: Pick<MaskingCheckpoint, 'rules'> | undefined,
): AnonymizationTemplateRule[] | undefined {
  return checkpoint?.rules?.map((rule) => ({
    fieldPattern: rule.fieldPattern,
    ruleType: rule.ruleType,
    description: rule.description,
    ...(rule.config ? { config: rule.config as AnonymizationTemplateRule['config'] } : {}),
  }));
}

/**
 * Persists, per org, template and line, where the last masking run that
 * stopped short left off, so that a resume masks only what it left: a run
 * masks every row it reads, and an address it already hashed is still an
 * address, which a second run hashes again.
 *
 * Thin facade over ConfigStore with a dedicated key prefix and category, the
 * pattern AnonymizationTemplateStore follows. One checkpoint per line of a
 * template on an org: the next run of the same objects and filter replaces
 * it, and no other does (`maskingLine.ts`). An entry of an earlier version,
 * which kept one per template and no line, is read as it is and never moved:
 * it goes once a run of its own objects and filter ends or stops, and a
 * window or a command line of that version, which writes that key alone,
 * takes nothing from the others.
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
   * @param ofLine - The line of that run: what it clears is its own. Without
   *   it, what an earlier version kept, which names no line.
   */
  constructor(
    private readonly configStore: ConfigStore,
    private readonly by?: string,
    private readonly dead?: (marks: readonly MaskingWritingMark[]) => MaskingWritingMark[],
    private readonly ofLine?: MaskingRunLine,
  ) {
    this.withdrawn = new WithdrawnMaskings(configStore);
  }

  /** The maskings it keeps no more, by their run: when each went, and why. */
  readonly withdrawn: WithdrawnMaskings;

  /**
   * This store, as the store of the run `runId` saves or clears where it got
   * through ({@link said}).
   *
   * @param dead - Of a whole run, of the marks of other runs, those of runs
   *   that died writing.
   * @param ofLine - The line of the run, and its fingerprint.
   */
  of(
    runId: string,
    dead?: (marks: readonly MaskingWritingMark[]) => MaskingWritingMark[],
    ofLine?: MaskingRunLine,
  ): MaskingCheckpointStore {
    return new MaskingCheckpointStore(this.configStore, runId, dead, ofLine);
  }

  /**
   * The checkpoint of a run of this template on this org, when its rules, its
   * objects and its filter are still those of the run about to start: the
   * last one kept, or the one of the run named.
   *
   * @param orgId - The org the run writes to.
   * @param templateId - The template it applies.
   * @param fingerprint - {@link maskingFingerprint} of the run about to start.
   * @param id - The run it is to be of.
   */
  load(
    orgId: string,
    templateId: string,
    fingerprint: string,
    id?: string,
  ): MaskingCheckpoint | undefined {
    return this.points(orgId, templateId)
      .map(({ checkpoint }) => checkpoint)
      .filter((one) => one.fingerprint === fingerprint && (id === undefined || one.id === id))
      .at(-1);
  }

  /**
   * Where each line of a template on an org stopped, the last kept last: of
   * a line kept twice, by this version and by an earlier one, the last kept
   * alone, where the org stands.
   */
  points(orgId: string, templateId: string): MaskingPoint[] {
    const last = new Map<string, MaskingPoint>();
    for (const point of this.kept(orgId, templateId)) last.set(point.line ?? point.key, point);
    return [...last.values()];
  }

  /**
   * Where the last run of a template on an org stopped, whatever its rules,
   * its objects and its filter.
   */
  stopped(orgId: string, templateId: string): MaskingCheckpoint | undefined {
    return this.points(orgId, templateId).at(-1)?.checkpoint;
  }

  /**
   * The rules the checkpoints of the runs of this template on this org keep:
   * those the automatic template drew for each. None when no checkpoint is
   * kept, or none keeps a rule.
   *
   * @param orgId - The org the run writes to.
   * @param templateId - The template it applies.
   */
  keptRules(orgId: string, templateId: string): AnonymizationTemplateRule[] | undefined {
    const kept = this.points(orgId, templateId).flatMap(
      ({ checkpoint }) => rulesKeptWith(checkpoint) ?? [],
    );
    return kept.length > 0 ? kept : undefined;
  }

  /**
   * Keep where a run left off, in place of what was kept of its line.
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
    const { orgId, templateId } = checkpoint;
    asOneChange(this.configStore, () => {
      const line = checkpoint.asked?.line;
      const { own, others } = this.ownOf(orgId, templateId, { ...checkpoint, line });
      let key = this.key(orgId, templateId, line);
      // Of a run whose filter is not known, beside another of the same: neither is lost.
      if (line === undefined && others.some((point) => point.key === key)) {
        key = this.key(orgId, templateId, checkpoint.fingerprint.slice(0, 32));
      }
      setKeyAside(this.configStore, key, isCheckpoint, checkpointNamed(key));
      this.configStore.set(key, checkpoint, CHECKPOINT_CATEGORY);
      for (const point of own) if (point.key !== key) this.configStore.delete(point.key);
      this.said(orgId, templateId);
    });
  }

  /**
   * Forget where the last run of the line of this store's run left off: it
   * finished, or what it left cannot be resumed. Where any other line
   * stopped stays.
   */
  clear(orgId: string, templateId: string): void {
    asOneChange(this.configStore, () => {
      this.clearLine(orgId, templateId, this.ofLine);
      this.said(orgId, templateId);
    });
  }

  /**
   * Forget where a run stopped, and no other: what is kept of its line, of
   * its fingerprint or of its id. Without a run, what an earlier version kept.
   */
  clearLine(
    orgId: string,
    templateId: string,
    run: { line?: string; fingerprint?: string; id?: string } | undefined,
  ): void {
    const own =
      run?.line === undefined && run?.fingerprint === undefined
        ? [this.key(orgId, templateId)]
        : this.ownOf(orgId, templateId, run).own.map(({ key }) => key);
    for (const key of own) this.forget(key);
  }

  /** Forget the checkpoint kept under `key`, given up or taken the place of. */
  forget(key: string): void {
    this.configStore.delete(key);
  }

  /** Forget where the runs of a set of slices are in it: the set is gone, or given up. */
  clearSet({
    orgId,
    templateId,
    setId,
  }: {
    orgId: string;
    templateId: string;
    setId: string;
  }): void {
    for (const { key, checkpoint } of this.kept(orgId, templateId)) {
      if (checkpoint.setId === setId) this.forget(key);
    }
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
   * @param of - The line of the run, as far as it is known: what is kept of
   *   any other stays. Without it, every note of the template goes.
   */
  remake(
    { orgId, templateId, runId }: { orgId: string; templateId: string; runId: string },
    checkpoint: MaskingCheckpoint | undefined,
    alive: (mark: MaskingWritingMark) => boolean,
    of?: { line: string | null; fingerprint?: string },
  ): void {
    const line = of?.line;
    asOneChange(this.configStore, () => {
      if (checkpoint) this.save(checkpoint);
      else this.clearLine(orgId, templateId, { ...of, line: line ?? undefined, id: runId });
      const { marks, unreadRuns } = this.writingMarks(orgId, templateId, line);
      const dead = marks.filter((mark) => !alive(mark)).map((mark) => mark.runId);
      this.keepSettled(orgId, templateId, runId, [...dead, ...unreadRuns], line);
      this.forgetMarks(orgId, templateId, alive, line);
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
    for (const prefix of [`${CHECKPOINT_PREFIX}${orgId}:`, WRITING_PREFIX, LINE_WRITING_PREFIX]) {
      for (const key of this.configStore.getKeysByPrefix(prefix)) {
        const kept = this.configStore.get<{ orgId?: unknown; templateId?: unknown }>(key);
        if (kept?.orgId === orgId && typeof kept.templateId === 'string') {
          templates.add(kept.templateId);
        }
      }
    }
    for (const marks of [`${WRITING_PREFIX}${orgId}:`, `${LINE_WRITING_PREFIX}${orgId}:`]) {
      for (const key of this.configStore.getKeysByPrefix(marks)) {
        if (writingMarkSchema.safeParse(this.configStore.get(key)).success) continue;
        const of = key.slice(marks.length);
        templates.add(of.slice(0, Math.max(of.lastIndexOf(':'), 0)));
      }
    }
    templates.delete('');
    return [...templates];
  }

  /**
   * The templates one of whose runs stopped before its end on the org and can
   * be carried on, whatever its objects and its filter, the last stopped
   * first, and when each did: a run still writing is not among them.
   */
  stoppedShortOn(orgId: string): Array<{ templateId: string; savedAt: string }> {
    return this.templatesOf(orgId)
      .flatMap((templateId) => {
        const kept = this.stopped(orgId, templateId);
        return kept ? [{ templateId, savedAt: kept.savedAt }] : [];
      })
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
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
    const wanted = objectApiName.toLowerCase();
    return this.forgetWhere(
      orgId,
      templateId,
      (checkpoint) =>
        !endedBy(checkpoint.savedAt, deletedAfter) &&
        checkpoint.objects.some(
          (o) => o.objectApiName.toLowerCase() === wanted && ids.some(behindOf(o)),
        ),
    );
  }

  /**
   * As {@link forgetPutBack}, once records of `objectApiName` are made again
   * under new Ids: they come after every record it holds, which a run that
   * is done with the object no longer reads, and one that is not does.
   */
  forgetMadeAgain(orgId: string, templateId: string, objectApiName: string): boolean {
    const wanted = objectApiName.toLowerCase();
    return this.forgetWhere(orgId, templateId, ({ objects }) =>
      objects.some((o) => o.done && o.objectApiName.toLowerCase() === wanted),
    );
  }

  /** Forget where the runs of whole objects of a template stopped that `behind` says so of. */
  private forgetWhere(
    orgId: string,
    templateId: string,
    behind: (checkpoint: MaskingCheckpoint) => boolean,
  ): boolean {
    const forgotten = this.kept(orgId, templateId).filter(
      ({ checkpoint }) => checkpoint.setId === undefined && behind(checkpoint),
    );
    for (const { key } of forgotten) this.forget(key);
    return forgotten.length > 0;
  }

  /** How far the runs of whole objects that stopped on an org got, object by object. */
  progressOn(orgId: string): MaskingProgress[] {
    return this.templatesOf(orgId).flatMap((templateId) =>
      this.kept(orgId, templateId).flatMap(({ checkpoint }) =>
        checkpoint.setId === undefined ? checkpoint.objects : [],
      ),
    );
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
    const kept = this.kept(set.orgId, set.templateId)
      .filter(({ checkpoint }) => checkpoint.setId === set.setId)
      .at(-1);
    const wanted = objectApiName.toLowerCase();
    return kept?.checkpoint.objects.find((o) => o.objectApiName.toLowerCase() === wanted);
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
    const line = this.ofLine?.line;
    const { marks, unreadRuns } = this.writingMarks(orgId, templateId, line);
    const dead = [
      ...(this.dead?.(marks.filter((mark) => mark.runId !== runId)).map((m) => m.runId) ?? []),
      ...this.replacedBy(orgId, templateId, runId),
      // A whole run read every record since: an entry that does not read as a mark says no more.
      ...(this.dead ? unreadRuns : []),
    ];
    this.keepSettled(orgId, templateId, runId, dead, line);
    this.unmark(orgId, templateId, runId);
    this.unmarkOwn(orgId, templateId, dead, line);
  }

  /**
   * The run `runId`, killed, said where it got through its journal: its mark
   * goes, and those of the runs whose place it took as it wrote first.
   *
   * @param line - The line of the run, when it is known.
   */
  saidByJournal(orgId: string, templateId: string, runId: string, line: string | undefined): void {
    const replaced = this.replacedBy(orgId, templateId, runId);
    asOneChange(this.configStore, () => {
      this.unmark(orgId, templateId, runId);
      this.unmarkOwn(orgId, templateId, replaced, line ?? null);
      // One that stays, for the other lines, says no more of this one.
      if (line !== undefined && replaced.length > 0) {
        this.keepSettled(orgId, templateId, runId, replaced, line);
      }
    });
  }

  /** Take back, of the marks of `runs`, those a run of `line` takes with it. */
  private unmarkOwn(
    orgId: string,
    templateId: string,
    runs: readonly string[],
    line: MarksOfLine,
  ): void {
    const own = runs.filter((id) => this.goesWith(id, line, orgId, templateId));
    for (const id of own) this.unmark(orgId, templateId, id);
  }

  /**
   * Whether the mark of a run goes with those of `line`. One that does not
   * say what its run masked may be of any other: it says no more of this
   * line, whose last run names it (`superseded`), and stays for the others.
   */
  private goesWith(runId: string, line: MarksOfLine, orgId: string, templateId: string): boolean {
    return line === undefined || (this.lineOfRun(orgId, templateId, runId) ?? null) === line;
  }

  /** Keep that run `runId` said where it got, in place of `dead` and of the run that spoke before it. */
  private keepSettled(
    orgId: string,
    templateId: string,
    runId: string,
    dead: readonly string[],
    line: MarksOfLine,
  ): void {
    const before = this.lastSettled(orgId, templateId, line);
    const took = [
      ...dead,
      ...(typeof before === 'object' ? [before.runId, ...before.superseded] : []),
    ];
    const superseded = [...new Set(took)].filter((id) => id !== runId).slice(0, MAX_SUPERSEDED);
    this.configStore.set(
      this.settledKey(orgId, templateId, line),
      { runId, superseded },
      CHECKPOINT_CATEGORY,
    );
  }

  /**
   * The last run of the line that said where it got, by name, and the runs it
   * took the place of; `unread` for an entry that does not read as one.
   *
   * @param line - The line; none for what an earlier version kept of the
   *   template, whatever its objects.
   */
  lastSettled(
    orgId: string,
    templateId: string,
    line?: string | null,
  ): MaskingSettled | 'unread' | undefined {
    const key = this.settledKey(orgId, templateId, line);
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
    const [plain, ofLine] = this.markKeysOf(mark.orgId, mark.templateId, mark.runId);
    this.configStore.set(
      mark.run?.asked ? ofLine : plain,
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
   *
   * @param line - The line whose marks are read, with those that do not say
   *   what their run masked and that no run of the line took the place of;
   *   `null` for those alone; every one when it is left out.
   */
  writingMarks(orgId: string, templateId: string, line?: MarksOfLine): MaskingWritingMarks {
    const marks = new Map<string, MaskingWritingMark>();
    for (const { key, mark } of this.marksKept(orgId, templateId)) {
      // Kept twice, the one under its own number is the one its run dates.
      if (this.markKeysOf(orgId, templateId, mark.runId).includes(key) || !marks.has(mark.runId)) {
        marks.set(mark.runId, mark);
      }
    }
    const unreadRuns = this.markKeys(orgId, templateId)
      .filter((key) => !writingMarkSchema.safeParse(this.configStore.get(key)).success)
      .map((key) => this.runOfKey(orgId, templateId, key));
    const of = this.sayingOf(orgId, templateId, line);
    const unreadOf = unreadRuns.filter(of);
    return {
      marks: [...marks.values()].filter((mark) => of(mark.runId)),
      unread: unreadOf.length > 0,
      unreadRuns: unreadOf,
    };
  }

  /**
   * Whether the mark of a run says something of `line`: of that line, or of
   * a run that does not say what it masked, whose place the last run of the
   * line has not taken. Every mark, when no line is named.
   */
  private sayingOf(
    orgId: string,
    templateId: string,
    line: MarksOfLine,
  ): (runId: string) => boolean {
    if (line === undefined) return () => true;
    const settled = line === null ? undefined : this.lastSettled(orgId, templateId, line);
    return (runId) => {
      const own = this.lineOfRun(orgId, templateId, runId);
      if (own !== undefined) return own === line;
      return typeof settled !== 'object' || !settled.superseded.includes(runId);
    };
  }

  /**
   * Forget every mark kept of the template on the org, one that does not read
   * among them, but those of runs still writing.
   *
   * @param alive - Whether the run a mark is of still writes.
   * @param line - The line whose marks go; `null` for those that do not say
   *   what their run masked; every one's when it is left out.
   */
  forgetMarks(
    orgId: string,
    templateId: string,
    alive: (mark: MaskingWritingMark) => boolean,
    line?: MarksOfLine,
  ): void {
    for (const key of this.markKeys(orgId, templateId)) {
      const parsed = writingMarkSchema.safeParse(this.configStore.get(key));
      if (parsed.success && alive(parsed.data)) continue;
      const runId = parsed.success ? parsed.data.runId : this.runOfKey(orgId, templateId, key);
      if (this.goesWith(runId, line, orgId, templateId)) this.configStore.delete(key);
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
    const unread = this.markKeysOf(orgId, templateId, runId).some(
      (key) =>
        this.configStore.has(key) &&
        !writingMarkSchema.safeParse(this.configStore.get(key)).success,
    );
    if (unread) return 'unread';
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
    const keys = kept.filter(({ mark }) => mark.runId === runId).map(({ key }) => key);
    // Under its own number, one that does not read is its own; one of another run is not.
    for (const own of this.markKeysOf(orgId, templateId, runId)) {
      if (!kept.some(({ key }) => key === own)) keys.push(own);
    }
    for (const key of keys) this.configStore.delete(key);
  }

  /** The key of a line's checkpoint; the one an earlier version wrote, when none is named. */
  private key(orgId: string, templateId: string, line?: string): string {
    return `${CHECKPOINT_PREFIX}${orgId}:${templateId}${line === undefined ? '' : `:${line}`}`;
  }

  private settledKey(orgId: string, templateId: string, line: MarksOfLine): string {
    return `${SETTLED_PREFIX}${orgId}:${templateId}${line ? `:${line}` : ''}`;
  }

  /** Every checkpoint kept of the template on the org that reads as one, the last kept last. */
  private kept(orgId: string, templateId: string): MaskingPoint[] {
    const first = this.key(orgId, templateId);
    return this.configStore
      .getKeysByPrefix(first)
      .filter((key) => key === first || key.startsWith(`${first}:`))
      .flatMap((key): MaskingPoint[] => {
        const checkpoint = readKept(
          checkpointSchema,
          this.configStore.get(key),
          checkpointNamed(key),
        );
        if (!checkpoint || checkpoint.orgId !== orgId || checkpoint.templateId !== templateId)
          return [];
        const line = this.lineOf(checkpoint);
        return [{ key, checkpoint, ...(line !== undefined ? { line } : {}) }];
      })
      .sort((a, b) => Date.parse(a.checkpoint.savedAt) - Date.parse(b.checkpoint.savedAt));
  }

  /**
   * Of the checkpoints kept of a template, those of a run: of its line, or,
   * of one that does not say its filter, of the same rules, objects and
   * filter by its fingerprint, or of the same run by its id; and the others.
   */
  private ownOf(
    orgId: string,
    templateId: string,
    run: { line?: string; fingerprint?: string; id?: string },
  ): { own: MaskingPoint[]; others: MaskingPoint[] } {
    const own: MaskingPoint[] = [];
    const others: MaskingPoint[] = [];
    for (const point of this.kept(orgId, templateId)) {
      const { fingerprint, id } = point.checkpoint;
      const mine =
        point.line !== undefined && run.line !== undefined
          ? point.line === run.line
          : fingerprint === run.fingerprint || id === run.id;
      (mine ? own : others).push(point);
    }
    return { own, others };
  }

  private lineOf(checkpoint: MaskingCheckpoint): string | undefined {
    const { asked, objects, id, setId } = checkpoint;
    return (
      asked?.line ??
      this.lineSaid(
        objects.map((o) => o.objectApiName),
        id,
        setId,
      )
    );
  }

  /**
   * The line of a run an earlier version kept without it: its objects, and
   * the filter its snapshot, or its set of slices, says it was held to.
   * Nothing when neither is kept. A run of several objects is held to no
   * filter: one goes with one object.
   */
  lineSaid(objects: readonly string[], runId: string, setId?: string): string | undefined {
    if (objects.length > 1) return maskingLineOf(objects);
    const filter = objects.length === 1 ? this.filterKept(runId, setId) : undefined;
    return filter && maskingLineOf(objects, filter.where);
  }

  /**
   * The filter a run of one object was held to, as its set of slices, or its
   * snapshot, says it; nothing when neither is kept.
   */
  filterKept(runId: string, setId?: string): { where?: string } | undefined {
    const objects =
      setId !== undefined
        ? new BackupSetStore(this.configStore).get(setId)?.objects
        : this.configStore.get<{ objects?: Array<{ where?: unknown }> }>(
            `${BACKUP_PREFIX}${runId}-snapshot`,
          )?.objects;
    if (!Array.isArray(objects)) return undefined;
    const where = objects.length === 1 ? objects[0]?.where : undefined;
    return typeof where === 'string' ? { where } : {};
  }

  /**
   * The line of a run by its mark: the one noted in it or, of a mark an
   * earlier version left, or that does not read, the one its objects and its
   * filter give. A snapshot names no object it found empty: without the
   * objects of the run, only a filter, which goes with one, says it was of
   * that one alone. Nothing when neither says it.
   */
  lineOfRun(orgId: string, templateId: string, runId: string): string | undefined {
    const mark = this.marksKept(orgId, templateId).find((one) => one.mark.runId === runId)?.mark;
    if (mark?.run?.asked) return mark.run.asked.line;
    const first = mark?.carriesOn ?? runId;
    if (mark?.run) return this.lineSaid(mark.run.objects, first);
    const where = this.filterKept(first)?.where;
    // The filter that holds Account to its person accounts is of a run over other objects too.
    const own = where !== undefined && where !== `${PERSON_ACCOUNT_FLAG} = true`;
    return own ? this.lineSaid(this.objectsKept(first), first) : undefined;
  }

  /** The objects the snapshot of a run holds rows of; none when it is not kept. */
  objectsKept(runId: string): string[] {
    const kept = this.configStore.get<{ objects?: Array<{ objectApiName?: unknown }> }>(
      `${BACKUP_PREFIX}${runId}-snapshot`,
    )?.objects;
    return (Array.isArray(kept) ? kept : []).flatMap(({ objectApiName }) =>
      typeof objectApiName === 'string' ? [objectApiName] : [],
    );
  }

  /** The keys the mark of a run may be under: of one that notes no line, and of one that does. */
  private markKeysOf(orgId: string, templateId: string, runId: string): [string, string] {
    const of = `${orgId}:${templateId}:${runId}`;
    return [`${WRITING_PREFIX}${of}`, `${LINE_WRITING_PREFIX}${of}`];
  }

  /** The run a mark is of, by the key it is under. */
  private runOfKey(orgId: string, templateId: string, key: string): string {
    const under = this.markKeysOf(orgId, templateId, '').find((prefix) => key.startsWith(prefix));
    return key.slice(under?.length ?? 0);
  }

  /** The marks that name the template and the org, each with the key it is under. */
  private marksKept(
    orgId: string,
    templateId: string,
  ): Array<{ key: string; mark: MaskingWritingMark }> {
    const keys = [WRITING_PREFIX, LINE_WRITING_PREFIX].flatMap((prefix) =>
      this.configStore.getKeysByPrefix(prefix),
    );
    return keys.flatMap((key) => {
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
    const under = this.markKeysOf(orgId, templateId, '')
      .flatMap((prefix) => this.configStore.getKeysByPrefix(prefix))
      .filter((key) => !writingMarkSchema.safeParse(this.configStore.get(key)).success);
    return [...this.marksKept(orgId, templateId).map(({ key }) => key), ...under];
  }
}
