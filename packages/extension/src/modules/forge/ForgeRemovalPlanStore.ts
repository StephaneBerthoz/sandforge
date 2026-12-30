import * as path from 'node:path';
import * as z from 'zod';
import type { ForgeRemovalPlan } from '@sandforge/shared';
import {
  ASIDE,
  asideOf,
  readEachKept,
  sayAside,
  sayUnread,
  unreadWords,
} from '../../core/storage/unreadKept.js';
import { lastModifiedSchema, removalCountSchema } from './changedWhileWriting.js';
import { changedAsItWroteSchema } from './journalChanges.js';
import { MADE_KEPT_PER_OBJECT, madeKept } from './sweepTies.js';

/**
 * The most the removal plans take on disk, in bytes of JSON: about 200 000
 * record ids, twenty runs at the command line's default `--max-total`, and
 * hundreds of the record-scoped clones people run. Past it the plans of runs
 * already removed go first, oldest first; the newest is kept whatever its size.
 */
export const REMOVAL_PLANS_MAX_BYTES = 4 * 1024 * 1024;

/**
 * The most the plans take once every run already removed is dropped: a run
 * not removed yet stays removable up to it. Since 1.50 one run streams whole
 * tables past the default ceiling, and its plan alone can fill the first
 * bound; dropping the run before it on the next write left that run with
 * nothing to remove it by.
 */
export const REMOVAL_PLANS_HARD_MAX_BYTES = 64 * 1024 * 1024;

/** The file the plans are kept in, under the extension's own storage. */
export const REMOVAL_PLANS_FILE = 'forge-removal-plans.json';

/**
 * The file, beside the plans, that keeps what the sweeps of each run's
 * removals found made for it (`SweepParts.made`), and made late
 * (`SweepParts.late`), by run.
 */
export const SWEEP_MADE_FILE = 'forge-sweep-made.json';

/** Runs whose sweeps' finds are kept at most: the newest, as a run's removals come soon after it. */
export const SWEEP_MADE_RUNS_KEPT = 50;

/**
 * Ids kept per object of one run's finds at most: past what a sweep takes of
 * an object (`SWEEP_OBJECT_BOUND`), nothing of it was swept.
 */
export const SWEEP_MADE_PER_OBJECT = MADE_KEPT_PER_OBJECT;

/** File-system operations the store needs, injected so it stays testable. */
export interface ForgeRemovalPlanStoreDeps {
  /** Directory the extension owns for persistent data (globalStorageUri). */
  storagePath: string;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  mkdir: (dirPath: string) => Promise<void>;
  /** The names of the files of a folder. */
  listFiles: (dirPath: string) => Promise<string[]>;
  /** The bound on bytes; {@link REMOVAL_PLANS_MAX_BYTES} unless a test sets another. */
  maxBytes?: number;
  /** The bound for runs not removed yet; {@link REMOVAL_PLANS_HARD_MAX_BYTES} unless a test sets another. */
  hardMaxBytes?: number;
}

/** A Salesforce id, as every id of a plan is: its ids end up in queries and deletes. */
const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);
const dateSchema = z.string().min(1).max(40);

/** One plan as the file holds it: external input, checked before it is used. */
const planSchema = z.object({
  forgeId: z.string().min(1).max(200),
  targetOrgId: z.string().min(1).max(128),
  timestamp: dateSchema,
  duration: z.number().nonnegative(),
  status: z.enum(['success', 'partial', 'failure']),
  cancelled: z.literal(true).optional(),
  writtenBetween: z
    .object({
      first: dateSchema,
      last: dateSchema,
      // One of these that does not read tells nothing, and drops no plan.
      stoppedAt: dateSchema.optional().catch(undefined),
      stoppedAheadMs: z.number().optional().catch(undefined),
      landedLate: z.array(z.string()).optional().catch(undefined),
      statusesSent: z
        .array(
          z.object({ objectApiName: z.string(), id: idSchema, status: z.string(), at: dateSchema }),
        )
        .optional()
        .catch(undefined),
      lastModified: lastModifiedSchema.optional().catch(undefined),
      changedAsItWrote: changedAsItWroteSchema.optional().catch(undefined),
    })
    .optional(),
  changedAsItWrote: changedAsItWroteSchema.optional().catch(undefined),
  retryOf: z.string().min(1).max(200).optional(),
  resumed: z.literal(true).optional(),
  objects: z.array(
    z.object({
      objectApiName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/),
      ids: z.array(idSchema),
    }),
  ),
  linked: z.number().int().nonnegative(),
  mayHaveBeenWritten: z.number().int().nonnegative().optional(),
  undo: z
    .object({
      removedAt: dateSchema,
      deleted: z.number().int().nonnegative(),
      alreadyGone: z.number().int().nonnegative(),
      kept: z.number().int().nonnegative(),
      refused: z.number().int().nonnegative(),
      notReached: z.number().int().nonnegative().optional(),
      notVisible: z.number().int().nonnegative().optional(),
      relationsLeft: z.number().int().nonnegative().optional(),
    })
    .optional(),
  // The relations of contacts the target held whose empty fields the run
  // filled: ids and field names, both of which end up in a query and an update.
  relationsFilled: z
    .object({
      records: z.number().int().nonnegative(),
      relations: z.array(
        z.object({
          id: idSchema,
          fields: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)),
          found: z.object({ at: dateSchema, by: idSchema }).optional().catch(undefined),
        }),
      ),
      sentAt: dateSchema.optional().catch(undefined),
    })
    .optional(),
  removalStamps: z.record(idSchema, dateSchema).optional(),
  removalSpans: z
    .array(
      z.object({
        first: dateSchema,
        last: dateSchema,
        userId: idSchema,
        counted: removalCountSchema.optional().catch(undefined),
        changedAsItWrote: changedAsItWroteSchema.optional().catch(undefined),
      }),
    )
    .optional(),
  removalLeft: z.array(idSchema).optional(),
  // What the sweeps of its removals did: dropped with every read of a kept
  // plan, as a key the schema does not name is, a run removed from its plan
  // lost what its sweeps had done.
  sweep: z
    .object({
      sweptAt: dateSchema,
      deleted: z.number().int().nonnegative(),
      keptChanged: z.number().int().nonnegative(),
      keptChangedDuring: z.number().int().nonnegative().optional(),
      refused: z.number().int().nonnegative(),
      lastModified: lastModifiedSchema.optional().catch(undefined),
    })
    .optional(),
  inJournal: z
    .object({
      journalId: z.string().min(1).max(200),
      part: z.number().int().nonnegative(),
      left: z.array(
        z.object({
          objectApiName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/),
          count: z.number().int().nonnegative(),
        }),
      ),
    })
    .optional(),
});

/** The files of the store: a version, and the list each keeps, whose entries are read apart. */
const PLANS_FILE = {
  name: REMOVAL_PLANS_FILE,
  schema: z
    .object({ version: z.literal(1), plans: z.array(z.unknown()) })
    .transform(({ plans }) => plans),
};
const MADE_FILE = {
  name: SWEEP_MADE_FILE,
  schema: z
    .object({ version: z.literal(1), runs: z.array(z.unknown()) })
    .transform(({ runs }) => runs),
};

/** The finds of the sweeps of one run, as their file holds them: external input, checked. */
const findsSchema = z.object({
  forgeId: z.string().min(1).max(300),
  ids: z.array(idSchema),
  late: z.array(idSchema).optional(),
});

/** What the sweeps of one run found, as the file keeps it. */
type RunFinds = z.infer<typeof findsSchema>;

/** The plans as the file keeps them. */
interface PlansKept {
  plans: ForgeRemovalPlan[];
  /** Those that do not read, as they stand. */
  unread: unknown[];
  /** The file itself is none the store writes. */
  broken?: true;
}

/** A plan kept that does not read: the file it is in, and what its entry says of its run. */
export interface UnreadPlan {
  file: string;
  forgeId?: string;
  targetOrgId?: string;
  /** When the run was recorded. */
  timestamp?: string;
}

/** What an entry says of its run, whatever else of it does not read. */
function saidOf(entry: unknown): Omit<UnreadPlan, 'file'> {
  const said = (entry ?? {}) as Record<string, unknown>;
  const held = (key: string): string | undefined => {
    const value = said[key];
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  const [forgeId, targetOrgId, timestamp] = ['forgeId', 'targetOrgId', 'timestamp'].map(held);
  return {
    ...(forgeId !== undefined ? { forgeId } : {}),
    ...(targetOrgId !== undefined ? { targetOrgId } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
  };
}

/** The run an entry says it is of. */
const forgeIdOf = (entry: unknown): string | undefined => saidOf(entry).forgeId;

/**
 * The removal plans of past runs, kept in a file of the extension's own
 * storage, so a run stays removable once the run history — the last twenty
 * runs — has dropped it.
 *
 * Ids, dates and counts alone (`ForgeRemovalPlan`): never a value of a record.
 * Kept out of globalState, which VS Code writes whole on every change, and
 * bounded on bytes rather than on runs: a run of ten thousand records weighs
 * what a hundred small ones do. Each change reads the file afresh and writes
 * it whole, through a file beside it renamed over it, so a window that stops
 * mid-write leaves the last whole file. A plan the file holds that does not
 * read as one is said, left out, and written back as it stands by each
 * change; a file that is none is set aside, under a name of its own, by the
 * first change made after it. Dropped, they took with them the only list of
 * the records a run of another version had created.
 */
export class ForgeRemovalPlanStore {
  private readonly file: string;
  private readonly maxBytes: number;
  private readonly hardMaxBytes: number;
  /** Changes one after the other: two read-modify-writes at once would lose one. */
  private queue: Promise<unknown> = Promise.resolve();

  /** @param deps - Injected storage path and file-system operations. */
  constructor(private readonly deps: ForgeRemovalPlanStoreDeps) {
    this.file = path.join(deps.storagePath, REMOVAL_PLANS_FILE);
    this.maxBytes = deps.maxBytes ?? REMOVAL_PLANS_MAX_BYTES;
    this.hardMaxBytes = Math.max(this.maxBytes, deps.hardMaxBytes ?? REMOVAL_PLANS_HARD_MAX_BYTES);
  }

  /**
   * The plans kept, newest first.
   *
   * @param onUnread - Told of each plan that does not read, and of a file that
   *   does not, with why; without it, they are said in the log.
   * @throws When the file is there and cannot be read.
   */
  list(onUnread?: (why: string) => void): Promise<ForgeRemovalPlan[]> {
    return this.enqueue(async () => (await this.read(onUnread)).plans);
  }

  /**
   * Whether every plan kept reads, a file set aside counted: what one that
   * does not read names is not known, and is not once a new file stands in
   * its place either.
   */
  async readsWhole(): Promise<boolean> {
    return (await this.unreadPlans()).length === 0;
  }

  /**
   * What the store holds and does not read, for whoever is told of the runs
   * kept here: each plan by what its entry says of its run, and a file that is
   * none, set aside or not, which may hold the plan of any.
   *
   * @throws When the file is there and cannot be read.
   */
  unreadPlans(): Promise<UnreadPlan[]> {
    return this.enqueue(async () => {
      const { unread, broken } = await this.read(() => undefined);
      const files = [...(broken ? [this.file] : []), ...(await this.filesAside())];
      return [
        ...unread.map((entry) => ({ file: this.file, ...saidOf(entry) })),
        ...files.map((file) => ({ file })),
      ];
    });
  }

  /** The plan of one run, or undefined when none is kept. */
  async get(forgeId: string): Promise<ForgeRemovalPlan | undefined> {
    return (await this.list()).find((plan) => plan.forgeId === forgeId);
  }

  /** Keep a run's plan first, in place of one that reads kept for the same run. */
  put(plan: ForgeRemovalPlan): Promise<void> {
    return this.enqueue(async () => {
      const kept = await this.read();
      const plans = kept.plans.filter(({ forgeId }) => forgeId !== plan.forgeId);
      await this.write([plan, ...plans], kept);
    });
  }

  /**
   * Keep a run's plan when none that reads is kept for it yet, in the order of
   * the runs' dates: a plan kept already is the one every removal of the run
   * updated. One of the run that does not read stays beside it: without the
   * plan, the run was removable from nothing.
   */
  putIfAbsent(plan: ForgeRemovalPlan): Promise<void> {
    return this.enqueue(async () => {
      const kept = await this.read();
      if (kept.plans.some(({ forgeId }) => forgeId === plan.forgeId)) return;
      await this.write([...kept.plans, plan], kept);
    });
  }

  /**
   * Change the plan of one run where it stands: `change` returns the plan to
   * keep, or undefined to drop it — a run whose records are all gone has
   * nothing left to remove. Nothing happens when no plan is kept for it.
   */
  update(
    forgeId: string,
    change: (plan: ForgeRemovalPlan) => ForgeRemovalPlan | undefined,
  ): Promise<void> {
    return this.enqueue(async () => {
      const kept = await this.read();
      const { plans } = kept;
      const at = plans.findIndex((plan) => plan.forgeId === forgeId);
      if (at < 0) return;
      const changed = change(plans[at]);
      const next = changed
        ? [...plans.slice(0, at), changed, ...plans.slice(at + 1)]
        : [...plans.slice(0, at), ...plans.slice(at + 1)];
      await this.write(next, kept);
    });
  }

  /**
   * The records the sweeps of the run's removals found made for it, by id
   * (`SweepTies.madeEarlier`): `made` still for the next sweep, once a
   * removal deleted the record they were tied to and the org cleared the
   * lookup that told it — a task's account, an email's record. None when no
   * sweep of the run kept any, or the file is not one.
   */
  madeOf(forgeId: string): Promise<string[]> {
    return this.enqueue(async () => {
      const { runs } = await this.readMade();
      return runs.find((run) => run.forgeId === forgeId)?.ids ?? [];
    });
  }

  /**
   * The records the sweeps of the run's removals found made late for it and
   * left, by id (`SweepTies.lateEarlier`): `late` still for the next sweep,
   * which takes them when asked to take what came late, once the record they
   * were tied to went and the org cleared the lookup that told it. None when
   * no sweep of the run kept any, or the file is not one.
   */
  lateOf(forgeId: string): Promise<string[]> {
    return this.enqueue(async () => {
      const { runs } = await this.readMade();
      return runs.find((run) => run.forgeId === forgeId)?.late ?? [];
    });
  }

  /**
   * Keep what a sweep of the run's removal found made for it, and made late,
   * beside what earlier sweeps found: read before its first delete, it is the
   * only word left on a record whose tie the removal cleared. Each object's
   * at most {@link SWEEP_MADE_PER_OBJECT}, the newest
   * {@link SWEEP_MADE_RUNS_KEPT} runs' at most. What the sweep said gone
   * (`gone`) is kept no more.
   */
  keepMade(
    forgeId: string,
    ids: Iterable<string>,
    late: Iterable<string> = [],
    gone: Iterable<string> = [],
  ): Promise<void> {
    return this.enqueue(async () => {
      const { runs, unread, broken } = await this.readMade();
      const before = runs.find((run) => run.forgeId === forgeId);
      const said = [...gone];
      const kept = madeKept(before?.ids, ids, said);
      const keptLate = madeKept(before?.late, late, said);
      if (
        kept.join() === (before?.ids ?? []).join() &&
        keptLate.join() === (before?.late ?? []).join()
      ) {
        return;
      }
      const finds: RunFinds = {
        forgeId,
        ids: kept,
        ...(keptLate.length > 0 ? { late: keptLate } : {}),
      };
      const next = [finds, ...runs.filter((run) => run.forgeId !== forgeId)].slice(
        0,
        SWEEP_MADE_RUNS_KEPT,
      );
      await this.deps.mkdir(this.deps.storagePath).catch(() => undefined);
      const file = path.join(this.deps.storagePath, SWEEP_MADE_FILE);
      if (broken) await this.setAside(file);
      const written = `${file}.${process.pid}.tmp`;
      await this.deps.writeFile(
        written,
        JSON.stringify({ version: 1, runs: [...next, ...unread] }),
      );
      await this.deps.rename(written, file);
    });
  }

  /** The finds the file holds, newest run first, those that do not read told apart. */
  private async readMade(): Promise<{ runs: RunFinds[]; unread: unknown[]; broken?: true }> {
    const { entries, broken } = await this.entriesOf(MADE_FILE);
    const { read: runs, unread } = readEachKept(
      findsSchema,
      entries,
      `The finds of the removals kept in ${path.join(this.deps.storagePath, SWEEP_MADE_FILE)}`,
    );
    return { runs, unread, ...(broken ? { broken } : {}) };
  }

  /**
   * What a file of the store lists; nothing when there is none, and `broken`
   * for one that is not what the store writes, which is said.
   *
   * @throws When the file is there and cannot be read: taken for one that is
   *   not there, the next write put a new one in its place.
   */
  private async entriesOf(
    { name, schema }: { name: string; schema: z.ZodType<unknown[]> },
    onUnread?: (why: string) => void,
  ): Promise<{ entries: unknown[]; broken?: true }> {
    const file = path.join(this.deps.storagePath, name);
    let text: string;
    try {
      text = await this.deps.readFile(file);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { entries: [] };
      throw err;
    }
    let why: string;
    try {
      const read = schema.safeParse(JSON.parse(text));
      if (read.success) return { entries: read.data };
      why = unreadWords(read.error);
    } catch {
      why = 'it is not JSON';
    }
    if (onUnread) onUnread(why);
    else sayUnread(file, why);
    return { entries: [], broken: true };
  }

  /** Put a file that does not read out of the way of the one about to be written, and say where. */
  private async setAside(file: string): Promise<void> {
    const aside = asideOf(file);
    await this.deps.rename(file, aside);
    const held = ' While it is there, no journal of a clone that ended is deleted.';
    sayAside(file, aside, file === this.file ? held : '');
  }

  /** The files of plans that did not read and stand aside. */
  private async filesAside(): Promise<string[]> {
    try {
      const names = await this.deps.listFiles(this.deps.storagePath);
      return names
        .filter((name) => name.startsWith(`${REMOVAL_PLANS_FILE}${ASIDE}`))
        .map((name) => path.join(this.deps.storagePath, name));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return [];
      throw err;
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** The plans the file holds, newest first, those that do not read told apart. */
  private async read(onUnread?: (why: string) => void): Promise<PlansKept> {
    const { entries, broken } = await this.entriesOf(PLANS_FILE, onUnread);
    const kept: PlansKept = { plans: [], unread: [], ...(broken ? { broken } : {}) };
    for (const entry of entries) {
      const read = planSchema.safeParse(entry);
      if (read.success) {
        // A run has two once one that did not read then reads again, by the
        // version that wrote it: the first is the one its removals updated since.
        if (!kept.plans.some(({ forgeId }) => forgeId === read.data.forgeId)) {
          kept.plans.push(read.data);
        }
        continue;
      }
      kept.unread.push(entry);
      const why = unreadWords(read.error);
      const run = forgeIdOf(entry);
      if (onUnread) onUnread(run === undefined ? why : `the plan of the run ${run}: ${why}`);
      else
        sayUnread(
          `The removal plan${run === undefined ? '' : ` of the run ${run}`}, in ${this.file},`,
          why,
        );
    }
    return kept;
  }

  /**
   * Write the plans, newest run first. Past the bound, the runs already removed
   * with nothing left go first, oldest first: they have nothing more to remove.
   * A run not removed yet goes only past the hard bound, oldest first. The
   * newest stays whatever its size, so the run that just ended is always
   * removable.
   */
  private async write(
    plans: ForgeRemovalPlan[],
    { unread, broken }: Pick<PlansKept, 'unread' | 'broken'>,
  ): Promise<void> {
    const kept = [...plans].sort((a, b) => dateOf(b) - dateOf(a) || 0);
    const bytes = (): number => Buffer.byteLength(serialize(kept), 'utf8');
    for (let i = kept.length - 1; i > 0 && bytes() > this.maxBytes; i -= 1) {
      if (settled(kept[i])) kept.splice(i, 1);
    }
    while (kept.length > 1 && bytes() > this.hardMaxBytes) kept.pop();
    const content = serialize([...kept, ...unread]);
    await this.deps.mkdir(this.deps.storagePath).catch(() => undefined);
    if (broken) await this.setAside(this.file);
    const written = `${this.file}.${process.pid}.tmp`;
    await this.deps.writeFile(written, content);
    await this.deps.rename(written, this.file);
  }
}

/** A run removed with nothing left behind: its plan has nothing more to remove. */
function settled(plan: ForgeRemovalPlan): boolean {
  return (
    plan.undo !== undefined &&
    (plan.removalLeft?.length ?? 0) === 0 &&
    (plan.inJournal?.left ?? []).every(({ count }) => count === 0)
  );
}

/** When a run was recorded, in epoch milliseconds; a date that cannot be read is the oldest. */
function dateOf(plan: ForgeRemovalPlan): number {
  const at = Date.parse(plan.timestamp);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

function serialize(plans: readonly unknown[]): string {
  return JSON.stringify({ version: 1, plans });
}
