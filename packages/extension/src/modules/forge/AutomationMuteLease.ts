/**
 * Muting the target's automation for a run, as a lease on the org's own
 * bypass.
 *
 * Every run's automation report reads the custom permissions the target's
 * flows, processes and workflow rules test to stay quiet, and the smallest
 * permission set holding each, and said "bypass: assign … to the user the run
 * writes as": shown, never run. Asked to mute, a run runs it, for its own
 * duration: it assigns the user it writes as the sets that user lacks, and
 * takes back, as it ends, the assignments it made. Nothing is deactivated, no
 * other user is touched, and a production org is refused whatever its
 * setting says.
 *
 * Two runs of one machine may write to one org as one user at once, and need
 * the same set: the trap org's bypass lease (`scripts/trap-bypass.mjs`) lost
 * a run its bypass when another, ending, gave the set back by assignee. So a
 * lease is journaled on this machine before anything is assigned — per org
 * and user, the run, its process, when it ends, and the assignments it
 * created — and a lease that ends removes only the assignments it created,
 * and none another live lease of this machine needs: those pass to that
 * lease, which removes them as it ends. A lease past its end, whose process
 * is gone, or that never finished assigning its sets, holds nothing, and is
 * released by the next run that takes one: a machine that died under a run
 * leaves the assignments to that, or to `sandforge audit --left
 * --release-mute`, which releases such leases by the same rules once asked
 * ({@link releaseEndedMutes}). A release its process could not finish —
 * the journal not written, or locked by another — that process tries again
 * while it runs: its lease, still named, holds for the runs of other
 * processes until then.
 *
 * The journal of an org's user is one file in `.sandforge/mute-leases` of the
 * home directory, whatever `SANDFORGE_JOURNAL_DIR` says, as the checkpoint
 * locks are: two journals of one user would let one run take back what the
 * other counts on. It is changed under a lock of its own, written whole
 * through a file beside it renamed over it.
 */

import { randomUUID } from 'node:crypto';
import { hostname, homedir, uptime } from 'node:os';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as z from 'zod';
import type { Connection } from 'jsforce';
import {
  alsoLiftedWords,
  liftsUnreadWords,
  mutedAutomationOf,
  mutedEntryWords,
  mutePermissionsOf,
  mutePlanOf,
  recordWriteHeaders,
  stillRunsWords,
  type ForgeAutomationWrite,
  type ForgeTargetAutomation,
  type MutedAutomation,
  type MutedAutomationAlsoLifted,
  type MutePlan,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { RunRequestParts } from './ForgeRunGate.js';
import {
  IDENTITY_REQUESTS,
  isProductionTarget,
  typeTarget,
  type TypedTarget,
} from '../../core/precheck/orgKindLive.js';
import {
  linkedLockKind,
  lockHolderShape,
  type LockFileHead,
  type LockSelf,
} from '../checkpoint/linkedLock.js';
import {
  THIS_HOST,
  WRITER_QUIET_MS,
  processRunning,
  type RunWriterChecks,
} from '../sync/runWriter.js';

// ─── The org ─────────────────────────────────────────────────────────────────

/** What one write of a record answered: its id, or the errors the org refused it with. */
export interface MuteSaveResult {
  id?: string;
  success: boolean;
  errors?: Array<{ statusCode?: string; errorCode?: string; message?: string }>;
}

/**
 * What a lease reads and writes of the target, as a jsforce connection gives
 * it ({@link muteOrgOf}): what org it is, a query, the user the connection
 * is, and the inserts and deletes of `PermissionSetAssignment`.
 */
export interface MuteOrg {
  /** What the org says it is, read live (`typeTarget`): a production org is refused. */
  typeOrg: () => Promise<TypedTarget>;
  query: (soql: string) => Promise<{ records: Array<Record<string, unknown>> }>;
  identity: () => Promise<{ user_id: string; organization_id: string }>;
  createAssignment: (record: {
    AssigneeId: string;
    PermissionSetId: string;
  }) => Promise<MuteSaveResult>;
  deleteAssignment: (id: string) => Promise<MuteSaveResult>;
}

/** An error the org answered a write with, as a save result says it. */
function refusedSave(err: unknown): MuteSaveResult {
  const coded = err as { errorCode?: unknown; name?: unknown } | undefined;
  const code =
    typeof coded?.errorCode === 'string'
      ? coded.errorCode
      : typeof coded?.name === 'string'
        ? coded.name
        : undefined;
  return {
    success: false,
    errors: [{ ...(code ? { statusCode: code } : {}), message: extractErrorMessage(err) }],
  };
}

/** One save result of what jsforce answers, which may be a list of one. */
function oneResult(answer: unknown): MuteSaveResult {
  const result = (Array.isArray(answer) ? answer[0] : answer) as MuteSaveResult | undefined;
  return result ?? { success: false, errors: [{ message: 'the org answered nothing' }] };
}

/** The lease's view of a jsforce connection to the target. */
export function muteOrgOf(conn: Pick<Connection, 'query' | 'identity' | 'sobject'>): MuteOrg {
  return {
    typeOrg: () => typeTarget(conn),
    query: async (soql) => {
      const answer = await conn.query<Record<string, unknown>>(soql);
      return { records: answer.records };
    },
    identity: async () => {
      const identity = await conn.identity();
      return { user_id: identity.user_id, organization_id: identity.organization_id };
    },
    createAssignment: async (record) =>
      conn
        .sobject('PermissionSetAssignment')
        .create(record, { headers: recordWriteHeaders() })
        .then(oneResult, refusedSave),
    deleteAssignment: async (id) =>
      conn.sobject('PermissionSetAssignment').destroy(id).then(oneResult, refusedSave),
  };
}

// ─── Refusals ────────────────────────────────────────────────────────────────

/**
 * Why a run was not muted, and wrote nothing: `MUTE_PRODUCTION`, the target
 * is a production org; `MUTE_NO_RIGHT`, the user the run writes as cannot
 * assign permission sets, or the org would not say — nothing assigned for
 * either; `MUTE_FAILED`, a set could not be found, assigned, journaled or
 * read back — what it had assigned taken back, and what the org would not
 * take back said.
 */
export type MuteRefusalCode = 'MUTE_PRODUCTION' | 'MUTE_NO_RIGHT' | 'MUTE_FAILED';

/** A mute refused, in words, with its code. */
export interface MuteRefusal {
  code: MuteRefusalCode;
  message: string;
}

/**
 * Raised when a run asked to mute could not be: what it had assigned was
 * taken back, or its message says what the org kept, and the run writes
 * nothing — it was asked to run with the target's automation quiet, and
 * would not be.
 */
export class MuteRefusedError extends Error {
  constructor(readonly refusal: MuteRefusal) {
    super(refusal.message);
    this.name = 'MuteRefusedError';
  }

  get code(): MuteRefusalCode {
    return this.refusal.code;
  }
}

/** Whether `error` is a refused mute, by its name as well as its class, as a gate stop is told. */
export function isMuteRefusedError(error: unknown): error is MuteRefusedError {
  return (
    error instanceof MuteRefusedError ||
    (error instanceof Error && error.name === 'MuteRefusedError' && 'refusal' in error)
  );
}

// ─── The journal ─────────────────────────────────────────────────────────────

/** How long a lease holds unless renewed: past it, the next run that takes one releases it. */
export const MUTE_LEASE_MINUTES = 60;

/** How often a held lease pushes its end back while its run goes on. */
export const MUTE_RENEW_EVERY_MS = 5 * 60_000;

/** How often a release its process could not finish is tried again, while that process runs. */
export const MUTE_RETRY_EVERY_MS = 30_000;

/** How long a run waits for another to be done with the journal before it gives up. */
const JOURNAL_WAIT_MS = 60_000;

/** Between two tries at the journal's lock. */
const JOURNAL_RETRY_MS = 200;

/** What a folder of the journals is made with: its owner alone lists it. */
const JOURNAL_DIR_MODE = 0o700;

/** What a journal is made with: its owner alone reads it. */
const JOURNAL_FILE_MODE = 0o600;

/** An org's or a record's id, 15 or 18 letters and digits. */
const SF_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

const sfIdSchema = z.string().regex(SF_ID);

/** An assignment a lease created, which it takes back as it ends. */
const createdSchema = z.object({
  id: sfIdSchema,
  permissionSetId: sfIdSchema,
  permissionSet: z.string().min(1).max(255),
});

/** One run's lease, as the journal keeps it. */
const leaseSchema = z.object({
  runId: z.string().min(1).max(255),
  host: z.string().min(1).max(255),
  pid: z.number().int().nonnegative(),
  /** When the lease's process started, by its machine's clock. */
  hostStartedAt: z.iso.datetime({ offset: true }),
  acquiredAt: z.iso.datetime({ offset: true }),
  /** Past it the lease holds nothing, whatever its process does. */
  endsAt: z.iso.datetime({ offset: true }),
  /** The permission sets the run needs held, by id: another lease ending keeps them for it. */
  needs: z.array(sfIdSchema),
  /**
   * The sets the lease was assigning when the journal was last written, by
   * id: a process that died between an assignment and its line leaves it
   * here, and the release looks it up.
   */
  assigning: z.array(sfIdSchema),
  created: z.array(createdSchema),
});

const journalSchema = z.object({
  version: z.literal(1),
  organizationId: sfIdSchema,
  userId: sfIdSchema,
  leases: z.array(leaseSchema),
});

type Lease = z.infer<typeof leaseSchema>;
type Journal = z.infer<typeof journalSchema>;
type Created = z.infer<typeof createdSchema>;

/** The journal lock's file: who holds it, read back by its own schema. */
const journalLockSchema = z.object(lockHolderShape);
const journalLocks = linkedLockKind((content) => {
  const parsed = journalLockSchema.safeParse(content);
  return parsed.success ? parsed.data : undefined;
});

/**
 * The folder the journals are in when nothing names another: one place per
 * user of the machine, `.sandforge/mute-leases` of the home directory, unless
 * `SANDFORGE_MUTE_LEASES_DIR` names another — a test's, or a job that runs
 * under a home of its own and wants its leases kept elsewhere. Every run of
 * the user that may write to the same org must name the same one.
 */
export function defaultMuteLeasesDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const named = env['SANDFORGE_MUTE_LEASES_DIR'];
  return named !== undefined && named.trim() !== ''
    ? named
    : join(home, '.sandforge', 'mute-leases');
}

/** The journal of one org's user. */
export function muteJournalFileOf(dir: string, organizationId: string, userId: string): string {
  if (!SF_ID.test(organizationId) || !SF_ID.test(userId)) {
    throw new Error('A mute lease is journaled under an org id and a user id.');
  }
  return join(dir, `${organizationId.slice(0, 15)}-${userId.slice(0, 15)}.json`);
}

/** Who takes leases, and how a lease is told alive from gone. */
export interface MuteLeaseOptions {
  /** The journals' folder: {@link defaultMuteLeasesDir} when not told. */
  dir?: string;
  /** This process, as its leases name it. */
  self?: LockSelf;
  checks?: RunWriterChecks;
  /** How long a lease holds before it is renewed: {@link MUTE_LEASE_MINUTES}. */
  minutes?: number;
  /** How often a held lease is renewed: {@link MUTE_RENEW_EVERY_MS}; 0 never. */
  renewEveryMs?: number;
  /** How often a release this process could not finish is tried again: {@link MUTE_RETRY_EVERY_MS}. */
  retryEveryMs?: number;
}

/** This process. */
const THIS_PROCESS: LockSelf = {
  host: hostname(),
  pid: THIS_HOST.pid,
  startedAt: THIS_HOST.startedAt,
};

/** How far two readings of when a process started may differ: the clocks they are read from. */
const STARTED_LEEWAY_MS = 60_000;

/** The leases this process holds, by the token each was given: another of its own process is believed only while listed. */
const heldHere = new Set<string>();

/** A lease's key among those this process holds. */
function heldKey(file: string, runId: string, acquiredAt: string): string {
  return `${file}\n${runId}\n${acquiredAt}`;
}

/**
 * Whether a lease holds: before its end, its sets all assigned, and its
 * process at work. A lease of this process holds while it is listed among
 * those it holds; one of another process of this machine while that process
 * runs and started after the machine did; one of another machine sharing the
 * home folder cannot be asked, and holds until its end.
 */
function isLive(lease: Lease, file: string, self: LockSelf, checks: RunWriterChecks = {}): boolean {
  const now = checks.now?.() ?? Date.now();
  if (!(Date.parse(lease.endsAt) > now)) return false;
  // A lease is taken under the journal's lock, and the line it leaves once
  // its sets are assigned names none it is assigning: one that still names
  // some never finished. Its process died, or its run was refused, wrote
  // nothing, and could not write the journal as it took back what it had
  // assigned. Taken for a run under way while its window stayed open, such a
  // lease kept what a run of another process had assigned: that run, ending,
  // left its sets assigned for it rather than take them back.
  if (lease.assigning.length > 0) return false;
  if (lease.host !== self.host) return true;
  if (lease.pid === self.pid && lease.hostStartedAt === self.startedAt) {
    return heldHere.has(heldKey(file, lease.runId, lease.acquiredAt));
  }
  const booted = checks.bootedAt?.() ?? Date.now() - uptime() * 1000;
  const started = Date.parse(lease.hostStartedAt);
  if (Number.isFinite(started) && started < booted - STARTED_LEEWAY_MS) return false;
  return (checks.isAlive ?? processRunning)(lease.pid);
}

/** A lease of an org, as {@link peekMuteLeases} reads it. */
export interface MuteLeasePeeked {
  runId: string;
  acquiredAt: string;
  /**
   * The user it muted the org as, by id: what tells the leases a session may
   * release from another user's. Kept on this machine, never printed.
   */
  userId: string;
  /** The permission set assignments it made, by id: what its release takes back. */
  created: string[];
  /** The permission sets of those assignments, by name, in the same order. */
  sets: string[];
  /**
   * Whether it names a set it was assigning when its journal was last
   * written: its release looks that set up by user and set.
   */
  assigning: boolean;
  /** Whether it holds now: a run of it mutes the org's automation. */
  live: boolean;
}

/**
 * The leases the journals in `dir` keep of the org `organizationId`, every
 * user's: read, and nothing more — no lock taken, nothing renamed. A journal
 * that does not read, which acquiring would set aside, is named in `unread`
 * by why, in a word, and the others are read. What this machine left in the
 * org lists from it the assignments a run made and no release took back
 * (`orgInventory.ts`).
 */
export async function peekMuteLeases(
  dir: string,
  organizationId: string,
  options: Pick<MuteLeaseOptions, 'self' | 'checks'> = {},
): Promise<{ leases: MuteLeasePeeked[]; unread: string[] }> {
  const found: { leases: MuteLeasePeeked[]; unread: string[] } = { leases: [], unread: [] };
  if (!SF_ID.test(organizationId)) return found;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return found;
    throw err;
  }
  const prefix = `${organizationId.slice(0, 15)}-`;
  const self = options.self ?? THIS_PROCESS;
  for (const name of names.sort()) {
    if (!name.startsWith(prefix) || !/^[A-Za-z0-9]{15}-[A-Za-z0-9]{15}\.json$/.test(name)) continue;
    const file = join(dir, name);
    let journal: Journal;
    try {
      journal = journalSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      found.unread.push(typeof code === 'string' ? code : 'does not parse');
      continue;
    }
    for (const lease of journal.leases) {
      found.leases.push({
        runId: lease.runId,
        acquiredAt: lease.acquiredAt,
        userId: journal.userId,
        created: lease.created.map((one) => one.id),
        sets: setNames(lease.created),
        assigning: lease.assigning.length > 0,
        live: isLive(lease, file, self, options.checks),
      });
    }
  }
  return found;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * A journal's file is named by the start of the org's id and of the user's
 * (`muteJournalFileOf`), and what a run says goes to its output and to a
 * pipeline's log: a message names the journal's folder, never its file. Run
 * for real, a run refused for a journal another process held printed its
 * path, both ids in its name; so did the error of a journal it could not
 * read, which a run's end said again as what it could not take back.
 */

/** A journal of `file` that could not be `done`, said by its folder and what to do. */
function journalFailed(file: string, done: string, err: unknown): Error {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return new Error(
    `The journal of the mute leases in ${dirname(file)} could not be ${done}` +
      `${typeof code === 'string' ? ` (${code})` : ''}: the user SandForge runs as must read ` +
      'and write that folder, or SANDFORGE_MUTE_LEASES_DIR name another, the same for every ' +
      'run that mutes the org.',
  );
}

/** The process that holds a journal's lock, as a refusal names it. */
interface JournalLockHolder {
  pid: number;
  host: string;
  /** Whether that process is of this machine, where whether it runs can be asked. */
  here: boolean;
  /** A day after the lock was taken: past it, the lock holds nothing, whatever its process does. */
  until: string;
}

/** The holder of the lock `head` names, as `self` reads it. */
function journalLockHolderOf(head: LockFileHead, self: LockSelf): JournalLockHolder {
  const taken = Date.parse(head.acquiredAt);
  return {
    pid: head.pid,
    host: head.host,
    here: head.host === self.host,
    until: new Date((Number.isFinite(taken) ? taken : Date.now()) + WRITER_QUIET_MS).toISOString(),
  };
}

/*
 * A run locks the journal for the moment it takes, renews or ends its
 * lease. A lock its process could not remove — a folder turned read only —
 * holds as long as that process runs, up to a day: the refusal said "Run
 * again once that run ends", of a run that had ended, its window open.
 */

/** How long a lock that stayed held may hold, in words. */
function lockHoldsWords(holder: JournalLockHolder): string {
  return (
    'A run locks it only while it takes, renews or ends a lease of the same org and user, but ' +
    (holder.here
      ? 'a lock its process could not remove holds until that process has ended, ' +
        `${holder.until} at the latest.`
      : `a lock a process of another machine could not remove holds until ${holder.until}.`)
  );
}

/** What a lock held as a lease is taken left undone, and what to do. */
function heldOffAcquiring(holder: JournalLockHolder): string {
  return (
    `nothing was assigned. ${lockHoldsWords(holder)} Run again in a moment, or end process ` +
    `${holder.pid} and run again should none of its runs be muting this org.`
  );
}

/**
 * Change the journal `file` under its lock: read it — none yet is an empty
 * one —, hand it to `change`, and write what it gives back whole.
 *
 * @param heldOff - What a lock another process kept for a minute left
 *   undone, and what to do, as the refusal says it: as a lease is taken,
 *   nothing was assigned and the run is to be run again.
 * @param waitMs - How long another process's lock is waited for: a minute,
 *   but for a release tried again, which tries once and comes back.
 */
async function withJournal<T>(
  file: string,
  ids: { organizationId: string; userId: string },
  options: MuteLeaseOptions,
  change: (journal: Journal, save: (journal: Journal) => Promise<void>) => Promise<T>,
  heldOff: (holder: JournalLockHolder) => string = heldOffAcquiring,
  waitMs: number = JOURNAL_WAIT_MS,
): Promise<T> {
  const self = options.self ?? THIS_PROCESS;
  const lockOptions = { self, ...(options.checks ? { checks: options.checks } : {}) };
  const deadline = Date.now() + waitMs;
  await mkdir(dirname(file), { recursive: true, mode: JOURNAL_DIR_MODE }).catch((err: unknown) => {
    throw journalFailed(file, 'made', err);
  });
  for (;;) {
    let taken: ReturnType<typeof journalLocks.acquire>;
    try {
      taken = journalLocks.acquire(`${file}.lock`, (head) => head, lockOptions);
    } catch (err: unknown) {
      throw journalFailed(file, 'locked', err);
    }
    if ('lock' in taken) {
      try {
        const journal = await readJournal(file, ids).catch((err: unknown) => {
          throw journalFailed(file, 'read', err);
        });
        const save = async (next: Journal): Promise<void> => {
          const temp = `${file}.${process.pid}-${randomUUID()}.tmp`;
          try {
            await writeFile(temp, JSON.stringify(next, null, 2), {
              encoding: 'utf8',
              mode: JOURNAL_FILE_MODE,
            });
            await rename(temp, file);
          } catch (err: unknown) {
            throw journalFailed(file, 'written', err);
          }
        };
        return await change(journal, save);
      } finally {
        taken.lock.release();
      }
    }
    if (Date.now() > deadline) {
      const holder = journalLockHolderOf(taken.busy, self);
      throw new MuteRefusedError({
        code: 'MUTE_FAILED',
        message:
          `The journal of the mute leases in ${dirname(file)} stayed locked for a minute by ` +
          `process ${holder.pid} on ${holder.host}: ${heldOff(holder)}`,
      });
    }
    await sleep(JOURNAL_RETRY_MS);
  }
}

/** The journal as it is on disk; an empty one when there is none, or when it does not parse. */
async function readJournal(
  file: string,
  ids: { organizationId: string; userId: string },
): Promise<Journal> {
  const empty: Journal = { version: 1, ...ids, leases: [] };
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return empty;
    throw err;
  }
  try {
    const parsed = journalSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // Not JSON: read as an empty journal below.
  }
  // A journal that does not parse names no lease: its assignments, if any,
  // are an admin's to look at. It is kept aside rather than written over.
  await rename(file, `${file}.${Date.now()}.unreadable`).catch(() => undefined);
  return empty;
}

// ─── Releasing ───────────────────────────────────────────────────────────────

/** Errors a delete of an assignment answers when the assignment is gone already. */
const GONE = new Set(['ENTITY_IS_DELETED', 'INVALID_CROSS_REFERENCE_KEY', 'NOT_FOUND']);

/** What releasing one lease did. */
interface Released {
  removed: Created[];
  /** Passed to another live lease that needs them. */
  passed: Created[];
  /** Left in the org: the delete was refused. */
  left: Array<Created & { why: string }>;
  /** Of `removed`, those found by user and set, not journaled by id: a dead process was assigning them. */
  found: Created[];
  /**
   * Why the set it was assigning could not be looked up by user and set: the
   * lease stays, past its end and still naming that set, for the next try.
   */
  unlooked?: string;
}

/**
 * Release `lease` in `journal`: each assignment it created another live lease
 * needs passes to that lease; every other is deleted. The set it was
 * assigning when its process died is looked up by user and set, and taken as
 * its own when the user holds it and no other lease created it: the run read
 * the user without it before it journaled the set. No field of an assignment
 * read so far tells the run's from one an admin made that user since, which
 * goes with it: what is taken so is said (`found`). The lease goes from the
 * journal, unless an assignment could not be deleted, or the set it was
 * assigning could not be looked up: it stays, past its end, for the next run
 * to try again. A look-up the org refused was read as finding nothing, and
 * the lease went from the journal with the assignment still in the org,
 * which nothing named any more.
 */
async function releaseLease(
  org: MuteOrg,
  journal: Journal,
  lease: Lease,
  live: (other: Lease) => boolean,
): Promise<Released> {
  const others = journal.leases.filter((other) => other !== lease && live(other));
  const created = [...lease.created];
  const foundIds = new Set<string>();
  // A run assigns its sets one after the other, and journals each once the
  // org has answered it: the first it names as assigning is the one its
  // process may have died assigning, and those after it were never asked of
  // the org. Each was looked up all the same, and an admin's assignment of a
  // set the run never got to went as the run's.
  const inFlight = lease.assigning[0];
  let unlooked: string | undefined;
  if (inFlight !== undefined) {
    const ownedElsewhere = new Set(
      journal.leases.flatMap((other) => (other === lease ? [] : other.created.map((c) => c.id))),
    );
    const found = await org
      .query(
        'SELECT Id, PermissionSetId, PermissionSet.Name FROM PermissionSetAssignment ' +
          `WHERE AssigneeId = '${journal.userId}' AND PermissionSetId IN ('${inFlight}')`,
      )
      .then((answer) => answer.records)
      .catch((err: unknown) => {
        unlooked = extractErrorMessage(err);
        return [];
      });
    for (const row of found) {
      const id = typeof row['Id'] === 'string' ? row['Id'] : undefined;
      const setId = typeof row['PermissionSetId'] === 'string' ? row['PermissionSetId'] : undefined;
      if (!id || !setId || ownedElsewhere.has(id) || created.some((c) => c.id === id)) continue;
      const set = row['PermissionSet'] as { Name?: unknown } | undefined;
      created.push({
        id,
        permissionSetId: setId,
        permissionSet: typeof set?.Name === 'string' ? set.Name : setId,
      });
      foundIds.add(id);
    }
  }
  const released: Released = {
    removed: [],
    passed: [],
    left: [],
    found: [],
    ...(unlooked !== undefined ? { unlooked } : {}),
  };
  for (const assignment of created) {
    const taker = others.find((other) => other.needs.includes(assignment.permissionSetId));
    if (taker) {
      if (!taker.created.some((c) => c.id === assignment.id)) taker.created.push(assignment);
      released.passed.push(assignment);
      continue;
    }
    const answer = await org.deleteAssignment(assignment.id);
    const code = answer.errors?.[0]?.statusCode ?? answer.errors?.[0]?.errorCode;
    if (answer.success || (code !== undefined && GONE.has(code))) {
      released.removed.push(assignment);
      if (foundIds.has(assignment.id)) released.found.push(assignment);
    } else {
      released.left.push({
        ...assignment,
        why: answer.errors?.[0]?.message ?? code ?? 'the org refused the delete',
      });
    }
  }
  const at = journal.leases.indexOf(lease);
  if (released.left.length === 0 && unlooked === undefined) {
    journal.leases.splice(at, 1);
  } else {
    journal.leases[at] = {
      ...lease,
      endsAt: new Date(0).toISOString(),
      needs: [],
      assigning: unlooked !== undefined ? lease.assigning : [],
      created: released.left.map(({ id, permissionSetId, permissionSet }) => ({
        id,
        permissionSetId,
        permissionSet,
      })),
    };
  }
  return released;
}

/** The permission sets of `list`, by name. */
function setNames(list: readonly Created[]): string[] {
  return list.map((c) => c.permissionSet);
}

/**
 * What a release did with what its lease held, in words: taken back, kept
 * for another run that needs it, or left in the org with the org's reason;
 * none when it held nothing.
 *
 * @param journaled - Whether the journal kept the release. One that could not
 *   be written keeps nothing of it: what was to pass to another run's lease
 *   stays this one's, and what the org kept waits for the lease's release
 *   ({@link stillNamedWords}).
 */
function takenBackWords(released: Released, journaled: boolean): string[] {
  const names = (list: readonly Created[]): string => setNames(list).join(', ');
  const words: string[] = [];
  if (released.removed.length > 0) {
    words.push(`What this run had assigned was taken back: ${names(released.removed)}.`);
  }
  if (released.passed.length > 0) {
    words.push(
      `${names(released.passed)} stays assigned for another run that mutes this org as the ` +
        `same user${journaled ? ', which takes it back as it ends' : ''}.`,
    );
  }
  if (released.left.length > 0) {
    words.push(
      `${released.left.map((l) => `${l.permissionSet} (${l.why})`).join(', ')} could not be ` +
        `taken back${journaled ? ': the next run that mutes this org takes it back' : ''}.`,
    );
  }
  return words;
}

/** What the line of a journal not written holds for the runs of other processes: the sets its lease needs, until its end. */
interface StillHeld {
  sets: string[];
  until: string;
}

/**
 * Who releases a lease the journal still names, its write having failed, in
 * words. A folder turned read only keeps the journal's lock too, which holds
 * for the runs of other processes while this one runs: this process tries
 * again while it runs and releases the lease once the journal can be
 * written, a run of another process at the latest once this one ended. Run
 * from a window, the lease of a refused run stayed alive for a run of the
 * command line, which left what the org kept where it was: the words said the
 * next run took it back.
 *
 * @param pid - This process, as the words name it.
 * @param held - What the line still holds for the runs of other processes,
 *   when it holds: one of a lease whose sets were all assigned, before its
 *   end ({@link isLive}).
 */
function stillNamedWords(pid: number, held?: StillHeld): string {
  return (
    "The journal still names this run's lease: this process tries again while it runs, and " +
    'releases the lease once the journal can be written; the next run that mutes this org ' +
    `from another process releases it at the latest once process ${pid} has ended.` +
    (held
      ? ` Until it is released, and before ${held.until}, a run of another process that ends ` +
        `may leave what it holds of ${held.sets.join(', ')} assigned for that lease, which the ` +
        'release takes back.'
      : '')
  );
}

/**
 * What a run took back as it took its lease, of a run whose process ended as
 * it assigned them, after the sets' names: found by user and set, an admin's
 * assignment of the same set to the same user would have gone with them.
 * `sandforge audit --left --release-mute` says it of what it took back so.
 */
export function foundWords(names: readonly string[]): string {
  const it = names.length === 1 ? 'it' : 'them';
  return (
    `found assigned to the user the run writes as for a run whose process ended as it ` +
    `assigned ${it}; found by user and set, not by id: had an admin assigned ${it} to that ` +
    `user since, theirs went with ${it}`
  );
}

/**
 * Release every lease of `journal` that no longer holds: past its end, its
 * process gone, or its sets never all assigned.
 *
 * @param done - Told what the release of each lease did, as it is done.
 * @param keep - A lease that no longer holds and is to stay all the same:
 *   one a release on demand did not say before its question.
 * @returns What was taken back as found by user and set, not by id.
 */
async function releaseStale(
  org: MuteOrg,
  journal: Journal,
  live: (lease: Lease) => boolean,
  done?: (lease: Lease, released: Released) => void,
  keep?: (lease: Lease) => boolean,
): Promise<Created[]> {
  const found: Created[] = [];
  for (const lease of [...journal.leases]) {
    if (live(lease) || keep?.(lease) === true) continue;
    const released = await releaseLease(org, journal, lease, live);
    done?.(lease, released);
    found.push(...released.found);
  }
  return found;
}

// ─── Releasing on demand ─────────────────────────────────────────────────────

/** What releasing one lease that no longer held did, by the names of its sets ({@link releaseEndedMutes}). */
export interface EndedMuteReleased {
  runId: string;
  acquiredAt: string;
  /** Deleted, or found gone. */
  takenBack: string[];
  /** Left assigned for a lease that holds and needs them: that lease takes them back as its run ends. */
  passed: string[];
  /**
   * Left in the org, with the org's reason: the lease stays in the journal,
   * past its end, for the next try. The set it was assigning, when the org
   * would not look it up, has no name to give.
   */
  notTakenBack: Array<{ permissionSet?: string; why: string }>;
  /** Of `takenBack`, those found by user and set: its process ended as it assigned them. */
  found: string[];
}

/** What {@link releaseEndedMutes} did, or why it did nothing. */
export type EndedMutesAnswer =
  | { refused: MuteRefusal }
  | {
      released: EndedMuteReleased[];
      /** The leases that hold, never touched: their runs mute the org now. */
      kept: Array<{ runId: string; acquiredAt: string }>;
      /**
       * Leases that no longer hold, of a user the session does not sign in
       * as: never released from it, the org's answers to it being another
       * user's sight of them.
       */
      otherUser: Array<{ runId: string; acquiredAt: string }>;
      /** Leases that ended once those to release were said, and were not said: left for the next time. */
      endedSince: Array<{ runId: string; acquiredAt: string }>;
      /** The journals it could not use, each in words that name its folder; the others were released. */
      failed: string[];
    };

/** A lease as a release on demand says it before its question, and is handed it back. */
export interface MuteLeaseNamed {
  runId: string;
  acquiredAt: string;
}

/**
 * Why the assignments the ended mutes of `organizationId` left are not taken
 * back from `org`, or nothing: a production org, where no mute assigns
 * anything; an org that does not say what it is, which cannot be told from
 * one; an org that answers as another than the one the journals name. Asked
 * before anything is read of the journals, and before a command asks its
 * question: what it would refuse is said, not asked about.
 */
export async function endedMutesRefusal(
  org: Pick<MuteOrg, 'typeOrg'>,
  organizationId: string,
): Promise<MuteRefusal | undefined> {
  let typed: TypedTarget;
  try {
    typed = await org.typeOrg();
  } catch (err: unknown) {
    return {
      code: 'MUTE_PRODUCTION',
      message:
        `The org did not say what org it is (${extractErrorMessage(err)}), and no assignment ` +
        'of a mute is taken back from an org that cannot be told from a production one. ' +
        'Nothing was deleted.',
    };
  }
  if (isProductionTarget(typed)) {
    return {
      code: 'MUTE_PRODUCTION',
      message:
        'The org is a production org: SandForge mutes no automation there, and takes back ' +
        'nothing from it, whatever a journal names. Nothing was deleted.',
    };
  }
  if (!SF_ID.test(organizationId) || typed.id.slice(0, 15) !== organizationId.slice(0, 15)) {
    return {
      code: 'MUTE_FAILED',
      message:
        'The org answers as another org than the one whose mutes were asked for: its session ' +
        'may be of a sandbox refreshed since. Nothing was deleted.',
    };
  }
  return undefined;
}

/**
 * Release, on demand, every lease the journals in `options.dir` keep of the
 * org `organizationId` that no longer holds — past its end, its process gone,
 * or its sets never all assigned —, as the next run that mutes the org as the
 * same user would ({@link releaseStale}): each assignment such a lease created
 * goes, but those a lease that holds needs, which pass to that lease; a lease
 * that holds is never touched. What `sandforge audit --left --release-mute`
 * runs, once its question is answered: the assignments a run killed under its
 * mute left had no other way out, and the user kept the bypass until a run
 * muted the org again as them.
 *
 * Refused, nothing read of the journals nor deleted, as
 * {@link endedMutesRefusal} refuses, and when the org will not say who the
 * session signs in as. Only the journal of that user is released: the
 * session of one user deleted another's assignments, and read a look-up of
 * them it may not see as one that found nothing. A journal that does not
 * read is named and left as it is, where a lease taken would set it aside.
 *
 * @param options.announced - The leases said before the question: one that
 *   ended since, and was not said, stays. A run that died while the question
 *   waited had its bypass taken back unsaid, under a line that said it was
 *   never touched.
 */
export async function releaseEndedMutes(
  org: MuteOrg,
  organizationId: string,
  options: Pick<MuteLeaseOptions, 'dir' | 'self' | 'checks'> & {
    announced?: readonly MuteLeaseNamed[];
  } = {},
): Promise<EndedMutesAnswer> {
  const refusal = await endedMutesRefusal(org, organizationId);
  if (refusal !== undefined) return { refused: refusal };
  let userId: string;
  try {
    userId = (await org.identity()).user_id;
  } catch (err: unknown) {
    return {
      refused: {
        code: 'MUTE_FAILED',
        message:
          `The org would not say which user the session signs in as (${extractErrorMessage(err)}): ` +
          "a mute's assignments are taken back from the session of its own user. Nothing was deleted.",
      },
    };
  }
  const dir = options.dir ?? defaultMuteLeasesDir();
  const self = options.self ?? THIS_PROCESS;
  const named = ({ runId, acquiredAt }: Lease): MuteLeaseNamed => ({ runId, acquiredAt });
  /** Whether the lease holds something to take back: an assignment, or a set it was assigning. */
  const holds = (lease: Lease): boolean => lease.created.length > 0 || lease.assigning.length > 0;
  /** A lease that holds something and was not said before the question. */
  const unsaid = (lease: Lease): boolean =>
    options.announced !== undefined &&
    holds(lease) &&
    !options.announced.some(
      (said) => said.runId === lease.runId && said.acquiredAt === lease.acquiredAt,
    );
  const answer = {
    released: [] as EndedMuteReleased[],
    kept: [] as MuteLeaseNamed[],
    otherUser: [] as MuteLeaseNamed[],
    endedSince: [] as MuteLeaseNamed[],
    failed: [] as string[],
  };
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return answer;
    return { ...answer, failed: [journalFailed(join(dir, 'journal'), 'listed', err).message] };
  }
  const prefix = `${organizationId.slice(0, 15)}-`;
  for (const name of names.sort()) {
    if (!name.startsWith(prefix) || !JOURNAL_NAME.test(name)) continue;
    const file = join(dir, name);
    const live = (lease: Lease): boolean => isLive(lease, file, self, options.checks);
    // Read first as a peek reads it: a journal that does not parse is named
    // and left where it is, where taking it under its lock sets it aside.
    let read: Journal;
    try {
      read = journalSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      answer.failed.push(
        `A journal of the mute leases in ${dir} does not read` +
          `${typeof code === 'string' ? ` (${code})` : ''}: it was left as it is, and what it ` +
          'names was not taken back.',
      );
      continue;
    }
    if (read.userId.slice(0, 15) !== userId.slice(0, 15)) {
      answer.otherUser.push(
        ...read.leases.filter((lease) => !live(lease) && holds(lease)).map(named),
      );
      continue;
    }
    if (read.leases.every((lease) => live(lease) || unsaid(lease))) {
      answer.kept.push(...read.leases.filter(live).map(named));
      answer.endedSince.push(...read.leases.filter((lease) => !live(lease)).map(named));
      continue;
    }
    try {
      await withJournal(
        file,
        { organizationId: read.organizationId, userId: read.userId },
        { dir, self, ...(options.checks ? { checks: options.checks } : {}) },
        async (journal, save) => {
          const released: EndedMuteReleased[] = [];
          await releaseStale(
            org,
            journal,
            live,
            (lease, done) => {
              released.push({
                runId: lease.runId,
                acquiredAt: lease.acquiredAt,
                takenBack: setNames(done.removed),
                passed: setNames(done.passed),
                notTakenBack: [
                  ...done.left.map(({ permissionSet, why }) => ({ permissionSet, why })),
                  ...(done.unlooked !== undefined
                    ? [
                        {
                          why:
                            'the set its process was assigning as it ended could not be looked ' +
                            `up by user and set (${done.unlooked})`,
                        },
                      ]
                    : []),
                ],
                found: setNames(done.found),
              });
            },
            unsaid,
          );
          // Said whether or not the journal keeps it: the org has answered.
          answer.released.push(...released);
          if (released.length > 0) await save(journal);
          answer.kept.push(...journal.leases.filter(live).map(named));
          answer.endedSince.push(
            ...journal.leases
              .filter(unsaid)
              .filter((l) => !live(l))
              .map(named),
          );
        },
        (holder) =>
          `nothing of it was taken back. ${lockHoldsWords(holder)} Run it again in a moment.`,
      );
    } catch (err: unknown) {
      answer.failed.push(extractErrorMessage(err));
    }
  }
  return answer;
}

// ─── Taking a lease ──────────────────────────────────────────────────────────

/** A lease held for a run, until it is released. */
export interface HeldMute {
  /** What the run mutes, as it stands while it runs. */
  readonly outcome: MutedAutomation;
  /**
   * Take back the assignments the lease created, but those another live
   * lease needs, and end it. Once is enough, and again answers the same.
   * Never throws: what could not be taken back is said in the outcome, and
   * the lease's end time stands for it.
   */
  release(): Promise<MutedAutomation>;
}

/** What a run asked to mute holds once its gate has read the target, before it writes. */
export interface MutePrepared {
  plan: MutePlan;
  /**
   * The read as the run's gate is to take it: the bypasses the mute holds
   * held, so that what they keep quiet is neither counted nor asked about.
   */
  automation: ForgeTargetAutomation;
  /** What the mute would do, as a dry run says it: nothing assigned. */
  planned: MutedAutomation;
  /**
   * Take the lease and assign what the user lacks, before the run's first
   * write. With nothing to mute, a lease that holds nothing. Throws
   * {@link MuteRefusedError} when a set cannot be assigned or its lease
   * journaled, what it had assigned taken back.
   */
  acquire(runId: string): Promise<HeldMute>;
  /**
   * The same mute planned again for fewer writes — those the run's rows make,
   * once read ({@link narrowedRunMute}) —, nothing read of the org: fewer
   * writes fire nothing more, so nothing more is assigned. Absent from a mute
   * made some other way, which stays as it is.
   */
  narrow?(writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean): MutePrepared;
}

/**
 * What the user a connection is may do of assigning permission sets: one row,
 * that user's. Asked as a lease is prepared, and by the read of the target's
 * automation once a set is there to assign (`TargetAutomationReader`), so no
 * page or dry run offers a mute that would be refused.
 */
export const ASSIGN_RIGHT_SOQL =
  'SELECT PermissionsAssignPermissionSets, PermissionsManageUsers FROM UserPermissionAccess';

/** Why a mute is refused to a user who may assign no permission set, in words. */
export const NO_ASSIGN_RIGHT =
  'the user the run writes as cannot assign permission sets (neither Assign Permission Sets ' +
  'nor Manage Users)';

/** Whether the row {@link ASSIGN_RIGHT_SOQL} answered lets its user assign permission sets. */
export function mayAssignPermissionSets(row: Record<string, unknown> | undefined): boolean {
  return (
    row?.['PermissionsAssignPermissionSets'] === true || row?.['PermissionsManageUsers'] === true
  );
}

/**
 * Whether the org said the user a connection is may assign no permission set,
 * asked alone by a page that offers to mute and reads nothing of the target
 * before its run: such a page offered the box to that user, and the run it
 * started was refused. An org that would not say, or answered no row, is not
 * taken for one that refuses: the lease asks again as the run starts, and
 * says why it refuses.
 */
export async function cannotAssignPermissionSets(org: Pick<MuteOrg, 'query'>): Promise<boolean> {
  try {
    const [row] = (await org.query(ASSIGN_RIGHT_SOQL)).records;
    return row !== undefined && !mayAssignPermissionSets(row);
  } catch {
    return false;
  }
}

/** Why the user cannot assign permission sets, or nothing when they can. */
async function assignRightRefusal(org: MuteOrg): Promise<string | undefined> {
  let row: Record<string, unknown> | undefined;
  try {
    row = (await org.query(ASSIGN_RIGHT_SOQL)).records[0];
  } catch (err: unknown) {
    return (
      'the org would not say whether the user the run writes as may assign permission sets ' +
      `(${extractErrorMessage(err)})`
    );
  }
  return mayAssignPermissionSets(row) ? undefined : NO_ASSIGN_RIGHT;
}

/** A permission set's API name, split into its namespace and its own name. */
function namespacedOf(name: string): { namespace: string; developerName: string } {
  const at = name.indexOf('__');
  // `ns__Name` names the set `Name` of the namespace `ns`; a custom object's
  // `__c` is never in a permission set's name.
  return at > 0 && !name.slice(at + 2).includes('__')
    ? { namespace: name.slice(0, at), developerName: name.slice(at + 2) }
    : { namespace: '', developerName: name };
}

const API_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The ids of the permission sets `names` names, read from the org; a name not found is left out. */
async function permissionSetIds(
  org: MuteOrg,
  names: readonly string[],
): Promise<Map<string, string>> {
  const parts = names.map(namespacedOf);
  const safe = parts.filter(
    (p) => API_NAME.test(p.developerName) && (!p.namespace || API_NAME.test(p.namespace)),
  );
  if (safe.length === 0) return new Map();
  const answer = await org.query(
    'SELECT Id, Name, NamespacePrefix FROM PermissionSet WHERE Name IN (' +
      [...new Set(safe.map((p) => `'${p.developerName}'`))].join(', ') +
      ')',
  );
  const ids = new Map<string, string>();
  for (const name of names) {
    const { namespace, developerName } = namespacedOf(name);
    const row = answer.records.find(
      (r) =>
        String(r['Name'] ?? '').toLowerCase() === developerName.toLowerCase() &&
        String(r['NamespacePrefix'] ?? '').toLowerCase() === namespace.toLowerCase(),
    );
    if (typeof row?.['Id'] === 'string') ids.set(name, row['Id']);
  }
  return ids;
}

/** The ids of the assignments of the sets `setIds` the user holds, by set id. */
async function assignmentsOf(
  org: MuteOrg,
  userId: string,
  setIds: readonly string[],
): Promise<Map<string, string>> {
  if (setIds.length === 0) return new Map();
  const answer = await org.query(
    `SELECT Id, PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' ` +
      `AND PermissionSetId IN (${setIds.map((id) => `'${id}'`).join(', ')})`,
  );
  const held = new Map<string, string>();
  for (const row of answer.records) {
    const setId = row['PermissionSetId'];
    const id = row['Id'];
    if (typeof setId === 'string' && typeof id === 'string') held.set(setId, id);
  }
  return held;
}

/** The lease's outcome before anything is assigned. */
function plannedOf(
  plan: MutePlan,
  state: MutedAutomation['state'],
  reason?: string,
): MutedAutomation {
  return {
    state,
    assigned: [],
    held: [],
    permissions: mutePermissionsOf(plan),
    silenced: plan.silenced.map((entry) => ({ ...entry })),
    stillRan: plan.stillRuns.map((entry) => ({ ...entry })),
    // What the sets lift beside what they are assigned for, said wherever
    // the mute is: the trap org's set lifted two validation rules unsaid.
    ...(plan.assign.length > 0
      ? { alsoLifted: (plan.alsoLifts ?? []).map((e) => ({ ...e })) }
      : {}),
    ...(plan.liftsUnread ? { liftsUnread: plan.liftsUnread.map((u) => ({ ...u })) } : {}),
    ...(reason ? { reason } : {}),
  };
}

/** Why nothing found can be muted, in words. */
export const NOTHING_TO_MUTE =
  'nothing found can be muted: no flow, process or workflow rule the run fires has a bypass ' +
  'a permission set of the target holds; the run goes on as without the option';

/** What {@link prepareMute} takes. */
export interface PrepareMuteOptions extends MuteLeaseOptions {
  /** The writes the run makes, per object ({@link mutePlanOf}); every write when not told. */
  writes?: (objectApiName: string, write: ForgeAutomationWrite) => boolean;
}

/**
 * Prepare a run's mute once its gate has read the target: plan it, and refuse
 * it — nothing assigned — on a production org, whatever the setting, and for
 * a user who cannot assign permission sets. With nothing found to mute, the
 * run goes on as without the option, and says so.
 *
 * Reads only. The assignments are made by {@link MutePrepared.acquire}, before
 * the run's first write.
 */
export async function prepareMute(
  org: MuteOrg,
  automation: ForgeTargetAutomation,
  options: PrepareMuteOptions = {},
): Promise<MutePrepared | { refused: MuteRefusal }> {
  let production: boolean;
  let organizationId: string;
  try {
    const typed = await org.typeOrg();
    production = isProductionTarget(typed);
    organizationId = typed.id;
  } catch (err: unknown) {
    return {
      refused: {
        code: 'MUTE_PRODUCTION',
        message:
          `The target did not say what org it is (${extractErrorMessage(err)}), and its ` +
          'automation is muted on no org that cannot be told from a production one. Nothing was assigned.',
      },
    };
  }
  if (production) {
    return {
      refused: {
        code: 'MUTE_PRODUCTION',
        message:
          'The target is a production org: its automation is never muted there, whatever the ' +
          'setting says. Nothing was assigned; run without the option.',
      },
    };
  }
  const writes = options.writes ?? (() => true);
  /** What holds nothing: nothing to mute for these writes. */
  const nothingFor = (
    planned: MutedAutomation,
    plan: MutePlan,
    narrowed: (fewer: typeof writes) => MutePrepared,
  ): MutePrepared => ({
    plan,
    automation,
    planned,
    acquire: async () => ({ outcome: planned, release: async () => planned }),
    narrow: narrowed,
  });
  const { plan, automation: muted, planned } = planMute(automation, writes);
  /** The plan made again for `fewer` of the run's writes, its lease priced as this one's. */
  const narrowedFor = (
    ended: number,
    of: typeof writes,
  ): ((fewer: typeof writes) => MutePrepared) => {
    const narrowed = (fewer: typeof writes): MutePrepared => {
      const within = (objectApiName: string, write: ForgeAutomationWrite): boolean =>
        of(objectApiName, write) && fewer(objectApiName, write);
      const again = planMute(automation, within);
      if (again.plan.assign.length === 0) {
        return nothingFor(again.planned, again.plan, narrowedFor(ended, within));
      }
      endedLeases.set(again.plan, ended);
      return {
        plan: again.plan,
        automation: again.automation,
        planned: again.planned,
        acquire: (runId) => acquireMute(org, again.plan, runId, options),
        narrow: narrowedFor(ended, within),
      };
    };
    return narrowed;
  };
  if (plan.assign.length === 0) return nothingFor(planned, plan, narrowedFor(0, writes));
  const noRight = await assignRightRefusal(org);
  if (noRight !== undefined) {
    return {
      refused: {
        code: 'MUTE_NO_RIGHT',
        message:
          `The target's automation cannot be muted: ${noRight}. Nothing was assigned: run it ` +
          "without muting the target's automation, or have that user given Assign Permission Sets.",
      },
    };
  }
  const ended = await endedLeasesRequests(options.dir ?? defaultMuteLeasesDir(), organizationId);
  endedLeases.set(plan, ended);
  return {
    plan,
    automation: muted,
    planned,
    acquire: (runId) => acquireMute(org, plan, runId, options),
    narrow: narrowedFor(ended, writes),
  };
}

/**
 * Of the plans {@link prepareMute} made, what the leases this machine's
 * journals hold of the org would send the target as the plan's lease is
 * taken, past their end by then ({@link endedLeasesRequests}): what
 * {@link muteLeaseRequests} adds to the plan's own. Kept beside the plan,
 * never in it: a plan goes into a dry run's summary as it is.
 */
const endedLeases = new WeakMap<Pick<MutePlan, 'assign'>, number>();

/** A journal's file name: the start of the org's id, then of the user's. */
const JOURNAL_NAME = /^[A-Za-z0-9]{15}-[A-Za-z0-9]{15}\.json$/;

/**
 * The requests the take of a lease sends releasing the leases other runs
 * left in the journals of the org, at most (`releaseStale`): of each, the
 * look-up of the set its process may have died assigning, and the delete of
 * each assignment it created. Every lease the org's journals of this machine
 * hold is counted, the users the run does not write as included: one still
 * held as the gate prices the run may have ended by the take, a person
 * taking their time over the question. A journal that cannot be read counts
 * none; its take reads it under its lock.
 */
async function endedLeasesRequests(dir: string, organizationId: string): Promise<number> {
  if (!SF_ID.test(organizationId)) return 0;
  const prefix = `${organizationId.slice(0, 15)}-`;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let requests = 0;
  for (const name of names) {
    if (!name.startsWith(prefix) || !JOURNAL_NAME.test(name)) continue;
    try {
      const parsed = journalSchema.safeParse(JSON.parse(await readFile(join(dir, name), 'utf8')));
      if (!parsed.success) continue;
      for (const lease of parsed.data.leases) {
        requests += (lease.assigning.length > 0 ? 1 : 0) + lease.created.length;
      }
    } catch {
      // Gone or being written: its take reads it under its lock.
    }
  }
  return requests;
}

/**
 * A mute planned from the read of the target alone, nothing read of the org
 * and nothing assigned: what a dry run says, and the read a command line's
 * own gate takes before it hands the run to the extension.
 */
export function planMute(
  automation: ForgeTargetAutomation,
  writes?: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
): { plan: MutePlan; automation: ForgeTargetAutomation; planned: MutedAutomation } {
  const plan = mutePlanOf(automation, writes);
  if (plan.assign.length === 0) {
    return { plan, automation, planned: plannedOf(plan, 'nothing', NOTHING_TO_MUTE) };
  }
  return {
    plan,
    automation: mutedAutomationOf(automation, mutePermissionsOf(plan)),
    planned: plannedOf(plan, 'planned'),
  };
}

/**
 * Take a lease for a run and assign the user the sets of `plan` they lack:
 * the lease is journaled first, each assignment as it is made, and every set
 * is read back held before the run writes. What fails takes back what it
 * assigned and refuses, saying what the org would not take back.
 */
export async function acquireMute(
  org: MuteOrg,
  plan: MutePlan,
  runId: string,
  options: MuteLeaseOptions = {},
): Promise<HeldMute> {
  const self = options.self ?? THIS_PROCESS;
  const now = (): number => options.checks?.now?.() ?? Date.now();
  const minutes = options.minutes ?? MUTE_LEASE_MINUTES;
  const failed = (message: string): never => {
    throw new MuteRefusedError({ code: 'MUTE_FAILED', message });
  };

  const identity = await org
    .identity()
    .catch((err: unknown) =>
      failed(`The target would not say who the run writes as (${extractErrorMessage(err)}).`),
    );
  const ids = { organizationId: identity.organization_id, userId: identity.user_id };
  const file = muteJournalFileOf(
    options.dir ?? defaultMuteLeasesDir(),
    ids.organizationId,
    ids.userId,
  );
  const names = plan.assign.map((a) => a.permissionSet);
  const setIds = await permissionSetIds(org, names).catch((err: unknown) =>
    failed(`The permission sets to assign could not be read (${extractErrorMessage(err)}).`),
  );
  const missingSets = names.filter((name) => !setIds.has(name));
  if (missingSets.length > 0) {
    failed(`The target holds no permission set ${missingSets.join(', ')}: nothing was assigned.`);
  }
  const needs = names.map((name) => setIds.get(name)!);
  const nameOf = new Map(names.map((name) => [setIds.get(name)!, name]));
  const live = (lease: Lease): boolean => isLive(lease, file, self, options.checks);
  const acquiredAt = new Date(now()).toISOString();
  const key = heldKey(file, runId, acquiredAt);
  /** Whether the lease is journaled, and its sets may be assigned from here on. */
  let journaled = false;
  /** The needed sets by name, as what a journal not written still holds says them. */
  const neededNames = needs.map((id) => nameOf.get(id)!);
  const retryEvery = options.retryEveryMs ?? MUTE_RETRY_EVERY_MS;
  let finishing: ReturnType<typeof setInterval> | undefined;

  /*
   * A release that ran in the org and could not be journaled, or could not
   * take the journal, leaves the journal naming the lease as it was: its
   * sets all assigned, its end within the hour, its process at work. For a
   * run of another process that is a run under way: one that ended within
   * that hour left the sets it had assigned for that lease rather than take
   * them back, and nothing took them back before a run past the lease's end,
   * or once its process had ended. That process alone knows its run is over:
   * it tries again while it runs, once at the lock each time, and releases
   * the lease as a run's end does, what another run left for it with it.
   */

  /**
   * Finish, from this process and while it runs, a release it could not.
   *
   * @param gone - What it took back already: none of it is the org's to answer again.
   * @param still - What it still holds that the journal, as last written, may not name.
   */
  const finishLater = (gone: readonly Created[], still: readonly Created[]): void => {
    if (finishing !== undefined) return;
    const goneIds = new Set(gone.map((c) => c.id));
    let trying = false;
    const stop = (): void => clearInterval(finishing);
    finishing = setInterval(() => {
      if (trying) return;
      trying = true;
      void withJournal(
        file,
        ids,
        options,
        async (journal, save) => {
          const line = journal.leases.find((l) => l.runId === runId && l.acquiredAt === acquiredAt);
          if (line) {
            // Each assignment it made is known by the id the org answered:
            // none of its sets is looked up by user and set.
            line.assigning = [];
            line.created = [
              ...line.created,
              ...still.filter((c) => !line.created.some((named) => named.id === c.id)),
            ].filter((c) => !goneIds.has(c.id));
            const done = await releaseLease(org, journal, line, live);
            // Gone from the org whether or not the journal keeps it this time.
            for (const c of done.removed) goneIds.add(c.id);
            await save(journal);
          }
          stop();
        },
        undefined,
        0,
      )
        .catch(() => undefined)
        .finally(() => {
          trying = false;
        });
    }, retryEvery);
    finishing.unref?.();
  };

  const taken = await withJournal(file, ids, options, async (journal, save) => {
    const found = setNames(await releaseStale(org, journal, live));
    const held = await assignmentsOf(org, ids.userId, needs);
    const missing = needs.filter((id) => !held.has(id));
    const lease: Lease = {
      runId,
      host: self.host,
      pid: self.pid,
      hostStartedAt: self.startedAt,
      acquiredAt,
      endsAt: new Date(now() + minutes * 60_000).toISOString(),
      needs,
      assigning: [...missing],
      created: [],
    };
    journal.leases.push(lease);
    heldHere.add(key);
    // Journaled before any assignment: a process that dies from here on
    // leaves a lease the next run releases.
    await save(journal);
    journaled = true;
    /** The sets the journal, as last written, says the lease is assigning. */
    let savedAssigning = [...lease.assigning];
    /** The journal written, or why it could not be. */
    const saved = (): Promise<string | undefined> =>
      save(journal).then(
        () => {
          savedAssigning = [...lease.assigning];
          return undefined;
        },
        (err: unknown) => extractErrorMessage(err),
      );
    const undo = async (message: string): Promise<never> => {
      // What this run created it holds by the ids the org answered, every
      // one in `created`: the sets it had not tried yet are none of its own.
      // Looked up by the user, as for a process that died mid-assignment,
      // an admin's assignment of one, made while the lease was being taken,
      // went as the run's.
      lease.assigning = [];
      const released = await releaseLease(org, journal, lease, live);
      heldHere.delete(key);
      const unsaved = await saved();
      // Not journaled: this process finishes the release once it can.
      if (unsaved !== undefined) {
        finishLater(released.removed, [...released.passed, ...released.left]);
      }
      // The line left of a lease that was still assigning holds nothing for
      // anyone ({@link isLive}); one whose sets were all assigned holds them,
      // for the runs of other processes, until its end.
      const stillHeld =
        unsaved !== undefined && savedAssigning.length === 0
          ? { sets: neededNames, until: lease.endsAt }
          : undefined;
      const words = takenBackWords(released, unsaved === undefined);
      return failed(
        [
          message,
          ...(unsaved !== undefined && unsaved !== message ? [unsaved] : []),
          ...(words.length > 0 ? words : ['Nothing was assigned.']),
          ...(unsaved !== undefined &&
          (released.passed.length > 0 || released.left.length > 0 || stillHeld)
            ? [stillNamedWords(self.pid, stillHeld)]
            : []),
          ...(found.length > 0
            ? [`Taking its lease, the run took back ${found.join(', ')}, ${foundWords(found)}.`]
            : []),
        ].join(' '),
      );
    };
    for (const setId of missing) {
      const answer = await org.createAssignment({ AssigneeId: ids.userId, PermissionSetId: setId });
      lease.assigning = lease.assigning.filter((id) => id !== setId);
      if (answer.success && answer.id) {
        lease.created.push({
          id: answer.id,
          permissionSetId: setId,
          permissionSet: nameOf.get(setId)!,
        });
        // A set no journal holds would stay assigned past the run, its lease
        // held by this process for its hour: taken back now, and refused.
        const unsaved = await saved();
        if (unsaved !== undefined) return undo(unsaved);
        continue;
      }
      const error = answer.errors?.[0];
      // Assigned meanwhile by another run: held, and not this lease's to take back.
      if ((error?.statusCode ?? error?.errorCode) === 'DUPLICATE_VALUE') {
        const unsaved = await saved();
        if (unsaved !== undefined) return undo(unsaved);
        continue;
      }
      return undo(
        `${nameOf.get(setId)} could not be assigned to the user the run writes as: ` +
          `${error?.message ?? error?.statusCode ?? 'the org refused it'}.`,
      );
    }
    const readBack = await assignmentsOf(org, ids.userId, needs).catch(
      () => new Map<string, string>(),
    );
    const notHeld = needs.filter((id) => !readBack.has(id));
    if (notHeld.length > 0) {
      return undo(
        `Read back, the user the run writes as does not hold ${notHeld.map((id) => nameOf.get(id)).join(', ')}.`,
      );
    }
    const created = new Set(lease.created.map((c) => c.permissionSetId));
    return {
      endsAt: lease.endsAt,
      assigned: lease.created.map((c) => c.permissionSet),
      held: needs.filter((id) => !created.has(id)).map((id) => nameOf.get(id)!),
      found,
    };
  }).catch((err: unknown) => {
    // What fails once a set is assigned is taken back and refused above:
    // what is left came before the lease was journaled — its folder not
    // made, locked, read or first written —, and the run is refused all the
    // same, with its code, rather than failing as a run that may have written.
    heldHere.delete(key);
    if (isMuteRefusedError(err)) throw err;
    return failed(`${extractErrorMessage(err)}${journaled ? '' : ' Nothing was assigned.'}`);
  });

  const outcome: MutedAutomation = {
    ...plannedOf(plan, 'muted'),
    assigned: taken.assigned,
    held: taken.held,
    leaseEndsAt: taken.endsAt,
    ...(taken.found.length > 0 ? { tookBackOfEnded: taken.found } : {}),
  };
  const renewEvery = options.renewEveryMs ?? MUTE_RENEW_EVERY_MS;
  // While the run goes on, its lease's end is pushed back: a run of whole
  // tables lasts longer than a lease, and the next run would release it.
  const renewal =
    renewEvery > 0
      ? setInterval(() => {
          void withJournal(file, ids, options, async (journal, save) => {
            const lease = journal.leases.find(
              (l) => l.runId === runId && l.acquiredAt === acquiredAt,
            );
            if (!lease || !heldHere.has(key)) return;
            const endsAt = new Date(now() + minutes * 60_000).toISOString();
            lease.endsAt = endsAt;
            await save(journal);
            // Said once journaled: a renewal the journal did not keep leaves
            // the lease to end when the last one it kept says.
            outcome.leaseEndsAt = endsAt;
          }).catch(() => undefined);
        }, renewEvery)
      : undefined;
  renewal?.unref?.();

  let released: Promise<MutedAutomation> | undefined;
  return {
    outcome,
    release: () => {
      released ??= (async (): Promise<MutedAutomation> => {
        if (renewal) clearInterval(renewal);
        /** What the release did of the lease in the org, once it ran: the journal may not have kept it. */
        const ran: { done?: Released } = {};
        try {
          await withJournal(
            file,
            ids,
            options,
            async (journal, save) => {
              const lease = journal.leases.find(
                (l) => l.runId === runId && l.acquiredAt === acquiredAt,
              );
              heldHere.delete(key);
              if (!lease) return;
              ran.done = await releaseLease(org, journal, lease, live);
              await save(journal);
            },
            (holder) =>
              `nothing was taken back. ${lockHoldsWords(holder)} Should none of its runs be ` +
              `muting this org, end process ${holder.pid}`,
          );
          const left = ran.done?.left ?? [];
          // What was passed on is said apart from what was taken back: the
          // result said "taken back" of sets left assigned for another run.
          return {
            ...outcome,
            released: left.length === 0,
            takenBack: setNames(ran.done?.removed ?? []),
            ...(ran.done && ran.done.passed.length > 0
              ? { passed: setNames(ran.done.passed) }
              : {}),
            ...(left.length > 0
              ? {
                  notTakenBack: setNames(left),
                  reason:
                    `${left.map((l) => `${l.permissionSet} (${l.why})`).join(', ')} could not be ` +
                    `taken back: the lease ends at ${outcome.leaseEndsAt}, and the next run that ` +
                    'mutes this org releases it',
                }
              : {}),
          };
        } catch (err: unknown) {
          heldHere.delete(key);
          const done = ran.done;
          finishLater(done?.removed ?? [], done ? [...done.passed, ...done.left] : []);
          if (done !== undefined) {
            // The release ran in the org, and the journal alone could not be
            // written: the release said "the assignments could not be taken
            // back" of sets the org had taken back. What was to pass to
            // another run's lease stays this one's, as the journal last kept it.
            const until = outcome.leaseEndsAt;
            const stillHeld =
              until !== undefined && Date.parse(until) > now()
                ? { sets: neededNames, until }
                : undefined;
            return {
              ...outcome,
              released: false,
              takenBack: setNames(done.removed),
              notTakenBack: setNames([...done.passed, ...done.left]),
              reason: [
                extractErrorMessage(err),
                ...takenBackWords({ ...done, removed: [] }, false),
                stillNamedWords(self.pid, stillHeld),
              ].join(' '),
            };
          }
          return {
            ...outcome,
            released: false,
            takenBack: [],
            reason:
              `the assignments could not be taken back (${extractErrorMessage(err)}): this ` +
              'process tries again while it runs, and takes them back once it can use the journal; ' +
              `past ${outcome.leaseEndsAt}, or once process ${self.pid} has ended, the next run ` +
              'that mutes this org releases the lease',
          };
        }
      })();
      return released;
    },
  };
}

/**
 * The reads a lease sends whatever it assigns ({@link acquireMute}): the
 * permission sets to assign, by name, and what the user holds of them,
 * before the sets are assigned and once more after.
 */
const LEASE_READS = 3;

/**
 * The API requests a run's lease sends its target from its take to its
 * release, at most: who the run writes as ({@link IDENTITY_REQUESTS}),
 * the reads of the sets and of what the user holds of them
 * ({@link LEASE_READS}), and each set of the plan assigned, then taken back
 * as the run ends; and, of a plan {@link prepareMute} made, what releasing
 * the leases other runs left past their end sends as this one is taken
 * ({@link endedLeasesRequests}). Nothing for a plan that assigns nothing,
 * whose lease asks the org nothing.
 *
 * Counted nowhere, the lease of a mute that assigns one set sends six
 * requests no gate held the run to, two of them writes to the target; and a
 * lease a killed run left was taken back, a delete for each set it held,
 * past the price of the run that took it back.
 *
 * @param readAgain - What the run reads again of the target once a set is
 *   assigned (`ForgeWriteBoundary.typesReadAgain`): nothing when none is.
 */
export function muteLeaseRequests(
  plan: Pick<MutePlan, 'assign'> | undefined,
  readAgain = 0,
): number {
  if (!plan || plan.assign.length === 0) return 0;
  const lease = IDENTITY_REQUESTS + LEASE_READS + 2 * plan.assign.length;
  return lease + (endedLeases.get(plan) ?? 0) + readAgain;
}

/**
 * The `mute` part of a run's API requests: what the lease of the mute it
 * holds while it writes sends ({@link muteLeaseRequests}). Absent for a run
 * that does not mute, or whose mute assigns nothing.
 */
export function mutePartOf(
  plan: Pick<MutePlan, 'assign'> | undefined,
): Pick<RunRequestParts, 'mute'> {
  const requests = muteLeaseRequests(plan);
  return requests > 0 ? { mute: requests } : {};
}

// ─── What a run does with it ─────────────────────────────────────────────────

/** What a run says of a mute it could not plan: the target's automation was not read. */
export function nothingMuted(reason: string): MutedAutomation {
  return {
    state: 'nothing',
    assigned: [],
    held: [],
    permissions: [],
    silenced: [],
    stillRan: [],
    reason: `nothing can be muted: ${reason}; the run goes on as without the option`,
  };
}

/** A run's mute, once its gate has read the target. */
export interface RunMute {
  /** The read as the gate takes it: what the mute keeps quiet held quiet; the read itself otherwise. */
  automation: ForgeTargetAutomation | undefined;
  /** What to hold while the run writes ({@link whileMuted}); undefined when nothing can be muted. */
  prepared?: MutePrepared;
  /** What the run says of its mute before it writes: planned, or nothing to mute. */
  muted: MutedAutomation;
  /** The plan it was made from: the sets to assign, what they silence, leave running and lift beside. */
  plan?: MutePlan;
  /**
   * Every custom permission those sets grant, in lower case: a validation
   * rule one of them lifts is no risk of the run, on whatever object it is.
   * Absent when it assigns nothing, and from a mute planned again for the
   * rows of a run (`narrowedRunMute`).
   */
  lends?: ReadonlySet<string>;
}

/**
 * What a dry run's `--json` summary says of its mute, as its lines say it:
 * what a real run would assign, what that silences, what still runs and what
 * the sets lift beside. Its summary held none of it, while its lines named
 * the sets and what they silenced.
 */
export function dryRunMuteOf(mute: Pick<RunMute, 'muted' | 'plan'> | undefined): {
  mutedAutomation?: MutedAutomation;
  mutePlan?: MutePlan;
} {
  if (!mute) return {};
  return { mutedAutomation: mute.muted, ...(mute.plan ? { mutePlan: mute.plan } : {}) };
}

/**
 * The custom permissions the sets of a plan grant, each in lower case as a
 * formula names it (`$Permission.X`), off the read it was made from: what the
 * user holds for the run beside their own. Of a set whose grants were not
 * read, the bypasses it is assigned for.
 */
function permissionsLentBy(
  read: Pick<ForgeTargetAutomation, 'bypassGrants'>,
  plan: Pick<MutePlan, 'assign'>,
): ReadonlySet<string> {
  const sets = (read.bypassGrants ?? []).flatMap((grant) => grant.permissionSets);
  return new Set(
    plan.assign
      .flatMap(({ permissionSet, permissions }) => [
        ...permissions,
        ...(sets.find((set) => set.name === permissionSet)?.customPermissions ?? []),
      ])
      .map((name) => name.toLowerCase()),
  );
}

/**
 * The mute of a run that asked for one, prepared once its gate has read the
 * target's automation ({@link prepareMute}). A read that failed leaves
 * nothing to plan from: the run goes on as without the option, and says so.
 *
 * @throws MuteRefusedError on a production org, or for a user who cannot
 *   assign permission sets: nothing assigned, and the run writes nothing.
 */
export async function muteForRun(
  org: () => Promise<MuteOrg>,
  read: ForgeTargetAutomation | { unread: string },
  options: PrepareMuteOptions = {},
): Promise<RunMute> {
  // A read that failed is told by its reason: a read that succeeded lists
  // what it could not take under `unread` too, as an array.
  if (typeof read.unread === 'string') {
    return {
      automation: undefined,
      muted: nothingMuted(`the target's automation could not be read (${read.unread})`),
    };
  }
  const automation = read as ForgeTargetAutomation;
  const prepared = await prepareMute(await org(), automation, options);
  if ('refused' in prepared) throw new MuteRefusedError(prepared.refused);
  const mute = runMuteOf(prepared);
  return mute.prepared ? { ...mute, lends: permissionsLentBy(automation, prepared.plan) } : mute;
}

/**
 * Of the plans a run's mute was made of, what made it: what plans it again,
 * held beside the plan, when it assigns nothing, as the run then holds no
 * lease ({@link narrowedRunMute}).
 */
const preparedOfPlan = new WeakMap<MutePlan, MutePrepared>();

/** A run's mute from what {@link prepareMute} made: the lease held only when it assigns a set. */
function runMuteOf(prepared: MutePrepared): RunMute {
  preparedOfPlan.set(prepared.plan, prepared);
  return {
    automation: prepared.automation,
    ...(prepared.plan.assign.length > 0 ? { prepared } : {}),
    muted: prepared.planned,
    plan: prepared.plan,
  };
}

/**
 * A run's mute planned again once its rows are read, for the writes they make
 * (`writesOfTheRows`): planned from the graph before a row is read, it held
 * the bypasses of every object the graph may write. Run for real into a
 * client's sandbox, a clone of an account, its contact and their relation
 * assigned the set of every validation rule for a flow of an object it wrote
 * no record of, and that set let some twenty rules of the account and the
 * contact through.
 *
 * Fewer writes fire nothing more: what still runs is among what the question
 * was asked about, each automation of an object the rows write is silenced as
 * before — by the smallest set holding its bypass, where the first plan may
 * have reused a wider one —, and nothing is read of the org. What the run's
 * gate prices, the lease assigns and the checkpoint holds the creations of are
 * then this plan's. A mute whose read failed, or made some other way, stays as
 * it is.
 */
export function narrowedRunMute(
  mute: RunMute,
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
): RunMute {
  if (mute.plan === undefined || mute.automation === undefined) return mute;
  const prepared = mute.prepared ?? preparedOfPlan.get(mute.plan);
  if (prepared) {
    const narrowed = prepared.narrow?.(writes);
    return narrowed ? runMuteOf(narrowed) : mute;
  }
  // Nothing was to be assigned, and nothing says how it was planned: the
  // read is the run's own, and the plan's lists of what fires are made again
  // from it.
  const { plan, planned } = planMute(mute.automation, writes);
  return { automation: mute.automation, muted: planned, plan };
}

/** What a mute's entry is known by, to tell two plans apart. */
function liftedKey(entry: { objectApiName: string; kind: string; name: string }): string {
  return `${entry.objectApiName}\n${entry.kind}\n${entry.name}`;
}

/** What a mute planned again once the rows are read no longer does ({@link mutePlannedAgainOf}). */
export interface MutePlannedAgain {
  /** The permission sets the first plan assigned and this one does not, by API name. */
  notAssigned: string[];
  /**
   * What those sets lifted beside, of the objects the rows write, that no set
   * still assigned lifts: what may now refuse a row, or run as it goes in.
   */
  noLongerLifts: MutedAutomationAlsoLifted[];
}

/** The writes a run's rows may make of an object, as {@link mutePlannedAgainOf} asks each. */
const ROW_WRITES: readonly ForgeAutomationWrite[] = ['insert', 'update', 'delete', 'undelete'];

/**
 * What a mute planned again for the writes the rows make ({@link
 * narrowedRunMute}) no longer does: the sets it no longer assigns, and what
 * those sets lifted beside on the objects the rows write. A set still
 * assigned lifts every permission it grants, whatever objects its plan was
 * made for: what it lifts is lifted still. What lifted an object the rows
 * write nothing of concerns no row. Run for real into a client's sandbox,
 * every lift the first plan named of an object without a row was said no
 * longer lifted — some 160, 126 of them by the set that stayed assigned.
 * Undefined when the sets stay the same.
 *
 * @param before - The plan made before the rows were read.
 * @param after - The mute planned again.
 * @param writes - The writes the rows make (`writesOfTheRows`).
 */
export function mutePlannedAgainOf(
  before: MutePlan | undefined,
  after: RunMute,
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
): MutePlannedAgain | undefined {
  if (!before || !after.plan) return undefined;
  const kept = new Set(after.plan.assign.map((set) => set.permissionSet));
  const notAssigned = before.assign.map((set) => set.permissionSet).filter((set) => !kept.has(set));
  if (notAssigned.length === 0) return undefined;
  const gone = new Set(notAssigned);
  const lifted = new Set((after.plan.alsoLifts ?? []).map(liftedKey));
  return {
    notAssigned,
    noLongerLifts: (before.alsoLifts ?? []).filter(
      (entry) =>
        gone.has(entry.permissionSet) &&
        !lifted.has(liftedKey(entry)) &&
        ROW_WRITES.some((write) => writes(entry.objectApiName, write)),
    ),
  };
}

/** The most lifts named one a line; past it, they are counted by object, kind and set. */
const LIFTS_NAMED = 5;

/** What is no longer lifted, by its kind, counted. */
const LIFTED_KIND_WORDS: Readonly<Record<MutedAutomationAlsoLifted['kind'], string>> = {
  validationRule: 'validation rule(s)',
  flow: 'flow(s)',
  process: 'process(es)',
  workflowRule: 'workflow rule(s)',
};

/**
 * What a run says of its mute once its rows are read and it is planned again
 * for what they write ({@link mutePlannedAgainOf}): the sets it no longer
 * assigns, what they no longer lift beside — named one a line up to a few,
 * counted by object, kind and set past them; a summary's `mutePlannedAgain`
 * names each —, and, when no set is left, that the run goes on as without the
 * option. Nothing when the sets stay the same: the lines said before the rows
 * were read hold.
 *
 * @param before - The plan made before the rows were read.
 * @param after - The mute planned again.
 * @param writes - The writes the rows make (`writesOfTheRows`).
 */
export function narrowedMuteLines(
  before: MutePlan | undefined,
  after: RunMute,
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
): string[] {
  const again = mutePlannedAgainOf(before, after, writes);
  if (!again) return [];
  const { notAssigned, noLongerLifts } = again;
  const one = notAssigned.length === 1;
  const lines = [
    `mute: planned again for the objects the rows write: ${notAssigned.join(', ')} ` +
      `${one ? 'is' : 'are'} not assigned, what ${one ? 'it silences' : 'they silence'} being ` +
      'on objects they write nothing of' +
      ((after.plan?.assign.length ?? 0) === 0
        ? '; nothing is left to mute, and the run goes on as without the option'
        : ''),
  ];
  if (noLongerLifts.length <= LIFTS_NAMED) {
    return [
      ...lines,
      ...noLongerLifts.map((entry) => `  no longer lifts: ${alsoLiftedWords(entry)}`),
    ];
  }
  const counted = new Map<string, { entry: MutedAutomationAlsoLifted; count: number }>();
  for (const entry of noLongerLifts) {
    const key = `${entry.objectApiName}\n${entry.kind}\n${entry.permissionSet}`;
    const group = counted.get(key);
    if (group) group.count++;
    else counted.set(key, { entry, count: 1 });
  }
  return [
    ...lines,
    ...[...counted.values()].map(
      ({ entry, count }) =>
        `  no longer lifts: ${count} ${LIFTED_KIND_WORDS[entry.kind]} on ${entry.objectApiName} ` +
        `(in ${entry.permissionSet})`,
    ),
  ];
}

/**
 * Run `write` under the lease: taken before it, released after it — a
 * success, a failure, a Stop or a thrown error alike. Without a mute, `write`
 * alone.
 *
 * @returns What `write` answered, and what the run muted once released.
 */
export async function whileMuted<T>(
  prepared: MutePrepared | undefined,
  runId: string,
  write: () => Promise<T>,
): Promise<{ result: T; muted?: MutedAutomation }> {
  if (!prepared) return { result: await write() };
  const held = await prepared.acquire(runId);
  let result: T;
  try {
    result = await write();
  } catch (err: unknown) {
    const muted = await held.release();
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      mutedAutomation: muted,
    });
  }
  return { result, muted: await held.release() };
}

/** What a run's error carries of its mute, when it was thrown under one ({@link whileMuted}). */
export function mutedOfError(err: unknown): MutedAutomation | undefined {
  const muted = (err as { mutedAutomation?: unknown } | undefined)?.mutedAutomation;
  return muted !== null && typeof muted === 'object' ? (muted as MutedAutomation) : undefined;
}

/**
 * What a command line says of a run's mute: what is or would be assigned,
 * what that silences, what still runs and why, and, once the run ended,
 * what was taken back, what stays assigned for another run, and what is left.
 */
export function muteLines(muted: MutedAutomation, target: string): string[] {
  const lines: string[] = [];
  if (muted.state === 'nothing') {
    lines.push(`mute: ${muted.reason ?? NOTHING_TO_MUTE}`);
  } else if (muted.state === 'planned') {
    lines.push(
      `mute: planned, ${muted.permissions.length > 0 ? `the permission set(s) holding ${muted.permissions.join(', ')}` : 'nothing'} ` +
        `for the user it writes as in ${target}, for the run alone; nothing is assigned yet`,
    );
  } else {
    lines.push(
      `mute: ${muted.assigned.length > 0 ? `assigned ${muted.assigned.join(', ')}` : 'assigned nothing'}` +
        `${muted.held.length > 0 ? `; ${muted.held.join(', ')} held already` : ''} ` +
        `to the user the run writes as in ${target}, for the run alone`,
    );
  }
  if (muted.tookBackOfEnded && muted.tookBackOfEnded.length > 0) {
    lines.push(
      `  taken back before the run: ${muted.tookBackOfEnded.join(', ')}, ` +
        foundWords(muted.tookBackOfEnded),
    );
  }
  for (const entry of muted.silenced) {
    lines.push(`  silenced: ${mutedEntryWords(entry)} (bypass ${entry.permission})`);
  }
  for (const entry of muted.stillRan) {
    lines.push(`  still runs: ${mutedEntryWords(entry)} (${stillRunsWords(entry.why)})`);
  }
  for (const entry of muted.alsoLifted ?? []) {
    lines.push(`  also lifts: ${alsoLiftedWords(entry)}`);
  }
  // A sentence of its own: what of the sets' grants or the rules was not read.
  for (const unread of muted.liftsUnread ?? []) lines.push(`  ${liftsUnreadWords(unread)}`);
  // A result kept before it said what it took back took back what it assigned, when released.
  const takenBack = muted.takenBack ?? (muted.released === true ? muted.assigned : []);
  if (takenBack.length > 0) {
    lines.push(`  taken back: ${takenBack.join(', ')}, as the run ended`);
  }
  if (muted.passed && muted.passed.length > 0) {
    lines.push(
      `  stays assigned: ${muted.passed.join(', ')}, for another run that mutes ${target} as ` +
        `the same user, which takes ${muted.passed.length === 1 ? 'it' : 'them'} back as it ends`,
    );
  }
  if (muted.released === false) {
    // Nothing of the run's left in the org: what is left is the journal's line of its lease.
    const leaseOnly = muted.notTakenBack !== undefined && muted.notTakenBack.length === 0;
    lines.push(
      `  ${leaseOnly ? 'lease not released' : 'not taken back'}: ` +
        `${muted.reason ?? 'the assignments stay until the lease ends'}`,
    );
  }
  return lines;
}
