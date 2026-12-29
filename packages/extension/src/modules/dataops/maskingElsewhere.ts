/**
 * What tells a masking that another one of the same org is under way, in
 * another window or on a command line of this machine.
 *
 * Two maskings of one org at once each kept, in its snapshot, what the other
 * had written before it read as the values a restore gives back, and masked
 * the same records twice; nothing said so to either. A masking notes itself
 * where every program of this machine reads it (`storageWritten.ts`), with
 * the process that writes it: another one is told of it before it reads a
 * value to keep, and refused ({@link MASKING_UNDER_WAY}) unless it was asked
 * to go on beside it.
 *
 * It notes itself before its snapshot, not before its first write: read while
 * another masks, the snapshot is what goes wrong. Two that begin together see
 * none before each notes itself, so each reads the notes again once it did,
 * and the one that began last stops.
 */

import { hostname } from 'node:os';
import type { DataOpsOtherMasking } from '@sandforge/shared';
import { endRunBegun, noteRunBegun } from '../audit/auditTrail.js';
import {
  runsGoingOn,
  type RunGoingOn,
  type StorageWrittenOptions,
} from '../forge/storageWritten.js';
import type { DataOpsVoice } from './dataOpsAutomation.js';

/** The code a masking is refused under while another one of its org is under way elsewhere. */
export const MASKING_UNDER_WAY = 'MASKING_UNDER_WAY';

/** The action a masking is noted and recorded under. */
const MASKING = 'anonymize_execute';

/** How often a masking that goes on notes itself again: well within the day a note is good for. */
const NOTED_AGAIN_EVERY_MS = 60 * 60_000;

/** Whether a run is written by another program than this one. */
const isElsewhere = (run: RunGoingOn): boolean =>
  run.pid !== process.pid || run.host !== hostname();

/** The maskings of an org that go on, this program's own among them, in the order they were noted. */
function maskingsGoingOn(orgId: string, options?: StorageWrittenOptions): RunGoingOn[] {
  return runsGoingOn(orgId, options).filter((run) => run.action === MASKING);
}

/**
 * The maskings of an org that go on in other programs of this machine, the
 * first noted first: none of this process, whose own its window knows.
 *
 * @param orgId - The org, by its Organization Id.
 */
export function maskingsElsewhere(
  orgId: string,
  options?: StorageWrittenOptions,
): DataOpsOtherMasking[] {
  return maskingsGoingOn(orgId, options).filter(isElsewhere).map(otherMaskingOf);
}

/** A masking under way elsewhere, as an answer names it. */
function otherMaskingOf(run: RunGoingOn): DataOpsOtherMasking {
  return {
    runId: run.id,
    startedAt: new Date(run.from).toISOString(),
    pid: run.pid,
    ...(run.side !== undefined ? { side: run.side } : {}),
  };
}

/** What each voice is told to do about it: the flag, the confirmation's box, or to wait. */
function wayOn(voice: DataOpsVoice): string {
  if (voice === 'page') {
    return "or tick the confirmation's box that masks beside it, to mask all the same.";
  }
  // A pipeline runs with nobody to ask.
  if (voice === 'step') return 'then run the pipeline again.';
  return 'or add --accept-other-masking to mask all the same.';
}

/** Why a masking is refused while others of its org are under way, naming the first of them. */
export function maskingUnderWay(
  runs: readonly DataOpsOtherMasking[],
  target: string,
  voice: DataOpsVoice = 'flags',
): string {
  const [first] = runs;
  const where = first?.side === 'extension' ? 'a VS Code window' : 'a command line';
  return (
    `Another masking of ${target} is under way: run ${first?.runId}, begun at ` +
    `${first?.startedAt} by ${where} of this machine (process ${first?.pid}), has not ended. ` +
    'Two at once mask the same records twice, and the snapshot of one may keep what the other ' +
    'wrote as the value to give back. Nothing was written. Wait for it to end, ' +
    wayOn(voice)
  );
}

/** A masking run as it notes itself for the other programs of this machine: see the module's comment. */
export class MaskingNoted {
  private notedAt: number | undefined;

  /**
   * @param run - The run, its org by its Organization Id.
   * @param options - Where the notes are read: tests give them.
   */
  constructor(
    private readonly run: { operationId: string; orgId: string },
    private readonly options: StorageWrittenOptions = {},
  ) {}

  /**
   * Note that the run begins, before it reads a value to keep.
   *
   * @returns The masking that began before it and goes on, when the two saw
   *   none as they were asked for: this one then writes nothing.
   */
  begins(): DataOpsOtherMasking | undefined {
    this.note(this.options.now ?? new Date());
    const { operationId, orgId } = this.run;
    const going = maskingsGoingOn(orgId, this.options);
    const own = going.findIndex((run) => run.id === operationId);
    const before = going.slice(0, own < 0 ? going.length : own).find(isElsewhere);
    return before ? otherMaskingOf(before) : undefined;
  }

  /** Note the run again once an hour went by since it was: a note is good for a day. */
  goesOn(now: Date = new Date()): void {
    if (this.notedAt === undefined || now.getTime() - this.notedAt < NOTED_AGAIN_EVERY_MS) return;
    this.note(now);
  }

  /** The run ended, however it did: its end is noted, when nothing noted it. */
  ended(): void {
    this.notedAt = undefined;
    endRunBegun(this.run.operationId);
  }

  private note(now: Date): void {
    this.notedAt = now.getTime();
    noteRunBegun({ action: MASKING, ...this.run }, 0, now);
  }
}
