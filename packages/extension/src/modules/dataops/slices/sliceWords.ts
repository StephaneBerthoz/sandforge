/**
 * What a run in slices is refused, stopped or ended with, in the words of
 * whoever reads them: the command line's flags, the page's buttons, or a
 * pipeline step's.
 */

import {
  BACKUP_MAX_RECORDS_PER_OBJECT,
  MAX_SLICES_PER_SET,
  SLICE_REFUSAL,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import type { DataOpsVoice } from '../dataOpsAutomation.js';
import { lateRowsOf, setReached, type BackupSet } from './backupSet.js';
import type { SliceStop } from './requestRoom.js';
import { lateUnreadSentence } from './setReach.js';
import { bytesWords, type SlicesPlanned } from './slicePlan.js';
import { slicesReachedWords } from './slicesReached.js';

/** How many times a slice the org will not read in time is halved before the run stops. */
export const SLICE_HALVINGS = 3;

/** How a run in slices is told to go on, in the words of whoever reads it. */
export interface SliceWays {
  resume: string;
  abandon: string;
  restore: (setId: string) => string;
}

/** Where the words are read. */
export interface SliceWordsAt {
  /** Whether the run is the command line's. */
  onCommandLine: boolean;
  /** Where the snapshots go, when it is known. */
  directory?: string;
  orgNameOf: (orgId: string) => string;
  /** The run of another process of this machine that masks a set now, when one does. */
  elsewhere?: (set: BackupSet) => { runId: string; startedAt: string; pid: number } | undefined;
}

/** See the module's comment. */
export class SliceWords {
  constructor(private readonly at: SliceWordsAt) {}

  /**
   * How a run in slices goes on, in the words of whoever reads it: the
   * command line's flags, the page's buttons, a pipeline step's, which masks
   * no slices and names both.
   */
  ways(voice: DataOpsVoice | undefined): SliceWays {
    if (voice === 'page') {
      return {
        resume: 'Resume',
        abandon: 'Abandon',
        restore: () => 'Restore lists the set and puts its values back',
      };
    }
    if (voice === undefined && this.at.onCommandLine) {
      return {
        resume: 'the same line with --resume',
        abandon: '--abandon',
        restore: (setId) => `the same command with --restore ${setId} puts its values back`,
      };
    }
    return {
      resume: 'Resume on the DataOps panel, or sandforge dataops anonymize --resume',
      abandon: 'Abandon on the DataOps panel, or sandforge dataops anonymize --abandon',
      restore: () => 'the Backups tab of the DataOps panel lists the set and puts its values back',
    };
  }

  /**
   * How the run of a set still open is brought to its end, as a restore says
   * it: "the same line with --resume" named the line of the restore itself,
   * which takes neither flag.
   */
  endsOf(setId: string): Pick<SliceWays, 'resume' | 'abandon'> {
    if (!this.at.onCommandLine) return this.ways('page');
    return {
      resume: 'the line of that masking, with --resume',
      abandon: `sandforge dataops anonymize --org <alias> --abandon ${setId}`,
    };
  }

  /** Why a run is refused for more slices than a set holds. */
  tooMany(planned: SlicesPlanned, size: number): string {
    const named = planned.objects
      .filter((o) => planned.tooMany.includes(o.objectApiName))
      .map((o) => `${o.objectApiName} (${o.slices} slices)`)
      .join(', ');
    const way = this.at.onCommandLine
      ? `Give --max-records up to ${BACKUP_MAX_RECORDS_PER_OBJECT}, so that a slice holds more, or narrow the ` +
        'run with --where.'
      : 'Raise sandforge.backup.maxRecordsPerObject in Settings, up to 1,000,000, so that a ' +
        'slice holds more.';
    return (
      `Nothing was masked: ${named} would take more than the ${MAX_SLICES_PER_SET} slices a ` +
      `set holds, at ${size} records a slice. ${way}`
    );
  }

  /**
   * Why a run in slices does not go on for the disk: what its snapshots take
   * against what is free where they go, and what makes room.
   *
   * @param before - Whether the run wrote nothing yet.
   */
  diskShort(needed: number, free: number, before = false): string {
    const where = this.at.directory ?? 'the backups folder';
    const ways = this.at.onCommandLine
      ? 'give --store a folder on another disk, delete the backups no longer needed ' +
        '(sandforge backup --list, then delete them), or keep backups fewer days (--max-age-days)'
      : 'delete the backups no longer needed in the Backups tab, or keep backups fewer days ' +
        '(sandforge.backup.maxAgeDays)';
    return (
      `${before ? 'Nothing was masked' : 'The run stopped between two slices'}: the slices' ` +
      `snapshots take about ${bytesWords(needed)}, and ${where} has ${bytesWords(free)} free. ` +
      `To make room, ${ways}.`
    );
  }

  /** A run stopped as the disk has no room for its next slice. */
  noDisk(needed: number, free: number): SliceStop {
    return {
      code: SLICE_REFUSAL.diskShort,
      message: this.diskShort(needed, free),
      params: { needed, free },
    };
  }

  /** A run stopped as an object grew past the slices a set holds. */
  grown(object: string, size: number): SliceStop {
    return {
      code: SLICE_REFUSAL.tooMany,
      message:
        `${object} holds more rows than ${MAX_SLICES_PER_SET} slices of ${size} ` +
        'do, as it grew during the run: the run stopped between two slices.',
      params: { object, most: MAX_SLICES_PER_SET, size },
    };
  }

  /** A run stopped as the snapshot of its next slice was not taken. */
  stoppedAt(object: string, taken: { failed: unknown; code: string }): SliceStop {
    return {
      code: taken.code,
      message: this.notTaken(object, taken),
      params: { object, halved: SLICE_HALVINGS, why: extractErrorMessage(taken.failed) },
    };
  }

  /** Why the snapshot of a slice was not taken, and the run stopped there. */
  notTaken(objectApiName: string, taken: { failed: unknown; code: string }): string {
    if (taken.code === SLICE_REFUSAL.readTooHeavy) {
      return (
        `The org would not read a slice of ${objectApiName} in time, even halved ` +
        `${SLICE_HALVINGS} times (${extractErrorMessage(taken.failed)}): the run stopped ` +
        'there, and nothing of that slice was masked.'
      );
    }
    return (
      `The snapshot of the next slice of ${objectApiName} was not taken ` +
      `(${extractErrorMessage(taken.failed)}): the run stopped there, and nothing of that ` +
      'slice was masked.'
    );
  }

  /**
   * What a run needs changed for the org to read a slice it would not in
   * time: refused while its set is open, a new run comes after giving it up.
   */
  private lighter(set: BackupSet, ways: SliceWays): string {
    const change = this.at.onCommandLine
      ? 'a lower --max-records, or a --where narrowed to an indexed field, such as a range of ' +
        'CreatedDate'
      : 'sandforge.backup.maxRecordsPerObject lowered, or from the command line with --where on ' +
        'an indexed field, such as a range of CreatedDate';
    return set.state === 'open'
      ? `If it stops there again, give the set up (${ways.abandon}), then mask again with ${change}.`
      : `To go on, mask again with ${change}.`;
  }

  /** Why a new run of a template is refused while its set of slices is open. */
  runOpen(set: BackupSet, voice?: DataOpsVoice): string {
    const elsewhere = this.at.elsewhere?.(set);
    if (elsewhere) {
      return (
        `A masking run of this template in slices goes on on ${this.at.orgNameOf(set.orgId)} (set ` +
        `${set.setId}): run ${elsewhere.runId} began at ${elsewhere.startedAt}, in process ` +
        `${elsewhere.pid} of this machine. Wait for its end. Nothing was masked.`
      );
    }
    const ways = this.ways(voice);
    return (
      `A masking run of this template in slices is still open on ${this.at.orgNameOf(set.orgId)} ` +
      `(set ${set.setId}, ${slicesReachedWords(setReached(set))}, ` +
      `last moved ${set.lastActivityAt}): a new run would mask its rows again and write ` +
      `over where it stopped. Resume it (${ways.resume}), or give it up (${ways.abandon}), ` +
      'which masks nothing more and keeps its slices to restore. Nothing was masked.'
    );
  }

  /** Why a resume is refused when the key its set was masked with is not the one here. */
  keyLost(set: BackupSet, voice?: DataOpsVoice): string {
    const ways = this.ways(voice);
    return (
      `The key set ${set.setId} was masked with is not kept where this run reads it: masked ` +
      'with another, the same address would get another digest and the same record another ' +
      `person. Give the set up (${ways.abandon}); ${ways.restore(set.setId)} if its values are ` +
      'wanted back, and a new run masks again. Nothing was masked.'
    );
  }

  /**
   * What a run's end says of its set of slices: why it stopped between two,
   * how far they went and how a restore puts them back, the rows created
   * late that no snapshot holds, and how the run goes on.
   *
   * @param more.historyAlone - Every record is masked, and only field history
   *   or posts it was asked to delete are left.
   */
  ended(
    set: BackupSet,
    stopped: Pick<SliceStop, 'code' | 'message' | 'lastCheck'> | undefined,
    voice: DataOpsVoice | undefined,
    left: boolean,
    more: { lateUnread?: readonly string[]; historyAlone?: boolean } = {},
  ): string {
    const ways = this.ways(voice);
    const late = lateRowsOf(set);
    return [
      ...(stopped ? [stopped.message] : []),
      `Set ${set.setId}, up to ${set.size} records a slice: ` +
        `${slicesReachedWords(setReached(set))}. Each slice was backed up just before it was ` +
        `masked; ${ways.restore(set.setId)}.`,
      ...(late > 0
        ? [
            `${late} record(s) were created during the run in a range a slice had masked, or ` +
              'past its last slice: no snapshot holds them, and they were not masked.',
          ]
        : []),
      ...(stopped?.lastCheck !== undefined ? [] : lateUnreadSentence(set, more.lateUnread ?? [])),
      ...(set.state === 'open' && stopped?.lastCheck === undefined
        ? [
            stopped?.code === SLICE_REFUSAL.tooMany
              ? // Full, the set would stop a resume at the same place.
                `To mask the rest, give the set up (${ways.abandon}), then mask again with ` +
                `${this.at.onCommandLine ? 'a higher --max-records' : 'sandforge.backup.maxRecordsPerObject raised'}.`
              : `${ways.resume[0].toUpperCase()}${ways.resume.slice(1)} ` +
                (left
                  ? 'masks the rest, each slice backed up first.'
                  : more.historyAlone
                    ? 'deletes what it left of the history and the feed, and masks nothing again.'
                    : 'counts them again, and masks those it finds.'),
          ]
        : []),
      ...(stopped?.code === SLICE_REFUSAL.readTooHeavy ? [this.lighter(set, ways)] : []),
    ].join(' ');
  }
}
