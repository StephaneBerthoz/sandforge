/**
 * The call a masking, or a restore, had under way as it stopped, and whether
 * the org may still be running it as the records it sent are put back from a
 * backup.
 *
 * A process killed during an update, or a connection that broke, leaves the
 * org to go on with it, ten minutes at most (`callStillRunning`). The backup
 * of such a run, restored at once, found the values from before still there,
 * said the org held them already and ended on a success: the org then masked
 * the records. A restore cut off the same way, then another one of an earlier
 * backup, ended with the values of the first.
 *
 * What a masking keeps of where it stopped (`MaskingCheckpointStore`,
 * `maskingWriteAhead.ts`) names the rows of that call for its resume alone. It
 * goes as the run is given up, resumed, or another takes its place, while the
 * org runs the call all the same; and a run in slices names them once it has
 * ended, never when it is killed. So each call is noted while it is out in the
 * folder the editor and the command lines share (`CallsOut`): a masking killed
 * in one is waited for by a restore asked of the other. A note holds Ids, field
 * names and digests: no value read from the org or sent to it, and, of a
 * restore, which sends the values people typed, digests made under a key the
 * note does not hold (`restoredRowOf`).
 */

import type { Connection } from 'jsforce';

import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import { keyPrintedUnder, keyToPrintUnder } from '../forge/machinePrintKey.js';
import { idKey } from '../forge/sample/sampleRank.js';
import {
  callerWords,
  callsLeftBy,
  CallsOut,
  callsOutIn,
  unansweredCallOf,
  type SentRow,
} from '../sync/callsOut.js';
import type { RestoreWait } from '../sync/syncRunOfBackup.js';
import {
  readUnansweredCalls,
  unreadJobsOf,
  type CallStillRunning,
  type RunningCallsOrg,
  type UnansweredCall,
} from '../sync/unansweredCalls.js';
import { rowsById } from './archivedActivities.js';
import {
  restoredRowOf,
  unconfirmedRowOf,
  type MaskingCheckpoint,
  type MaskingCheckpointStore,
} from './MaskingCheckpointStore.js';
import { heldInOrg } from './maskingResume.js';
import type { MaskingJournals } from './maskingWriteAhead.js';
import type { UnansweredMaskingCall } from './unansweredMasking.js';

/** What wrote records a restore puts back, as it says why it waits; `run` when the note does not read. */
const STOPPED = {
  masking:
    'A masking of this org stopped as it was writing over records this backup holds, and the ' +
    'org may still be writing them, which would mask them again over the restored values.',
  restore:
    'A restore of this org stopped as it was putting back records this backup holds, and the ' +
    'org may still be writing them, which would put the values of that restore over this one’s.',
  run:
    'A run stopped as it was writing to this org, which may still be writing what it was sent ' +
    'over the restored values.',
  other:
    'A run of SandForge got no answer for a call over records of an object this backup holds, and ' +
    'the org may still be running it, which would come after the restored values.',
} as const;

/** One row of a call: the record, and what it was sent. */
const keyOf = ({ id, digest }: SentRow): string => `${idKey(id)} ${digest}`;

/** A call of a masking or of a restore no answer came of. */
interface CallLeft {
  by: Exclude<keyof typeof STOPPED, 'other'>;
  objectApiName: string;
  /** When it went, or when its run stopped, on this machine's clock. */
  at: string;
  rows: readonly SentRow[];
  /** Of a note that does not read, which and why: its records are not known. */
  unread?: string;
}

/** An update a masking, or a restore, is about to send. */
export interface MaskingCall {
  orgId: string;
  runId: string;
  objectApiName: string;
  rows: ReadonlyArray<Record<string, unknown>>;
  /** `restore` for one that puts records back; a masking's when absent. */
  by?: 'restore';
}

/** What the calls of the maskings are noted and read through. */
export interface MaskingCallsDeps {
  /** The Organization Id of an org the handler names otherwise: what the notes go under. */
  filedUnder?: (orgId: string) => string;
  checkpoints: () => MaskingCheckpointStore;
  /** That of a run killed outright is adopted first: it names the call the run was killed during. */
  journals: Pick<MaskingJournals, 'adopted'>;
  log: (line: string) => void;
}

/** The records a restore is about to put back, as its backup holds them. */
export interface RecordsToPutBack {
  /** The run the backup is of, whose own calls were asked about by the Ids its file names. */
  notOf?: string | undefined;
  parts: ReadonlyArray<{ snapshotId: string; objectApiName: string }>;
  batches: (
    snapshotId: string,
    objectApiName: string,
  ) => Promise<AsyncIterable<ReadonlyArray<Record<string, unknown>>>>;
}

/** The calls of the maskings and the restores of one handler, and those left by the runs before it. */
export class MaskingCalls {
  /** The run whose calls are being noted: one that cannot be is said in the log once a run. */
  private noting?: { orgId: string; runId: string; calls: CallsOut };

  constructor(private readonly deps: MaskingCallsDeps) {}

  private filedUnder(orgId: string): string {
    return this.deps.filedUnder?.(orgId) ?? orgId;
  }

  private callsOf(orgId: string, runId: string, by: 'masking' | 'restore' = 'masking'): CallsOut {
    if (this.noting?.runId !== runId || this.noting.orgId !== orgId) {
      const run = { orgId: this.filedUnder(orgId), runId, by };
      this.noting = { orgId, runId, calls: new CallsOut(run, { log: this.deps.log }) };
    }
    return this.noting.calls;
  }

  /**
   * Send an update of a masking, or of a restore, noted while it is out. The
   * note stays when the process is killed, or when no answer says what the org
   * did of it. One that cannot be written is said in the log, and the run
   * goes on.
   *
   * @param call - The operation of the run, which sends one call at a time,
   *   and what this one sends: each row's Id and the values it writes.
   */
  through<Answer>(
    { orgId, runId, objectApiName, rows, by }: MaskingCall,
    send: () => Promise<Answer>,
  ): Promise<Answer> {
    const key = by === 'restore' ? keyToPrintUnder() : undefined;
    const sent = rows.flatMap((row) =>
      by === 'restore' ? restoredRowOf(row, key) : unconfirmedRowOf(row),
    );
    return this.callsOf(orgId, runId, by).through(
      { doing: 'update', objectApiName, rows: rows.length, sent },
      send,
    );
  }

  /** Send a call of a restore that brings `ids` back from the recycle bin, noted the same way. */
  broughtBack<Answer>(
    { orgId, runId, objectApiName }: Pick<MaskingCall, 'orgId' | 'runId' | 'objectApiName'>,
    ids: readonly string[],
    send: () => Promise<Answer>,
  ): Promise<Answer> {
    const sent = ids.map((id) => ({ id, fields: [], digest: '' }));
    return this.callsOf(orgId, runId, 'restore').through(
      { doing: 'undelete', objectApiName, rows: ids.length, sent },
      send,
    );
  }

  /**
   * The org holds, in each of `rows`, what a masking or a restore before this
   * run sent it: their calls whose every row is among them are over, and a
   * rewind waits for them no more. To say before this run sends any of them.
   */
  foundDone(orgId: string, objectApiName: string, rows: readonly SentRow[]): void {
    const held = new Set(rows.map(keyOf));
    if (held.size === 0) return;
    for (const by of ['masking', 'restore'] as const) {
      for (const call of callsLeftBy(this.filedUnder(orgId), by)) {
        const { sent = [] } = call;
        if (call.objectApiName !== objectApiName || sent.length === 0) continue;
        if (sent.length === call.rows && sent.every((row) => held.has(keyOf(row)))) call.answered();
      }
    }
  }

  /**
   * Why a restore must wait for a call of a masking, or of another
   * restore, the org may still be running over records it puts back; undefined
   * when nothing holds it. A call whose every row holds what it sent is over:
   * the org ran it.
   *
   * @param conn - The org the records are put back in: its clock, and its rows.
   */
  async waitBefore(
    orgId: string,
    conn: PagedReads &
      Partial<Pick<Connection, 'bulk2'>> & {
        soap: Pick<Connection['soap'], 'getServerTimestamp'>;
      },
    { parts, batches, notOf }: RecordsToPutBack,
  ): Promise<RestoreWait | undefined> {
    const org = {
      serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
      ...(conn.bulk2 ? { ingestJobs: jsforceBulk({ bulk2: conn.bulk2 }) } : {}),
    };
    const waits: string[] = [];
    const stopped = new Set<string>();
    const others = await this.ofOtherRuns(orgId, org, parts, notOf);
    for (const { words } of others) {
      stopped.add(STOPPED.other);
      waits.push(words);
    }
    const left = this.left(orgId);
    if (left.length === 0 && waits.length === 0) return undefined;
    const rowsOf = new Map<UnansweredCall, CallLeft>(
      left.map((call) => [
        { objectApiName: call.objectApiName, ids: call.rows.map(({ id }) => id), at: call.at },
        call,
      ]),
    );
    const { running } = await readUnansweredCalls([...rowsOf.keys()], 'update', org);
    const done: CallLeft[] = [];
    for (const { call, why } of running) {
      const { objectApiName, unread, rows, by } = rowsOf.get(call) as CallLeft;
      if (unread !== undefined) {
        stopped.add(STOPPED[by]);
        waits.push(
          `Records not known, the note of the call that names them not read (${unread}): ${why}`,
        );
        continue;
      }
      const sent = new Set(rows.map(({ id }) => idKey(id)));
      let held = 0;
      for (const part of parts) {
        if (part.objectApiName.toLowerCase() !== objectApiName.toLowerCase()) continue;
        for await (const batch of await batches(part.snapshotId, part.objectApiName)) {
          // Each record once, whatever the calls or the parts that keep it.
          for (const { Id } of batch) if (sent.delete(idKey(String(Id)))) held++;
        }
      }
      if (held === 0) continue;
      const read = (soql: string) => rowsById(conn, objectApiName, soql);
      const key = keyPrintedUnder();
      if ((await heldInOrg(read, objectApiName, rows, key)) === rows.length) {
        done.push(rowsOf.get(call) as CallLeft);
        continue;
      }
      stopped.add(STOPPED[by]);
      waits.push(`${held} ${objectApiName} record(s): ${why}`);
    }
    if (waits.length === 0) {
      for (const { objectApiName, rows } of done) this.foundDone(orgId, objectApiName, rows);
      return undefined;
    }
    return {
      message: `${[...stopped].join(' ')} Nothing was restored. ${waits.join('. ')}`,
      ...unreadJobsOf(others),
    };
  }

  /**
   * The calls of the other runs the org may still be running over an object of
   * `parts`, in words. Most of their notes name no record, so the object is what
   * tells them; an insert makes records of its own, none that a backup holds.
   */
  private async ofOtherRuns(
    orgId: string,
    org: RunningCallsOrg,
    parts: RecordsToPutBack['parts'],
    notOf: string | undefined,
  ): Promise<Array<CallStillRunning & { words: string }>> {
    const held = new Set(parts.map(({ objectApiName }) => objectApiName.toLowerCase()));
    const waits: Array<CallStillRunning & { words: string }> = [];
    for (const call of callsOutIn(this.filedUnder(orgId), { notOf })) {
      const { by, doing, objectApiName, rows } = call;
      if (call.unread !== undefined || by === 'masking' || by === 'restore') continue;
      if (doing === 'insert' || !held.has(objectApiName.toLowerCase())) continue;
      const { running } = await readUnansweredCalls([unansweredCallOf(call)], doing, org, {
        // Another run's job, which a restore ends in no org.
        leaveOpen: true,
      });
      for (const one of running) {
        const what = `${rows.toLocaleString('en-US')} ${objectApiName} record(s)`;
        waits.push({ ...one, words: `${callerWords(call)}, ${what}: ${one.why}` });
      }
    }
    return waits;
  }

  /**
   * The calls of the maskings and the restores of an org no answer came of:
   * those noted, then those a masking's checkpoint alone names.
   */
  private left(orgId: string): CallLeft[] {
    const noted = callsOutIn(this.filedUnder(orgId)).flatMap(
      ({ objectApiName, at, sent = [], unread, by }): CallLeft[] => {
        // Which records a call sent is not known of a note that does not read: it may be of any.
        if (unread !== undefined) return [{ by: 'run', objectApiName, at, rows: [], unread }];
        return by === 'masking' || by === 'restore' ? [{ by, objectApiName, at, rows: sent }] : [];
      },
    );
    const known = new Set(noted.flatMap(({ rows }) => rows.map(keyOf)));
    const checkpoints = this.deps.checkpoints();
    // Several of a template may have stopped, each of its own objects and filter.
    const points = checkpoints
      .templatesOf(orgId)
      .flatMap((templateId) =>
        this.deps.journals.adopted(orgId, templateId).points(orgId, templateId),
      );
    const stopped = points.flatMap(({ checkpoint }): CallLeft[] =>
      checkpoint.objects.flatMap(({ objectApiName, unconfirmed = [] }) => {
        const rows = unconfirmed.filter((row) => !known.has(keyOf(row)));
        return rows.length > 0
          ? [{ by: 'masking' as const, objectApiName, at: checkpoint.savedAt, rows }]
          : [];
      }),
    );
    return [...noted, ...stopped];
  }

  /**
   * The calls of one masking no answer came of: those noted since its place
   * was last kept, and the records its checkpoint names, the note of their
   * call dating them when there is one. A call noted before, whose records the
   * checkpoint no longer names, is one a resume read back. Read on this
   * machine alone.
   *
   * @param runs - Its run, and those that carried it on, as far as they are known.
   */
  ofMasking(
    orgId: string,
    runs: readonly string[],
    checkpoint: MaskingCheckpoint | undefined,
  ): UnansweredMaskingCall[] {
    const kept = Date.parse(checkpoint?.savedAt ?? '');
    const named = new Set(
      (checkpoint?.objects ?? []).flatMap(({ unconfirmed = [] }) =>
        unconfirmed.map(({ id }) => idKey(id)),
      ),
    );
    const noted = callsOutIn(this.filedUnder(orgId), { ofRuns: runs }).map(
      ({ objectApiName, at, sent = [] }) => ({
        objectApiName,
        at,
        ids: sent
          .map(({ id }) => id)
          .filter((id) => !(Date.parse(at) < kept) || named.has(idKey(id))),
      }),
    );
    const known = new Set(noted.flatMap(({ ids }) => ids.map(idKey)));
    const left = (checkpoint?.objects ?? []).map(({ objectApiName, unconfirmed = [] }) => ({
      objectApiName,
      at: checkpoint?.savedAt ?? '',
      ids: unconfirmed.map(({ id }) => id).filter((id) => !known.has(idKey(id))),
    }));
    return [...noted, ...left].filter(({ ids }) => ids.length > 0);
  }
}
