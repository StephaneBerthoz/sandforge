/**
 * The runs of the MCP server's tools that go on past their call.
 *
 * A call waits for its script to end, and a client gives a call so long
 * before it gives up on it and cancels it, which stops the script as Ctrl-C
 * does: a clone of a whole org, or a removal of one, cut part way. So a
 * script still running once its call has held it {@link holdMsOf} is handed
 * back: the call answers with a handle (`mr-…`), the run goes on under an
 * abort of its own, no longer the call's, and the handle follows it, stops
 * it, and reads its answer once it has ended.
 *
 * The registry lives as long as the server: closing the agent's session
 * stops its runs as Ctrl-C would, and nothing writes on unseen. What another
 * server can still read of a run is on disk, in `mcp-runs/` under the
 * journal folder: what the run was, the server that runs it and when it ended
 * (`<handle>.meta.json`), and, for a clone,
 * the summary its script rewrites as it goes (`<handle>.json`, its
 * `--summary`), which names its journal. The folder is its owner's alone:
 * a summary holds the source ids of what was written.
 *
 * An answer cut to fit an agent's context (`mcpAnswerDigest.ts`) is kept
 * there whole, a day at least, by the handle of the call that gave it
 * (`<handle>.answer.json`), for `answer_read` to give the rest of.
 */

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readFile, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { uptime } from 'node:os';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import {
  CHECKPOINT_FILE_MODE,
  makePrivateDir,
} from '../src/modules/checkpoint/OrgCheckpointStore.js';
import { readKeptText } from '../src/core/storage/unreadKept.js';
import { forgeRunWriting } from '../src/modules/forge/ForgeRunLock.js';
import { THIS_HOST, processRunning, type RunWriterHost } from '../src/modules/sync/runWriter.js';
import { FAILED_EXIT } from './exitCodes.js';
import type { CommandRun } from './scriptRunner.js';

/** The variable that sets how long a call holds its script before it hands the run back, in seconds. */
export const HOLD_SECONDS_VARIABLE = 'SANDFORGE_MCP_HOLD_SECONDS';

/**
 * How long a call holds its script unless told, in seconds: under the minute
 * a client is taken to give a call before it cancels it.
 */
export const HOLD_SECONDS_DEFAULT = 45;

/** The most a call may be told to hold its script, in seconds. */
export const HOLD_SECONDS_MOST = 55;

/** The most `run_status` waits for a run to end before it says how far it is, in seconds. */
export const WAIT_SECONDS_MOST = 50;

/** The lines of what a script said that a run under way gives with its progress. */
export const TAIL_LINES = 20;

/** The folder of the runs handed back, under the journal folder. */
const RUNS_DIR = 'mcp-runs';

/** How long the files of a run whose journal is gone, or that named none, are kept. */
const RUN_FILES_KEPT_MS = 24 * 60 * 60_000;

/** How often a server touches the file of a run it handed back, while it runs. */
const TOUCH_MS = 60_000;

/** How long after the last touch a server is no longer taken for running on its process's word alone. */
const TOUCHED_WITHIN_MS = 5 * TOUCH_MS;

/**
 * How long the file of a run is watched for a touch, its server silent and a
 * process of its id running, before that server is taken for gone and the
 * process for another: a period, and what its timer may be late by. A machine
 * that wakes finds every file old, and each server touches its own within
 * that time.
 */
const TOUCH_AWAITED_MS = TOUCH_MS + 15_000;

/** A handle of a run: `mr-` and when it started, as a plan's id is made. */
export const RUN_HANDLE = /^mr-\d{8}-\d{6}-[a-z0-9]{4}$/;

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * A new id of a run (`mr`) or of a plan (`co`): `mr-20261114-190012-a1b2`,
 * from this machine's clock in UTC and four random characters, as a
 * checkpoint's id is made. Ids of one kind sort in the order they were made.
 */
export function stampedId(prefix: 'mr' | 'co', now: Date = new Date()): string {
  const iso = now.toISOString();
  const day = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const time = `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  const tail = Array.from(randomBytes(4), (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join(
    '',
  );
  return `${prefix}-${day}-${time}-${tail}`;
}

/**
 * How long a call holds its script before it hands the run back, in
 * milliseconds: `SANDFORGE_MCP_HOLD_SECONDS`, 0 to {@link HOLD_SECONDS_MOST},
 * or {@link HOLD_SECONDS_DEFAULT} when unset or not such a number.
 */
export function holdMsOf(env: NodeJS.ProcessEnv = process.env): number {
  const said = env[HOLD_SECONDS_VARIABLE]?.trim();
  const seconds = said !== undefined && /^\d+(\.\d+)?$/.test(said) ? Number(said) : Number.NaN;
  return Number.isFinite(seconds) && seconds <= HOLD_SECONDS_MOST
    ? Math.round(seconds * 1000)
    : HOLD_SECONDS_DEFAULT * 1000;
}

/** The folder of the runs handed back, under `journalDir`. */
export function runsDirOf(journalDir: string): string {
  return join(journalDir, RUNS_DIR);
}

/** Whether `handle` is one of a run, and nothing that would make a path of it. */
export function isRunHandle(handle: string): boolean {
  return RUN_HANDLE.test(handle);
}

/** The file a clone's script writes its summary to as it goes (`--summary`). */
export function summaryPathOf(dir: string, handle: string): string {
  if (!isRunHandle(handle)) throw new Error(`Not the handle of a run: ${handle}`);
  return join(dir, `${handle}.json`);
}

/**
 * The file a script reads its choices from, a clone's (`--config`) or a
 * replay's (`--replay-config`), written for its run alone.
 */
export function configPathOf(dir: string, handle: string): string {
  if (!isRunHandle(handle)) throw new Error(`Not the handle of a run: ${handle}`);
  return join(dir, `${handle}.config.json`);
}

/** The file that says what a run handed back was. */
function metaPathOf(dir: string, handle: string): string {
  return join(dir, `${handle}.meta.json`);
}

// ─── A whole answer, kept ────────────────────────────────────────────────────

/** A call's whole answer, kept once what the call answered was cut to fit an agent's context. */
export interface AnswerKept {
  /** Its id: the handle of the call that gave it. */
  answer: string;
  /** The tool the call was of. */
  tool: string;
  /** When it was kept, an ISO date. */
  keptAt: string;
  /** Its text, every line of it. */
  text: string;
  /** Its structured content, whole. */
  structuredContent: Record<string, unknown>;
  isError: boolean;
  /**
   * The addresses and phone numbers its call gave, as `withoutRecordValues.ts`
   * compares them: what a slice of the answer may name too.
   */
  given?: string[];
}

const answerKeptSchema = z.object({
  answer: z.string().regex(RUN_HANDLE),
  tool: z.string().min(1),
  keptAt: z.iso.datetime(),
  text: z.string(),
  structuredContent: z.record(z.string(), z.unknown()),
  isError: z.boolean(),
  given: z.array(z.string()).optional(),
}) satisfies z.ZodType<AnswerKept>;

/** The name of a file kept by its age alone, its handle first: a whole answer's, a run's choices'. */
const AGED_FILE = /^(.+)\.(?:answer|config)\.json$/;

/** The file the whole answer of the call `handle` is kept in. */
export function answerPathOf(dir: string, handle: string): string {
  if (!isRunHandle(handle)) throw new Error(`Not the handle of a run: ${handle}`);
  return join(dir, `${handle}.answer.json`);
}

/** Keep a call's whole answer, its owner's alone, never half written: the file it is in. */
export async function keepAnswer(dir: string, kept: AnswerKept): Promise<string> {
  const file = answerPathOf(dir, kept.answer);
  await makePrivateDir(dir);
  await writePrivate(file, `${JSON.stringify(kept)}\n`);
  return file;
}

/** Whether a file is kept by `handle`, whether it reads or not. */
export const answerIsKept = (dir: string, handle: string): boolean =>
  isRunHandle(handle) && existsSync(answerPathOf(dir, handle));

/** The whole answer kept by `handle`: nothing when none is, the handle is not one, or its file does not read, which is said. */
export async function readAnswer(dir: string, handle: string): Promise<AnswerKept | undefined> {
  if (!isRunHandle(handle)) return undefined;
  const file = answerPathOf(dir, handle);
  const text = await readFile(file, 'utf8').catch(() => undefined);
  const read = readKeptText(answerKeptSchema, text, `The answer ${file}`);
  return read?.answer === handle ? read : undefined;
}

// ─── The last lines a script said ────────────────────────────────────────────

/**
 * The last lines of what a script said, kept as the runner hands them
 * (`secretFreeLines`): each line once it ends, each redraw a carriage return
 * ends as it comes, the last line once the script has ended. A line still
 * being said with no end shows once it ends, or once it is longer than the
 * runner holds. Of a line redrawn as it goes, a progress bar, the last
 * drawing alone is kept: kept one after the other, its redraws grew one line
 * without end.
 */
export class LineTail {
  private readonly kept: string[] = [];
  private open = '';

  constructor(private readonly most: number = TAIL_LINES) {}

  /** Take what the script said next. */
  push(text: string): void {
    const parts = `${this.open}${text}`.split(/\r?\n/);
    const open = parts.pop() ?? '';
    // What follows its last carriage return but a final one, which a line
    // feed may yet make the end of the line.
    const redrawn = open.length > 1 ? open.lastIndexOf('\r', open.length - 2) : -1;
    this.open = open.slice(redrawn + 1);
    for (const line of parts) {
      this.kept.push(line);
      if (this.kept.length > this.most) this.kept.shift();
    }
  }

  /** The last lines, oldest first, the one still being said last, as its last drawing shows it. */
  lines(): string[] {
    const open = this.open.replace(/\r$/, '');
    const all = open === '' ? [...this.kept] : [...this.kept, open];
    return all.slice(-this.most);
  }
}

// ─── A run's summary, as it goes ─────────────────────────────────────────────

/** How far a clone is, as the summary its script rewrites after each object says it. */
export interface RunSummaryRead {
  /** Writing still; ended; stopped part way by a signal; or ended on an error. */
  state: 'running' | 'ended' | 'interrupted' | 'failed';
  /** The journal the run writes, which `--resume` and `--remove` take. */
  journal?: string;
  /** Records created, written over and linked to so far. */
  written: number;
  /** Records the target refused so far. */
  failed: number;
  /** The objects the run has created records of so far. */
  objectsWritten: number;
  /** When it ended, for a run that did. */
  finishedAt?: string;
}

const count = z.number().int().nonnegative().catch(0);
const summarySchema = z.object({
  running: z.literal(true).optional().catch(undefined),
  interrupted: z.literal(true).optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  journal: z.string().min(1).optional().catch(undefined),
  finishedAt: z.string().optional().catch(undefined),
  result: z
    .object({
      successCount: count,
      updatedCount: count,
      linkedCount: count,
      failedCount: count,
      createdByObject: z.array(z.unknown()).catch([]),
    })
    .partial()
    .catch({}),
});

/** What the summary file at `path` says of its run; nothing when it is not there, or does not read as one. */
export async function readRunSummary(path: string): Promise<RunSummaryRead | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
  const parsed = summarySchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const summary = parsed.data;
  const result = summary.result;
  return {
    state:
      summary.running === true
        ? 'running'
        : summary.interrupted === true
          ? 'interrupted'
          : summary.error !== undefined
            ? 'failed'
            : 'ended',
    ...(summary.journal !== undefined ? { journal: summary.journal } : {}),
    written: (result.successCount ?? 0) + (result.updatedCount ?? 0) + (result.linkedCount ?? 0),
    failed: result.failedCount ?? 0,
    objectsWritten: (result.createdByObject ?? []).length,
    ...(summary.finishedAt !== undefined ? { finishedAt: summary.finishedAt } : {}),
  };
}

// ─── A run, and the registry ─────────────────────────────────────────────────

/** What a run of a tool is, kept on disk once it is handed back. */
export interface RunMeta {
  /** Its handle. */
  handle: string;
  /** The tool that started it. */
  tool: string;
  /** The org it writes to, for a run that writes. */
  target?: string;
  /** The plan it writes (`clone_org`). */
  plan?: string;
  /** When it started, an ISO date. */
  startedAt: string;
  /** The summary its script rewrites as it goes, for a clone. */
  summary?: string;
  /** How long its plan said it takes, in seconds. */
  expectedSeconds?: number;
  /** The server that runs it, once it is handed back: its process, and when that started. */
  server?: RunWriterHost;
  /**
   * Set by a server that touches this file every minute while the run goes
   * on: one that stopped doing so is gone, its id another process's since.
   */
  touched?: true;
  /** When that server saw its script end, an ISO date: absent while it runs. */
  endedAt?: string;
}

const metaSchema = z.object({
  handle: z.string().regex(RUN_HANDLE),
  tool: z.string().min(1),
  target: z.string().min(1).optional(),
  plan: z.string().min(1).optional(),
  startedAt: z.iso.datetime(),
  summary: z.string().min(1).optional(),
  expectedSeconds: z.number().nonnegative().optional(),
  server: z.object({ pid: z.number().int().positive(), startedAt: z.iso.datetime() }).optional(),
  touched: z.literal(true).optional(),
  endedAt: z.iso.datetime().optional(),
}) satisfies z.ZodType<RunMeta>;

/** How far two readings of when a process started may differ: the clocks they are read from. */
const STARTED_LEEWAY_MS = 60_000;

/** Whether `server` is running: a process of its id, started since the machine last did. */
function serverRunning(server: RunWriterHost): boolean {
  if (Date.parse(server.startedAt) < Date.now() - uptime() * 1000 - STARTED_LEEWAY_MS) return false;
  // This server's own id, given to a process before it: that one has ended.
  if (server.pid === THIS_HOST.pid) return server.startedAt === THIS_HOST.startedAt;
  return processRunning(server.pid);
}

/** The process whose lock is on the journal the run writes, its script's; none for a removal's. */
function scriptWriting(summary: RunSummaryRead | undefined): number | undefined {
  const writing = summary?.journal !== undefined ? forgeRunWriting(summary.journal) : undefined;
  return writing !== undefined && writing.removes !== true ? writing.pid : undefined;
}

/** What starts a run's script: told its own abort, and what hears its stderr as it goes. */
export type RunLauncher = (run: {
  signal: AbortSignal;
  onStderr: (text: string) => void;
}) => Promise<CommandRun>;

/** A run of a tool's script, from its start to the answer its tool gives of it. */
export class McpRun<Final = unknown> {
  private readonly controller = new AbortController();
  private readonly said = new LineTail();
  private ran: CommandRun | undefined;
  private final: Promise<Final> | undefined;
  /** Settles once the script has ended, with what it came to. */
  readonly ended: Promise<CommandRun>;
  /** Whether its call answered with its handle, and the registry keeps it. */
  handedBack = false;
  /** Settles once what a later server reads of a run handed back says that it ended. */
  kept: Promise<void> = Promise.resolve();

  constructor(
    readonly meta: RunMeta,
    launch: RunLauncher,
    onEnd: (run: McpRun<Final>) => void,
  ) {
    // Started on the next turn: a launcher that throws at once fails the run,
    // not whoever started it.
    this.ended = Promise.resolve()
      .then(() =>
        launch({ signal: this.controller.signal, onStderr: (text) => this.said.push(text) }),
      )
      .catch((err: unknown): CommandRun => ({
        code: FAILED_EXIT,
        stdout: '',
        stderr: `The script could not be started: ${err instanceof Error ? err.message : String(err)}`,
      }))
      .then((ran) => {
        this.ran = ran;
        onEnd(this);
        return ran;
      });
  }

  get handle(): string {
    return this.meta.handle;
  }

  /** What the script came to, once it has ended. */
  get result(): CommandRun | undefined {
    return this.ran;
  }

  /** Whether its script is still running. */
  get running(): boolean {
    return this.ran === undefined;
  }

  /** The last lines its script said. */
  tail(): string[] {
    return this.said.lines();
  }

  /** Stop its script as Ctrl-C stops it: it stops between two calls, and says what it wrote. */
  stop(): void {
    this.controller.abort();
  }

  /**
   * The answer its tool gives of it, made once from what the script came to
   * and given again to whoever asks after: what the tool adds once a run
   * has ended — a verification run, a plan marked written — is done once.
   */
  settled(make: (ran: CommandRun) => Promise<Final>): Promise<Final> {
    this.final ??= this.ended.then(make);
    return this.final;
  }
}

/** Where the registry keeps what a later server reads, and its clocks. */
export interface McpRunsOptions {
  /** The folder of the runs handed back: {@link runsDirOf} the journal folder. */
  dir: string;
  /** How long a call holds its script before it hands it back: {@link holdMsOf}. */
  holdMs: number;
  /** This machine's clock. */
  now?: () => Date;
  /** Tests: how often the file of a run under way is touched. */
  touchMs?: number;
  /** A clock that only goes forward, in milliseconds: how long a file was watched for a touch. */
  elapsed?: () => number;
}

/** How far a run under way is, as `run_status` says it. */
export interface RunProgress {
  elapsedSeconds: number;
  expectedSeconds?: number;
  /** What its summary says so far, for a clone that has written one. */
  summary?: RunSummaryRead;
  /** The last lines its script said. */
  tail: string[];
}

/** What a server reads of a run another server started: what it was, and its summary. */
export interface RunOnDisk {
  meta: RunMeta;
  summary?: RunSummaryRead;
  /**
   * The process that still runs it: the server that started it, or its
   * script, whose lock is on the run's journal, going on after a server that
   * was killed. Absent once the run has ended.
   */
  heldBy?: { pid: number; script?: true };
  /**
   * Set when it is not known yet whether the run goes on: its server has not
   * touched its file of late, and a process of its id runs, the server on a
   * machine that has just woken, or another that was given its id. Read again
   * `againInSeconds` later, the file says which.
   */
  unsure?: { pid: number; againInSeconds: number };
}

/** A run that writes to an org, or a call about to start one: its handle and its tool. */
export interface RunWriting {
  handle: string;
  meta: { tool: string; target?: string };
}

/** The runs of the tools of one server: see the module's comment. */
export class McpRuns<Final = unknown> {
  private readonly runs = new Map<string, McpRun<Final>>();
  /** The calls about to start a run that writes to an org, by handle: see {@link claim}. */
  private readonly claims = new Map<string, RunWriting>();
  /** The runs of silent servers, by handle: the last touch of each file, and since when it is watched. */
  private readonly silent = new Map<string, { touchedAt: number; since: number }>();
  private readonly now: () => Date;
  private readonly elapsed: () => number;

  constructor(private readonly options: McpRunsOptions) {
    this.now = options.now ?? (() => new Date());
    this.elapsed = options.elapsed ?? (() => performance.now());
  }

  /** How long a call holds its script before it hands the run back, in milliseconds. */
  get holdMs(): number {
    return this.options.holdMs;
  }

  /** The folder of the runs handed back, and of the whole answers kept. */
  get dir(): string {
    return this.options.dir;
  }

  /** A handle for the next run, made before it starts: its summary's file is named by it. */
  newHandle(): string {
    return stampedId('mr', this.now());
  }

  /** The file a clone of the run `handle` writes its summary to. */
  summaryPathOf(handle: string): string {
    return summaryPathOf(this.options.dir, handle);
  }

  /**
   * Start a run of a tool's script under an abort of its own. The registry
   * holds it while it runs, and once it has ended only if it was handed back.
   */
  start(meta: Omit<RunMeta, 'startedAt'>, launch: RunLauncher): McpRun<Final> {
    if (!isRunHandle(meta.handle)) throw new Error(`Not the handle of a run: ${meta.handle}`);
    const run = new McpRun<Final>(
      { ...meta, startedAt: this.now().toISOString() },
      launch,
      (ended) => {
        if (!ended.handedBack) this.runs.delete(ended.handle);
      },
    );
    // Ended before it was kept, as a script that cannot start does: not kept.
    if (run.running) this.runs.set(run.handle, run);
    this.release(run.handle);
    return run;
  }

  /**
   * Wait for `run` to end, `ms` at most: what its script came to, or nothing
   * when it is still running then.
   */
  async hold(
    run: McpRun<Final>,
    ms: number = this.options.holdMs,
  ): Promise<CommandRun | undefined> {
    if (!run.running) return run.result;
    let timer: NodeJS.Timeout | undefined;
    const elapsed = new Promise<undefined>((done) => {
      timer = setTimeout(() => done(undefined), Math.max(0, ms));
    });
    try {
      return await Promise.race([run.ended, elapsed]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Wait for `run` to end as `run_status` waits, `seconds` at most, held to 0
   * to {@link WAIT_SECONDS_MOST}: under the minute a client gives the call
   * that waits, which would otherwise be cancelled in turn.
   */
  waitFor(run: McpRun<Final>, seconds: number): Promise<CommandRun | undefined> {
    const held = Number.isFinite(seconds) ? Math.min(Math.max(0, seconds), WAIT_SECONDS_MOST) : 0;
    return this.hold(run, held * 1000);
  }

  /**
   * Hand `run` back to its caller: kept by the registry until the server
   * ends, what it is written beside its summary for another server, its
   * owner's alone: with the process of this one, then, once the run has
   * ended, when it did.
   */
  async handBack(run: McpRun<Final>): Promise<void> {
    run.handedBack = true;
    this.runs.set(run.handle, run);
    const file = metaPathOf(this.options.dir, run.handle);
    const meta: RunMeta = { ...run.meta, server: THIS_HOST, touched: true };
    await makePrivateDir(this.options.dir);
    await writePrivate(file, `${JSON.stringify(meta)}\n`);
    const touch = setInterval(() => {
      const at = this.now();
      utimes(file, at, at).catch(() => undefined);
    }, this.options.touchMs ?? TOUCH_MS);
    touch.unref();
    void run.ended.finally(() => clearInterval(touch));
    // Left unsaid, a run that ended reads as one this server still runs, until it ends too.
    run.kept = run.ended
      .then(() =>
        writePrivate(file, `${JSON.stringify({ ...meta, endedAt: this.now().toISOString() })}\n`),
      )
      .catch(() => undefined);
  }

  /** The run of `handle` this server holds: running, or handed back and ended. */
  get(handle: string): McpRun<Final> | undefined {
    return isRunHandle(handle) ? this.runs.get(handle) : undefined;
  }

  /** The runs this server holds. */
  all(): Array<McpRun<Final>> {
    return [...this.runs.values()];
  }

  /** A run of this server still writing to `target`, or a call about to start one. */
  busyWith(target: string): RunWriting | undefined {
    return (
      this.all().find((run) => run.running && run.meta.target === target) ??
      [...this.claims.values()].find((claim) => claim.meta.target === target)
    );
  }

  /**
   * Say that the call `handle` is about to start a run that writes to
   * `target`: {@link busyWith} names it from now on, until the run starts or
   * the call ends ({@link release}). Two calls sent together both found the
   * org free while each kept what it keeps before it starts, and both wrote.
   */
  claim(handle: string, tool: string, target: string): void {
    this.claims.set(handle, { handle, meta: { tool, target } });
  }

  /** Let go of what the call `handle` claimed: its run has started, or it starts none. */
  release(handle: string): void {
    this.claims.delete(handle);
  }

  /** A run of this server still running whose summary names the journal `journal`. */
  async underWayWith(journal: string): Promise<McpRun<Final> | undefined> {
    const asked = resolve(journal);
    for (const run of this.all()) {
      if (!run.running || run.meta.summary === undefined) continue;
      const said = (await readRunSummary(run.meta.summary))?.journal;
      if (said !== undefined && resolve(said) === asked) return run;
    }
    return undefined;
  }

  /** How far `run` is: its time, the time its plan gave it, its summary so far, its last lines. */
  async progress(run: McpRun<Final>): Promise<RunProgress> {
    const summary =
      run.meta.summary !== undefined ? await readRunSummary(run.meta.summary) : undefined;
    return {
      elapsedSeconds: Math.max(
        0,
        Math.round((this.now().getTime() - Date.parse(run.meta.startedAt)) / 1000),
      ),
      ...(run.meta.expectedSeconds !== undefined
        ? { expectedSeconds: run.meta.expectedSeconds }
        : {}),
      ...(summary ? { summary } : {}),
      tail: run.tail(),
    };
  }

  /**
   * What is on disk of the run `handle` a server handed back, this one or
   * one before it: nothing when no server did, or the handle is not one.
   */
  async readOnDisk(handle: string): Promise<RunOnDisk | undefined> {
    if (!isRunHandle(handle)) return undefined;
    const file = metaPathOf(this.options.dir, handle);
    let meta: RunMeta;
    let touchedAt: number;
    try {
      meta = metaSchema.parse(JSON.parse(await readFile(file, 'utf8')));
      touchedAt = (await stat(file)).mtimeMs;
    } catch {
      return undefined;
    }
    if (meta.handle !== handle) return undefined;
    const summary = meta.summary !== undefined ? await readRunSummary(meta.summary) : undefined;
    return { meta, ...(summary ? { summary } : {}), ...this.whoRuns(meta, summary, touchedAt) };
  }

  /**
   * The process that still runs the run `meta` says, by its server or by the
   * lock on its journal, or that it is not known yet.
   *
   * @param touchedAt - When its server last touched its file.
   */
  private whoRuns(
    meta: RunMeta,
    summary: RunSummaryRead | undefined,
    touchedAt: number,
  ): Pick<RunOnDisk, 'heldBy' | 'unsure'> {
    if (meta.endedAt !== undefined) return {};
    const script = scriptWriting(summary);
    if (meta.server !== undefined && serverRunning(meta.server)) {
      const { pid } = meta.server;
      const awaited = this.touchAwaitedMs(meta, touchedAt);
      if (awaited === undefined) return { heldBy: { pid } };
      // Its script writes, and a process of its server's id runs: the run goes on, whichever it is.
      if (awaited > 0) {
        return script !== undefined
          ? { heldBy: { pid } }
          : { unsure: { pid, againInSeconds: Math.ceil(awaited / 1000) } };
      }
    }
    return script !== undefined ? { heldBy: { pid: script, script: true } } : {};
  }

  /**
   * How long the touch of a silent server is still awaited, 0 once it is taken
   * for gone; nothing when it is not silent, or touches no file. A server
   * whose machine slept has not touched its file as it wakes, and its run,
   * alive, was said to have ended for up to a minute.
   */
  private touchAwaitedMs(meta: RunMeta, touchedAt: number): number | undefined {
    if (meta.touched !== true || this.now().getTime() - touchedAt <= TOUCHED_WITHIN_MS) {
      this.silent.delete(meta.handle);
      return undefined;
    }
    const watched = this.silent.get(meta.handle);
    if (watched?.touchedAt === touchedAt) {
      return Math.max(0, TOUCH_AWAITED_MS - (this.elapsed() - watched.since));
    }
    this.silent.set(meta.handle, { touchedAt, since: this.elapsed() });
    // Touched since it is watched, whatever this machine's clock says of when.
    return watched !== undefined ? undefined : TOUCH_AWAITED_MS;
  }

  /** Stop every run still running, as Ctrl-C stops it, and settle once each has ended. */
  async stopAll(): Promise<void> {
    const running = this.all().filter((run) => run.running);
    for (const run of running) run.stop();
    await Promise.allSettled(running.map((run) => run.ended));
    await Promise.allSettled(this.all().map((run) => run.kept));
  }

  /**
   * Remove the files of the runs handed back a day ago or more whose
   * journal is gone, or that named none: what a later server could still
   * say of them is said by nothing on disk any more. A run this server
   * holds is kept. The whole answers kept a day ago or more go too, and the
   * choices of a run whose server was killed before it took them away.
   *
   * @returns How many runs' files were removed.
   */
  async sweep(): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.options.dir);
    } catch {
      return 0;
    }
    const now = this.now().getTime();
    let removed = 0;
    for (const name of names) {
      const aged = AGED_FILE.exec(name)?.[1];
      if (aged !== undefined) {
        const file = join(this.options.dir, name);
        const kept = await stat(file).catch(() => undefined);
        if (isRunHandle(aged) && kept && now - kept.mtimeMs >= RUN_FILES_KEPT_MS) {
          await rm(file, { force: true });
        }
        continue;
      }
      const handle = name.replace(/\.meta\.json$/, '');
      if (handle === name || !isRunHandle(handle) || this.runs.has(handle)) continue;
      const meta = metaPathOf(this.options.dir, handle);
      const kept = await stat(meta).catch(() => undefined);
      if (!kept || now - kept.mtimeMs < RUN_FILES_KEPT_MS) continue;
      const read = await this.readOnDisk(handle);
      // A machine that slept a day: the server of the run may be about to touch its file.
      if (read?.unsure !== undefined) continue;
      const journal = read?.summary?.journal;
      if (journal !== undefined && (await stat(journal).catch(() => undefined))) continue;
      await rm(summaryPathOf(this.options.dir, handle), { force: true });
      await rm(meta, { force: true });
      removed++;
    }
    return removed;
  }
}

/** Write `content` to `file` in place of what it held, its owner's alone, never half written. */
export async function writePrivate(file: string, content: string): Promise<void> {
  const temp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  const handle = await open(temp, 'wx', CHECKPOINT_FILE_MODE);
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, file);
  } catch (error: unknown) {
    await rm(temp, { force: true });
    throw error;
  }
}
