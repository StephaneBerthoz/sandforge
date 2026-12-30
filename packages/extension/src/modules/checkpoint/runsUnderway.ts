/**
 * The calls another run of SandForge left without an answer in an org, before
 * a rewind of it writes: a Sync, a Seed, an emptying, a masking, a restore,
 * another rewind or an undo, that was killed, or whose connection broke.
 *
 * The org goes on with such a call, ten minutes at most for a REST one, to its
 * end for a Bulk API job (`callStillRunning`). A rewind that read the org
 * meanwhile found the records as they stood before it, put back what it had
 * to, and said the org was as at its checkpoint: the org then wrote the rest
 * of the run. So a rewind writes on no read made before such a call of the
 * objects it takes was over, as it already waits for the insert of the rewind
 * before it (`remakingUnderway`).
 */

import type { CheckpointRefusal, OrgCheckpoint } from '@sandforge/shared';
import {
  callerWords,
  callsOutIn,
  unansweredCallOf,
  type CallOut,
  type CallsOutOptions,
} from '../sync/callsOut.js';
import {
  readUnansweredCalls,
  unreadJobsOf,
  type CallStillRunning,
  type RunningCallsOrg,
} from '../sync/unansweredCalls.js';
import { FILE_LINK_OBJECT, FILE_OBJECT, FILE_VERSION_OBJECT } from './checkpointScope.js';

/** What a rewind takes of an org. */
export interface RewindTakes {
  checkpoint: Pick<OrgCheckpoint, 'objects' | 'files'>;
  /** Those of its objects the rewind was asked for; every one when absent. */
  objects?: Iterable<string> | undefined;
  /** The describes read for it, by object: what the records of each hang from. */
  bodies: ReadonlyMap<string, unknown>;
}

/** What the guard reads. */
export interface RunsUnderwayInput {
  organizationId: string;
  orgName: string;
  /** The org's clock, and its Bulk API jobs. */
  org: RunningCallsOrg & { serverTime(): Promise<string> };
  /** When the read the rewind acts on began, on that clock; none for an undo, which reads after it asks. */
  readAt?: string;
  /** `undo` when it is the undo of a rewind that asks. */
  act?: 'undo';
  /** What the refusal ends on: `No record was written.` */
  nothingDone: string;
  takes: RewindTakes;
  /** This machine's clock. */
  now?: () => Date;
  /** The rewind or the undo whose calls are not waited for here, by the id their notes go under. */
  notOf?: string;
  /** Where the calls are noted, when not in the folder of this machine. */
  notes?: CallsOutOptions;
}

/** The objects a field of a describe points at. */
function pointedAt(body: unknown): string[] {
  const fields = (body as { fields?: unknown } | null | undefined)?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: { referenceTo?: unknown } | null) =>
    Array.isArray(field?.referenceTo) ? field.referenceTo.map(String) : [],
  );
}

/** Whether a call may change what the rewind takes. */
function changesWhat({ checkpoint, objects, bodies }: RewindTakes): (call: CallOut) => boolean {
  const taken = [...(objects ?? checkpoint.objects.map(({ objectApiName }) => objectApiName))];
  const own = new Set(taken.map((name) => name.toLowerCase()));
  if (
    checkpoint.files !== undefined &&
    (objects === undefined || own.has(FILE_OBJECT.toLowerCase()))
  ) {
    for (const name of [FILE_OBJECT, FILE_LINK_OBJECT, FILE_VERSION_OBJECT])
      own.add(name.toLowerCase());
  }
  /** What the records it takes hang from: a delete there may take them along. */
  const above = new Set<string>();
  for (const [name, body] of bodies) {
    if (!own.has(name.toLowerCase())) continue;
    for (const parent of pointedAt(body)) above.add(parent.toLowerCase());
  }
  return ({ objectApiName, doing, unread }) => {
    const name = objectApiName.toLowerCase();
    // A note that does not read says nothing of its object: it may be of any.
    if (unread !== undefined || own.has(name)) return true;
    return (doing === 'delete' || doing === 'undelete') && above.has(name);
  };
}

/** The last of `dates`; none when one of them is not told. */
function lastOf(dates: ReadonlyArray<string | undefined>): string | undefined {
  return dates.reduce((a, b) =>
    a === undefined || b === undefined ? undefined : Date.parse(b) > Date.parse(a) ? b : a,
  );
}

/**
 * The refusal of a rewind while the org may still be running a call of another
 * run, or ran it after the read the rewind acts on, with when to rewind again
 * when that can be told; none, an empty list, once neither can be.
 */
export async function runsUnderway(input: RunsUnderwayInput): Promise<CheckpointRefusal[]> {
  const { organizationId, notes, notOf } = input;
  const calls = callsOutIn(organizationId, { ...notes, notOf }).filter(changesWhat(input.takes));
  if (calls.length === 0) return [];
  const { org, orgName, nothingDone } = input;
  const now = (): number => (input.now?.() ?? new Date()).getTime();
  const said: Array<{ words: string; retryAt?: string }> = [];
  const waited: CallStillRunning[] = [];
  let late = false;
  for (const call of calls) {
    const { running, ended } = await readUnansweredCalls(
      [unansweredCallOf(call)],
      call.doing,
      org,
      {
        now,
        // Another run's job, which a read ends in no org.
        leaveOpen: true,
      },
    );
    const what =
      call.unread === undefined
        ? `${callerWords(call)}, ${call.rows.toLocaleString('en-US')} ${call.objectApiName} record(s)`
        : `a run whose note does not read (${call.unread})`;
    for (const one of running) {
      const { why, retryAt } = one;
      // A job no one closed in its hour, and that no one will.
      if (retryAt !== undefined && Date.parse(retryAt) <= now()) continue;
      said.push({ words: `${what}: ${why}`, ...(retryAt !== undefined ? { retryAt } : {}) });
      waited.push(one);
    }
    if (ended.some(({ until }) => until > Date.parse(input.readAt ?? ''))) late = true;
  }
  if (said.length > 0) {
    const retryAt = lastOf(said.map((one) => one.retryAt));
    return [
      {
        code: 'RUN_WRITING',
        message:
          `${orgName} has not answered every call of the runs of SandForge that wrote to it, and ` +
          `may still be running them: ${said.map(({ words }) => words).join('; ')}. ` +
          `${input.act === 'undo' ? 'Undone' : 'Rewound'} now, what they write would come after ` +
          `the ${input.act ?? 'rewind'}. ${nothingDone}`,
        ...(retryAt !== undefined ? { retryAt } : {}),
        ...unreadJobsOf(waited),
      },
    ];
  }
  if (!late) return [];
  return [
    {
      code: 'RUN_WRITING',
      message:
        `A run of SandForge got no answer for a call that may have written after ${orgName} was ` +
        `read. Rewind again: it is read again first. ${nothingDone}`,
    },
  ];
}
