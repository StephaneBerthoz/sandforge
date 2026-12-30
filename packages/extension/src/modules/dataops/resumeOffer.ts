/**
 * What the coverage of a masking says of the last run of its template on the
 * org: the resume it offers, why it offers none, or that the run which stopped
 * was asked for something else.
 *
 * A resume is held to what its run would be: the checkpoint of the same rules,
 * objects and filter, what it would write over still kept, and its fields
 * still shown by the org. Said here first, so that a dry run and the page do
 * not offer a resume the org then refuses.
 */

import type {
  AnonymizationTemplateRule,
  DataOpsAnonymizeCoverageResponse,
  MaskingResumeObject,
} from '@sandforge/shared';

import {
  maskingFingerprint,
  resumeSaidOf,
  type MaskingCheckpoint,
  type UnconfirmedRow,
} from './MaskingCheckpointStore.js';
import type { MaskingReading } from './maskingWriteAhead.js';
import type { RecognizedSince } from './recognizedSince.js';
import type { BackupSet } from './slices/backupSet.js';

/** Why a resume is refused: the code it ends under, and its words. */
export interface ResumeRefused {
  code: string;
  message: string;
  /** What its run could not mask, for the page to word: of one refused for its fields. */
  gaps?: DataOpsAnonymizeCoverageResponse['payload']['resumeRefusedGaps'];
  /** No resume ever will: what the run kept is of no use any more. */
  gone?: true;
}

/**
 * The objects a run began with when the org showed its person accounts
 * otherwise than now, and what a resume of it leaves, or why there is none.
 */
export interface BegunOtherwise {
  objects: readonly string[];
  says: () => Promise<{ leaves: RecognizedSince } | { refused: ResumeRefused }>;
}

/** What a resume is asked for, as its run is. */
export interface ResumeAsked {
  orgId: string;
  templateId: string;
  /** The rules it masks with, and the objects it addresses. */
  rules: readonly AnonymizationTemplateRule[];
  objects: readonly string[];
  otherwise?: BegunOtherwise;
  where?: string;
  /** The set of slices of the template left open, which it carries on. */
  openSet?: BackupSet;
}

/** What the offer reads. */
export interface ResumeOfferReads {
  /** The checkpoints, once the journal of a run killed is adopted. */
  reading: MaskingReading;
  /** Why what the run kept of the values gives them back no more. */
  lost: (checkpoint: MaskingCheckpoint) => Promise<ResumeRefused | undefined>;
  /** Why the run it would be is refused before it writes: a field hidden, or not to be edited. */
  stopped: (
    objects: readonly MaskingResumeObject[],
    planned: readonly string[],
  ) => Promise<ResumeRefused | undefined>;
  /** The records of an object past a row, as the run counts them. */
  countPast: (objectApiName: string, afterId: string | undefined) => Promise<number | null>;
  /** Of the rows of the call it stopped during, those the org holds as sent. */
  heldOf: (objectApiName: string, rows: readonly UnconfirmedRow[]) => Promise<number | null>;
}

/** What the coverage's answer carries of the last run. */
export type ResumeOffer = Pick<
  DataOpsAnonymizeCoverageResponse['payload'],
  | 'checkpoint'
  | 'resumeRefused'
  | 'resumeRefusedCode'
  | 'resumeRefusedRun'
  | 'resumeRefusedGaps'
  | 'resumeGone'
  | 'stoppedRun'
>;

/** The code of a resume that has no run to carry on. */
export const NOTHING_TO_RESUME = 'NOTHING_TO_RESUME';

/** Read what a resume of the request would do, or why none is offered. */
export async function offerResume(
  asked: ResumeAsked,
  reads: ResumeOfferReads,
): Promise<ResumeOffer> {
  const { orgId, templateId, rules, where, openSet, otherwise } = asked;
  const { checkpoints, refusal } = reads.reading;
  const loadOf = (objects: readonly string[], size?: number): MaskingCheckpoint | undefined =>
    checkpoints.load(orgId, templateId, maskingFingerprint(rules, objects, where, size));
  const load = (size?: number): MaskingCheckpoint | undefined =>
    loadOf(asked.objects, size) ?? (otherwise && loadOf(otherwise.objects, size));
  // A run in slices is found by its set's size; one of whole objects, of others, may wait beside it.
  const inSlices = openSet ? load(openSet.size) : undefined;
  const checkpoint = inSlices ?? load();
  if (!inSlices && refusal !== undefined && (!openSet || checkpoint)) {
    return { resumeRefused: refusal, resumeRefusedCode: NOTHING_TO_RESUME };
  }
  if (!checkpoint) {
    const other = openSet ? undefined : checkpoints.stopped(orgId, templateId);
    if (!other) return {};
    const { id, savedAt, rebuilt } = other;
    return { stoppedRun: { id, savedAt, ...(rebuilt ? { rebuilt } : {}) } };
  }
  const refused = (said: ResumeRefused): ResumeOffer => ({
    resumeRefused: said.message,
    resumeRefusedCode: said.code,
    resumeRefusedRun: checkpoint.id,
    ...(said.gaps ? { resumeRefusedGaps: said.gaps } : {}),
    ...(said.gone ? { resumeGone: true } : {}),
  });
  const lost = await reads.lost(checkpoint);
  if (lost) return refused(lost);
  const size = inSlices ? openSet?.size : undefined;
  const begun = otherwise && !loadOf(asked.objects, size) ? otherwise : undefined;
  const said = await begun?.says();
  if (said && 'refused' in said) return refused(said.refused);
  // What the resume reads back, read now as it will read it, so both say the same number.
  const set = inSlices ? openSet : undefined;
  const offered = await resumeSaidOf(checkpoint, reads.countPast, reads.heldOf, set);
  const stopped = await reads.stopped(offered.objects, begun?.objects ?? asked.objects);
  return stopped ? refused(stopped) : { checkpoint: { ...offered, ...said?.leaves } };
}
