/**
 * What the target's automation did because of a run, read once the run's
 * last write is through: before a run, every module predicts what fires
 * (`AuditFiredOnInsert`); after it, nothing looked. Run for real into a
 * client sandbox, a clone of 1 284 records made the target's automation
 * create some 585 more in the same minute, as the run's user, and nothing
 * said so until someone removed the run and asked for `--sweep-list`.
 *
 * The read is the one `--sweep-list` makes (`listSweep`), bounded to
 * {@link ORG_REACTION_LOOK_BOUND} objects and to {@link ORG_REACTION_MOST}
 * requests, and the Apex jobs the run's user queued in the run's window,
 * read first so that a cut never loses them. Only counts come out: per
 * object, what is tied to the run's records, what came late, what is tied to
 * nothing of it, what is hand work and what the run may have written itself, in
 * a call no answer came for; per job type and status, how many
 * jobs and errors. Never a record's id, name or value, never a job's class or
 * its `ExtendedStatus`, which can quote a record. It reads and writes nothing
 * else: the org it is handed writes nothing through it.
 *
 * It never throws, and never refuses a run: what it cannot read, it says.
 */

import type {
  AuditOrgReaction,
  ForgeRemovalLeftCount,
  ForgeSweepListing,
  ForgeSweepUnread,
  RunOrgReaction,
  RunOrgReactionJobs,
  RunOrgReactionSkip,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { QUERIES_PER_COMPOSITE } from '../checkpoint/compositeQueries.js';
import {
  SWEEP_LOOK_BOUND,
  listSweep,
  sweepWindowOf,
  type SweepInput,
  type SweepOrg,
} from '../forge/ForgeRunSweep.js';
import { handWorkCounts, mayBeOfCalls, mostOfCalls } from '../forge/handWorkOfCalls.js';

/**
 * The most objects the read counts the records of: the run's objects, the
 * side objects, what its flows create and the hand-work objects first, then
 * the children of the run's objects. A sweep looks at up to
 * {@link SWEEP_LOOK_BOUND}; the read after every run looks at fewer, and
 * says how many it left. Measured on a scratch org with the bound at 50, a
 * run of accounts reached 63 objects and left 13 of them unread, its read
 * sending 18 to 22 requests (a seed of 20 accounts, a clone and a sync of
 * 5); five counts go in a composite, so the 13 others come to about three
 * requests more. At 70 a run of accounts is looked at whole, still under
 * {@link ORG_REACTION_MOST}, which cuts the read anyway.
 */
export const ORG_REACTION_LOOK_BOUND = 70;

/**
 * The most requests the read sends the target, its window's dates and the
 * jobs among them: at the bound it stops, what it read kept and said cut.
 * Measured on a scratch org, the read after a seed of 20 accounts sent 22
 * — 18 when the target made nothing —, a clone of 5 accounts 20, a sync of
 * 5 accounts 22, each looking at 50 objects; the `--sweep-list` of the same
 * seed's removal, looking at up to 300, took 39 with the removal's own
 * reads. Priced before the run, as its `observe` part (`RunRequestParts`).
 */
export const ORG_REACTION_MOST = 30;

/** The most AsyncApexJob rows read: past it, "200 or more". */
export const ORG_REACTION_JOB_ROWS = 200;

/** The statuses of a job that has not ended: what it makes is not counted yet. */
const STILL_RUNNING: ReadonlySet<string> = new Set([
  'Queued',
  'Preparing',
  'Processing',
  'Holding',
]);

/** A 15- or 18-character Salesforce id. */
const SF_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * A word shaped like a record id in an org's message: fifteen or eighteen
 * letters and digits, a digit among them. The count of a sweep quotes the
 * run's user in its statement, which an org's refusal can echo.
 */
const ID_IN_TEXT = /\b(?=[A-Za-z0-9]{0,17}\d)[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?\b/g;

/** A job type or a status, as the org's picklists spell them: anything else is named `Other`. */
const PICKLIST_WORD = /^[A-Za-z][A-Za-z0-9]{0,39}$/;

/** What the read says when its budget of requests stopped it. */
const CUT_WORDS = 'the read after the run reached its budget of requests';

/** Why the read said nothing, in SandForge's words. */
const SKIP_WORDS: Readonly<Record<Exclude<RunOrgReactionSkip, 'apiBudget' | 'failed'>, string>> = {
  noWindow: "the target did not date the run's writes",
  noUser: 'the user the run wrote as is not known',
  stopped: 'stopped',
};

/** How the read goes, beside what it is told of the run. */
export interface ObserveOptions {
  /** The user the run wrote as: the jobs are read as theirs, and the sweep holds what it made to them. */
  runUserId: string | undefined;
  /** A stop: the read stops before its next call, and says it was stopped. */
  signal?: AbortSignal;
  /** What stopped it, once it was: `stopped by a SIGTERM`. Absent, "stopped" alone. */
  stoppedWords?: () => string;
  /** This machine's clock, in epoch milliseconds; `Date.now` unless a test says. */
  now?: () => number;
  /** The most requests it sends; {@link ORG_REACTION_MOST} unless told. */
  most?: number;
  /**
   * The requests the run's connection sent, as counted (`countRequests`):
   * what its budget is held to when they come to more than its own count —
   * an org that refuses a composite answers each count in a call of its own.
   */
  sent?: () => number;
}

/** Thrown by the org the read works on once its budget is spent: nothing is sent. */
class BudgetSpent extends Error {
  constructor() {
    super(CUT_WORDS);
    this.name = 'BudgetSpent';
  }
}

/**
 * The org the read works on: every read counted against `most`, a count of
 * {@link QUERIES_PER_COMPOSITE} statements one request as the composite
 * sends them, and refused once the budget is spent — `cut` told then, which
 * stops the sweep before its next call. It writes nothing: a delete or an
 * update throws.
 */
function budgetedOrg(
  org: SweepOrg,
  most: number,
  sent: (() => number) | undefined,
  cut: () => void,
): { org: SweepOrg; spent: () => number } {
  let own = 0;
  const startedAt = sent?.() ?? 0;
  const spent = (): number => Math.max(own, sent ? sent() - startedAt : 0);
  const take = (requests: number): void => {
    if (spent() + requests > most) {
      cut();
      throw new BudgetSpent();
    }
    own += requests;
  };
  const read =
    <A extends unknown[], R>(send: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      take(1);
      return send(...args);
    };
  const counts = org.counts?.bind(org);
  const budgeted: SweepOrg = {
    query: read((soql: string) => org.query(soql)),
    queryDeleted: read((soql: string) => org.queryDeleted(soql)),
    describe: read((objectApiName: string) => org.describe(objectApiName)),
    describeGlobal: read(() => org.describeGlobal()),
    serverTime: read(() => org.serverTime()),
    userId: read(() => org.userId()),
    destroy: () => Promise.reject(new Error('The read after a run deletes nothing.')),
    update: () => Promise.reject(new Error('The read after a run updates nothing.')),
    ...(counts
      ? {
          counts: async (statements: readonly string[]) => {
            // As many as the budget left sends, five a request; the rest
            // unanswered, which stops the sweep.
            const room = Math.max(0, most - spent()) * QUERIES_PER_COMPOSITE;
            const sending = statements.slice(0, room);
            if (sending.length < statements.length) cut();
            if (sending.length === 0) return [];
            own += Math.ceil(sending.length / QUERIES_PER_COMPOSITE);
            return counts(sending);
          },
        }
      : {}),
  };
  return { org: budgeted, spent };
}

/** An org's words, the record ids in them taken out and their length bounded. */
function withoutIds(text: string): string {
  return text.replace(ID_IN_TEXT, '<id>').slice(0, 300);
}

/** A job type or a status as kept: the org's picklist word, or `Other`. */
function picklistWord(value: unknown): string {
  return typeof value === 'string' && PICKLIST_WORD.test(value) ? value : 'Other';
}

/**
 * The AsyncApexJob rows `user` created in `window`, counted by type and
 * status: one query, its columns the Monitor confirmed against a live
 * describe, never `ExtendedStatus` nor the class. A batch's workers are its
 * own job's, and left out.
 */
async function readJobs(
  org: SweepOrg,
  user: string,
  window: { from: string; to: string },
): Promise<Pick<RunOrgReaction, 'jobs' | 'jobsOverBound' | 'jobsUnread'>> {
  let rows: unknown[];
  try {
    rows = (
      await org.query(
        `SELECT JobType, Status, NumberOfErrors FROM AsyncApexJob WHERE CreatedById = '${user}' ` +
          `AND CreatedDate >= ${window.from} AND CreatedDate <= ${window.to} ` +
          `AND JobType != 'BatchApexWorker' LIMIT ${ORG_REACTION_JOB_ROWS}`,
      )
    ).records;
  } catch (err: unknown) {
    return { jobs: [], jobsUnread: withoutIds(extractErrorMessage(err)) };
  }
  const jobs: RunOrgReactionJobs[] = [];
  for (const row of rows) {
    const { JobType, Status, NumberOfErrors } = (row ?? {}) as Record<string, unknown>;
    const jobType = picklistWord(JobType);
    if (jobType === 'BatchApexWorker') continue;
    const status = picklistWord(Status);
    const errors = typeof NumberOfErrors === 'number' && NumberOfErrors > 0 ? NumberOfErrors : 0;
    const known = jobs.find((job) => job.jobType === jobType && job.status === status);
    if (known) {
      known.count++;
      known.errors += errors;
    } else jobs.push({ jobType, status, count: 1, errors });
  }
  return {
    jobs,
    ...(rows.length >= ORG_REACTION_JOB_ROWS ? { jobsOverBound: true as const } : {}),
  };
}

/**
 * Per object, what a listing found of each class; objects with none left out.
 * What the run may have written itself, in a call no answer came for, is taken
 * off them, as many as the call carried, from what is tied to the run first:
 * the events of a lost call, hung from the run's contacts, were said made by
 * the automation of an org where nothing fires on an event.
 */
function classCounts(
  listing: Pick<ForgeSweepListing, 'found'>,
): Pick<RunOrgReaction, 'made' | 'late' | 'untied' | 'ofCalls'> {
  const counts = { made: [], late: [], untied: [] } as Record<
    'made' | 'late' | 'untied',
    ForgeRemovalLeftCount[]
  >;
  const ofCalls: ForgeRemovalLeftCount[] = [];
  for (const { objectApiName, classes, ofCalls } of listing.found) {
    if (!classes) continue;
    const most = mostOfCalls({ classes, ofCalls });
    let left = most;
    const found = {
      made: classes.made + classes.madeOver,
      late: classes.late,
      untied: classes.untied,
    };
    for (const name of ['made', 'late', 'untied'] as const) {
      const apart = Math.min(left, found[name]);
      left -= apart;
      if (found[name] > apart) counts[name].push({ objectApiName, count: found[name] - apart });
    }
    if (most > left) ofCalls.push({ objectApiName, count: most - left });
  }
  return { ...counts, ...(ofCalls.length > 0 ? { ofCalls } : {}) };
}

/** A read that said nothing, and why. */
function notObserved(
  why: RunOrgReactionSkip,
  reason: string,
  requests = 0,
  window?: RunOrgReaction['window'],
): RunOrgReaction {
  return {
    ...(window ? { window } : {}),
    readAfterMs: 0,
    made: [],
    late: [],
    untied: [],
    handWork: [],
    jobs: [],
    looked: 0,
    notLooked: 0,
    unread: [],
    requests,
    notObserved: why,
    reason,
  };
}

/**
 * Read what the target's automation did because of a run: its window from
 * `inputOf` — what a sweep of it is told, read through the budgeted org —
 * then the Apex jobs its user queued in it, then the listing of a sweep
 * looking at {@link ORG_REACTION_LOOK_BOUND} objects, every request counted
 * against {@link ORG_REACTION_MOST}. Nothing is sent without the run's user,
 * and nothing past the window when the target did not date the run's writes.
 * Never throws.
 *
 * @param org - The run's target, as a sweep reads it (`sweepOrgOf`).
 * @param inputOf - What a sweep of the run is told, built over the org it is
 *   handed: the dates of the run's records are read through it.
 */
export async function observeOrgReaction(
  org: SweepOrg,
  inputOf: (org: SweepOrg, signal: AbortSignal) => Promise<SweepInput>,
  options: ObserveOptions,
): Promise<RunOrgReaction> {
  const stoppedHere = (...read: [requests?: number, window?: RunOrgReaction['window']]) =>
    notObserved('stopped', options.stoppedWords?.() ?? SKIP_WORDS.stopped, ...read);
  if (options.signal?.aborted) return stoppedHere();
  const user =
    options.runUserId !== undefined && SF_ID.test(options.runUserId)
      ? options.runUserId
      : undefined;
  if (user === undefined) return notObserved('noUser', SKIP_WORDS.noUser);
  const most = options.most ?? ORG_REACTION_MOST;
  const now = options.now ?? Date.now;
  const inner = new AbortController();
  let cut = false;
  const stopOnSignal = (): void => inner.abort();
  options.signal?.addEventListener('abort', stopOnSignal, { once: true });
  const budgeted = budgetedOrg(org, most, options.sent, () => {
    cut = true;
    inner.abort();
  });
  const stopped = (): boolean => options.signal?.aborted === true;
  const cutWords = `cut at its budget of ${most} requests`;
  try {
    let input: SweepInput;
    try {
      input = await inputOf(budgeted.org, inner.signal);
    } catch (err: unknown) {
      if (stopped()) return stoppedHere(budgeted.spent());
      return notObserved(
        'failed',
        cut
          ? `${cutWords} before the run's window was read`
          : `the run's window could not be read (${withoutIds(extractErrorMessage(err))})`,
        budgeted.spent(),
      );
    }
    const window = sweepWindowOf(input.writtenBetween);
    if (!window) return notObserved('noWindow', SKIP_WORDS.noWindow, budgeted.spent());
    if (stopped()) return stoppedHere(budgeted.spent(), window);
    const readAfterMs = Math.max(0, now() - Date.parse(input.writtenBetween?.last ?? ''));
    const jobs = cut
      ? { jobs: [], jobsUnread: cutWords }
      : await readJobs(budgeted.org, user, window).catch((err: unknown) => ({
          jobs: [],
          jobsUnread: withoutIds(extractErrorMessage(err)),
        }));
    let listing: ForgeSweepListing;
    try {
      listing = await listSweep(budgeted.org, {
        ...input,
        runUserId: user,
        lookBound: ORG_REACTION_LOOK_BOUND,
        signal: inner.signal,
      });
    } catch (err: unknown) {
      if (stopped()) return stoppedHere(budgeted.spent(), window);
      return {
        ...notObserved(
          'failed',
          `the read failed (${withoutIds(extractErrorMessage(err))})`,
          budgeted.spent(),
          window,
        ),
        ...jobs,
      };
    }
    if (stopped()) return stoppedHere(budgeted.spent(), window);
    if (listing.refusal !== undefined) {
      return {
        ...notObserved(
          'failed',
          'the run could not be told from the rest',
          budgeted.spent(),
          window,
        ),
        ...jobs,
      };
    }
    const overBound = listing.found.filter((found) => found.overBound === true);
    // An object no read by creator and date covers is said apart: counted
    // among what it could not read, it kept the one line of a run that made
    // nothing from ever being printed.
    const undated = listing.unread
      .filter((unread) => unread.undated === true)
      .map(({ objectApiName }) => objectApiName);
    const unread: ForgeSweepUnread[] = [
      ...listing.unread
        .filter((one) => one.undated !== true && !one.reason.includes(CUT_WORDS))
        .map(({ objectApiName, reason }) => ({ objectApiName, reason: withoutIds(reason) })),
      ...overBound.map(({ objectApiName }) => ({
        objectApiName,
        reason: 'More records created by that user in the window than a sweep tells apart.',
      })),
    ];
    return {
      window,
      readAfterMs,
      ...classCounts(listing),
      handWork: listing.handWork.map(({ objectApiName, count, ofCalls }) => ({
        objectApiName,
        count,
        ...(ofCalls ? { ofCalls } : {}),
      })),
      ...jobs,
      looked: listing.looked.length,
      notLooked: listing.notLooked?.length ?? 0,
      unread,
      ...(undated.length > 0 ? { undated } : {}),
      ...(listing.muted ? { muted: listing.muted } : {}),
      requests: budgeted.spent(),
      ...(cut ? { cutAt: most } : {}),
    };
  } catch (err: unknown) {
    return notObserved(
      'failed',
      `the read failed (${withoutIds(extractErrorMessage(err))})`,
      budgeted.spent(),
    );
  } finally {
    options.signal?.removeEventListener('abort', stopOnSignal);
  }
}

/** A read skipped before it began, the run's API requests too close to what the org has left. */
export function orgReactionOverBudget(remaining: number): RunOrgReaction {
  return notObserved(
    'apiBudget',
    `its ${ORG_REACTION_MOST} requests would have taken the run past what the org has left ` +
      `today: the org has ${remaining} requests left today`,
  );
}

/** A read the run did not make: `words` say what stopped the run before it. */
export function orgReactionStopped(words: string): RunOrgReaction {
  return notObserved('stopped', words);
}

/** "70 objects", "1 object". */
function objectsWords(count: number): string {
  return `${count} object${count === 1 ? '' : 's'}`;
}

/**
 * The objects no read by creator and date covers, said once: "ContentDocumentLink
 * not looked at: it keeps no creator or creation date, and its records follow
 * the records they belong to".
 */
function undatedWords(names: readonly string[]): string {
  const one = names.length === 1;
  return (
    `${names.join(', ')} not looked at: ${one ? 'it keeps' : 'they keep'} no creator or ` +
    `creation date, and ${one ? 'its' : 'their'} records follow the records they belong to`
  );
}

/** The child objects past the bound, as both forms of the lines say them. */
function notLookedWords(notLooked: number): string {
  return `${notLooked} child objects not looked at`;
}

/** Records per object, as a sweep's lines name them: "Task: 20, FeedItem: 3". */
function countsWords(counts: readonly ForgeRemovalLeftCount[]): string {
  return counts.map(({ objectApiName, count }) => `${objectApiName}: ${count}`).join(', ');
}

/** The jobs of each type, with how many failed, were aborted, still run, or ended with errors. */
function jobsWords(jobs: readonly RunOrgReactionJobs[], overBound: boolean): string {
  const types = [...new Set(jobs.map((job) => job.jobType))];
  const words = types.map((jobType) => {
    const ofType = jobs.filter((job) => job.jobType === jobType);
    const sum = (pick: (job: RunOrgReactionJobs) => number): number =>
      ofType.reduce((total, job) => total + pick(job), 0);
    const failed = sum((job) => (job.status === 'Failed' ? job.count : 0));
    const aborted = sum((job) => (job.status === 'Aborted' ? job.count : 0));
    const running = sum((job) => (STILL_RUNNING.has(job.status) ? job.count : 0));
    const errors = sum((job) => (job.status === 'Failed' ? 0 : job.errors));
    const said = [
      failed > 0 ? `failed ${failed}` : '',
      aborted > 0 ? `aborted ${aborted}` : '',
      running > 0 ? `still queued or running ${running}` : '',
      errors > 0 ? `${errors} error(s) in jobs that ended` : '',
    ].filter(Boolean);
    return `${jobType}: ${sum((job) => job.count)}${said.length > 0 ? ` (${said.join(', ')})` : ''}`;
  });
  return `${words.join(', ')}${overBound ? ` — ${ORG_REACTION_JOB_ROWS} or more` : ''}`;
}

/** Jobs that had not ended when they were read. */
export function jobsStillRunning(reaction: Pick<RunOrgReaction, 'jobs'>): number {
  return reaction.jobs
    .filter((job) => STILL_RUNNING.has(job.status))
    .reduce((sum, job) => sum + job.count, 0);
}

/**
 * What a run's lines say of the read after it: one line when nothing
 * happened or nothing was read, else a block — what the automation made tied
 * to the run's records, what the run may have written itself, what came late, what that user created tied to
 * nothing, the hand work, the Apex jobs, what of them still runs and what
 * counts it later, the objects looked at and not, and a cut. Counts and
 * object names only.
 *
 * @param later - The command that counts what the jobs still running make,
 *   once they end: the `--sweep-list` of the run's removal.
 */
export function orgReactionLines(reaction: RunOrgReaction, later?: string): string[] {
  if (reaction.notObserved !== undefined) {
    return [`after the run: not observed: ${reaction.reason ?? reaction.notObserved}`];
  }
  const ofCalls = reaction.ofCalls ?? [];
  const quiet =
    reaction.made.length === 0 &&
    reaction.late.length === 0 &&
    reaction.untied.length === 0 &&
    ofCalls.length === 0 &&
    reaction.handWork.length === 0 &&
    reaction.jobs.length === 0 &&
    reaction.jobsUnread === undefined &&
    reaction.unread.length === 0 &&
    reaction.cutAt === undefined;
  const undated = reaction.undated ?? [];
  if (quiet) {
    // One line, which still says what it did not look at: the child objects
    // past its bound, and those no read by creator and date covers.
    const scope = [
      `${objectsWords(reaction.looked)} looked at`,
      ...(reaction.notLooked > 0
        ? [`${notLookedWords(reaction.notLooked)}: --sweep-list looks at up to ${SWEEP_LOOK_BOUND}`]
        : []),
      ...(undated.length > 0 ? [undatedWords(undated)] : []),
    ];
    return [
      "after the run: the target's automation made nothing tied to the run's records, and the " +
        `run's user queued no Apex job in its window (${scope.join('; ')})`,
    ];
  }
  const running = jobsStillRunning(reaction);
  const seconds = Math.max(1, Math.round(reaction.readAfterMs / 1000));
  return [
    `after the run (about ${seconds} s after its last write, as the user it wrote as):`,
    reaction.made.length > 0
      ? `  made by the target's automation, tied to the run's records: ${countsWords(reaction.made)}`
      : `  nothing ${ofCalls.length > 0 ? 'else ' : ''}made by the target's automation tied to the ` +
        "run's records",
    ...(ofCalls.length > 0
      ? [
          '  what the run may have written itself, in a call no answer came for, counted apart: ' +
            countsWords(ofCalls),
        ]
      : []),
    ...(reaction.late.length > 0
      ? [
          "  tied to the run's records, made late or by the org's Automated Process user: " +
            countsWords(reaction.late),
        ]
      : []),
    ...(reaction.untied.length > 0
      ? [
          "  also created by that user in the run's window, tied to nothing of it: " +
            countsWords(reaction.untied),
        ]
      : []),
    ...(reaction.handWork.length > 0
      ? [
          mayBeOfCalls(reaction.handWork)
            ? '  hand work in the window, or what the run wrote in a call no answer came for, ' +
              `counted apart: ${handWorkCounts(reaction.handWork)}`
            : `  hand work in the window, never counted as the run's: ${handWorkCounts(reaction.handWork)}`,
        ]
      : []),
    reaction.jobsUnread !== undefined
      ? `  Apex jobs not read: ${reaction.jobsUnread}`
      : reaction.jobs.length > 0
        ? "  Apex jobs queued by that user in the run's window: " +
          `${jobsWords(reaction.jobs, reaction.jobsOverBound === true)}; Setup > Apex Jobs names them`
        : "  no Apex job queued by that user in the run's window",
    ...(running > 0
      ? [
          `  ${running} job(s) still queued or running: what it makes is not counted here; ` +
            (later !== undefined
              ? `${later} counts it later`
              : "the --sweep-list of the run's removal counts it later"),
        ]
      : []),
    ...(reaction.unread.length > 0
      ? [
          `  could not look at ${reaction.unread.length} object(s): ` +
            reaction.unread.map(({ objectApiName }) => objectApiName).join(', '),
        ]
      : []),
    ...(undated.length > 0 ? [`  ${undatedWords(undated)}`] : []),
    `  looked at ${objectsWords(reaction.looked)}` +
      (reaction.notLooked > 0
        ? `; ${notLookedWords(reaction.notLooked)} (--sweep-list looks at up to ` +
          `${SWEEP_LOOK_BOUND})`
        : ''),
    ...(reaction.cutAt !== undefined
      ? [
          `  cut at its budget of ${reaction.cutAt} requests: what it had not read by then is not ` +
            'counted',
        ]
      : []),
  ];
}

/**
 * The paragraph of `--help` that says the read, the same for the three
 * commands that make it, wrapped as their help is.
 */
export function orgReactionHelp(): string {
  return [
    'After a real run that created or wrote over a record, before its summary:',
    "what the target's automation made tied to the run's records, and the Apex",
    'jobs the user it wrote as queued in its window, counted. It is the read',
    `--sweep-list of the run's removal makes, up to ${ORG_REACTION_LOOK_BOUND} objects and ` +
      `${ORG_REACTION_MOST} requests,`,
    'priced at the gate as its own part (observe) and skipped, never refused, when',
    'only it would take the run past the requests the org has left. Counts and',
    'names of objects only, never a value: on stderr with --json, which gives them',
    'under "orgReaction", as the run\'s audit entry keeps them. It never changes the',
    'exit code.',
  ].join('\n');
}

/**
 * What the audit trail keeps of the read: counts only, with no reason, no
 * name and no id (`AuditOrgReaction`).
 */
export function auditOrgReactionOf(reaction: RunOrgReaction): AuditOrgReaction {
  const counts = (of: readonly ForgeRemovalLeftCount[]) =>
    of.map(({ objectApiName, count }) => ({ objectApiName, count }));
  return {
    made: counts(reaction.made),
    late: counts(reaction.late),
    untied: counts(reaction.untied),
    ...(reaction.ofCalls !== undefined ? { ofCalls: counts(reaction.ofCalls) } : {}),
    jobs: reaction.jobs.map(({ jobType, status, count, errors }) => ({
      jobType,
      status,
      count,
      errors,
    })),
    looked: reaction.looked,
    notLooked: reaction.notLooked,
    ...(reaction.cutAt !== undefined ? { cut: true as const } : {}),
    ...(reaction.notObserved !== undefined ? { notObserved: reaction.notObserved } : {}),
  };
}

/**
 * The words `sandforge audit` adds to a run's line of what its entry keeps
 * of the read after it: " · after: Task: 20 made by automation, 1 Apex job
 * (1 failed)"; nothing for an entry that keeps none.
 */
export function orgReactionAuditWords(reaction: AuditOrgReaction | undefined): string {
  if (!reaction) return '';
  if (reaction.notObserved !== undefined) return ' · after: not observed';
  const made = Array.isArray(reaction.made) ? reaction.made : [];
  const ofCalls = Array.isArray(reaction.ofCalls) ? reaction.ofCalls : [];
  const jobs = Array.isArray(reaction.jobs) ? reaction.jobs : [];
  const count = jobs.reduce((sum, job) => sum + job.count, 0);
  const failed = jobs.reduce((sum, job) => sum + (job.status === 'Failed' ? job.count : 0), 0);
  return (
    ' · after: ' +
    (made.length > 0 ? `${countsWords(made)} made by automation` : 'nothing made by automation') +
    (ofCalls.length > 0
      ? `, ${countsWords(ofCalls)} perhaps written by the run in an unanswered call`
      : '') +
    (count > 0 ? `, ${count} Apex job(s)${failed > 0 ? ` (${failed} failed)` : ''}` : '') +
    (reaction.cut === true ? ', cut at its budget' : '')
  );
}
