/**
 * The calls a rewind writes to its org with, each named in its journal before
 * it goes, and those no line answers.
 *
 * The journal names what each step is about to write, not the calls that
 * write it: a removal names its records once and sends them for minutes, one
 * call after the other. A process killed during a call, or a connection that
 * broke, leaves the org to go on with it — a Bulk API job to its end, a REST
 * call for ten minutes at most (`callStillRunning`) — and what it writes then
 * comes after whatever the journal's lines say of the org. So the undo of a
 * rewind waits for such a call (`undoUnderway`), and so does the next rewind,
 * for an insert (`remakingUnderway`).
 *
 * A call is named by what it does, to how many records of which object: which
 * ones, the step's own line says. A Bulk API job is named by its Id too, once
 * the org opened it. Of an update, the fields it fills go with it, and a digest
 * of what it sends each record, never the values: what tells, of a call the org
 * was minutes to run, what it wrote from what its user typed since.
 */

import * as z from 'zod';

import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { tellingSendsAgain } from '../../core/engine/sameSentTwice.js';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { updateRowsOf, updateRowsSchema } from '../forge/updatesSent.js';
import type { CallNoted, CallsOut } from '../sync/callsOut.js';
import type { UndeleteCall } from '../sync/SyncRunUndelete.js';
import { FILE_LINK_OBJECT } from './checkpointScope.js';
import type { RewindOrg } from './rewindOrg.js';

/** One write call: what it does, to how many records of one object. */
const rewindCallSchema = z.object({
  doing: z.enum(['delete', 'update', 'undelete', 'insert']),
  objectApiName: z.string().min(1).max(80),
  rows: z.number().int().positive(),
});

/** See {@link rewindCallSchema}. */
export type RewindCall = z.infer<typeof rewindCallSchema>;

/** What an update sends its records: the fields it fills, and a digest of each record's values. */
export type SentRows = z.infer<typeof updateRowsSchema>;

/**
 * What a `wrote` line of the journal says of a call, one of the three: a call
 * about to go (`call`), dated by the line, with what an update sends (`sent`)
 * the first time it goes; the Bulk API job it is (`job`), before the org has
 * its records; that it got no answer (`broke`). None, the line says an answer
 * came. An earlier version reads such a line for one that says when the rewind
 * wrote. A `sent` that does not read tells nothing.
 */
export const callOnLine = {
  call: rewindCallSchema.optional(),
  sent: updateRowsSchema.optional().catch(undefined),
  job: z
    .string()
    .regex(/^[A-Za-z0-9]{15,18}$/, 'Not a job id')
    .optional(),
  broke: z.literal(true).optional(),
} as const;

/** What one line says of a call. */
export type CallOnLine =
  | { call: RewindCall; sent?: SentRows }
  | { job: string }
  | { broke: true }
  | Record<string, never>;

/** Records of one object a call writes. */
export interface WrittenRecords {
  objectApiName: string;
  ids: readonly string[];
}

/** A call no line of the journal answers. */
export interface UnansweredRewindCall extends RewindCall {
  /** When it went, by the clock of the machine that sent it. */
  at: string;
  /** The Bulk API job it is, once the org opened one. */
  job?: string;
  /** Of an update that gives values back, or of an undelete, the records it dates anew. */
  wrote?: readonly WrittenRecords[];
  /** Of an update, what it sent them; absent from a journal of an earlier version. */
  sent?: SentRows;
}

/** What the journal's lines say that tells its calls: of any kind, more or less of these. */
interface JournalLine {
  kind: string;
  at: string;
  /** On the line a pass begins with: it names each of its calls. */
  calls?: true;
  call?: RewindCall;
  sent?: SentRows | undefined;
  job?: string;
  broke?: true;
  objectApiName?: string;
  ids?: readonly string[];
  links?: readonly unknown[];
}

/**
 * The lines that name records right before the one call that writes them. A
 * journal written before its calls were named has these alone to say one
 * went, and so has an undelete, whose every call has its line.
 */
const ANNOUNCES: Readonly<Record<string, RewindCall['doing']>> = {
  bringingBack: 'undelete',
  givingBack: 'update',
  recreating: 'insert',
  unlinking: 'delete',
  linksUpdating: 'update',
};

/** Of {@link ANNOUNCES}, those whose call leaves the records they name in the org, dated anew. */
const WRITES_WHAT_IT_NAMES: ReadonlySet<string> = new Set(['bringingBack', 'givingBack']);

/**
 * Lines no answer of the rewind comes before: an undo's, what a removal about
 * to go takes along, and what someone changed, told while the call still waits.
 */
const SAYS_NO_ANSWER: ReadonlySet<string> = new Set([
  'undo',
  'linksUndone',
  'goingAlong',
  'changedAsItWrote',
]);

/** The calls of a rewind no line answers, as the lines of its journal are read one after the other. */
export class RewindCalls {
  /** Those no later line can answer: they broke, or their pass ended with its process. */
  private readonly over: UnansweredRewindCall[] = [];
  /** The call that went last, while a line may still answer it; of a removal that names none, one per object. */
  private going: UnansweredRewindCall[] = [];
  /** What the lines since the last answer named to come back with the records of the next undelete. */
  private along: WrittenRecords[] = [];
  /** Whether the last line was one of those a removal names its records on. */
  private removing = false;
  /** Whether the pass under way names each of its calls. */
  private namesCalls = false;

  /** Read the journal's next line. */
  read(line: JournalLine): void {
    if (line.kind === 'head' || line.kind === 'resumed') {
      this.stop();
      this.namesCalls = line.calls === true;
      return;
    }
    if (SAYS_NO_ANSWER.has(line.kind)) return;
    if (line.job !== undefined) {
      for (const call of this.going) call.job = line.job;
      return;
    }
    if (line.broke === true) {
      this.stop();
      return;
    }
    // One call at a time: any line from here on came once the last had its answer.
    const before = this.going;
    const { along, removing } = this;
    this.going = [];
    this.along = [];
    this.removing = line.kind === 'deleting';
    if (line.call !== undefined) {
      // The line right before it may have named its records.
      const named = before.find((call) => sameWrite(call, line.call!));
      const sent = line.sent ?? named?.sent;
      this.going = [
        {
          ...line.call,
          at: line.at,
          ...(named ? { wrote: named.wrote } : {}),
          ...(sent ? { sent } : {}),
        },
      ];
      return;
    }
    const { objectApiName = FILE_LINK_OBJECT, ids = [], at } = line;
    const rows = line.links?.length ?? ids.length;
    if (line.kind === 'deleting') {
      // Its calls go for minutes after its lines, and a pass that names them
      // names each: one that does not has these lines alone to say so.
      if (this.namesCalls) return;
      if (removing) this.going = before;
      const same = this.going.find((call) => call.objectApiName === objectApiName);
      if (same) Object.assign(same, { rows: same.rows + rows, at });
      else this.going.push({ doing: 'delete', objectApiName, rows, at });
      return;
    }
    if (line.kind === 'withParent') {
      this.along = [...along, { objectApiName, ids }];
      return;
    }
    const doing = ANNOUNCES[line.kind];
    if (doing === undefined) return;
    const wrote = WRITES_WHAT_IT_NAMES.has(line.kind) ? [{ objectApiName, ids }, ...along] : [];
    this.going = [{ doing, objectApiName, rows, at, ...(wrote.length > 0 ? { wrote } : {}) }];
  }

  private stop(): void {
    this.over.push(...this.going);
    this.going = [];
  }

  /** Those no line answers, in the order they went. */
  left(): UnansweredRewindCall[] {
    return [...this.over, ...this.going];
  }
}

/** Whether two lines name one write: what it does, to which object. */
function sameWrite(one: RewindCall, other: RewindCall): boolean {
  return one.doing === other.doing && one.objectApiName === other.objectApiName;
}

/** The insert of records among `calls` that went last, a link between a file and a record left out. */
export function lastInsertOf(
  calls: readonly UnansweredRewindCall[],
): { objectApiName: string; rows: number; at: string } | undefined {
  const last = calls
    .filter(({ doing, objectApiName }) => doing === 'insert' && objectApiName !== FILE_LINK_OBJECT)
    .at(-1);
  return last && { objectApiName: last.objectApiName, rows: last.rows, at: last.at };
}

/** What a rewind writes its org through, but the undelete. */
export interface RewindWrites {
  update: RemovalOrg['update'];
  create(objectApiName: string, records: Array<Record<string, unknown>>): Promise<unknown>;
  destroy(objectApiName: string, ids: string[]): Promise<unknown>;
  bulkDestroy?: RemovalOrg['bulkDestroy'];
}

/**
 * Names the calls of a rewind in its journal as they go, and holds what of
 * them got no answer. Each is noted while it is out too (`CallsOut`), for
 * what else writes to the org and reads no journal: a rewind to another
 * checkpoint, a restore.
 */
export class CallNaming {
  /** By the first fifteen characters of their Ids, the records of the deletes that got no answer. */
  private readonly lost = new Set<string>();
  private brokeOff = false;

  /**
   * @param write - Writes a line of a call to the disk; one that rejects
   *   keeps the call from going.
   * @param answered - Told that a call was answered, no line saying so yet.
   * @param callsOut - Notes the calls while they are out.
   */
  constructor(
    private readonly write: (line: CallOnLine) => Promise<void>,
    private readonly answered: () => void,
    private readonly callsOut?: Pick<CallsOut, 'noted'>,
  ) {}

  /** Whether a call got no answer: the org may have written what it was sent. */
  get unanswered(): boolean {
    return this.brokeOff;
  }

  /** Whether a delete that got no answer held the record: the org may have deleted it. */
  mayHaveDeleted(id: string): boolean {
    return this.lost.has(id.slice(0, 15));
  }

  /** `org`, each of its writes named before it goes. */
  over<T extends RewindWrites>(org: T): T {
    const naming = Object.create(org) as T;
    naming.update = (objectApiName, records, condition) =>
      this.goes(
        { doing: 'update', objectApiName, rows: records.length },
        () => org.update(objectApiName, records, condition),
        { sent: updateRowsOf(records) },
      );
    naming.create = (objectApiName, records) =>
      this.goes({ doing: 'insert', objectApiName, rows: records.length }, () =>
        org.create(objectApiName, records),
      );
    naming.destroy = (objectApiName, ids) =>
      this.goes(
        { doing: 'delete', objectApiName, rows: ids.length },
        () => org.destroy(objectApiName, ids),
        { ids },
      );
    const bulkDestroy = org.bulkDestroy?.bind(org);
    if (bulkDestroy) {
      naming.bulkDestroy = (objectApiName, ids, signal, opened) =>
        this.goes(
          { doing: 'delete', objectApiName, rows: ids.length },
          (noted) =>
            bulkDestroy(objectApiName, ids, signal, async (job) => {
              await this.write({ job });
              noted?.opened(job);
              await opened?.(job);
            }),
          // It throws once its job was closed alone, whatever it threw.
          { ids, asJob: true },
        );
    }
    return naming;
  }

  /**
   * Name `call`, then send it.
   *
   * @param what - Of a delete, the records it names, and whether it goes as a
   *   job; of an update, what it sends.
   */
  async goes<T>(
    call: RewindCall,
    send: (noted?: CallNoted) => Promise<T>,
    what: { ids?: readonly string[]; asJob?: true; sent?: SentRows } = {},
  ): Promise<T> {
    // Noted first: what reads the journal waits for it no longer than its note does.
    const noted = this.callsOut?.noted(call);
    if (call.rows > 0) {
      try {
        await this.write({ call, ...(what.sent?.length ? { sent: what.sent } : {}) });
      } catch (err: unknown) {
        noted?.answered();
        throw err;
      }
    }
    try {
      // Named again as it goes again, the network having broken it: its last line dates it. Not
      // a job, which its Id tells: its call named after it reads as another, of no Id.
      const sent = (): Promise<T> =>
        what.asJob === true
          ? send(noted)
          : tellingSendsAgain(
              () => this.write({ call }),
              () => send(noted),
            );
      const answer = await (noted ? noted.sent(sent) : sent());
      noted?.answered();
      this.answered();
      return answer;
    } catch (err: unknown) {
      if (what.asJob !== true && whatTheWriteLeft(err) !== 'may-have-written') {
        noted?.answered();
        this.answered();
        throw err;
      }
      this.brokeOff = true;
      for (const id of what.ids ?? []) this.lost.add(id.slice(0, 15));
      // Not written, the call stays the last to go, which no line answers.
      await this.write({ broke: true }).catch(() => undefined);
      throw err;
    }
  }
}

/** `jobs`, each request of a read of one counted by `one`. */
export function countedJobs(
  jobs: IngestJobReading,
  one: <T>(call: () => Promise<T>) => Promise<T>,
): IngestJobReading {
  return {
    bulk2: {
      job: (type, options) => {
        const job = jobs.bulk2.job(type, options);
        return {
          check: () => one(() => job.check()),
          getSuccessfulResults: () => one(() => job.getSuccessfulResults()),
          abort: () => one(() => job.abort()),
        };
      },
    },
  };
}

/**
 * The calls a rewind, or an undo of one, sends the org through `org`,
 * counted: a composite is one request, whatever it holds, and every SOAP call
 * one more — the clock, the user, each undelete — which a count of the
 * connection's REST requests does not see. A Bulk API job counts the calls it
 * says it sent (`BulkDeleteAnswer.requests`): opened, sent, closed, each read
 * of its state and of its results, one request each, as the org counted them.
 */
export function counted(
  org: RewindOrg,
  undelete: UndeleteCall,
): { org: RewindOrg; undelete: UndeleteCall; used: () => number; add: (requests: number) => void } {
  let used = 0;
  const one = <T>(call: () => Promise<T>): Promise<T> => {
    used++;
    return call();
  };
  const { ingestJobs } = org;
  const bulkDestroy = org.bulkDestroy?.bind(org);
  return {
    org: {
      get version() {
        return org.version;
      },
      request: (request) => one(() => org.request(request)),
      query: (soql, options) => one(() => org.query(soql, options)),
      queryMore: (nextRecordsUrl) => one(() => org.queryMore(nextRecordsUrl)),
      describeGlobal: () => one(() => org.describeGlobal()),
      serverTime: () => one(() => org.serverTime()),
      userId: () => one(() => org.userId()),
      describe: (objectApiName) => one(() => org.describe(objectApiName)),
      update: (objectApiName, records, condition) =>
        one(() => org.update(objectApiName, records, condition)),
      create: (objectApiName, records) => one(() => org.create(objectApiName, records)),
      destroy: (objectApiName, ids) => one(() => org.destroy(objectApiName, ids)),
      queryDeleted: (soql) => one(() => org.queryDeleted(soql)),
      ...(bulkDestroy
        ? {
            bulkDestroy: async (...sent: Parameters<typeof bulkDestroy>) => {
              let calls = 1;
              try {
                const answer = await bulkDestroy(...sent);
                calls = answer.requests ?? 1;
                return answer;
              } finally {
                used += calls;
              }
            },
          }
        : {}),
      ...(ingestJobs ? { ingestJobs: countedJobs(ingestJobs, one) } : {}),
    },
    undelete: (ids) => one(() => undelete(ids)),
    used: () => used,
    add: (requests) => {
      used += requests;
    },
  };
}
