/**
 * Where the runs of `sandforge users` are kept on this machine: one file a
 * run, in a folder of the org it set up, named by the Organization Id that
 * org answered.
 *
 * ```
 * <SANDFORGE_JOURNAL_DIR | ~/.sandforge>/users/
 *   <Organization Id>/
 *     run-<n>.json     what run n held of each user: what it was before the
 *                      environment first changed it, what the run left, the
 *                      accesses it created, by id and name, and its removals
 *     run-<n>.lock     while run n is at work: the process that runs it
 * ```
 *
 * A run file is written before each call that gives an access or sets a
 * user, naming what the call is about to do (`openCalls`), and again after
 * each step with what the org answered, so that a run cut short still says
 * what a removal takes back: written after the step alone, a run killed
 * during one said nothing of it. It is taken whole: written beside itself,
 * then renamed over.
 *
 * A run under way and one killed leave the same file, with no end. The lock
 * beside it tells them apart (`linkedLock.ts`): held from the run's first
 * line to its last, and let go with the process that holds it. It is a file
 * of its own, as a version of before reads no run file with a key it does not
 * know.
 *
 * By Organization Id, never by alias: a sandbox refreshed since answers
 * another Id, and the users the copy brought are none a run here set up. Its
 * owner's alone, outside any repository, as every file that names records of
 * an org by their Ids is (`SasPathGuard`).
 *
 * A run file holds ids, usernames, booleans and the names of profiles,
 * permission sets, their licenses and groups — never an address and never a
 * person's name.
 * What the org refused is kept by its code alone: its words may name the
 * person, and are said once, by the run that met them.
 */

import { randomBytes } from 'node:crypto';
import { open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import {
  USERS_MAX_GROUPS,
  USERS_MAX_PERMISSION_SET_GROUPS,
  USERS_MAX_PERMISSION_SET_LICENSES,
  USERS_MAX_PERMISSION_SETS,
  USERS_RUN_MAX,
  checkpointOrganizationIdSchema,
  usersAppliedUserSchema,
} from '@sandforge/shared';

import { sayUnread, unreadWords } from '../../core/storage/unreadKept.js';
import {
  CHECKPOINT_FILE_MODE,
  makePrivateDir,
  organizationKey,
} from '../checkpoint/OrgCheckpointStore.js';
import { linkedLockKind, lockHolderShape, type LinkedLock } from '../checkpoint/linkedLock.js';
import { SasPathGuard } from '../frozendataset/SasPathGuard.js';
import type { RunWriterChecks, RunWriterHost } from '../sync/runWriter.js';

/** The folder the runs are kept in, inside the commands' own. */
const USERS_FOLDER = 'users';

/**
 * The store of runs when nothing names another: `users/` in the folder
 * `SANDFORGE_JOURNAL_DIR` names, or in `.sandforge` in the home directory.
 */
export function defaultUsersStoreRoot(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['SANDFORGE_JOURNAL_DIR'];
  const home =
    dir !== undefined && dir.trim() !== '' ? resolve(dir) : join(homedir(), '.sandforge');
  return join(home, USERS_FOLDER);
}

// ─── run-<n>.json ────────────────────────────────────────────────────────────

const instantSchema = z.iso.datetime({ offset: true });
const countSchema = z.number().int().nonnegative();
const runSchema = z.number().int().positive().max(999_999);

/** What a user was, or is left, on the three things a run writes of it. */
const userStandingSchema = z.strictObject({
  isActive: z.boolean(),
  isFrozen: z.boolean(),
  profileId: z.string().regex(/^00e[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/),
});

/**
 * An access the environment created and holds, by id and by the name the
 * file gave it; a permission set license by its DeveloperName, which no
 * file gives: the set that needs it does.
 */
const heldAccessSchema = z.strictObject({
  id: z.string().regex(/^(?:0Pa|011|2LA)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/),
  what: z.enum(['permissionSet', 'permissionSetGroup', 'group', 'permissionSetLicense']),
  name: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
    .max(80),
  type: z.enum(['Regular', 'Queue']).optional(),
});

/**
 * One user a run holds: what it did and created (the contract's own
 * answer), what it left of the user — what a removal compares the org with —
 * and the accesses the environment holds of it, named.
 */
export const usersHeldUserSchema = z.strictObject({
  applied: usersAppliedUserSchema,
  /** What the environment left: where it differs from `applied.before`, the environment changed it. */
  after: userStandingSchema,
  accesses: z
    .array(heldAccessSchema)
    .max(
      USERS_MAX_PERMISSION_SETS +
        USERS_MAX_PERMISSION_SET_GROUPS +
        USERS_MAX_GROUPS +
        USERS_MAX_PERMISSION_SET_LICENSES,
    ),
  /**
   * Whether the file named the user in this run. One taken out of it stays
   * held while what it held could not all be put back.
   */
  inFile: z.boolean(),
});

/**
 * A call the org has not answered, as far as the run knows: when it went, on
 * this machine's clock, and what it was about to do. A process killed leaves
 * the one it had under way, a call whose connection dropped once it was out
 * stays named too; a removal reads in the org what each came to
 * (`usersOpenCalls.ts`). An address is never named, only whose is asked.
 */
const openCallSchema = z.strictObject({
  at: instantSchema,
  /** The run that sent it, when it is one this run replaced. */
  run: runSchema.optional(),
  /** The accesses it gives: whose, which by name, and the id of the set, the license or the group. */
  gives: z
    .array(
      z.strictObject({
        userId: z.string().regex(/^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/),
        what: heldAccessSchema.shape.what,
        name: heldAccessSchema.shape.name,
        type: heldAccessSchema.shape.type,
        of: z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/),
      }),
    )
    .max(USERS_RUN_MAX * (USERS_MAX_PERMISSION_SETS + USERS_MAX_PERMISSION_SET_GROUPS)),
  /** What it sets of users. */
  sets: z
    .array(
      z.strictObject({
        userId: z.string().regex(/^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/),
        isActive: userStandingSchema.shape.isActive.optional(),
        isFrozen: userStandingSchema.shape.isFrozen.optional(),
        profileId: userStandingSchema.shape.profileId.optional(),
      }),
    )
    .max(USERS_RUN_MAX),
  /** The users whose address it asks back: a link mailed to each, which nothing takes back. */
  asks: z.array(z.string().regex(/^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/)).max(USERS_RUN_MAX),
});

/** One removal of a run: when, how it ended, how much it put back and kept, and the codes it met. */
const removalSchema = z.strictObject({
  at: instantSchema,
  status: z.enum(['success', 'partial', 'failure', 'cancelled']),
  undone: countSchema,
  kept: countSchema,
  // An org's code may hold digits: jsforce names a reply that is no JSON `ERROR_HTTP_503`.
  codes: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/)).max(50),
});

/** `run-<n>.json`. */
export const usersRunRecordSchema = z.strictObject({
  version: z.literal(1),
  organizationId: checkpointOrganizationIdSchema,
  run: runSchema,
  /** The run this one replaced, converging from what it held. */
  replaces: runSchema.optional(),
  status: z.enum(['running', 'success', 'partial', 'failure', 'cancelled']),
  startedAt: instantSchema,
  endedAt: instantSchema.optional(),
  emailsToPeople: countSchema,
  users: z.array(usersHeldUserSchema).max(USERS_RUN_MAX),
  /**
   * The calls not answered: a list while the run writes, empty between two
   * calls; kept once it ended only when some never were. A version before
   * 1.96.0 reads no file that has the key, and wrote none of a run it never
   * saw end: absent there, nobody can tell what that run was doing.
   */
  openCalls: z.array(openCallSchema).max(100).optional(),
  removals: z.array(removalSchema).max(1_000).optional(),
});

export type UsersHeldUser = z.infer<typeof usersHeldUserSchema>;
export type UsersHeldAccess = z.infer<typeof heldAccessSchema>;
export type UsersOpenCall = z.infer<typeof openCallSchema>;
export type UsersRunRecord = z.infer<typeof usersRunRecordSchema>;

/** What a run file keeps of a refusal of the org, or of a call it never answered: its code, never its words. */
function keptWordsOf(code: string, unanswered: boolean | undefined): string {
  return (
    `${unanswered ? 'no answer came back,' : 'refused with'} ${code}; the org’s words are not ` +
    'kept, as they may name the person'
  );
}

/**
 * A record as its file keeps it: the org's words of each refusal left out.
 * `unanswered` is said by those kept words alone: the version of SandForge a
 * terminal still runs would take back no run whose file has a key it does not
 * know.
 */
function journaledOf(record: UsersRunRecord): UsersRunRecord {
  return {
    ...record,
    users: record.users.map((user) =>
      user.applied.refused === undefined
        ? user
        : {
            ...user,
            applied: {
              ...user.applied,
              refused: user.applied.refused.map(({ unanswered, ...refused }) => ({
                ...refused,
                message: keptWordsOf(refused.code, unanswered),
              })),
            },
          },
    ),
  };
}

// ─── The store ───────────────────────────────────────────────────────────────

/** The code a removal of a run, or a run to replace it, is refused with while it is still writing. */
export const USERS_RUN_AT_WORK = 'USERS_RUN_AT_WORK';

/** What a store is opened with. */
export interface UsersRunStoreOptions {
  /** {@link defaultUsersStoreRoot} unless one is named. */
  root: string;
  /** What keeps the store out of a repository: the repository above the working folder, unless a test names one. */
  guard?: SasPathGuard;
}

const RUN_FILE = /^run-([1-9]\d{0,5})\.json$/;

const runLockSchema = z.object(lockHolderShape);

/** A run's file as its schema reads it, or what in it does not read. */
function readRecord(text: string): { record: UsersRunRecord } | { unread: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { unread: 'it is not JSON' };
  }
  const read = usersRunRecordSchema.safeParse(raw);
  return read.success ? { record: read.data } : { unread: unreadWords(read.error) };
}

const RUN_LOCKS = linkedLockKind((content) => runLockSchema.safeParse(content).data);

/** See the module's comment. */
export class UsersRunStore {
  readonly root: string;
  private readonly guard: SasPathGuard;
  /** The locks of the runs this store began and that have not ended, by file. */
  private readonly atWork = new Map<string, LinkedLock>();

  constructor(options: UsersRunStoreOptions) {
    this.guard = options.guard ?? new SasPathGuard();
    this.root = this.guard.assertOutsideRepo(options.root);
  }

  /** The folder of an org's runs. */
  private folderOf(organizationId: string): string {
    return this.guard.assertOutsideRepo(join(this.root, organizationKey(organizationId)));
  }

  /** The file of run `run` of an org, whether it was written or not. */
  fileOf(organizationId: string, run: number): string {
    return join(this.folderOf(organizationId), `run-${runSchema.parse(run)}.json`);
  }

  /** The lock of run `run` of an org, held while it is at work. */
  private lockOf(organizationId: string, run: number): string {
    return this.fileOf(organizationId, run).replace(/\.json$/, '.lock');
  }

  /**
   * Whether run `run` of an org is at work now, in this process or another of
   * this machine. A run of a version of before took no lock: it is not said so.
   *
   * @param read - Tests: the process that asks, and how another is told alive.
   */
  isAtWork(
    organizationId: string,
    run: number,
    read: { self?: RunWriterHost; checks?: RunWriterChecks } = {},
  ): boolean {
    const { self, checks } = read;
    return (
      RUN_LOCKS.holder(this.lockOf(organizationId, run), {
        ...(self !== undefined ? { self: { host: hostname(), ...self } } : {}),
        ...(checks !== undefined ? { checks } : {}),
      }) !== undefined
    );
  }

  /**
   * Hold the lock of a run just begun. It only says the run is at work: a
   * folder none can be made in, one of a disk with no hard links, stops no run.
   */
  private hold(organizationId: string, run: number): void {
    const file = this.lockOf(organizationId, run);
    try {
      const taken = RUN_LOCKS.acquire(file, (head) => head);
      if ('lock' in taken) this.atWork.set(file, taken.lock);
    } catch {
      // Listed as stopped until it ends, as a run of before.
    }
  }

  /**
   * Keep a run before its first write: the next number of the org's runs,
   * taken by creating its file, so that two runs begun at once never share
   * one.
   */
  async begin(
    organizationId: string,
    begun: Omit<UsersRunRecord, 'version' | 'organizationId' | 'run'>,
  ): Promise<UsersRunRecord> {
    const folder = this.folderOf(organizationId);
    await makePrivateDir(folder);
    for (let run = (await this.highest(organizationId)) + 1; ; run += 1) {
      const record = usersRunRecordSchema.parse(
        journaledOf({
          ...begun,
          version: 1,
          organizationId: organizationKey(organizationId),
          run,
        }),
      );
      let handle;
      try {
        handle = await open(this.fileOf(organizationId, run), 'wx', CHECKPOINT_FILE_MODE);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw err;
      }
      // Before its first line: read with no lock, a run just begun is one stopped.
      this.hold(organizationId, run);
      try {
        await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      return record;
    }
  }

  /**
   * Write a run's file whole, the record checked and the org's words left out.
   * One that ended is at work no more, whether its end could be written or not.
   */
  async write(record: UsersRunRecord): Promise<void> {
    try {
      const checked = usersRunRecordSchema.parse(journaledOf(record));
      await writeWhole(
        this.fileOf(checked.organizationId, checked.run),
        `${JSON.stringify(checked, null, 2)}\n`,
      );
    } finally {
      if (record.status !== 'running') {
        const lock = this.lockOf(record.organizationId, record.run);
        this.atWork.get(lock)?.release();
        this.atWork.delete(lock);
      }
    }
  }

  /** A run of an org; undefined when it was never kept, or does not read, which is said. */
  async read(organizationId: string, run: number): Promise<UsersRunRecord | undefined> {
    let text: string;
    try {
      text = await readFile(this.fileOf(organizationId, run), 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
    const read = readRecord(text);
    if ('unread' in read) {
      sayUnread(`The run ${this.fileOf(organizationId, run)}`, read.unread);
      return undefined;
    }
    return read.record.run === run ? read.record : undefined;
  }

  /**
   * What a run that cannot be taken back or replaced is said by, once none is
   * read under its number: that this machine keeps none for the org — a
   * sandbox refreshed since answers another Organization Id —, or that it
   * keeps one, by its file, that does not read.
   */
  async notReadWords(organizationId: string, run: number): Promise<string> {
    const file = this.fileOf(organizationId, run);
    const text = await readFile(file, 'utf8').catch(() => undefined);
    const read = text === undefined ? undefined : readRecord(text);
    return read !== undefined && 'unread' in read
      ? `this machine keeps that run in ${file}, which does not read: ${read.unread}`
      : `this machine keeps no run of that number for this org, whose Organization Id is ` +
          `${organizationId}: a sandbox refreshed since answers another, and what its runs set up ` +
          'was deleted by the refresh';
  }

  /**
   * A run as it stands, and whether it is still writing; undefined as {@link read}.
   *
   * Its lock is read first: a run that ends between the two is then read whole,
   * never taken for one that ended with the users it had set up so far.
   */
  async readNow(
    organizationId: string,
    run: number,
  ): Promise<{ record: UsersRunRecord; atWork: boolean } | undefined> {
    const held = this.isAtWork(organizationId, run);
    const record = await this.read(organizationId, run);
    if (record === undefined) return undefined;
    return { record, atWork: held && record.status === 'running' };
  }

  /** An org's runs that read, newest first. */
  async list(organizationId: string): Promise<UsersRunRecord[]> {
    const records: UsersRunRecord[] = [];
    for (const run of (await this.numbers(organizationId)).sort((a, b) => b - a)) {
      const record = await this.read(organizationId, run);
      if (record) records.push(record);
    }
    return records;
  }

  /** The numbers of an org's run files, read or not. */
  private async numbers(organizationId: string): Promise<number[]> {
    let names: string[];
    try {
      names = await readdir(this.folderOf(organizationId));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    return names.flatMap((name) => {
      const match = RUN_FILE.exec(name);
      return match ? [Number(match[1])] : [];
    });
  }

  /** The highest number an org's run files take, 0 when none: a file that does not read keeps its number. */
  private async highest(organizationId: string): Promise<number> {
    return Math.max(0, ...(await this.numbers(organizationId)));
  }
}

/** Write a file whole, its owner's alone: through a file beside it, renamed over it once flushed. */
async function writeWhole(file: string, content: string): Promise<void> {
  const temp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  const handle = await open(temp, 'wx', CHECKPOINT_FILE_MODE);
  try {
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (err: unknown) {
    await rm(temp, { force: true });
    throw err;
  }
}
