/**
 * Gives the records a run wrote as drafts the status each had in the source.
 *
 * An order, a contract past Draft goes in as a draft and takes its status
 * back once what it carries is written, in calls the target takes
 * (`StatusCalls`). One it does not take stays a draft: it is said with the
 * reason, and what gives it its status then. One someone gave another status
 * meanwhile keeps it, and is said too.
 */

import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  ForgeProgressEvent,
} from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import { WRITE_API_MAX_BATCH } from './BatchWriter.js';
import {
  DraftsWaitingForRows,
  leftDraft,
  type StatusOrg,
  type StatusOwed,
  type StatusRun,
} from './DraftStatuses.js';
import { valueSetByOthersNote } from './LookupsLeftOwed.js';
import { LookupsOwed } from './lookupsOwed.js';
import { heldInTheTarget } from './RetriedRows.js';
import {
  StatusCalls,
  type StatusCallsInput,
  type StatusNotWritten,
  type StatusToWrite,
} from './StatusCalls.js';

/** A record written as a draft, by its id in the target, and the status it is owed. */
export type OwedStatus = StatusToWrite;

/** What the statuses are given back through. */
export interface StatusRestorerInput extends StatusCallsInput {
  /** Told of each status the target took back, as its call is answered. */
  onGiven?: (objectApiName: string, id: string, status: string) => void;
  /** Told of each status whose call was never answered: its record has it, or is a draft. */
  onAnswerLost?: (objectApiName: string, id: string) => void;
  /** Told of each record someone gave another status, which it keeps: it is owed none any more. */
  onLeftAsSet?: (objectApiName: string, id: string) => void;
}

/** What giving the statuses of one object back came to. */
interface Tally {
  owed: number;
  failed: number;
  /** Of those failed, the ones that may have their status: the target said neither. */
  perhaps: number;
  /** Those someone gave another status since. */
  setSince: number;
  samples: ExecutionErrorSample[];
}

/** What an object's line says of the records someone gave another status. */
function keptAsSet(count: number): string {
  if (count === 0) return '';
  return `; ${String(count)} given another status since, left as ${count === 1 ? 'it is' : 'they are'}`;
}

/** What gives a record its status once the run ended without it. */
function howItGetsIt({ status }: OwedStatus, { answerLost }: StatusNotWritten): string {
  return answerLost
    ? 'The answer never came: it has this status, or is still a draft. The run that takes this one ' +
        'up, or a retry, looks at it in the target, and gives it this status if it is; so does ' +
        `setting its Status to ${status} there.`
    : 'It stays a draft. Once the target takes it, a retry, or the run that takes this one up, ' +
        `gives it this status back; so does setting its Status to ${status} in the target.`;
}

/** Gives statuses back, an object's in as many parts as its caller reads them, and says each object once. */
export class StatusRestorer {
  private readonly tallies = new Map<string, Tally>();
  private readonly calls: StatusCalls;
  /** The records someone gave another status since they were written as drafts. */
  private readonly setSince = new LookupsOwed();
  /** Whether the target was read already: see `OrgToFill.pastWhatWasJustWritten`. */
  private looked = false;

  constructor(private readonly input: StatusRestorerInput) {
    this.calls = new StatusCalls(input);
  }

  /** Give `owed` back to records of `objectApiName`. */
  async give(objectApiName: string, owed: readonly OwedStatus[]): Promise<void> {
    if (!this.looked) {
      this.looked = true;
      await this.input.whereLeft?.org.pastWhatWasJustWritten();
    }
    const tally = this.tallyOf(objectApiName, owed.length);
    await this.calls.send(objectApiName, owed, (status, notWritten) => {
      if (!notWritten) {
        this.input.onGiven?.(objectApiName, status.id, status.status);
        return;
      }
      if (notWritten.leftAsSet) return this.keepAsSet(objectApiName, tally, status);
      if (notWritten.unread !== undefined) {
        return this.notRead(objectApiName, tally, status, notWritten.unread);
      }
      if (notWritten.answerLost) {
        tally.perhaps++;
        this.input.onAnswerLost?.(objectApiName, status.id);
      }
      const messages = [...notWritten.errors, howItGetsIt(status, notWritten)];
      this.failed(objectApiName, tally, status, messages);
    });
  }

  /** Give nothing to `owed`, the target not saying (`why`) whether they are drafts still. */
  leaveUnread(objectApiName: string, owed: readonly OwedStatus[], why: string): void {
    if (owed.length === 0) return;
    const tally = this.tallyOf(objectApiName, owed.length);
    for (const status of owed) this.notRead(objectApiName, tally, status, why);
  }

  /** Leave to `owed` the status someone gave it since, another than the one it is owed. */
  leaveAsSet(objectApiName: string, owed: OwedStatus): void {
    this.keepAsSet(objectApiName, this.tallyOf(objectApiName, 1), owed);
  }

  private keepAsSet(objectApiName: string, tally: Tally, { id, status }: OwedStatus): void {
    tally.setSince++;
    this.setSince.add(objectApiName, { Id: id, Status: status });
    this.input.onLeftAsSet?.(objectApiName, id);
  }

  private notRead(objectApiName: string, tally: Tally, owed: OwedStatus, why: string): void {
    tally.perhaps++;
    this.failed(objectApiName, tally, owed, [
      `The target did not say whether it has this status by now (${why}).`,
      'It was sent nothing: the run that takes this one up, or a retry, looks again, and gives ' +
        `it this status if it is still a draft; so does setting its Status to ${owed.status} ` +
        'in the target.',
    ]);
  }

  /** What giving the statuses of `objectApiName` back came to, `more` of them owed. */
  private tallyOf(objectApiName: string, more: number): Tally {
    const tally = this.tallies.get(objectApiName) ?? {
      owed: 0,
      failed: 0,
      perhaps: 0,
      setSince: 0,
      samples: [],
    };
    this.tallies.set(objectApiName, tally);
    tally.owed += more;
    return tally;
  }

  /**
   * Give once more those no call brought to the target, then say what giving
   * each object's statuses back came to, and report those that stay drafts.
   */
  async finish(
    onProgress: (event: ForgeProgressEvent) => void,
    errors: ExecutionObjectError[],
  ): Promise<void> {
    await this.calls.sendAgain();
    for (const [objectApiName, { owed, failed, perhaps, setSince, samples }] of this.tallies) {
      onProgress({
        objectName: objectApiName,
        status: failed > 0 ? 'error' : 'done',
        progress: 100,
        message:
          `Restored the status of ${owed - failed - setSince}/${owed} ` +
          `${objectApiName} records written as drafts${keptAsSet(setSince)}`,
      });
      if (failed > 0) errors.push(leftDraft(objectApiName, failed, owed, samples, perhaps));
    }
    errors.push(...this.setSince.list().map(valueSetByOthersNote));
  }

  /** Count a status the target did not take back: its record stays a draft. */
  private failed(objectApiName: string, tally: Tally, owed: OwedStatus, messages: string[]): void {
    tally.failed++;
    if (tally.samples.length < 3) {
      tally.samples.push({
        recordSummary: `${objectApiName} ${owed.id} Status=${owed.status}`,
        messages,
      });
    }
  }
}

/** What giving back the statuses a journal owes needs of the run. */
export interface JournalStatusRun extends Pick<StatusRun, 'targetOrgId' | 'errors'> {
  /** The objects rows of which were never sent: see {@link DraftsWaitingForRows}. */
  readonly cutShort: ReadonlySet<string>;
  /** The records the run leaves drafts as it was asked: owed nothing. */
  readonly leftDrafts: ReadonlySet<string>;
}

/**
 * Give back the statuses the journal owes — this part's, and those of the
 * parts before it — read in the order owed, a call per object every
 * {@link WRITE_API_MAX_BATCH} records, each object's said once at the end as
 * a run that holds them says it.
 *
 * Each status the target took back is marked in the journal as its call is
 * answered (`ForgeRunStore.gaveStatus`), and one an earlier part marked is not
 * sent again: unmarked, a part taking up a run stopped while it gave them back
 * sent each one again, and what fires on an order's update in the target fired
 * twice. A call whose answer never came is marked by none: the target is asked
 * which of the records an earlier part owed theirs have it by now
 * ({@link owedStill}).
 */
export async function giveBackTheJournals(
  run: JournalStatusRun,
  org: Pick<StatusOrg, 'queryRecords' | 'lifecycleOf'>,
  store: ForgeRunStore,
  restorer: StatusRestorer,
): Promise<void> {
  const batches = new Map<string, OwedInTheJournal[]>();
  const waiting = new DraftsWaitingForRows(run.cutShort);
  const giveBack = async (objectApiName: string, batch: OwedInTheJournal[]): Promise<void> => {
    const owed = await owedStill(run, org, store, restorer, objectApiName, batch);
    const ready = owed.filter((one) => !waiting.keep(one));
    if (ready.length > 0) await restorer.give(objectApiName, ready);
  };
  for (const owed of store.statusLines()) {
    // Given back already, by a part this one takes up.
    if (run.leftDrafts.has(owed.id) || store.statusGiven(owed.id)) continue;
    const batch = batches.get(owed.objectApiName) ?? [];
    batch.push(owed);
    batches.set(owed.objectApiName, batch);
    if (batch.length < WRITE_API_MAX_BATCH.rest) continue;
    batches.set(owed.objectApiName, []);
    await giveBack(owed.objectApiName, batch);
  }
  for (const [objectApiName, batch] of batches) await giveBack(objectApiName, batch);
  run.errors.push(...waiting.reports());
}

/** A status the journal owes, and whether a part before this one owed it. */
type OwedInTheJournal = StatusOwed & { readonly earlier: boolean };

/**
 * Of statuses the journal owes, those to give back now. Of the ones an earlier
 * part owed, not those the target holds past Draft: the call that part had no
 * answer of went through, or someone gave them a status since, which is said
 * when it is another. Those the target would not say it of are left, and stay
 * owed.
 */
async function owedStill(
  { targetOrgId }: JournalStatusRun,
  org: Pick<StatusOrg, 'queryRecords' | 'lifecycleOf'>,
  store: ForgeRunStore,
  restorer: StatusRestorer,
  objectApiName: string,
  batch: readonly OwedInTheJournal[],
): Promise<readonly OwedInTheJournal[]> {
  const earlier = batch.filter((owed) => owed.earlier);
  if (earlier.length === 0) return batch;
  const known = await org.lifecycleOf(objectApiName);
  if (!known) {
    restorer.leaveUnread(objectApiName, earlier, `its ${objectApiName} statuses could not be read`);
    return batch.filter((owed) => !owed.earlier);
  }
  const { held, unread, why } = await heldInTheTarget(
    { queryRecords: org.queryRecords, targetOrgId },
    objectApiName,
    earlier.map(({ id }) => id),
    ['Status'],
  );
  const notSaid: OwedInTheJournal[] = [];
  const still = batch.filter((owed) => {
    if (!owed.earlier) return true;
    const key = owed.id.slice(0, 15);
    if (unread.has(key)) {
      notSaid.push(owed);
      return false;
    }
    const row = held.get(key);
    // No longer there, its update is refused, and says so.
    if (!row || known.categoryOf.get(String(row['Status'])) === 'Draft') return true;
    if (String(row['Status']) === owed.status) store.noteHeldAs(objectApiName, owed.id, 'past');
    else restorer.leaveAsSet(objectApiName, owed);
    return false;
  });
  restorer.leaveUnread(objectApiName, notSaid, why ?? 'no reason given');
  return still;
}
