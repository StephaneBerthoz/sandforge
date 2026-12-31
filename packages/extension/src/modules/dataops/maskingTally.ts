/**
 * What a masking run of DataOps did to each object, and what is said of it:
 * its status, its result, its entry in the audit trail.
 */

import type {
  AuditObjectCounts,
  AuditOutcome,
  ChangeNotAllowed,
  MaskedValueInstead,
} from '@sandforge/shared';
import type { SforceLimitInfo } from '../../core/common/sforceLimitParser.js';
import { emptyCounts } from '../audit/auditTrail.js';
import { RUN_CANCELLED } from '../forge/forgeAudit.js';
import {
  changedMeanwhile,
  changedMeanwhileSentence,
  type ChangedMeanwhile,
} from './changedMeanwhile.js';
import type { CopiesLeft } from './copiesReadAgain.js';
import type { ContactPointsWritten } from './maskedContactPoints.js';
import { inPartWords, maskedInPartOf, recordsInPart } from './maskedInPart.js';
import type { ValueInstead } from './maskedValues.js';
import type { ReadBackCount } from './maskingResume.js';
import { isNeverChanged } from './neverChanged.js';
import type { CutTally } from './textsCut.js';

/** What a masking run did to one object, counted against the rows it held, and read back. */
export interface MaskingTally extends ReadBackCount, ChangedMeanwhile, CutTally {
  objectApiName: string;
  /** Rows the object held when the run counted them, before it wrote anything. */
  total: number;
  /** Rows written back masked. */
  masked: number;
  /** Rows read and done with nothing to write: none of their masked fields held anything, or copies. */
  nothingToMask: number;
  /** Of those, the copies of an event in its invitees' calendars, written with the event. */
  copies?: number;
  /** Of those copies, the ones that hold, or may hold, what they held: their event was not masked. */
  copiesLeft?: CopiesLeft;
  /** Rows the org refused to update: they keep their original values. */
  refused: number;
  /**
   * Rows of the update the run ended on, whose answer never came back: the
   * org may hold them masked, or as they were.
   */
  unanswered: number;
  /** Whether the run read the object to its last row. */
  done: boolean;
  /**
   * Of a run in slices, rows of a slice's snapshot the org no longer had when
   * the run wrote them: deleted since, they hold nothing to mask, and are
   * neither refused nor left.
   */
  deletedSince?: number;
  /**
   * Of a run in slices, rows created while it went in a range a slice had
   * already masked, or past its last slice: no snapshot holds them, so they
   * are left, and a resume masks them with a snapshot of their own. Of a run
   * that keeps no value, those that came into an object it had counted empty
   * (`filledSince.ts`): a resume counts the object again, and masks them.
   */
  late?: number;
  /**
   * Of a run of whole objects that keeps no value, rows created while it went
   * that it had already read past (`createdMeanwhile.ts`): a resume masks them,
   * by Id. Of one that keeps the values first, they are among `notInSnapshot`.
   */
  createdDuring?: number;
  /** The Ids of those, the first of them. */
  createdDuringIds?: string[];
  /** Set when a run of whole objects could not tell whether any row was created while it went. */
  createdUntold?: true;
  /**
   * Of the rows a run of whole objects left because they came while it went,
   * those the user it writes as created (`createdByRunUser.ts`). Undefined
   * when the org did not say.
   */
  createdByRunUser?: number;
  /**
   * Of a run that keeps the values first, rows left as they are because its
   * snapshot holds no copy of them (`heldBySnapshot.ts`): a new run masks
   * them. Of a resume, those the runs it carries on left are among them.
   */
  notInSnapshot?: number;
  /** The Ids of those, the first of them. */
  notInSnapshotIds?: string[];
  /**
   * Of a resume, whose rows were counted once the snapshot was taken, those
   * it read itself: they are among `total`, where the ones left before lie
   * behind the rows it counted.
   */
  notInSnapshotRead?: number;
  /** Of a resume, those the runs before it left that hold nothing to mask any more: counted no more. */
  settledSince?: number;
  /**
   * Rows that held something else than the snapshot when the run came to them:
   * what they held last is kept with it (`changedSinceSnapshot.ts`).
   */
  changedSince?: number;
  /** The Ids of those, the first of them. */
  changedSinceIds?: string[];
  /** Rows with fields that nothing tells the author of the change of: a restore gives their first values back. */
  changedUnsure?: number;
  /** Rows the snapshot holds that had left the filter of the run, or the org, when it read them. */
  leftSince?: number;
  /** Rows masked whose phone or email the org took written another way than the template's. */
  contactPoints?: ContactPointsWritten;
  /** The most times one of the rows left refused went again so (`MaskedContactPoints.sendAgain`). */
  sentAgain?: number;
  /** The reads of the org's validation rules those rows take, tried again. */
  rulesRead?: number;
  /**
   * The fields whose value the org does not take as their rule writes it, and
   * what the records hold there instead; of the rows masked, how many keep
   * what they held in one of them, and the first of those by Id. Of a resume,
   * those the runs it carries on left so are among them (`keptValues.ts`).
   */
  values?: {
    fields: ValueInstead[];
    keep: number;
    keepIds: string[];
    /** Of `keep`, those of the runs before: they lie behind the rows this one counted. */
    keepBefore?: number;
    /** Of `keep`, those this one read back, which held what the call before had sent. */
    keepReadBack?: number;
  };
  /**
   * Of the rows refused, or left without an answer, those a text of which was
   * written before, in a call of its own (`MaskedTexts.holdsTextsAlone`): it is
   * redacted, and the rest as it was. The Ids are those of the first.
   */
  textsAlone?: { records: number; ids: string[] };
  /** The Ids of the rows the org refused, the first of them. */
  refusedIds?: string[];
  /** Of those rows, the ones a resume would have refused again (`refusedToStay.ts`). */
  refusedToStay?: number;
  /** Of those rows, the ones it refused any change of (`neverChanged.ts`): no resume has them to try again. */
  refusedForGood?: ChangeNotAllowed;
  /** Rows no one may change that the run counted apart, and sent the org none of. */
  neverChanged?: number;
  /**
   * Of the rows the org refused, the ones that may be masked all the same: the answer to
   * their update was lost, and someone changed them before it could go again
   * (`changedSince.ts`).
   */
  mayBeMasked?: number;
  /** The Ids of those, the first of them. */
  mayBeMaskedIds?: string[];
}

/**
 * Rows a run was asked for of an object whose records no one may change, told
 * before it wrote or by the org's refusal.
 */
export function neverChangedOf(tally: MaskingTally): number {
  const refused = isNeverChanged(tally.objectApiName) ? tally.refusedForGood?.records : 0;
  return (tally.neverChanged ?? 0) + (refused ?? 0);
}

/**
 * Rows the org refused any change of, of an object whose others it lets be
 * changed: it says it of those records alone, by its code.
 */
export function notAllowedOf(tally: MaskingTally): ChangeNotAllowed | undefined {
  return isNeverChanged(tally.objectApiName) ? undefined : tally.refusedForGood;
}

/** Both: the rows left that neither a resume nor a run after has to try again. */
function leftForGood(tally: MaskingTally): number {
  return (tally.neverChanged ?? 0) + (tally.refusedForGood?.records ?? 0);
}

/** Rows written back masked in part: they still hold what the org took no other value for. */
function keepAValue(tally: MaskingTally): number {
  return tally.values?.keep ?? 0;
}

/** Of those, the rows the run counted: not the ones the runs before a resume left so. */
function keptOfThoseCounted(tally: MaskingTally): number {
  return keepAValue(tally) - (tally.values?.keepBefore ?? 0);
}

/** The copies of events that may hold their values still: those of the runs before a resume too. */
function copiesLeft(tally: MaskingTally): number {
  return tally.copiesLeft?.records ?? 0;
}

/** Of those, the ones the run counted, among the rows it had nothing to write to. */
function copiesLeftOfThoseCounted(tally: MaskingTally): number {
  return copiesLeft(tally) - (tally.copiesLeft?.before ?? 0);
}

/** The rows the run counted that are masked whole, or hold nothing to mask. */
function processed(tally: MaskingTally): number {
  return (
    tally.masked - keptOfThoseCounted(tally) + tally.nothingToMask - copiesLeftOfThoseCounted(tally)
  );
}

/**
 * Rows of an object the run never reached, counted from the rows it held: none
 * once the run read the object to its end, whatever was deleted meanwhile.
 */
export function notReached(tally: MaskingTally): number {
  if (tally.done) return 0;
  return Math.max(
    0,
    tally.total -
      tally.masked -
      tally.nothingToMask -
      tally.refused -
      tally.unanswered -
      (tally.deletedSince ?? 0) -
      (tally.notInSnapshotRead ?? 0),
  );
}

/**
 * Rows of an object that may still hold an original value: refused, never
 * reached, sent in a call whose answer never came back, left for want of a
 * copy, written but for a field the org took no other value in, that no one may
 * change, or, copies of an event, left to Salesforce, which did not write them.
 */
export function notMasked(tally: MaskingTally): number {
  const leftAlone = leftForGood(tally) + copiesLeft(tally);
  return leftToResume(tally) + (tally.notInSnapshot ?? 0) + keepAValue(tally) + leftAlone;
}

/**
 * Of those, the rows a resume masks: not the ones its snapshot holds no copy
 * of, nor those written but for a field, which it would mask a second time,
 * nor those the org would refuse for good, nor the copies of events, which
 * nothing writes but Salesforce.
 */
function leftToResume(tally: MaskingTally): number {
  const refused = tally.refused - (tally.refusedForGood?.records ?? 0);
  return refused + tally.unanswered + notReached(tally) + cameSince(tally);
}

/** Of those, the rows that came while the run went: the org refused none, and none was missed. */
function cameSince(tally: MaskingTally): number {
  return (tally.late ?? 0) + (tally.createdDuring ?? 0);
}

/** Of the rows a run left, those a text of which it wrote all the same. */
export function holdingTextsAlone(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, t) => sum + (t.textsAlone?.records ?? 0), 0);
}

/** What is said after the rows that hold their original values, of those a text of which was written. */
export function butForTheirTexts(tallies: readonly MaskingTally[]): string {
  const records = holdingTextsAlone(tallies);
  return records > 0 ? `, but for the texts of ${records} of them, redacted already` : '';
}

/** The rows the org took of a run, or that held nothing: those masked but for a field among them. */
function doneWith(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, t) => sum + t.masked + t.nothingToMask, 0);
}

/**
 * Rows that held nothing to mask: read, and not written. Not those a resume
 * read back holding what a call had sent, which are counted apart, nor the
 * copies of events that may hold their values still.
 */
function heldNothing(tally: MaskingTally): number {
  return Math.max(
    0,
    tally.nothingToMask - (tally.alreadyMasked ?? 0) - copiesLeftOfThoseCounted(tally),
  );
}

/**
 * Of those, the ones that held nothing: not the copies of events, which
 * Salesforce writes with their event. Said to hold nothing to mask, they were
 * a subject the run had masked, taken for one it had never found.
 */
function heldNothingAtAll(tally: MaskingTally): number {
  const copies = Math.max(0, (tally.copies ?? 0) - copiesLeftOfThoseCounted(tally));
  return Math.max(0, heldNothing(tally) - copies);
}

/**
 * What a run masked itself: not the rows it read back, which held what the
 * call before had sent, nor those that held nothing to mask.
 */
export function maskedNow(tallies: readonly MaskingTally[]): number {
  const before = (t: MaskingTally): number =>
    (t.alreadyMasked ?? 0) - (t.values?.keepReadBack ?? 0);
  return tallies.reduce((sum, t) => sum + processed(t) - before(t) - heldNothing(t), 0);
}

/** Of the rows left over every object, those masked but for a field, by the runs before a resume too. */
export function keptAValue(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, t) => sum + keepAValue(t), 0);
}

/** Of the rows a run wrote, those that hold a value of theirs still, the rest of each masked. */
function maskedButForAField(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, t) => sum + keptOfThoseCounted(t) - (t.values?.keepReadBack ?? 0), 0);
}

/**
 * What a run masked in part, in words, with the fields those records keep;
 * without them where a run it carries on left some of the records, which the
 * fields are counted with. Empty when it masked none so.
 */
function inPart(tallies: readonly MaskingTally[], masked?: string): string {
  const now = maskedButForAField(tallies);
  const parts = maskedInPartOf(tallies);
  if (recordsInPart(parts) === now) return inPartWords(parts, masked);
  return now > 0 ? `${now} ${masked ?? 'masked in part'}` : '';
}

/**
 * What a run masked, in words, and apart what held nothing to mask: `2 masked
 * and 1 masked in part (Lead: Email kept), and 3 more held nothing to mask`.
 * Counted together, a run that wrote 200 records said 201 masked.
 */
export function maskedWords(tallies: readonly MaskingTally[]): string {
  const all = maskedNow(tallies);
  const but = inPart(tallies);
  const { recordsNothingToMask: nothing } = maskingTotals(tallies);
  const held = nothing ? `${nothing} more held nothing to mask` : '';
  return (
    [...(all > 0 || but === '' ? [`${all} masked`] : []), ...(but ? [but] : [])].join(' and ') +
    (held && (but ? `, and ${held}` : ` (${held})`))
  );
}

/** Of the rows left, those that may be masked all the same: the answer to their update was lost. */
export function answerLost(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, t) => sum + t.unanswered + (t.mayBeMasked ?? 0), 0);
}

/** Of the rows the org took no update of, those that may be masked all the same. */
function mayBeMasked(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, t) => sum + (t.mayBeMasked ?? 0), 0);
}

/** What a run says of those rows, by the first of their Ids: nothing when there is none. */
function mayBeMaskedSentence(tallies: readonly MaskingTally[], resumable: boolean): string {
  const records = mayBeMasked(tallies);
  if (records === 0) return '';
  const named = tallies.flatMap(({ objectApiName, mayBeMaskedIds: ids = [], ...t }) =>
    ids.length > 0
      ? [`${objectApiName} ${ids.slice(0, 5).join(', ')}` + ((t.mayBeMasked ?? 0) > 5 ? ', …' : '')]
      : [],
  );
  return (
    ` ${records} may be masked or not (${named.join('; ')}): the answer to their update was ` +
    'lost, and they were changed in the org before it could go again. What was typed then is in ' +
    (resumable ? 'clear until a resume masks it. ' : 'clear: look at them in the org. ') +
    'Where the run kept the values first, a restore gives theirs back too.'
  );
}

/** How a run is told to begin: see {@link ranSentence}. */
interface RanAs {
  status: 'success' | 'partial' | 'failure';
  cancelled?: boolean;
  /** Set when the org's day of requests stopped it. */
  limit?: SforceLimitInfo;
  resumable?: boolean;
}

/** What a run says first as it ends: what it masked, what stopped it, and what it left. */
export function ranSentence(tallies: readonly MaskingTally[], run: RanAs): string {
  const resumable = run.resumable === true;
  return (
    whatItLeft(tallies, run) +
    changedMeanwhileSentence(tallies, resumable) +
    mayBeMaskedSentence(tallies, resumable)
  );
}

/** That sentence, but for the rows left as someone changed them, and those that may be masked or not. */
function whatItLeft(tallies: readonly MaskingTally[], run: RanAs): string {
  const { status, cancelled, limit, resumable } = run;
  const totals = maskingTotals(tallies);
  const { recordsProcessed, recordsFailed, recordsNotMasked } = totals;
  const masked = maskedWords(tallies);
  const unsure = mayBeMasked(tallies) + changedMeanwhile(tallies);
  const refused = recordsFailed - unsure;
  const whole = recordsNotMasked - keptAValue(tallies) - unsure;
  const stillHeld =
    whole > 0
      ? `${whole} still hold their original values (${leftByObject(tallies, true)})` +
        butForTheirTexts(tallies)
      : unsure > 0
        ? 'every other record it had counted'
        : 'every record it had counted';
  // A resume with field history alone to delete.
  const none = tallies.every((t) => t.total + doneWith([t]) + notMasked(t) === 0);
  const noneLeft = 'it had no record left to mask.';
  if (cancelled) {
    const did = none ? noneLeft : `${masked} before the cancel — ${stillHeld}.`;
    return `Anonymization cancelled: ${did}`;
  }
  if (limit) {
    return (
      `Anonymization stopped at ${limit.usagePercent}% of the org's daily API requests ` +
      `(${limit.apiUsage} of ${limit.apiLimit}): ${none ? noneLeft : `${masked} — ${stillHeld}.`} ` +
      `${resumable ? 'Resume it' : 'Run it again'} once the org has requests to spare.`
    );
  }
  const but = inPart(tallies);
  if (recordsFailed === 0) {
    const nothing = totals.recordsNothingToMask;
    const done = `Anonymization ${status === 'success' ? 'completed' : status}: `;
    // Every record of it kept a value: none is said processed, and all are written.
    if (but && recordsProcessed === 0)
      return `${done}${inPart(tallies, 'records masked in part')}.`;
    return (
      `${done}${recordsProcessed} records processed` +
      (nothing ? `, ${nothing} of them with nothing to mask${but ? ',' : ''}` : '') +
      `${but ? ` and ${but}` : ''}.`
    );
  }
  if (refused === 0) return `Anonymization ${status}: ${masked}.`;
  return (
    `Anonymization ${status}: ${masked}, ${refused} rejected by the org — those ` +
    `${but ? 'rejected' : 'records'} still hold their original values` +
    `${butForTheirTexts(tallies)}.`
  );
}

/**
 * How many rows of every object are left to mask, by a resume or by a new run:
 * not those masked but for a field, nor those the org lets no one change, nor
 * the copies of events.
 */
export function stillToMask(tallies: readonly MaskingTally[]): number {
  return tallies.reduce(
    (sum, t) => sum + notMasked(t) - keepAValue(t) - leftForGood(t) - copiesLeft(t),
    0,
  );
}

/** How many rows of every object a resume of the run would mask. */
export function rowsToResume(tallies: readonly MaskingTally[]): number {
  return tallies.reduce((sum, t) => sum + leftToResume(t), 0);
}

/** The rows a run left because its snapshot holds no copy of them, as its result carries them. */
export function notInSnapshotOf(tallies: readonly MaskingTally[]): {
  recordsNotInSnapshot?: number;
} {
  const records = tallies.reduce((sum, t) => sum + (t.notInSnapshot ?? 0), 0);
  return records > 0 ? { recordsNotInSnapshot: records } : {};
}

/** Of the rows counted as refused, those left as someone changed them, as its result carries them. */
export function changedMeanwhileOf(tallies: readonly MaskingTally[]): {
  recordsChangedMeanwhile?: number;
} {
  const records = changedMeanwhile(tallies);
  return records > 0 ? { recordsChangedMeanwhile: records } : {};
}

/** A masking run's counts over every object, as its result carries them. */
export function maskingTotals(tallies: readonly MaskingTally[]): {
  recordsProcessed: number;
  recordsFailed: number;
  recordsNotMasked: number;
  recordsNotInSnapshot?: number;
  recordsNothingToMask?: number;
  recordsChangedMeanwhile?: number;
} {
  const nothing = tallies.reduce((sum, t) => sum + heldNothingAtAll(t), 0);
  const totals = tallies.reduce(
    (sum, t) => ({
      recordsProcessed: sum.recordsProcessed + processed(t),
      recordsFailed: sum.recordsFailed + t.refused,
      recordsNotMasked: sum.recordsNotMasked + notMasked(t),
    }),
    { recordsProcessed: 0, recordsFailed: 0, recordsNotMasked: 0 },
  );
  return {
    ...totals,
    ...notInSnapshotOf(tallies),
    ...(nothing > 0 ? { recordsNothingToMask: nothing } : {}),
    ...changedMeanwhileOf(tallies),
  };
}

/**
 * What a masking run comes to: success only when every row it counted was
 * masked or held nothing to mask, failure when none was, partial otherwise. A
 * cancel that came before anything was written is still partial, as it always
 * was: the run was stopped, not refused. So is one the org took records of,
 * each of them masked but for a field. So is a run that left rows for want
 * of a copy alone, one that left none but could not keep it with its
 * snapshot or tell whether any came, one that left only those that came
 * while it went, or that no one may change and it did not send, and one that
 * wrote but a text of the records it left.
 *
 * @param unkept - What the run left could not be kept with its snapshot, or not told whole.
 */
export function maskingStatus(
  tallies: readonly MaskingTally[],
  cancelled: boolean,
  unkept = false,
): 'success' | 'partial' | 'failure' {
  const { recordsFailed, recordsNotMasked } = maskingTotals(tallies);
  if (recordsNotMasked === 0) return unkept ? 'partial' : 'success';
  if (doneWith(tallies) + holdingTextsAlone(tallies) > 0) return 'partial';
  if (recordsFailed === 0 && tallies.every((t) => leftToResume(t) === cameSince(t))) {
    return 'partial';
  }
  return cancelled && recordsFailed === 0 ? 'partial' : 'failure';
}

/**
 * How the audit trail records a masking run: as it came to, unless the user
 * stopped it short of a row — cancelled once it masked a row or had one
 * refused, its counts saying which; stopped, under the code of a run
 * cancelled before it wrote, when it had done neither. A run the user stopped
 * was recorded as partial whether or not it had masked anything, as a run the
 * org refused part of is. One that stopped at the org's API limit keeps its
 * status: the limit stopped it, not the user.
 *
 * @param deleted - Whether it deleted field history or posts: a resume with
 *   those alone to delete masks no row, and changes the org.
 */
export function maskingAuditOutcome(
  tallies: readonly MaskingTally[],
  status: 'success' | 'partial' | 'failure',
  cancelled: boolean,
  deleted = false,
): { outcome: AuditOutcome; code?: string } {
  if (!cancelled || status === 'success') return { outcome: status };
  return deleted || doneWith(tallies) + maskingTotals(tallies).recordsFailed > 0
    ? { outcome: 'cancelled' }
    : { outcome: 'stopped', code: RUN_CANCELLED };
}

/** Of the rows an object holds not masked, those that may be, and those that hold what someone typed since. */
function notSurely(tally: MaskingTally): number {
  return (tally.mayBeMasked ?? 0) + (tally.changedMeanwhile ?? 0);
}

/**
 * Per object, the rows a run left holding their original values, but for those
 * it masked in part: `Contact 500, Lead 450`.
 *
 * @param surely - Whether to leave out those that may be masked all the same,
 *   and those that hold what someone typed as the run went.
 */
export function leftByObject(tallies: readonly MaskingTally[], surely = false): string {
  return tallies
    .map((t) => ({
      of: t.objectApiName,
      left: notMasked(t) - keepAValue(t) - (surely ? notSurely(t) : 0),
    }))
    .filter(({ left }) => left > 0)
    .map(({ of, left }) => `${of} ${left}`)
    .join(', ');
}

/** What a result says of a field: the records that keep a value there are named whatever the field. */
function withoutItsIds({ keptIds: _, ...said }: ValueInstead): MaskedValueInstead {
  return said;
}

/**
 * Per object, what the result of a masking run says: the rows counted, the
 * rows done with — masked, or holding nothing to mask, those counted apart
 * too — the rows the org refused, and the rows still holding their original
 * values, with those left for want of a copy, or created while a run that
 * keeps none went, named, and how many of these the user it writes as created.
 * Those its snapshot holds that had left the org, or the filter, by the time
 * it read them are in none of these, and are said apart: with them, the counts
 * come to the rows counted.
 */
export function maskingResultObjects(tallies: readonly MaskingTally[]): Array<{
  objectApiName: string;
  total: number;
  processed: number;
  failed: number;
  notMasked: number;
  nothingToMask?: number;
  copies?: number;
  copiesLeft?: number;
  copiesLeftIds?: string[];
  copiesNotRead?: number;
  alreadyMasked?: number;
  notInSnapshot?: number;
  notInSnapshotIds?: string[];
  leftSince?: number;
  changedSince?: number;
  changedSinceIds?: string[];
  changedUnsure?: number;
  createdDuring?: number;
  createdDuringIds?: string[];
  createdByRunUser?: number;
  contactPoints?: ContactPointsWritten['fields'];
  contactPointIds?: { otherForm: string[]; emptied: string[] };
  values?: MaskedValueInstead[];
  keepAValue?: number;
  keepAValueIds?: string[];
  failedIds?: string[];
  failedToStay?: number;
  neverChanged?: number;
  notAllowed?: ChangeNotAllowed;
  textsAlone?: { records: number; ids: string[] };
  mayBeMasked?: number;
  mayBeMaskedIds?: string[];
  changedMeanwhile?: number;
  changedMeanwhileIds?: string[];
  textsCut?: Record<string, number>;
}> {
  return tallies.map((t) => ({
    objectApiName: t.objectApiName,
    total: t.total,
    processed: processed(t),
    failed: t.refused,
    notMasked: notMasked(t),
    ...(heldNothing(t) > 0 ? { nothingToMask: heldNothing(t) } : {}),
    ...(t.textsCut ? { textsCut: t.textsCut } : {}),
    ...(t.copies ? { copies: t.copies } : {}),
    ...(t.copiesLeft
      ? {
          copiesLeft: t.copiesLeft.records,
          copiesLeftIds: t.copiesLeft.ids,
          ...(t.copiesLeft.unread > 0 ? { copiesNotRead: t.copiesLeft.unread } : {}),
        }
      : {}),
    ...(t.readBack ? { alreadyMasked: t.alreadyMasked ?? 0 } : {}),
    ...(t.notInSnapshot
      ? { notInSnapshot: t.notInSnapshot, notInSnapshotIds: t.notInSnapshotIds ?? [] }
      : {}),
    ...(t.leftSince ? { leftSince: t.leftSince } : {}),
    ...(t.changedSince
      ? { changedSince: t.changedSince, changedSinceIds: t.changedSinceIds ?? [] }
      : {}),
    ...(t.changedUnsure ? { changedUnsure: t.changedUnsure } : {}),
    ...(t.createdDuring
      ? { createdDuring: t.createdDuring, createdDuringIds: t.createdDuringIds ?? [] }
      : {}),
    ...(t.createdByRunUser !== undefined && (t.notInSnapshot ?? 0) + cameSince(t) > 0
      ? { createdByRunUser: t.createdByRunUser }
      : {}),
    ...(t.contactPoints
      ? {
          contactPoints: t.contactPoints.fields,
          contactPointIds: {
            otherForm: t.contactPoints.otherFormIds,
            emptied: t.contactPoints.emptiedIds,
          },
        }
      : {}),
    ...(t.values ? { values: t.values.fields.map(withoutItsIds) } : {}),
    ...(t.values && t.values.keep > 0
      ? { keepAValue: t.values.keep, keepAValueIds: t.values.keepIds }
      : {}),
    ...(t.refused > 0 && t.refusedIds ? { failedIds: t.refusedIds } : {}),
    ...(t.refusedToStay ? { failedToStay: t.refusedToStay } : {}),
    ...(neverChangedOf(t) > 0 ? { neverChanged: neverChangedOf(t) } : {}),
    ...(notAllowedOf(t) ? { notAllowed: notAllowedOf(t) } : {}),
    ...(t.textsAlone ? { textsAlone: t.textsAlone } : {}),
    ...(t.mayBeMasked
      ? { mayBeMasked: t.mayBeMasked, mayBeMaskedIds: t.mayBeMaskedIds ?? [] }
      : {}),
    ...(t.changedMeanwhile
      ? {
          changedMeanwhile: t.changedMeanwhile,
          changedMeanwhileIds: t.changedMeanwhileIds ?? [],
        }
      : {}),
  }));
}

/**
 * Per object, what the audit trail keeps of a masking run: the rows masked as
 * updated, the rows the org refused as failed, and the rows the run never
 * reached — a cancel, the API limit or the failure it ended on kept them from
 * the org — or left for want of a copy, or created too late, or that no one may
 * change, or left to Salesforce, which did not write them, as not sent. An
 * object with no row to mask, and none left, is left out.
 */
export function maskingAuditCounts(tallies: readonly MaskingTally[]): AuditObjectCounts[] {
  return tallies
    .filter((t) => t.total > 0 || t.masked + notMasked(t) > 0)
    .map((t) => {
      const leftAlone = (t.neverChanged ?? 0) + copiesLeft(t);
      const left = notReached(t) + (t.notInSnapshot ?? 0) + cameSince(t) + leftAlone;
      const mayBe = t.unanswered + (t.mayBeMasked ?? 0);
      return {
        ...emptyCounts(t.objectApiName),
        updated: t.masked,
        // A row with no answer is counted failed, and apart: it may be masked.
        failed: t.refused + t.unanswered,
        ...(mayBe > 0 ? { mayHaveBeenWritten: mayBe } : {}),
        ...(left > 0 ? { notSent: left } : {}),
      };
    });
}
