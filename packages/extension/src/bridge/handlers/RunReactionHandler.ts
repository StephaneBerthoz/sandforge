/**
 * What the target's automation did because of a run, read from the run's
 * results once a person asks for it (`run:reaction`): the read a command-line
 * run makes as it ends (`observeOrgReaction`), which the panel never made. It
 * costs the org requests, so nothing is read before the button that says how
 * many is pressed.
 *
 * The read is held to {@link RUN_REACTION_MOST} requests, half for what the
 * target's automation creates, which a command-line run knows from its gate,
 * half for the counts. Each module says of its own runs what a sweep of one is
 * told ({@link ReactionRunOf}); nothing is written, to the org or here.
 */

import type { Connection } from 'jsforce';
import { RUN_REACTION_MOST } from '@sandforge/shared';
import type { ForgeSweepListing, RunReactionAnswer, RunReactionModule } from '@sandforge/shared';

import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import { sweepOrgOf } from './removalSweep.js';
import { runReactionPayloadSchema, validatePayload } from '../validatePayload.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { TimeoutError, TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { ORG_REACTION_MOST, observeOrgReaction } from '../../modules/audit/orgReaction.js';
import type { SweepInput, SweepOrg } from '../../modules/forge/ForgeRunSweep.js';
import type {
  TargetAutomationDeps,
  TargetAutomationReader,
} from '../../modules/forge/TargetAutomationReader.js';

/** The requests the read of what the target's automation creates may send. */
const AUTOMATION_MOST = RUN_REACTION_MOST - ORG_REACTION_MOST;

/** How long the read may take: as long as the list of what a sweep would take. */
const REACTION_TIMEOUT_MS = 120_000;

/** The statements per object a run's window is read from: its first ids and its last. */
const DATING_STATEMENTS = 2;

/** What a module builds the input of a sweep over, in place of what its removals use. */
export interface ReactionRead {
  /** The org, every request of it counted against the read's limit. */
  org: SweepOrg;
  /** What reads the target's automation, held to its own share of the limit. */
  automation: Pick<TargetAutomationReader, 'read'>;
  signal: AbortSignal;
  datingStatements: number;
}

/** A run of a module, as the read is told of it. */
export interface ReactionRun {
  targetOrgId: string;
  /** The user the run kept it wrote as. */
  runUserId: string | undefined;
  /** Set when a removal of the run wrote: what it took is not there to count. */
  takenBack: boolean;
  /** Set when a call or a job of the run never had its answer: what it wrote has no id kept. */
  callsOpen: boolean;
  /** What a sweep of the run is told, read through what it is handed. */
  inputOf: (conn: Connection, read: ReactionRead) => Promise<SweepInput>;
}

/** A module's run by its id, or why nothing can be read of it, in words and as a code. */
export type ReactionRunOf = (
  runId: string,
) => Promise<ReactionRun | { refused: string; code: string }>;

/** Thrown by the read of the automation once its share of the requests is spent. */
class AutomationBudgetSpent extends Error {
  constructor() {
    super(`the read stopped at its limit of ${AUTOMATION_MOST} requests`);
    this.name = 'AutomationBudgetSpent';
  }
}

/**
 * `deps`, held to {@link AUTOMATION_MOST} requests: past them each read is
 * refused before it is sent, which the reader says of the part it was for.
 * What still names production is not read: a sweep looks at none of it.
 */
function withinBudget(deps: Required<TargetAutomationDeps>): {
  deps: TargetAutomationDeps;
  sent: () => number;
} {
  let sent = 0;
  const take = (): void => {
    if (sent >= AUTOMATION_MOST) throw new AutomationBudgetSpent();
    sent++;
  };
  // A query's next pages are told once it answered: they count from there.
  const paged =
    (read: TargetAutomationDeps['query']): TargetAutomationDeps['query'] =>
    async (orgId, soql) => {
      take();
      const answer = await read(orgId, soql);
      sent += Math.max(0, answer.requests - 1);
      return answer;
    };
  return {
    deps: {
      query: paged(deps.query),
      toolingQuery: paged(deps.toolingQuery),
      toolingQueries: async (orgId, soqls) => {
        take();
        return deps.toolingQueries(orgId, soqls);
      },
      toolingRetrieves: async (orgId, reads) => {
        take();
        return deps.toolingRetrieves(orgId, reads);
      },
    },
    sent: () => sent,
  };
}

/**
 * A view of `conn` that counts the requests sent through it. The window's own
 * connection serves every page: counted in place, it would keep a counter more
 * at each press.
 */
function counted(conn: Connection): { conn: Connection; sent: () => number } {
  let sent = 0;
  const view = Object.create(conn) as Connection;
  view.request = <R>(...args: Parameters<Connection['request']>) => {
    sent++;
    return conn.request<R>(...args);
  };
  return { conn: view, sent: () => sent };
}

/** Read what the target did because of `run`, within the limit. */
async function readReaction(
  conn: Connection,
  run: ReactionRun,
  signal: AbortSignal,
): Promise<RunReactionAnswer> {
  const { TargetAutomationReader, targetAutomationQueries } =
    await import('../../modules/forge/TargetAutomationReader.js');
  const automation = withinBudget(targetAutomationQueries(() => Promise.resolve(conn)));
  const reader = new TargetAutomationReader(automation.deps);
  const view = counted(conn);
  let automationGaps: ForgeSweepListing['automationGaps'];
  const reaction = await observeOrgReaction(
    sweepOrgOf(view.conn, 'run:reaction', signal),
    async (org, stopping) => {
      const input = await run.inputOf(conn, {
        org,
        automation: reader,
        signal: stopping,
        datingStatements: DATING_STATEMENTS,
      });
      automationGaps = input.automation.gaps;
      return input;
    },
    { runUserId: run.runUserId, signal, sent: view.sent },
  );
  return {
    reaction,
    requests: reaction.requests + automation.sent(),
    ...(automationGaps ? { automationGaps } : {}),
    ...(run.takenBack ? { takenBack: true as const } : {}),
    ...(run.callsOpen ? { callsOpen: true as const } : {}),
  };
}

/** Message types handled by RunReactionHandler. */
const RUN_REACTION_TYPES = new Set(['run:reaction']);

/** Answers `run:reaction`. */
export class RunReactionHandler implements DomainHandler {
  /**
   * @param deps - Injected handler dependencies.
   * @param runs - Where each module's runs are read from.
   */
  constructor(
    private readonly deps: HandlerDeps,
    private readonly runs: Readonly<Record<RunReactionModule, ReactionRunOf>>,
  ) {}

  async handle(msg: InboundRequest): Promise<boolean> {
    if (!RUN_REACTION_TYPES.has(msg.type)) return false;
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(runReactionPayloadSchema, msg, 'run:reaction:error', this.deps);
    if (!parsed) return true;
    const refuse = (err: unknown, code: string, retryable = false): void =>
      sendHandlerError(this.deps, 'run:reaction', 'run:reaction:error', msg, err, {
        code,
        ...(retryable ? { retryable } : {}),
      });
    const stop = new AbortController();
    try {
      const run = await this.runs[parsed.module](parsed.runId);
      if ('refused' in run) {
        refuse(new Error(run.refused), run.code);
        return true;
      }
      if (!this.deps.orgManager.getOrg(run.targetOrgId)) {
        refuse(
          new Error(
            'The org the run wrote to is no longer connected: connect it again to read what it did.',
          ),
          'ORG_GONE',
        );
        return true;
      }
      const answer = await new TimeoutManager(REACTION_TIMEOUT_MS).withTimeout(
        'run:reaction',
        async () =>
          readReaction(
            await getJsforceConnection(
              run.targetOrgId,
              this.deps.orgRegistry,
              this.deps.orgManager,
            ),
            run,
            stop.signal,
          ),
      );
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'run:reaction:response', answer),
      );
    } catch (err: unknown) {
      // What is still read goes no further.
      stop.abort();
      refuse(err, err instanceof TimeoutError ? 'TIMEOUT' : 'REACTION_ERROR', true);
    }
    return true;
  }
}
