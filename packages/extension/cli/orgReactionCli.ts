/**
 * The read a command-line run makes as it ends, of what the target's
 * automation did because of it (`observeOrgReaction`): built per command
 * from the builders its removal's sweep already uses, its budget held to the
 * requests the run's connection counts, a stop heard while it reads, and its
 * part of the summary and of the audit entry.
 *
 * A real `sandforge clone`, `sandforge seed` or `sandforge sync` that created
 * or wrote over a record reads it once its last write is through, its mute
 * given back and its checkpoint settled, before its summary. Never a dry run,
 * a rehearsal, a removal or a verify. It never changes how the run ends and
 * never throws: what it cannot read, its line says.
 */

import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation, MutedAutomation, RunOrgReaction } from '@sandforge/shared';

import {
  ORG_REACTION_MOST,
  observeOrgReaction,
  orgReactionLines,
  orgReactionOverBudget,
  orgReactionStopped,
} from '../src/modules/audit/orgReaction.js';
import type { ApiBudgetCheck } from '../src/modules/forge/ForgeRunGate.js';
import type { SweepInput, SweepOrg } from '../src/modules/forge/ForgeRunSweep.js';
import { toldOfUnanswered } from '../src/modules/forge/handWorkOfCalls.js';
import { seedSweepInput } from '../src/modules/seed/seedRunSweep.js';
import { unansweredRowsOf } from '../src/modules/sync/inFlightCall.js';
import type { SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { commandOf, typedWord } from './invocation.js';
import type { Tool } from './sandforge.js';
import {
  cliSweepInput,
  commandSweepTies,
  otherRunsOf,
  removalPlan,
  runSummaryOfFile,
  summarySweepTies,
  sweepOrgOf,
  syncRunSpanOf,
} from './sandforge-clone.js';
import { onStopSignal, stoppedByWords } from './stopSignals.js';

/** The statements per object the window of a Seed or a Sync run is read from: its first ids and its last. */
export const ORG_REACTION_DATING_STATEMENTS = 2;

/**
 * What a Seed or a Sync run kept of itself as it wrote: its file as read
 * back, or, of a run whose file could not be, what it says of itself.
 */
export type RunKeptForReaction = Pick<SyncRunKept, 'runId' | 'startedAt' | 'created'> &
  Partial<
    Pick<
      SyncRunKept,
      | 'overwritten'
      | 'firstWrittenAt'
      | 'lastWriteAt'
      | 'lastWrittenAt'
      | 'end'
      | 'inFlight'
      | 'brokenCalls'
      | 'jobs'
    >
  >;

/** What builds the input of the read: what a sweep of the run is told, over the org it is handed. */
export type OrgReactionInput = (org: SweepOrg, signal: AbortSignal) => Promise<SweepInput>;

/** How a command asks for the read. */
export interface OrgReactionAsk {
  /** The run's target connection: the only one the read uses. */
  conn: Connection;
  /** The command, as the API-usage warnings name it. */
  context: string;
  /** The user the run wrote as. */
  runUserId: string | undefined;
  inputOf: OrgReactionInput;
  /** The requests the run's connections sent, as counted (`countRequests`). */
  sent?: () => number;
  /**
   * Set when the run's gate let it through without the read, which alone
   * took it past what the target has left (`observeSkipped`): what is left.
   */
  overBudget?: { remaining: number };
  /** Whether a stop ended the run: the read is not made. */
  interrupted?: boolean;
}

/**
 * The `observe` part of a run's API requests, priced at its gate on a real
 * run and on a dry run, which prices what the real run would send. Nothing
 * for a run that writes nothing.
 */
export function observePartOf(writes: boolean): { observe?: number } {
  return writes ? { observe: ORG_REACTION_MOST } : {};
}

/**
 * Make the read: skipped when the run was stopped or its gate let it through
 * without it, otherwise bounded, a stop ending it before its next call, named.
 * Never throws.
 */
export async function readOrgReaction(ask: OrgReactionAsk): Promise<RunOrgReaction> {
  if (ask.interrupted) return orgReactionStopped(stoppedByWords());
  if (ask.overBudget) return orgReactionOverBudget(ask.overBudget.remaining);
  const stop = new AbortController();
  const release = onStopSignal(() => stop.abort());
  try {
    return await observeOrgReaction(
      sweepOrgOf(ask.conn, `${ask.context} after the run`, stop.signal),
      ask.inputOf,
      {
        runUserId: ask.runUserId,
        signal: stop.signal,
        stoppedWords: stoppedByWords,
        ...(ask.sent ? { sent: ask.sent } : {}),
      },
    );
  } catch {
    return orgReactionStopped(stoppedByWords());
  } finally {
    release();
  }
}

/**
 * The line that counts later what the jobs still running make: the
 * `--sweep-list` of the run's removal, from the file it is taken back from.
 */
export function sweepListLater(tool: Tool, file: string | undefined, target: string): string {
  return (
    `${commandOf(tool)} --remove ${file !== undefined ? typedWord(file) : '<its --json summary>'} ` +
    `--target ${typedWord(target)} --sweep-list`
  );
}

/**
 * What a run's lines say of the read, after its summary: a blank line, then
 * its block (`orgReactionLines`); nothing for a run that did not read.
 */
export function orgReactionSaid(
  reaction: RunOrgReaction | undefined,
  tool: Tool,
  file: string | undefined,
  target: string,
): string[] {
  return reaction ? ['', ...orgReactionLines(reaction, sweepListLater(tool, file, target))] : [];
}

/**
 * Whether a run's gate let it through without the read: what the target has
 * left, when only the read took it past (`ApiBudgetCheck.observeSkipped`).
 */
export function overBudgetOf(
  check: Pick<ApiBudgetCheck, 'verdict'> & { observeSkipped?: true; remaining?: number },
): Pick<OrgReactionAsk, 'overBudget'> {
  return check.observeSkipped === true && check.remaining !== undefined
    ? { overBudget: { remaining: check.remaining } }
    : {};
}

/** What a seed's gate read of the target's automation, as a sweep takes it: the read, or why it failed. */
function automationOrError(
  read: ForgeTargetAutomation | { unread: string },
): ForgeTargetAutomation | { error: string } {
  return typeof read.unread === 'string' ? { error: read.unread } : (read as ForgeTargetAutomation);
}

/**
 * A seed as its read after the run takes it: its file's, and every record the
 * run saw the target create that the file does not hold. A file the disk cut
 * short names the records of the calls whose answer it took, and those of the
 * last one were counted as hand work.
 *
 * @param kept - The run as its file keeps it; undefined when it kept none.
 */
export function seedRunForReaction(
  kept: SyncRunKept | undefined,
  known: {
    runId: string;
    startedAt: string;
    objectResults: ReadonlyArray<{ objectApiName: string; createdIds: readonly string[] }>;
  },
): RunKeptForReaction {
  const created = (kept?.created ?? []).map((object) => ({ ...object, ids: [...object.ids] }));
  const held = new Set(created.flatMap((object) => object.ids));
  for (const { objectApiName, createdIds } of known.objectResults) {
    const missing = createdIds.filter((id) => !held.has(id));
    const object = created.find((each) => each.objectApiName === objectApiName);
    if (object) object.ids = [...object.ids, ...missing];
    else if (missing.length > 0) created.push({ objectApiName, ids: missing });
  }
  return { ...(kept ?? { runId: known.runId, startedAt: known.startedAt }), created };
}

/**
 * The read after a real seed: its window from its file, the automation its
 * gate read, the user it wrote as as the run's own read of it said
 * (`keepRunUser`), and its gate's verdict. A target that has not said who the
 * session is by the run's end is not asked again: nothing waits on that read
 * (`runUser.ts`), and the read after the run is then not made (`noUser`).
 */
export async function seedOrgReaction(ask: {
  conn: Connection;
  target: string;
  organizationId: string;
  run: RunKeptForReaction;
  automation: ForgeTargetAutomation | { unread: string };
  runUserId: string | undefined;
  muted?: Pick<MutedAutomation, 'silenced' | 'stillRan'>;
  sent?: () => number;
  gate: ApiBudgetCheck;
  interrupted: boolean;
}): Promise<RunOrgReaction> {
  return readOrgReaction({
    conn: ask.conn,
    context: 'sandforge seed',
    runUserId: ask.runUserId,
    inputOf: runFileReactionInput({
      target: ask.target,
      organizationId: ask.organizationId,
      run: ask.run,
      automation: automationOrError(ask.automation),
      runUserId: ask.runUserId,
      ...(ask.muted ? { muted: ask.muted } : {}),
    }),
    ...(ask.sent ? { sent: ask.sent } : {}),
    ...overBudgetOf(ask.gate),
    interrupted: ask.interrupted,
  });
}

/**
 * The read after a real Sync run that created or wrote over a record: its
 * window from what its file keeps, widened by its writes; the automation its
 * gate read; the user it wrote as, as its own read said it; and its gate's
 * verdict, which may have let it through without the read.
 */
export async function syncOrgReaction(ask: {
  conn: Connection;
  target: string;
  organizationId: string;
  run: RunKeptForReaction;
  automation: ForgeTargetAutomation | undefined;
  runUserId: string | undefined;
  muted?: Pick<MutedAutomation, 'silenced' | 'stillRan'>;
  sent?: () => number;
  gate:
    | { verdict: ApiBudgetCheck['verdict']; observeSkipped?: true; remaining?: number }
    | undefined;
  interrupted: boolean;
}): Promise<RunOrgReaction> {
  return readOrgReaction({
    conn: ask.conn,
    context: 'sandforge sync',
    runUserId: ask.runUserId,
    inputOf: runFileReactionInput({
      target: ask.target,
      organizationId: ask.organizationId,
      run: ask.run,
      automation: ask.automation ?? { error: 'the target automation was not read' },
      runUserId: ask.runUserId,
      ...(ask.muted ? { muted: ask.muted } : {}),
    }),
    ...(ask.sent ? { sent: ask.sent } : {}),
    ...(ask.gate ? overBudgetOf(ask.gate) : {}),
    interrupted: ask.interrupted,
  });
}

/**
 * The read after a real clone that created or wrote over a record: its
 * window as the run read it back from the target, its records from the
 * summary it prints, the automation its gate read, the user it kept it wrote
 * as, and its gate's verdict.
 */
export async function cloneOrgReaction(ask: {
  conn: Connection;
  target: string;
  organizationId: string;
  document: unknown;
  automation: ForgeTargetAutomation;
  runUserId: string | undefined;
  sent?: () => number;
  gate: ApiBudgetCheck | undefined;
}): Promise<RunOrgReaction> {
  return readOrgReaction({
    conn: ask.conn,
    context: 'sandforge clone',
    runUserId: ask.runUserId,
    inputOf: cloneReactionInput(ask),
    ...(ask.sent ? { sent: ask.sent } : {}),
    ...(ask.gate ? overBudgetOf(ask.gate) : {}),
  });
}

/** The read's part of a summary: `orgReaction`, or nothing for a run that did not read. */
export function orgReactionJson(
  reaction: RunOrgReaction | undefined,
): { orgReaction: RunOrgReaction } | Record<string, never> {
  return reaction ? { orgReaction: reaction } : {};
}

/**
 * What a sweep of a Seed or a Sync run is told, from its file as it ended:
 * its window read from its first and last records of each object, widened by
 * its writes as its file dates them; what the target runs on its objects, as
 * its gate read it; the other runs of this machine in its window and its
 * mute, as its removal's sweep reads them (`seedRemovalSweepInput`).
 */
export function runFileReactionInput(ask: {
  target: string;
  organizationId: string;
  run: RunKeptForReaction;
  automation: ForgeTargetAutomation | { error: string };
  runUserId: string | undefined;
  muted?: Pick<MutedAutomation, 'silenced' | 'stillRan'>;
}): OrgReactionInput {
  const { run } = ask;
  return async (org, signal) => {
    const ties = commandSweepTies({
      otherRuns: await otherRunsOf({
        organizationId: ask.organizationId,
        alias: ask.target,
        span: syncRunSpanOf(run),
        own: { runId: run.runId, ids: run.created.flatMap((object) => object.ids) },
      }),
      ...(ask.muted ? { muted: ask.muted } : {}),
    });
    const input = await seedSweepInput(
      org,
      run.created,
      ask.automation,
      signal,
      run.firstWrittenAt !== undefined
        ? {
            at: run.firstWrittenAt,
            ...(run.lastWriteAt !== undefined ? { lastAt: run.lastWriteAt } : {}),
            serverTime: () => org.serverTime(),
          }
        : undefined,
      run.overwritten ?? [],
      { ...(ask.runUserId !== undefined ? { runUserId: ask.runUserId } : {}), ties },
      ORG_REACTION_DATING_STATEMENTS,
    );
    return { ...input, ...toldOfUnanswered(unansweredRowsOf(run)) };
  };
}

/**
 * What a sweep of a clone is told, from the summary it prints: read back as
 * `--remove` reads a summary, its ids from its journal past the bound; what
 * the target runs on its objects, as its gate read it; the other runs of this
 * machine in its window and its mute (`summarySweepTies`). The window is the
 * one the run read back from the target; what --upsert wrote over widens it
 * to the run's calls, which takes one request for the org's clock.
 */
export function cloneReactionInput(ask: {
  conn: Connection;
  target: string;
  organizationId: string;
  document: unknown;
  automation: ForgeTargetAutomation;
}): OrgReactionInput {
  return async (_org, signal) => {
    const read = await runSummaryOfFile('', JSON.stringify(ask.document), ask.target);
    if ('refusal' in read) throw new Error(`the run's summary ${read.refusal}`);
    const { summary } = read;
    const created = removalPlan(summary);
    const ties = await summarySweepTies(
      ask.organizationId,
      ask.target,
      summary,
      created,
      undefined,
      undefined,
    );
    return cliSweepInput(ask.conn, ask.target, summary, created, ties, {
      signal,
      automation: ask.automation,
    });
  };
}
