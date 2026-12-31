/**
 * What a resume of a masking run says of the rows it read back, and what it
 * holds to before it carries a run on.
 *
 * A resume reads back by Id the rows of the call the run it carries on
 * stopped during, whose answer never came (`DataOpsHandler`): a row that
 * holds what the call sent was masked by it, and is not written again. A
 * gate's run killed on its second call of 600 contacts was resumed: its dry
 * run said it would read back 200 rows, and its result said "400 records
 * processed", "masked 400" — nothing told that 200 of them, read back, held
 * what the call had sent and were never written by the resume. The dry run
 * now reads them as the resume does, and both say the same number.
 *
 * A resume carries on only the last run of its template on its org. A run
 * of whole objects notes that it writes before its first write
 * ({@link FirstWrite}); what a resume reads before it carries a run on —
 * that note and the run's journal (`MaskingJournals.reading`) — refuses it,
 * in the words of {@link resumeRefusals}, when the checkpoint is not where
 * the org stands.
 */

import { validateSoqlIdentifier } from '../../core/common/soqlValidator.js';
import type { RunWriterHost } from '../sync/runWriter.js';
import {
  holdsWhatWasSent,
  type MaskingCheckpointStore,
  type MaskingRunKept,
  type MaskingWritingMark,
  type UnconfirmedRow,
} from './MaskingCheckpointStore.js';

/** Rows read back by Id in one statement: as many as a call sends. */
const READ_BACK_BATCH = 200;

/** What a resume read back of one object, as its tally counts it. */
export interface ReadBackCount {
  /** Rows of the call in flight it asked the org for by Id, those deleted since included. */
  readBack?: number;
  /** Of those, the rows that held what the call had sent: done, and not written again. */
  alreadyMasked?: number;
}

/**
 * How many of the rows a call sent the org holds as the call sent them, read
 * by Id as a resume reads them back: null when the org would not read them,
 * or a name of the checkpoint would not go into a statement as it is.
 *
 * @param read - The org's rows for a statement, every page of them.
 * @param objectApiName - The object of the rows.
 * @param rows - The rows of the call, as a checkpoint keeps them: no value, a digest.
 * @param key - What the digests of a restore's note are made under.
 */
export async function heldInOrg(
  read: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>,
  objectApiName: string,
  rows: readonly UnconfirmedRow[],
  key?: string,
): Promise<number | null> {
  if (rows.length === 0) return 0;
  const fields = [...new Set(rows.flatMap((row) => row.fields))];
  if (!validateSoqlIdentifier(objectApiName) || !fields.every(validateSoqlIdentifier)) {
    return null;
  }
  let held = 0;
  try {
    for (let i = 0; i < rows.length; i += READ_BACK_BATCH) {
      const part = rows.slice(i, i + READ_BACK_BATCH);
      const found = await read(
        `SELECT ${['Id', ...fields].join(', ')} FROM ${objectApiName} ` +
          `WHERE Id IN (${part.map((row) => `'${row.id}'`).join(', ')})`,
      );
      const byId = new Map(found.map((row) => [String(row.Id), row]));
      for (const sent of part) {
        const row = byId.get(sent.id);
        if (row === undefined) continue;
        // Sent no field, it was brought back from the recycle bin: there, it is held.
        if (sent.fields.length === 0 || holdsWhatWasSent(row, sent, key)) held++;
      }
    }
  } catch {
    // A dry run says what it could not read; the resume reads them again itself.
    return null;
  }
  return held;
}

/**
 * Of a run that read back rows of a call in flight, how many of them held
 * what the call had sent, over every object: what its result carries under
 * `alreadyMasked`. Nothing for a run that read none back.
 */
export function alreadyMaskedOf(objects: readonly ReadBackCount[]): { alreadyMasked?: number } {
  if (!objects.some((o) => (o.readBack ?? 0) > 0)) return {};
  return { alreadyMasked: objects.reduce((sum, o) => sum + (o.alreadyMasked ?? 0), 0) };
}

/**
 * What a run's message says of the rows it read back, its space before it:
 * how many already held what the call had sent, or that none did. Nothing
 * for a run that read none back.
 */
export function alreadyMaskedSentence(objects: readonly ReadBackCount[]): string {
  const readBack = objects.reduce((sum, o) => sum + (o.readBack ?? 0), 0);
  if (readBack === 0) return '';
  const held = objects.reduce((sum, o) => sum + (o.alreadyMasked ?? 0), 0);
  return held === 0
    ? ` None of the ${readBack} record(s) read back by Id held what the call had sent.`
    : ` ${held} of the ${readBack} record(s) read back by Id already held what the call had ` +
        'sent, and were not written again.';
}

/** The template and org a resume is of, and how its refusal names a run that masks every record again. */
export interface MaskedRun {
  orgId: string;
  templateId: string;
  /** Apply on the page; the same line without --resume on a command line. */
  apply: string;
}

/** A masking that ran in another org than the one that answers now: see `resumeRefusals.otherOrg`. */
export interface MaskedOrg {
  /** Its run, and its set of slices when it has one. */
  id: string;
  setId?: string;
  /** The Organization Id it masked, and the one of the org now. */
  was: string;
  now: string;
  /** The org as the user knows it. */
  orgName: string;
  /** How a set is given up, for whoever reads it. */
  abandon: string;
}

/** The head every refusal of a resume of whole objects begins with. */
function noResume(run: MaskedRun): string {
  return `No resume carries on the last masking run of ${run.templateId} on ${run.orgId}`;
}

/** How a refusal that cannot tell where the run stopped ends: what lets a run go. */
function wholeAgain(run: MaskedRun): string {
  return `The resume masked nothing; ${run.apply} masks every record of its objects again.`;
}

/**
 * Why a resume of whole objects is refused, naming what it read: each says
 * that what the store keeps is not where the org stands, and what lets a run
 * go. Each refusal goes under `NOTHING_TO_RESUME`; a run of every record of
 * the objects is never refused for them.
 */
export const resumeRefusals = {
  /** The journal of the last run does not read: where it stopped is not known. */
  journalUnread: (run: MaskedRun, file: string, why: string): string =>
    `${noResume(run)}: its journal, ${file}, does not read (${why}), so where it stopped is ` +
    `not known. ${wholeAgain(run)}`,
  /** The system would not open the journal of the last run, which may be sound: it stays. */
  journalUnopened: (run: MaskedRun, file: string, why: string): string =>
    `${noResume(run)} yet: its journal, ${file}, could not be opened (${why}), and says where ` +
    'it stopped. It is left as it is: close what holds it, or give yourself the right to read ' +
    `it, and resume again. ${wholeAgain(run)}`,
  /** The journal of the last run was not read: the system refused what goes with it. */
  journalNotRead: (run: MaskedRun, why: string): string =>
    `${noResume(run)}: its journal was not read (${why}), so where it stopped is not known. ` +
    wholeAgain(run),
  /** The journal of the run was given up on an error as it went: it stops short of where the run got. */
  journalCut: (run: MaskedRun, file: string, runId: string): string =>
    `${noResume(run)}: run ${runId} gave its journal up on an error as it went, and ${file} ` +
    `stops short of where it got, so where it stopped is not known. ${wholeAgain(run)}`,
  /** Of the last run that said where it got, what this machine kept does not read. */
  settledUnread: (run: MaskedRun, file: string): string =>
    `${noResume(run)}: what this machine kept of the last run that said where it got does ` +
    `not read, so its journal, ${file}, cannot be told for where the org stands, and is left ` +
    `as it is. ${wholeAgain(run)}`,
  /** A journal begun before another run spoke, by a run that run did not take the place of. */
  journalOverlapped: (run: MaskedRun, file: string, runId: string, spoke: string): string =>
    `${noResume(run)}: its journal, ${file}, is of run ${runId}, which began before run ` +
    `${spoke} said where it got and whose place run ${spoke} did not take, so neither says ` +
    `where the org stands; the journal is left as it is. ${wholeAgain(run)}`,
  /** The run is going on in this window, or on this command line. */
  writtenHere: (run: MaskedRun): string =>
    `${noResume(run)} while it goes on here: its end says where it stopped. The resume masked ` +
    'nothing.',
  /** The run is going on in another process alive. */
  writtenElsewhere: (run: MaskedRun, runId: string, pid: number): string =>
    `${noResume(run)} while it goes on: run ${runId} is still written by process ${pid}, ` +
    'alive. Its end says where it stopped, or its journal once that process is gone. The ' +
    'resume masked nothing.',
  /** Where the run stopped, read from its journal, could not be kept. */
  notKept: (run: MaskedRun, runId: string, why: string): string =>
    `${noResume(run)} yet: where run ${runId} stopped, read from its journal, could not be ` +
    `kept (${why}). Its journal stays, and the next resume reads it again. The resume masked ` +
    'nothing.',
  /** A run began writing, and its note does not read. */
  markUnread: (run: MaskedRun, why?: string): string =>
    `${noResume(run)}: what this machine noted as a run of it began writing does not read` +
    `${why !== undefined ? ` (${why})` : ''}, so where it stopped is not known. ${wholeAgain(run)}`,
  /** A run began writing, and is still going on in a process alive. */
  markAlive: (
    run: MaskedRun,
    mark: Pick<MaskingWritingMark, 'runId' | 'startedAt'> & { pid: number },
  ): string =>
    `${noResume(run)} while it goes on: run ${mark.runId} began writing at ${mark.startedAt}, ` +
    `in process ${mark.pid}, alive. Its end says where it stopped. The resume masked ` +
    'nothing.',
  /** A run began writing, kept no journal, and stopped without saying where it got. */
  markStopped: (run: MaskedRun, mark: MaskingWritingMark): string =>
    `${noResume(run)}: run ${mark.runId} began writing at ${mark.startedAt} and stopped ` +
    'without saying where it got, ' +
    (mark.journal === 'none' ? 'keeping no journal' : 'and no journal of it says where') +
    `, and a resume of where a run before it stopped would mask again what it masked. ` +
    wholeAgain(run),
  /** The snapshot that held the values of what the resume would write over was deleted since. */
  snapshotGone: (run: MaskedRun, snapshotId: string): string =>
    `${noResume(run)}: its snapshot ${snapshotId}, which held the values of the records left to ` +
    'mask, is no longer kept, and nothing could give them back once written over. ' +
    wholeAgain(run),
  /** An earlier version kept where the run stopped, and not whether it took a snapshot: none is kept. */
  snapshotUnsaid: (run: MaskedRun, snapshotId: string): string =>
    `${noResume(run)}: the version that ran it did not say whether it kept the values first, and ` +
    `no snapshot ${snapshotId} is kept here. If one was taken and deleted since, nothing could ` +
    `give back the values of the records left to mask once written over. ${wholeAgain(run)}`,
  /** That snapshot is kept, but does not give back all it kept of an object with records left. */
  snapshotDamaged: (run: MaskedRun, snapshotId: string, why: string): string =>
    `${noResume(run)}: its snapshot ${snapshotId} no longer gives back the values of the records ` +
    `left to mask (${why}), and nothing could give them back once written over. ${wholeAgain(run)}`,
  /**
   * The run masks the person accounts too, which the org does not show the
   * user now: a run of every record would leave them out, and is not offered.
   */
  personAccountsUnseen: (run: MaskedRun): string =>
    `${noResume(run)}: it masks the person accounts of Account too, which the org does not show ` +
    'this user now. Give the user access to Account back, then resume again. The resume masked ' +
    'nothing.',
  /**
   * The org is not the one the run masked: a sandbox refreshed since, or an
   * alias signed in to another. The records it had gone past hold their values.
   */
  otherOrg: (run: MaskedRun, masked: MaskedOrg): string =>
    `${noResume(run)}: ${masked.setId !== undefined ? `set ${masked.setId}` : `run ${masked.id}`} ` +
    `masked org ${masked.was}, and ${masked.orgName} is org ${masked.now}, a sandbox refreshed ` +
    'since, or another org under the same name. A resume would go on past records that hold ' +
    'their values here. ' +
    (masked.setId !== undefined
      ? `The resume masked nothing: give the set up (${masked.abandon}), then ${run.apply} masks ` +
        'every record of its objects.'
      : wholeAgain(run)),
};

/** What a journal tells of itself to the note of its run: that it was given up. */
export interface JournalOfRun {
  readonly broken: boolean;
  whenGivenUp(listener: () => void): void;
}

/** How often a run that goes on writing dates its note again: well within the day it is good for. */
const NOTE_DATED_EVERY_MS = 60 * 60_000;

/**
 * The note a run of whole objects leaves, before its first write, that it
 * writes the org with its template (`MaskingCheckpointStore.markWriting`):
 * from then on, no resume carries on a checkpoint kept before it, until the
 * run says where it got — its end, or the adoption of its journal.
 *
 * A run killed with no journal said nothing of where it got, and the next
 * resume carried on the run before it: it masked again, over what the killed
 * run had masked, the rows the run before had left.
 */
export class FirstWrite {
  private mark: MaskingWritingMark | undefined;
  private journal: 'kept' | 'none';

  /**
   * @param journal - The run's journal, if it writes one: given up as the
   *   run goes, the note says so, and a journal left of it is not adopted.
   */
  /**
   * @param registered - Told once the note is kept: the run writes, alive in
   *   this handler whatever its process id says.
   * @param replaced - Of a run of every record, the runs already dead as it
   *   writes first, whose place it takes (`MaskingWritingMark.replaces`).
   */
  constructor(
    private readonly store: MaskingCheckpointStore,
    private readonly run: {
      runId: string;
      carriesOn?: string;
      orgId: string;
      templateId: string;
      /** What the run is, noted with it: what a resume with nothing else to go by starts from. */
      kept?: MaskingRunKept;
    },
    private readonly self: RunWriterHost,
    journal?: JournalOfRun,
    private readonly registered: () => void = () => undefined,
    private readonly replaced?: () => string[],
  ) {
    this.journal = journal !== undefined && !journal.broken ? 'kept' : 'none';
    journal?.whenGivenUp(() => this.givenUp());
  }

  /**
   * Before each write of the run: the first notes that it writes, and one
   * every hour from then on dates the note again ({@link stillWriting}).
   *
   * @throws When the store cannot keep the note: the write does not go, and
   *   nothing is masked.
   */
  before(): void {
    if (this.mark !== undefined) {
      this.stillWriting(this.mark);
      return;
    }
    const mark: MaskingWritingMark = {
      runId: this.run.runId,
      ...(this.run.carriesOn !== undefined ? { carriesOn: this.run.carriesOn } : {}),
      orgId: this.run.orgId,
      templateId: this.run.templateId,
      startedAt: new Date().toISOString(),
      writer: { pid: this.self.pid, hostStartedAt: this.self.startedAt },
      journal: this.journal,
      ...(this.run.kept ? { run: this.run.kept } : {}),
    };
    const replaces = this.replaced?.().slice(0, 50) ?? [];
    if (replaces.length > 0) mark.replaces = replaces;
    try {
      this.store.markWriting(mark);
    } catch (err: unknown) {
      throw new Error(
        `Masking run ${this.run.runId} wrote nothing: that it writes ${this.run.orgId} could ` +
          `not be noted before its first write (${err instanceof Error ? err.message : String(err)}), ` +
          'and without it a resume could carry on a run before it over what this one masks. ' +
          'Nothing was masked.',
      );
    }
    this.mark = mark;
    this.registered();
  }

  /**
   * Date the note again, once {@link NOTE_DATED_EVERY_MS} went by since it
   * was. A run is held for dead a day after its last write
   * (`WRITER_QUIET_MS`), and dated by its first alone, one that wrote for
   * longer was: its note went, and a resume was offered while it wrote.
   */
  private stillWriting(mark: MaskingWritingMark): void {
    const now = Date.now();
    if (now - Date.parse(mark.lastWriteAt ?? mark.startedAt) < NOTE_DATED_EVERY_MS) return;
    this.mark = { ...mark, lastWriteAt: new Date(now).toISOString() };
    try {
      this.store.markWriting(this.mark);
    } catch {
      // The note stands as it was, good for the day after: tried again in an hour.
    }
  }

  /** The run's journal was given up: the note says so, once it is taken. */
  private givenUp(): void {
    this.journal = 'none';
    if (this.mark === undefined) return;
    this.mark = { ...this.mark, journal: 'none' };
    try {
      this.store.markWriting(this.mark);
    } catch {
      // The store refuses as the journal did: nothing more can be noted.
    }
  }
}
