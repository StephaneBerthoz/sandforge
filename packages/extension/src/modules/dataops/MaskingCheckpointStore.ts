import { createHash } from 'node:crypto';

import * as z from 'zod';
import type { AnonymizationTemplateRule, MaskingResumeObject } from '@sandforge/shared';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { writtenElsewhere } from '../sync/runWriter.js';

/** Key prefix for masking checkpoints in the config store. */
const CHECKPOINT_PREFIX = 'anonymization:checkpoint:';

/** Config store category for masking checkpoints. */
const CHECKPOINT_CATEGORY = 'anonymizationCheckpoints';

/** Key prefix for the mark a masking run of whole objects leaves as it begins writing. */
const WRITING_PREFIX = 'anonymization:writing:';

/** Key prefix for when the last run of a template on an org said where it got. */
const SETTLED_PREFIX = 'anonymization:settled:';

/**
 * The last run of a template on an org that said where it got, as it ended,
 * and when: a journal begun before then says no more where the org stands
 * (`maskingWriteAhead.ts`).
 */
const settledSchema = z.object({ runId: z.string().min(1).max(200), at: z.string() });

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
const unconfirmedSchema = z.object({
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
  /** The rows the org refused: they hold their original values, and a resume tries them first. */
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
});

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
   * How many times each made-up name of the run was given, compressed
   * (`AnonymizationEngine.namesGiven`): counts by name, no value read or
   * written. A resume carries on from it, so that it gives no name and no
   * address the run gave. Absent from a checkpoint kept before it was:
   * such a resume starts with none given, as every resume did.
   */
  namesGiven: z
    .string()
    .max(60_000)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    .optional(),
  /** Of a run in slices, its set: a resume carries on its slices with the key they were masked with. */
  setId: z.string().min(1).max(200).optional(),
  /**
   * Of a run of the automatic template, the rules it drew from the org:
   * fields and methods, no value. A resume masks with them, where a plan
   * read again could find another field and match nothing.
   */
  rules: z
    .array(
      z.object({
        fieldPattern: z.string().min(1).max(600),
        ruleType: z.string().min(1).max(40),
        description: z.string().max(500),
        config: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(5_000)
    .optional(),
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
  /** The process writing, as a journal's head names it. */
  writer: z.object({ pid: z.number().int(), hostStartedAt: z.string() }),
  /**
   * Whether it writes a journal (`maskingWriteAhead.ts`): `none` when it
   * began none, or gave it up on an error as it went — a journal of it left
   * on the disk then stops short of where it got.
   */
  journal: z.enum(['kept', 'none']),
});

/** How far a masking run got through one object, as a checkpoint keeps it. */
export type MaskingProgress = z.infer<typeof progressSchema>;

/** The mark a masking run leaves as it begins writing: see {@link MaskingCheckpointStore.markWriting}. */
export type MaskingWritingMark = z.infer<typeof writingMarkSchema>;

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
 */
export async function resumeSaidOf(
  checkpoint: MaskingCheckpoint,
  countPast: (objectApiName: string, afterId: string | undefined) => Promise<number | null>,
  heldOf?: (objectApiName: string, rows: readonly UnconfirmedRow[]) => Promise<number | null>,
): Promise<{ id: string; savedAt: string; objects: MaskingResumeObject[] }> {
  const objects: MaskingResumeObject[] = [];
  for (const o of checkpoint.objects) {
    // Of a run in slices, `afterId` is a row of a slice's file, not of the org.
    const counted = !o.done && checkpoint.setId === undefined;
    const unconfirmed = o.unconfirmed ?? [];
    objects.push({
      objectApiName: o.objectApiName,
      done: o.done,
      toReadBack: unconfirmed.length,
      ...(heldOf && unconfirmed.length > 0
        ? { alreadyMasked: await heldOf(o.objectApiName, unconfirmed) }
        : {}),
      toRetry: o.refused.length,
      ...(counted ? { toRead: await countPast(o.objectApiName, o.afterId) } : {}),
    });
  }
  return { id: checkpoint.id, savedAt: checkpoint.savedAt, objects };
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
 * It keeps beside it the mark of a run of whole objects that began writing
 * and has not yet said where it got ({@link markWriting}). A run killed with
 * no journal — on a host that keeps no backups, or once its journal was given
 * up on an error — left the checkpoint of the run before it, which a resume
 * took up: it masked again, over what the killed run had masked, the rows
 * that run had left.
 */
export class MaskingCheckpointStore {
  /**
   * @param configStore - The configuration store backend.
   * @param by - The run whose checkpoint this store saves or clears: once it
   *   has, the run said where it got, and its mark goes.
   * @param whole - Of that run, whether it was a run of every record of its
   *   objects, no resume and not in slices, read to its end: what it says
   *   then takes the place of the mark a run that died left too.
   */
  constructor(
    private readonly configStore: ConfigStore,
    private readonly by?: string,
    private readonly whole = false,
  ) {}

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
   * The rules the checkpoint of a run of this template on this org keeps,
   * whatever its fingerprint: the rules a resume of the automatic template
   * masks with, and its fingerprint is then computed from. None when no
   * checkpoint is kept, or it keeps no rule.
   *
   * @param orgId - The org the run writes to.
   * @param templateId - The template it applies.
   */
  keptRules(orgId: string, templateId: string): AnonymizationTemplateRule[] | undefined {
    const parsed = checkpointSchema.safeParse(this.configStore.get(this.key(orgId, templateId)));
    if (!parsed.success) return undefined;
    const { rules } = parsed.data;
    if (parsed.data.orgId !== orgId || parsed.data.templateId !== templateId || !rules) {
      return undefined;
    }
    return rules.map((rule) => ({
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
   * The run this store is of saved or cleared where it got, in place of what
   * the store held: its mark goes, and when it did is kept, so that no
   * journal begun before it is taken for where the org stands. A journal
   * given up on an error and left on the disk, its run's mark gone with the
   * run's end, was adopted, and a resume masked again what the run had masked
   * past where the journal stopped. Of a whole run, the mark of a run that
   * died goes too, and one that does not read: the run read every record
   * since, and the store holds its word alone. Nothing for a store of no run.
   */
  private said(orgId: string, templateId: string): void {
    if (this.by === undefined) return;
    this.unmark(orgId, templateId);
    this.configStore.set(
      `${SETTLED_PREFIX}${orgId}:${templateId}`,
      { runId: this.by, at: new Date().toISOString() },
      CHECKPOINT_CATEGORY,
    );
    const mark = this.whole ? this.writingMark(orgId, templateId) : undefined;
    if (
      mark === 'unread' ||
      (mark !== undefined && !writtenElsewhere({ writer: mark.writer, startedAt: mark.startedAt }))
    ) {
      this.configStore.delete(this.markKey(orgId, templateId));
    }
  }

  /**
   * When the last run of the template on the org said where it got, and
   * which; `unread` for an entry that does not read as one.
   */
  lastSettled(
    orgId: string,
    templateId: string,
  ): { runId: string; at: string } | 'unread' | undefined {
    const key = `${SETTLED_PREFIX}${orgId}:${templateId}`;
    if (!this.configStore.has(key)) return undefined;
    const parsed = settledSchema.safeParse(this.configStore.get(key));
    return parsed.success && Number.isFinite(Date.parse(parsed.data.at)) ? parsed.data : 'unread';
  }

  /**
   * Note, before its first write, that a run of whole objects writes the org
   * with the template: in place of the mark of a run before it.
   *
   * @throws When the store cannot keep it: the run then writes nothing.
   */
  markWriting(mark: MaskingWritingMark): void {
    this.configStore.set(
      this.markKey(mark.orgId, mark.templateId),
      writingMarkSchema.parse(mark),
      CHECKPOINT_CATEGORY,
    );
  }

  /**
   * The mark of the run of the template on the org that began writing and has
   * not said where it got; `unread` when an entry is kept that does not read
   * as one — a read that fails is not taken for none.
   */
  writingMark(orgId: string, templateId: string): MaskingWritingMark | 'unread' | undefined {
    const key = this.markKey(orgId, templateId);
    if (!this.configStore.has(key)) return undefined;
    const parsed = writingMarkSchema.safeParse(this.configStore.get(key));
    return parsed.success && parsed.data.orgId === orgId && parsed.data.templateId === templateId
      ? parsed.data
      : 'unread';
  }

  /**
   * Take back the mark of `runId` — by default the run this store is of —
   * once that run said where it got, or wrote nothing. The mark of another
   * run, which began writing since, stays.
   */
  unmark(orgId: string, templateId: string, runId: string | undefined = this.by): void {
    if (runId === undefined) return;
    const mark = this.writingMark(orgId, templateId);
    if (mark !== undefined && mark !== 'unread' && mark.runId === runId) {
      this.configStore.delete(this.markKey(orgId, templateId));
    }
  }

  private key(orgId: string, templateId: string): string {
    return `${CHECKPOINT_PREFIX}${orgId}:${templateId}`;
  }

  private markKey(orgId: string, templateId: string): string {
    return `${WRITING_PREFIX}${orgId}:${templateId}`;
  }
}
