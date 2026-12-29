/**
 * The parts of a clone that stopped and was taken up, as the removal of one
 * of its summaries reads them from the run's journal: what each part created,
 * linked to and wrote beyond its own records, and when it ran.
 *
 * A clone cut by an interrupt and resumed keeps one journal and prints two
 * summaries, one per part, each removed on its own (`--remove <summary>`), or
 * the run whole by its journal (`--remove <journal>`). Each removal read its
 * own part alone: live, the resume's removal deleted its product lines, the
 * org restamped the cut part's opportunity, and the cut part's removal then
 * kept that opportunity as changed since the run, and its contact for the
 * contact role the resume had linked to. What one part's removal leaves, and
 * what the run's later parts wrote, is read here for every removal of the run.
 */
import { existsSync } from 'node:fs';
import {
  withUnattributed,
  type ForgeFoundAtResume,
  type ForgeLastModified,
  type ForgeRunObjectRecords,
  type ForgeStampedAtResume,
} from '@sandforge/shared';
import type { ForgeRunJournal, ForgeRunJournalRead } from '../src/modules/forge/ForgeRunJournal.js';
import { foundAtResumeOf, StampsRead, WroteToRead } from '../src/modules/forge/changedAtResume.js';
import { lastModifiedOf, type CountedByParts } from '../src/modules/forge/changedWhileWriting.js';
import type { RunLaterPart, RunPartAlongside } from '../src/modules/forge/ForgeRunRemoval.js';
import { jobEndedTimesOf, publicationOf } from '../src/modules/forge/ForgeRunStore.js';

// Read by the panel's removals of a run's parts as by these: kept with them.
export { spansOf } from '../src/modules/forge/removalOutcome.js';

/** A Salesforce id, as a journal writes one. */
const ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** One part of a run, as its journal says it. */
export interface RunPart {
  /** Its place in the journal, from 0. */
  part: number;
  /**
   * What it created, by target id, children before their parents, with what a
   * Bulk API job of it wrote that no row was matched to (`withUnattributed`).
   */
  created: ForgeRunObjectRecords[];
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
  /**
   * The records of the calls it was killed during, found in the target since
   * (`FOUND_AFTER_STOP`): the org created them after its last line.
   */
  foundSince?: ForgeRunObjectRecords[];
  /** Who was the last to modify its records as it ended, where it kept that. */
  lastModified?: ForgeLastModified[];
}

/** What the lines of a journal say of each part, beside its records: see {@link RunPart}. */
interface PartLines {
  startedAt?: string;
  endedAt?: string;
  jobEndedAt?: string;
  stoppedAt?: string;
  wrote: WroteToRead;
  found?: ForgeFoundAtResume[];
  stamps: StampsRead;
  lastModified?: ForgeLastModified[];
  /** By object, the records a line names as found since. */
  foundSince: Map<string, string[]>;
}

/** A part whose line was read, nothing known of it yet. */
const partBegun = (startedAt?: string): PartLines => ({
  ...(startedAt ? { startedAt } : {}),
  wrote: new WroteToRead(),
  stamps: new StampsRead(),
  foundSince: new Map(),
});

/**
 * Read, line by line, the parts of the journal at `path`: when each began and
 * ended — its end, its last call, or the end of a Bulk API job it had under
 * way, read back since (`jobEndedLine`) —, what its second pass wrote to
 * (`WroteToRead`), and how its writes found and left the records of the parts
 * before it (`StampsRead`). A line that does not read is passed over, as the
 * journal's own reader passes it.
 */
async function partLinesOf(path: string, journals: ForgeRunJournal): Promise<PartLines[]> {
  const parts: PartLines[] = [];
  const later = (part: PartLines, time: unknown): void => {
    if (typeof time !== 'string' || !Number.isFinite(Date.parse(time))) return;
    if (part.endedAt === undefined || Date.parse(time) > Date.parse(part.endedAt)) {
      part.endedAt = time;
    }
  };
  for await (const line of journals.linesAt(path)) {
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
    // An article sent to be published is the last call of the part so far.
    later(current, publicationOf(line)?.at);
    if (current.stamps.take(line) || current.wrote.take(line)) continue;
    const found = foundAtResumeOf(line);
    if (found) {
      (current.found ??= []).push(found);
      continue;
    }
    const lastModified = lastModifiedOf(line);
    if (lastModified) {
      current.lastModified = lastModified;
      continue;
    }
    if (!/^\["x"|^\["c".*"found(?:-owed)?"\]\s*$/.test(line)) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(value)) continue;
    const [tag, , b, c] = value as unknown[];
    if (tag === 'x') later(current, c);
    else if (tag === 'c' && typeof b === 'string' && ID.test(b) && typeof c === 'string') {
      const ids = current.foundSince.get(c);
      if (ids) ids.push(b);
      else current.foundSince.set(c, [b]);
    }
  }
  return parts;
}

/**
 * The parts of the run whose journal is at `path`, each with what it created
 * and linked to, as the journal's reader gives them, and what its lines say
 * beside: see {@link RunPart}. A record no row was matched to is counted
 * once, to the first part that names it, and not at all when a row of any
 * part was matched to it since. None when the journal is not there, or cannot
 * be read as a run's.
 */
export async function runPartsOf(path: string, journals: ForgeRunJournal): Promise<RunPart[]> {
  if (!existsSync(path)) return [];
  let lines: PartLines[];
  try {
    lines = await partLinesOf(path, journals);
  } catch {
    return [];
  }
  const reads: Array<{ part: number; said: PartLines; read: ForgeRunJournalRead }> = [];
  for (const [part, said] of lines.entries()) {
    const read = await journals.readAt(path, part).catch(() => undefined);
    if (!read) return [];
    reads.push({ part, said, read });
  }
  const counted = new Set<string>();
  for (const { read } of reads) {
    for (const { ids } of read.created) for (const id of ids) counted.add(id.slice(0, 15));
  }
  /** Of what no row was matched to, what neither a row nor an earlier part names. */
  const unmatchedOf = (read: ForgeRunJournalRead): ForgeRunObjectRecords[] =>
    (read.unattributed ?? []).map(({ objectApiName, ids }) => ({
      objectApiName,
      ids: ids.filter((id) => {
        const key = id.slice(0, 15);
        return !counted.has(key) && counted.add(key);
      }),
    }));
  const parts: RunPart[] = [];
  for (const { part, said, read } of reads) {
    parts.push({
      part,
      created: withUnattributed(read.created, unmatchedOf(read)),
      linked: read.remap.linked.flatMap((sourceId) => {
        const target = read.remap.table[sourceId];
        return target !== undefined ? [target] : [];
      }),
      wrote: said.wrote.ids,
      ...(said.found ? { found: said.found } : {}),
      ...(said.stamps.stamps ? { stamped: said.stamps.stamps } : {}),
      ...(said.startedAt ? { startedAt: said.startedAt } : {}),
      ...(said.endedAt ? { endedAt: said.endedAt } : {}),
      ...(said.stamps.lastSentAt ? { lastSentAt: said.stamps.lastSentAt } : {}),
      ...(said.jobEndedAt ? { jobEndedAt: said.jobEndedAt } : {}),
      ...(said.jobEndedAt && said.stoppedAt ? { stoppedAt: said.stoppedAt } : {}),
      ...(said.lastModified ? { lastModified: said.lastModified } : {}),
      // Those of a Bulk API job are dated by when it ended.
      ...(said.foundSince.size > 0 && !said.jobEndedAt
        ? {
            foundSince: [...said.foundSince].map(([objectApiName, ids]) => ({
              objectApiName,
              ids,
            })),
          }
        : {}),
    });
  }
  return parts;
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
 */
export function machineSpanOf(part: RunPart): RunPartAlongside['span'] | undefined {
  const ended = Date.parse(part.endedAt ?? '');
  if (!Number.isFinite(ended)) return undefined;
  const began = Date.parse(part.startedAt ?? '');
  const jobEnded = Date.parse(part.jobEndedAt ?? '');
  const stopped = Date.parse(part.stoppedAt ?? '');
  return {
    runRecordedAt: new Date(ended),
    runDurationMs: Number.isFinite(began) && began <= ended ? ended - began : 0,
    endedByItsWrites: true,
    ...(Number.isFinite(jobEnded) ? { writtenUntil: new Date(jobEnded) } : {}),
    ...(Number.isFinite(stopped) ? { runStoppedAt: new Date(stopped) } : {}),
    ...(part.foundSince ? { foundSince: part.foundSince } : {}),
    ...(part.lastModified ? { lastModified: part.lastModified } : {}),
  };
}

/**
 * The name every removal of a run gives one of its parts (`RunPartNamed`): its
 * place in the journal, whether the summary or the journal names it. A run of
 * one part whose summary says none is the first of its journal.
 */
export const runPartName = (part: number | undefined): string => String(part ?? 0);

/**
 * What the parts of a run cut and taken up counted of who last modified their
 * records, and how many those are, for a removal of any of them
 * (`RunRemovalOptions.countedByParts`): the part nothing is left of wrote some
 * too. Nothing for a run of one part, whose own span says it.
 */
export function countedByPartsOf(run: { parts: readonly RunPart[] } | undefined): {
  countedByParts?: CountedByParts;
} {
  if (!run || run.parts.length < 2) return {};
  return {
    countedByParts: {
      lastModified: run.parts.flatMap(({ lastModified = [] }) => lastModified),
      created: run.parts.reduce((sum, { created }) => sum + idsOf(created).length, 0),
    },
  };
}

/**
 * {@link machineSpanOf}, for the removal to take the part's own records. One
 * whose lines say no end — cut in a version that kept no time of its calls —
 * is over as it began: what is dated later may be its own, or what someone
 * changed since it stopped, and stays.
 */
export function spanToTakeOf(part: RunPart): RunPartAlongside['span'] | undefined {
  return machineSpanOf(part) ?? machineSpanOf({ ...part, endedAt: part.startedAt });
}

/**
 * The parts after `part`, each with what it wrote to and linked to, and how
 * its writes found and left the records before it, for the removal of `part`,
 * or of another part's records alongside it, to read as the run's doing
 * (`RunRemovalOptions.laterParts`). A part whose end its lines do not say is
 * read for what the writes it kept the dates of left, and for nothing else;
 * with none, it is left out: what it wrote then reads as a change.
 */
export function laterPartsOf(parts: readonly RunPart[], part: number): RunLaterPart[] {
  return parts.flatMap((later) => {
    const { wrote, linked, found, stamped } = later;
    if (later.part <= part) return [];
    if (wrote.length === 0 && linked.length === 0 && !found && !stamped) return [];
    const own = machineSpanOf(later);
    const sent = Date.parse(later.lastSentAt ?? '');
    const lastSentAt = Number.isFinite(sent) ? new Date(sent) : undefined;
    const span = own ?? (lastSentAt && { runRecordedAt: lastSentAt, runDurationMs: 0 });
    if (!span) return [];
    return [
      {
        // Read against its recorded end: see `RunLaterPart.span`.
        span: { runRecordedAt: span.runRecordedAt, runDurationMs: span.runDurationMs },
        ...(lastSentAt ? { lastSentAt } : {}),
        wrote,
        // Read against when it ended, which such a part does not say.
        linked: own ? linked : [],
        ...(found ? { found } : {}),
        ...(stamped ? { stamped } : {}),
      },
    ];
  });
}

/** The ids of `plan`'s records. */
export function idsOf(plan: readonly ForgeRunObjectRecords[]): string[] {
  return plan.flatMap((object) => object.ids);
}

/**
 * Of `plan`, the records `left` still names, by either length of their ids:
 * every one of them when `left` is undefined — no removal of the run said
 * what it left.
 */
export function stillLeft(
  plan: readonly ForgeRunObjectRecords[],
  left: readonly string[] | undefined,
): ForgeRunObjectRecords[] {
  if (left === undefined) return plan.map((object) => ({ ...object, ids: [...object.ids] }));
  const keys = new Set(left.map((id) => id.slice(0, 15)));
  return plan.flatMap((object) => {
    const ids = object.ids.filter((id) => keys.has(id.slice(0, 15)));
    return ids.length > 0 ? [{ objectApiName: object.objectApiName, ids }] : [];
  });
}
