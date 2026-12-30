/**
 * The copies of events a masking left to Salesforce, read again once their
 * events are written.
 *
 * Salesforce writes a copy with its event alone (`invitedCopies.ts`), and no
 * row of a copy says which event it is of. A masking held to the calendar of
 * one user read their copy of a meeting, wrote nothing, and ended in success
 * over a subject in clear: the meeting is another user's, outside the filter.
 * So a copy that holds something the rules mask is remembered as it is read,
 * by a digest of each value and never the value, and read again: one that
 * holds it still is not masked, and the run ends in part.
 *
 * Its event is written beside it or later in the run. The copies are read
 * again a page's worth at a time, those that took their event's value
 * forgotten, and the others once more at the end of the object: a run that
 * stops leaves few it cannot tell. Those are kept with where it stopped, by
 * their Ids, and its resume says them, whose values it no longer knows.
 */

import { idKey } from '../forge/sample/sampleRank.js';
import type { RuleOnItsField } from './fieldTakes.js';
import { MAX_NOT_IN_SNAPSHOT_NAMED, sentValuesDigest } from './MaskingCheckpointStore.js';
import type { MaskedWork } from './heldBySnapshot.js';
import { copiesNotWritten, copiesOf, followsItsEvent } from './invitedCopies.js';
import type { MaskingTally } from './maskingTally.js';
import { asItsRuleWrites, codeOf } from './maskingVerification.js';
import { isFilledValue } from './personalDataFields.js';

type Row = Record<string, unknown>;

/** How many copies one statement names by Id. */
const IDS_PER_READ = 200;

/** How many copies are held before they are read again: about a page's. */
const COPIES_AT_ONCE = 2_000;

/** How many Ids a message names. */
const IDS_SAID = 5;

/** What a run knows of the copies of an object that hold, or may hold, what it was to replace. */
export interface CopiesLeft {
  records: number;
  /** Their Ids, the last ones read first: as many as a checkpoint keeps. */
  ids: string[];
  /** Of `records`, those not read again once the events were written. */
  unread: number;
  /** Of `unread`, those the runs this one carries on read: they lie behind the rows it counted. */
  before: number;
  /** The code of the org's refusal, when one left them so. */
  why?: string;
}

/** A copy as it was read: the digest of each value a masking changes, by field. */
interface CopyRead {
  id: string;
  values: Array<[field: string, digest: string]>;
}

/** How a run reads copies again. */
export interface ReadsOfCopies {
  /** The copies `ids` names, with the fields it masks; those deleted since do not come back. */
  rows(ids: readonly string[]): Promise<Row[]>;
  /** Whether the run may send what one such read takes. */
  may(): Promise<boolean>;
  /** The rows with their texts redacted by `rules`; undefined when the run was stopped meanwhile. */
  redacted(rows: Row[], rules: RuleOnItsField[]): Promise<Row[] | undefined>;
}

const digestOf = (row: Row, field: string): string => sentValuesDigest(row, [field]).slice(0, 16);

/** Of a resume, count the copies the runs it carries on could not tell masked. */
export function takeUpCopies({ tally, progress }: MaskedWork): void {
  const { copies } = progress;
  if (!copies) return;
  const { records, ids } = copies;
  tally.copiesLeft = { records, ids: [...ids], unread: records, before: records };
}

/** The copies of one object, from the page that reads each to the end of the object. */
export class CopiesReadAgain {
  /** Read since the last time copies were read again. */
  private fresh: CopyRead[] = [];
  /** Read again once, and holding what they held: their event may come after. */
  private waiting: CopyRead[] = [];
  /** Those of the runs before, by the key of their Id where it is known. */
  private readonly before: Map<string, string>;
  private beforeCount: number;
  /** Set once the object was read to its end: how many of `waiting` hold their value for good. */
  private told = false;
  /** Of those, how many the org did not give as the object ended, and the code it refused under. */
  private unread = 0;
  private why: string | undefined;

  constructor(
    private readonly work: MaskedWork,
    private readonly rules: readonly RuleOnItsField[],
    private readonly reads: ReadsOfCopies,
  ) {
    const left = work.tally.copiesLeft;
    this.before = new Map((left?.ids ?? []).map((id) => [idKey(id), id]));
    this.beforeCount = left?.before ?? 0;
  }

  /** Remember the copies among `rows`, which the run read and counts as done: those that hold something to mask. */
  read(rows: readonly Row[]): void {
    const copies = rows.filter((row) => followsItsEvent(this.work.tally.objectApiName, row));
    if (copies.length === 0) return;
    for (const copy of copies) this.note(copy);
    this.keep();
  }

  private note(row: Row): void {
    const id = String(row['Id']);
    // One the run before stopped short of: this one tells it.
    if (this.before.delete(idKey(id))) this.beforeCount -= 1;
    const fields = new Set(
      this.rules
        .filter((rule) => {
          const value = row[rule.fieldApiName];
          if (!isFilledValue(value)) return false;
          return rule.method === 'redact' || !asItsRuleWrites(rule, value);
        })
        .map((rule) => rule.fieldApiName),
    );
    if (fields.size > 0) {
      this.fresh.push({ id, values: [...fields].map((f) => [f, digestOf(row, f)]) });
    }
  }

  /** Once a page is written: read again the copies held, when they make about a page. */
  async pageWritten(): Promise<void> {
    if (this.fresh.length < COPIES_AT_ONCE) return;
    const { fresh } = this;
    this.fresh = [];
    for (const copy of await this.holding(fresh)) this.waiting.push(copy);
    this.keep();
  }

  /** Once the object is read to its end: which copies hold what they held. */
  async end(): Promise<void> {
    const all = this.waiting.concat(this.fresh);
    this.fresh = [];
    this.why = undefined;
    this.unread = 0;
    this.waiting = await this.holding(all);
    this.told = true;
    this.keep();
  }

  /** Of a run stopped before the end of the object: the events left may be those of the copies left. */
  async stopped(): Promise<void> {
    const { fresh } = this;
    this.fresh = [];
    for (const copy of await this.holding(fresh)) this.waiting.push(copy);
    this.keep();
  }

  /** Read `copies` again: those that hold what they held, and those it could not read. */
  private async holding(copies: readonly CopyRead[]): Promise<CopyRead[]> {
    const left: CopyRead[] = [];
    for (let i = 0; i < copies.length; i += IDS_PER_READ) {
      const part = copies.slice(i, i + IDS_PER_READ);
      let still: CopyRead[] | undefined;
      try {
        still = (await this.reads.may()) ? await this.stillHolding(part) : undefined;
      } catch (err: unknown) {
        this.why ??= codeOf(err);
      }
      for (const copy of still ?? part) left.push(copy);
      this.unread += still === undefined ? part.length : 0;
    }
    return left;
  }

  private async stillHolding(part: readonly CopyRead[]): Promise<CopyRead[] | undefined> {
    const rows = await this.reads.rows(part.map(({ id }) => id));
    const now = new Map(rows.map((row) => [idKey(String(row['Id'])), row]));
    const redact = this.rules.filter(({ method }) => method === 'redact');
    const texts = new Set(redact.map(({ fieldApiName }) => fieldApiName));
    const held: CopyRead[] = [];
    /** Those whose texts alone are as they were: a redaction may find nothing there to take out. */
    const toRedact: Array<{ copy: CopyRead; row: Row; fields: string[] }> = [];
    for (const copy of part) {
      const row = now.get(idKey(copy.id));
      if (row === undefined) continue;
      const fields = copy.values.flatMap(([field, was]) =>
        digestOf(row, field) === was ? [field] : [],
      );
      if (fields.some((field) => !texts.has(field))) held.push(copy);
      else if (fields.length > 0) toRedact.push({ copy, row, fields });
    }
    if (toRedact.length === 0) return held;
    const redacted = await this.reads.redacted(
      toRedact.map(({ row }) => row),
      redact,
    );
    if (redacted === undefined) return undefined;
    toRedact.forEach(({ copy, row, fields }, i) => {
      if (fields.some((field) => redacted[i]?.[field] !== row[field])) held.push(copy);
    });
    return held;
  }

  /** Say in the tally, and keep with where the run stands, the copies not told masked. */
  private keep(): void {
    const { tally, progress } = this.work;
    const here = this.waiting.length + this.fresh.length;
    const records = here + this.beforeCount;
    if (records === 0) {
      delete tally.copiesLeft;
      delete progress.copies;
      return;
    }
    const ids = [
      ...lastFirst(this.fresh, MAX_NOT_IN_SNAPSHOT_NAMED),
      ...lastFirst(this.waiting, MAX_NOT_IN_SNAPSHOT_NAMED - this.fresh.length),
      ...this.before.values(),
    ].slice(0, MAX_NOT_IN_SNAPSHOT_NAMED);
    tally.copiesLeft = {
      records,
      ids,
      unread: this.beforeCount + (this.told ? this.unread : here),
      before: this.beforeCount,
      ...(this.why !== undefined ? { why: this.why } : {}),
    };
    progress.copies = { records, ids };
  }
}

/** The Ids of the last `most` of `copies`, the last one first. */
function lastFirst(copies: readonly CopyRead[], most: number): string[] {
  if (most <= 0) return [];
  return copies
    .slice(-most)
    .map(({ id }) => id)
    .reverse();
}

/** What a run's message says of the copies of events it read and did not write; empty when none. */
export function copiesSentence(tallies: readonly MaskingTally[]): string {
  const read = tallies.reduce((sum, t) => sum + (t.copies ?? 0), 0);
  const left = tallies.flatMap(({ copiesLeft }) => (copiesLeft ? [copiesLeft] : []));
  const unread = left.reduce((sum, of) => sum + of.unread, 0);
  const held = left.reduce((sum, of) => sum + of.records, 0) - unread;
  const ids = left.flatMap((of) => of.ids);
  const named = ids.slice(0, IDS_SAID).join(', ') + (held > IDS_SAID ? '…' : '');
  const why = left.find((of) => of.why !== undefined)?.why;
  return [
    ...(read > 0 ? [` ${copiesNotWritten(read)}.`] : []),
    ...(held > 0
      ? [
          ` ${copiesOf(held)} still ${held === 1 ? 'holds' : 'hold'} what the masking was to ` +
            `replace${unread === 0 ? ` (${named})` : ''}: Salesforce writes a copy with its ` +
            'event alone. Mask the event itself, or widen the filter to take it in.',
        ]
      : []),
    ...(unread > 0
      ? [
          ` ${copiesOf(unread)} ${unread === 1 ? 'was' : 'were'} not read again once the events ` +
            `were written${why !== undefined ? ` (${why})` : ''}, and may still hold what the ` +
            'masking was to replace: verify the masking, or mask the events again.',
        ]
      : []),
  ].join('');
}
