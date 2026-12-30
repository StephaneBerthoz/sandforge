/**
 * What the lines of a run's journal say of each of its parts, beside the
 * records it created: when it ran, what it linked to, and what it wrote to the
 * records of the parts before it. A removal of one part, from the panel or
 * from the command line, reads what the later parts did as the run's doing.
 */
import type {
  ForgeFoundAtResume,
  ForgeLastModified,
  ForgeRelationFilled,
  ForgeRunObjectRecords,
  ForgeStampedAtResume,
  ForgeStatusSent,
  ForgeUpdateSent,
} from '@sandforge/shared';

import { foundAtResumeOf, StampsRead, WroteToRead } from './changedAtResume.js';
import { lastModifiedOf } from './changedWhileWriting.js';
import type { RunLaterPart, RunPartAlongside } from './ForgeRunRemoval.js';
import { jobEndedTimesOf, publicationOf } from './ForgeRunStore.js';
import { changedAsItWroteOf } from './journalChanges.js';
import { clockOf } from './journalClock.js';
import { StatusesSentRead } from './statusSent.js';
import { UpdatesSentRead } from './updatesSent.js';
import { laterDateOf, RelationsFilledRead } from './journalRecords.js';
import type { RelationsFilled } from './relationsGivenBack.js';
import { aheadAt, type ClockReading } from '../sync/clockReadings.js';

/** A Salesforce id, as a journal writes one. */
const ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** One part of a run, as the lines of its journal say it. */
export interface RunPartSaid {
  /** Its place in the journal, from 0. */
  part: number;
  /** The target ids of the records it linked to: the target held them, or the org made them as the run wrote. */
  linked: string[];
  /**
   * The target ids of the records it wrote to beyond those it created: a
   * lookup an earlier part's record owed, filled in, a status given back, or
   * one whose call was never answered.
   */
  wrote: string[];
  /** What it found changed as it began, of the records earlier parts created: a part of 1.93.0. */
  found?: ForgeFoundAtResume[];
  /** How its writes found and left those records: see `changedAtResume`. */
  stamped?: ForgeStampedAtResume[];
  /** When it began, on the clock of the machine that ran it. */
  startedAt?: string;
  /** When it ended, or its last call, on that clock. */
  endedAt?: string;
  /**
   * When the last write it kept the dates of went, on that clock: after its
   * last call where its second pass goes on. It tells what that write left on
   * the records of the parts before it, never when its own were last written:
   * an order it had made, changed by a colleague minutes before that write,
   * went with the run.
   */
  lastSentAt?: string;
  /**
   * When the last Bulk API job it closed ended, as the org dated it, read
   * back since (`jobEndedLine`): it wrote until then.
   */
  jobEndedAt?: string;
  /**
   * When it ended, or its last call, whatever a job of it did since: what
   * someone changed while that job went on is theirs.
   */
  stoppedAt?: string;
  /** The objects of the records of such a job found in the target since: see `RunRemovalOptions.landedLate`. */
  landedLate?: string[];
  /**
   * The records of the calls it was killed during, found in the target since
   * (`FOUND_AFTER_STOP`): the org created them after its last line.
   */
  foundSince?: ForgeRunObjectRecords[];
  /** The statuses it was giving back as it was killed, or whose answer was lost (`statusSent`). */
  statusesSent?: ForgeStatusSent[];
  /** The updates of records it had no answer of (`updatesSent`). */
  updatesSent?: ForgeUpdateSent[];
  /** The relations of contacts the target held whose empty fields it filled: see `ForgeRunStore.filled`. */
  relationsFilled?: ForgeRelationFilled[];
  /**
   * When the last update that filled one went, on that clock. It ends what
   * the part wrote to relations, never what it wrote to its records: see
   * {@link lastSentAt}.
   */
  relationsFilledAt?: string;
  /** Who was the last to modify its records as it ended, where it kept that. */
  lastModified?: ForgeLastModified[];
  /** The records someone changed while a call of it waited to go again (`journalChanges`). */
  changedAsItWrote?: string[];
  /**
   * How far the target's clock stood ahead of the machine's, each time a part
   * of the run read it (`journalClock`). Absent from a journal kept before.
   */
  clock?: readonly ClockReading[];
}

/** What the lines read so far say of a part: see {@link RunPartSaid}. */
interface PartLines {
  startedAt?: string;
  endedAt?: string;
  jobEndedAt?: string;
  stoppedAt?: string;
  /** By source id, the target ids it linked to: the last word on each. */
  linked: Map<string, string>;
  wrote: WroteToRead;
  found?: ForgeFoundAtResume[];
  stamps: StampsRead;
  statuses: StatusesSentRead;
  updates: UpdatesSentRead;
  filled: RelationsFilledRead;
  lastModified?: ForgeLastModified[];
  changedAsItWrote?: string[];
  /** By object, the records a line names as found since. */
  foundSince: Map<string, string[]>;
}

/** A part whose line was read, nothing known of it yet. */
const partBegun = (startedAt?: string): PartLines => ({
  ...(startedAt ? { startedAt } : {}),
  linked: new Map(),
  wrote: new WroteToRead(),
  stamps: new StampsRead(),
  statuses: new StatusesSentRead(),
  updates: new UpdatesSentRead(),
  filled: new RelationsFilledRead(),
  foundSince: new Map(),
});

/**
 * Read, line by line, what a journal says of each part of its run: when it
 * began and ended — its end, its last call, or the end of a Bulk API job it
 * had under way, read back since (`jobEndedLine`) —, what it linked to, what
 * its second pass wrote to (`WroteToRead`), and how its writes found and left
 * the records of the parts before it (`StampsRead`). What the first part
 * linked to is not read, unless the journal is of a retry (`ofARetry`): it
 * takes up no other. A line that does not read is passed over, as the
 * journal's own reader passes it.
 */
export async function runPartsSaid(
  lines: AsyncIterable<string>,
  ofARetry = false,
): Promise<RunPartSaid[]> {
  const parts: PartLines[] = [];
  const clock: ClockReading[] = [];
  const later = (part: PartLines, time: unknown): void => {
    if (typeof time !== 'string' || !Number.isFinite(Date.parse(time))) return;
    if (part.endedAt === undefined || Date.parse(time) > Date.parse(part.endedAt)) {
      part.endedAt = time;
    }
  };
  for await (const line of lines) {
    const current = parts.at(-1);
    if (line.startsWith('{"part":')) {
      try {
        const { part } = JSON.parse(line) as { part?: { startedAt?: unknown } };
        const startedAt = typeof part?.startedAt === 'string' ? part.startedAt : undefined;
        parts.push(partBegun(startedAt));
      } catch {
        parts.push(partBegun());
      }
      continue;
    }
    if (!current) continue;
    // Its time dates no end of the part: what someone changed before it is theirs.
    if (current.statuses.take(line)) continue;
    // Answered, an update does: killed a minute into its second pass, a part
    // ended ten seconds after its last insert, and what it filled in after
    // that read as changed since.
    if (current.updates.take(line)) {
      later(current, current.updates.answeredAt);
      continue;
    }
    if (line.startsWith('{"end":')) {
      try {
        const { end } = JSON.parse(line) as { end?: { status?: unknown; at?: unknown } };
        // The end a window gives a part it finds interrupted is when it found it.
        if (end?.status !== 'interrupted') later(current, end?.at);
      } catch {
        // The last line of a run killed as it wrote: the others stand.
      }
      continue;
    }
    // A Bulk API job the part closed went on to its end after it stopped:
    // read back since, the part ends no earlier than the job, on this
    // machine's clock. Ended at its last line, a removal kept as changed
    // since the run the 2 520 cases such a job wrote, live.
    const jobEnded = jobEndedTimesOf(line);
    if (jobEnded) {
      current.stoppedAt ??= current.endedAt;
      later(current, jobEnded.at);
      if (
        current.jobEndedAt === undefined ||
        Date.parse(jobEnded.orgAt) > Date.parse(current.jobEndedAt)
      ) {
        current.jobEndedAt = jobEnded.orgAt;
      }
      continue;
    }
    const read = clockOf(line);
    if (read) {
      clock.push(read);
      continue;
    }
    // An article sent to be published is the last call of the part so far.
    later(current, publicationOf(line)?.at);
    if (current.stamps.take(line) || current.wrote.take(line)) continue;
    const found = foundAtResumeOf(line);
    if (found) {
      (current.found ??= []).push(found);
      continue;
    }
    if (current.filled.take(line)) continue;
    const lastModified = lastModifiedOf(line);
    if (lastModified) {
      (current.lastModified ??= []).push(...lastModified);
      continue;
    }
    const theirs = changedAsItWroteOf(line);
    if (theirs) {
      (current.changedAsItWrote ??= []).push(...theirs);
      continue;
    }
    const mapped = (ofARetry || parts.length > 1) && /^\["[ceu]"/.test(line);
    if (!mapped && !/^\["x"|^\["c".*"found(?:-owed)?"\]\s*$/.test(line)) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(value)) continue;
    const [tag, a, b, c, how] = value as unknown[];
    if (tag === 'x') {
      later(current, c);
      continue;
    }
    if (typeof a !== 'string' || typeof b !== 'string' || !ID.test(b)) continue;
    if (tag === 'c') current.linked.delete(a);
    // The standard price book, matched, names no object: no record a removal reads.
    else if (c !== '') current.linked.set(a, b);
    if (
      tag === 'c' &&
      typeof how === 'string' &&
      how.startsWith('found') &&
      typeof c === 'string'
    ) {
      const ids = current.foundSince.get(c);
      if (ids) ids.push(b);
      else current.foundSince.set(c, [b]);
    }
  }
  return parts.map((said, part) => ({
    part,
    linked: [...said.linked.values()],
    wrote: said.wrote.ids,
    ...(said.found ? { found: said.found } : {}),
    ...(said.stamps.stamps ? { stamped: said.stamps.stamps } : {}),
    ...(said.startedAt ? { startedAt: said.startedAt } : {}),
    ...(said.endedAt ? { endedAt: said.endedAt } : {}),
    ...(said.stamps.lastSentAt ? { lastSentAt: said.stamps.lastSentAt } : {}),
    ...(said.jobEndedAt ? { jobEndedAt: said.jobEndedAt } : {}),
    ...(said.jobEndedAt && said.stoppedAt ? { stoppedAt: said.stoppedAt } : {}),
    ...(said.filled.relations.length > 0 ? { relationsFilled: said.filled.relations } : {}),
    ...(said.filled.filledAt ? { relationsFilledAt: said.filled.filledAt } : {}),
    ...(said.lastModified ? { lastModified: said.lastModified } : {}),
    ...(said.changedAsItWrote ? { changedAsItWrote: said.changedAsItWrote } : {}),
    ...(said.statuses.unanswered ? { statusesSent: said.statuses.unanswered } : {}),
    ...said.updates.unanswered,
    ...(clock.length > 0 ? { clock } : {}),
    // Those of a Bulk API job are dated by when it ended.
    ...(said.foundSince.size > 0 && said.jobEndedAt
      ? { landedLate: [...said.foundSince.keys()] }
      : {}),
    ...(said.foundSince.size > 0 && !said.jobEndedAt
      ? {
          foundSince: [...said.foundSince].map(([objectApiName, ids]) => ({
            objectApiName,
            ids,
          })),
        }
      : {}),
  }));
}

/**
 * A part's span as this machine's clock dated it, for a removal to read on
 * the org's (`runRecordedAt`, `runDurationMs`): its end, right after its last
 * write, and how long it ran. Undefined when its lines say no end.
 *
 * The removal of the part's records ends it with its last write as the org
 * dated it (`endedByItsWrites`), read in what it reads of them: ten seconds
 * of leeway after the end its lines say took a contact role made by hand
 * eight seconds after a cut part ended for the run's.
 *
 * A part whose Bulk API job ended after it stopped ends no earlier than the
 * job, as the org dated it (`writtenUntil`): ended with its last write, the
 * job's last batch, the feed items the platform made a second later under
 * those 120 cases read as added since the run, live, and kept them.
 *
 * One killed during another call goes with what that call wrote, found in the
 * target since (`foundSince`), for its removal to read when it landed.
 *
 * With how far the org's clock stood ahead as it ended (`runRecordedAheadMs`),
 * where the journal kept it: every other time of the part is moved by it too,
 * and says what its own reading makes of it.
 */
export function machineSpanOf(part: RunPartSaid): RunPartAlongside['span'] | undefined {
  const ended = Date.parse(part.endedAt ?? '');
  if (!Number.isFinite(ended)) return undefined;
  const began = Date.parse(part.startedAt ?? '');
  const jobEnded = Date.parse(part.jobEndedAt ?? '');
  const stopped = byItsClock(part, Date.parse(part.stoppedAt ?? ''), ended);
  const ahead = aheadAt(part.clock, ended);
  return {
    runRecordedAt: new Date(ended),
    ...(ahead === undefined ? {} : { runRecordedAheadMs: ahead }),
    // The clock may have been set as it wrote: each end by its own reading.
    runDurationMs:
      Number.isFinite(began) && began <= ended
        ? Math.max(0, ended - byItsClock(part, began, ended))
        : 0,
    endedByItsWrites: true,
    ...(Number.isFinite(jobEnded) ? { writtenUntil: new Date(jobEnded) } : {}),
    ...(Number.isFinite(stopped) ? { runStoppedAt: new Date(stopped) } : {}),
    ...(part.landedLate ? { landedLate: part.landedLate } : {}),
    ...(part.foundSince ? { foundSince: part.foundSince } : {}),
    ...(part.lastModified ? { lastModified: part.lastModified } : {}),
    ...(part.changedAsItWrote ? { changedAsItWrote: part.changedAsItWrote } : {}),
    ...(part.statusesSent ? { statusesSent: part.statusesSent } : {}),
    ...(part.updatesSent ? { updatesSent: part.updatesSent } : {}),
  };
}

/**
 * The relations a part filled, with when it last wrote to one: as it ended,
 * or, killed since its last call, as the last of those updates went. Nothing
 * of a part that filled none.
 */
export function relationsFilledBy(part: RunPartSaid): RelationsFilled | undefined {
  if (!part.relationsFilled) return undefined;
  const ended = laterDateOf(part.endedAt, part.relationsFilledAt);
  const ahead = aheadAt(part.clock, Date.parse(ended ?? ''));
  return {
    relations: part.relationsFilled,
    ...(ended !== undefined ? { recordedAt: new Date(ended) } : {}),
    ...(ahead !== undefined ? { recordedAheadMs: ahead } : {}),
  };
}

/** `time` of a part, moved so that the gap kept at `as` moves it to where its own would. */
function byItsClock({ clock }: RunPartSaid, time: number, as: number): number {
  const [own, given] = [aheadAt(clock, time), aheadAt(clock, as)];
  return own === undefined || given === undefined ? time : time + own - given;
}

/**
 * A part that took the run up, with what it wrote to and linked to, and how
 * its writes found and left the records before it, for the removal of a part
 * before it to read as the run's doing (`RunRemovalOptions.laterParts`). One
 * whose end its lines do not say is read for what the writes it kept the
 * dates of left, and for nothing else; with none, it is left out: what it
 * wrote then reads as a change.
 */
export function laterPartOf(part: RunPartSaid): RunLaterPart | undefined {
  const { wrote, linked, found, stamped, statusesSent, updatesSent } = part;
  const relationsFilled = relationsFilledBy(part);
  if (
    wrote.length === 0 &&
    linked.length === 0 &&
    !found &&
    !stamped &&
    !statusesSent &&
    !updatesSent &&
    !relationsFilled
  ) {
    return undefined;
  }
  const own = machineSpanOf(part);
  const sent = Date.parse(part.lastSentAt ?? '');
  // Moved with the span, by the gap kept as that one ended.
  const lastSentAt = Number.isFinite(sent)
    ? new Date(byItsClock(part, sent, own?.runRecordedAt?.getTime() ?? sent))
    : undefined;
  const ahead = own ? own.runRecordedAheadMs : aheadAt(part.clock, sent);
  const filledAt = relationsFilled?.recordedAt;
  const span =
    own ??
    (lastSentAt && { runRecordedAt: lastSentAt, runDurationMs: 0 }) ??
    (filledAt && { runRecordedAt: filledAt, runDurationMs: 0 });
  if (!span) return undefined;
  /** When a write lost its answer, moved as the last one sent is. */
  const movedToo = (stamp: ForgeStampedAtResume): ForgeStampedAtResume => {
    const lost = Date.parse(typeof stamp.unanswered === 'string' ? stamp.unanswered : '');
    if (!Number.isFinite(lost)) return stamp;
    const as = own?.runRecordedAt?.getTime() ?? sent;
    return { ...stamp, unanswered: new Date(byItsClock(part, lost, as)).toISOString() };
  };
  return {
    // Read against its recorded end: see `RunLaterPart.span`.
    span: {
      runRecordedAt: span.runRecordedAt,
      runDurationMs: span.runDurationMs,
      ...(ahead === undefined ? {} : { runRecordedAheadMs: ahead }),
      ...(part.changedAsItWrote ? { changedAsItWrote: part.changedAsItWrote } : {}),
    },
    ...(lastSentAt ? { lastSentAt } : {}),
    wrote,
    // Read against when it ended, which such a part does not say.
    linked: own ? linked : [],
    ...(found ? { found } : {}),
    ...(stamped ? { stamped: stamped.map(movedToo) } : {}),
    ...(statusesSent ? { statusesSent } : {}),
    ...(updatesSent ? { updatesSent } : {}),
    ...(relationsFilled ? { relationsFilled } : {}),
  };
}

/** The parts of `parts` after `part`, as {@link laterPartOf} gives each. */
export function laterPartsOf(parts: readonly RunPartSaid[], part: number): RunLaterPart[] {
  return parts.flatMap((later) => {
    const read = later.part > part ? laterPartOf(later) : undefined;
    return read ? [read] : [];
  });
}
