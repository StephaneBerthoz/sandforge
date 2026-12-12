/**
 * What Review's comparison of the two orgs reads beside their describes,
 * through each org's connection: the target's `FieldDefinition`, which tells
 * a field its describe leaves out deployed and hidden from the user the clone
 * writes as from one it does not have; and whether the user SandForge reads
 * the source as holds View All Data, without which what discovery counted and
 * the run copies is what that user sees.
 *
 * Both are bounded, and counted. `FieldDefinition` is asked one object a
 * statement: sent a request each, one after the other, a source with several
 * currencies against a target with one sent a hundred in a row, one for each
 * object of the graph, and the comparison's minute ran out with the whole
 * Metadata row failed. They now go five a Tooling composite, two composites
 * in flight, within a bound of requests and of time; a field not read by then
 * is said unclassified, with why. The read of the source waits on nothing and
 * holds nothing: a source that does not answer holds the comparison no longer
 * than its own bound, and Review is told how the source is read whatever
 * became of the comparison. The read of the target's `EntityDefinition`, of
 * who may create an object the user the clone writes as may not, is counted
 * with them.
 *
 * In a module of its own so that the handler only calls it.
 */

import type { ForgeMetadataDiffEntry, ReadAs, UnreadWhy } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import type { OrgManager } from '../../core/connection/OrgManager.js';
import type { OrgRegistry } from '../../core/connection/OrgRegistry.js';
import type {
  DefinitionStatement,
  DefinitionsReader,
} from '../../core/metadata/fieldDefinitions.js';
import { readAsOf, readAsSaid, type ReadAsConnection } from '../../core/metadata/readAs.js';
import type { ForgeMetadataDiff } from './ForgeMetadataDiff.js';
import { readInComposites, type CompositeConnection } from './TargetAutomationReader.js';
import { toolingQueriesOver, type ToolingQueries } from './TargetGapReader.js';

/**
 * The most Tooling composites a comparison sends `FieldDefinition`: two
 * hundred statements at five a composite, twice the hundred objects Review
 * compares at most, one statement an object, which leaves room for the
 * queries an org halts and runs again.
 */
export const DEFINITION_REQUESTS_MOST = 40;

/**
 * Composites in flight at a time. Review starts the target's automation read
 * (`TargetAutomationReader`) and its gaps read (`TargetGapReader`) at the same
 * moment, four requests in flight each, beside the comparison's describes:
 * those two alone pass the six requests a Forge pass keeps in flight against
 * an org. Two keep the comparison's own share small.
 *
 * Asked live of a scratch org of a few hundred fields, a statement of
 * `FieldDefinition` took the org a few milliseconds, twenty-five in one
 * composite some twenty more than a request with none: the forty composites
 * end well within {@link REVIEW_READ_LIMITS}. An org of thousands of custom
 * fields was not measured. Nothing is taken up from one comparison to the
 * next: were a statement read there far slower, the end of a large graph
 * would stay unclassified at each comparison.
 */
export const DEFINITION_REQUESTS_IN_FLIGHT = 2;

/** How long the comparison's reads may take, from the moment it starts. */
export interface ReviewReadLimits {
  /**
   * Past it, `FieldDefinition` is sent nothing more, and each field not read
   * is said unclassified: within the minute the handler gives the whole
   * comparison, so that the describes, then who may create each object, are
   * read in time too.
   */
  definitionsWithinMs: number;
  /** Past it, the source is said read with permissions not read, and the comparison answers. */
  readAsWithinMs: number;
}

/** The bounds Review reads within. */
export const REVIEW_READ_LIMITS: ReviewReadLimits = {
  definitionsWithinMs: 40_000,
  readAsWithinMs: 10_000,
};

/** What the reads need of an org's connection: a query, its Tooling API, and its composites. */
export interface ReviewReadConnection extends ReadAsConnection, CompositeConnection {
  tooling: { query(soql: string): PromiseLike<{ done: boolean; records: unknown[] }> };
}

/** When a read of `FieldDefinition` stops sending, and what it tells of what it sends. */
export interface DefinitionReadBounds {
  /**
   * When it sends nothing more, in milliseconds since the epoch; and why a
   * statement not read by then is not, in English and by its code.
   */
  by?: { at: number; late: string; unread?: UnreadWhy };
  /** The caller's stop, past which it sends nothing more either. */
  signal?: AbortSignal;
  /** Told of each request it sends, once the connection is open. */
  sent?: () => void;
}

/** Why a statement is not read, in English and by the code the page says it by. */
interface NotRead {
  reason: string;
  unread?: UnreadWhy;
}

/** Why a statement the caller's stop left unsent is not read. */
const STOPPED: NotRead = {
  reason: 'not read: the comparison was stopped',
  unread: { code: 'STOPPED' },
};

/** Why a statement past {@link DEFINITION_REQUESTS_MOST} is not read. */
const PAST_THE_MOST: NotRead = {
  reason: `not read: past the ${DEFINITION_REQUESTS_MOST} requests a comparison sends FieldDefinition`,
  unread: { code: 'PAST_THE_MOST', limit: DEFINITION_REQUESTS_MOST },
};

/** A span of milliseconds in seconds, as the reasons say it. */
function secondsOf(ms: number): string {
  return `${ms / 1000} s`;
}

/**
 * Every statement of a read of `FieldDefinition` in Tooling composites
 * (`readInComposites`, `send`): five a composite,
 * {@link DEFINITION_REQUESTS_IN_FLIGHT} in flight,
 * {@link DEFINITION_REQUESTS_MOST} at most, and nothing sent once `bounds.by`
 * is past or the caller has stopped. Each statement is answered once: its
 * rows, the org's refusal, or why it was not read — by then, a statement
 * still without an answer, its request in flight included. An answer that
 * comes after is not taken.
 *
 * @returns The composites handed to `send`.
 */
export async function readDefinitionsInComposites(
  statements: readonly DefinitionStatement[],
  send: ToolingQueries,
  bounds: DefinitionReadBounds = {},
): Promise<number> {
  let sent = 0;
  let stopped: NotRead | undefined;
  const settled = new Set<DefinitionStatement>();
  const sentSoqls = new Set<string>();
  // Refused here, once stopped, though sent before: one the org halted that
  // was to go again. Its reason is SandForge's, never the org's.
  const keptBack = new Set<string>();
  const settle = (statement: DefinitionStatement, answer: () => void): void => {
    if (settled.has(statement)) return;
    settled.add(statement);
    answer();
  };
  let release = (): void => undefined;
  const stoppedNow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stop = (why: NotRead): void => {
    stopped ??= why;
    release();
  };
  const { by, signal } = bounds;
  const late: NotRead | undefined = by && {
    reason: by.late,
    ...(by.unread ? { unread: by.unread } : {}),
  };
  const timer =
    by && late ? setTimeout(() => stop(late), Math.max(0, by.at - Date.now())) : undefined;
  const onAbort = (): void => stop(STOPPED);
  if (signal?.aborted === true) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await Promise.race([
      readInComposites(
        async (soqls) => {
          if (stopped === undefined && by && late && Date.now() >= by.at) stop(late);
          if (stopped !== undefined) {
            const { reason } = stopped;
            for (const soql of soqls) keptBack.add(soql);
            return soqls.map(() => ({ refused: reason }));
          }
          sent++;
          for (const soql of soqls) sentSoqls.add(soql);
          return send(soqls);
        },
        [
          {
            queries: statements.map((statement) => ({
              soql: statement.soql,
              take: (records, more) => settle(statement, () => statement.take(records, more)),
              // One never sent, or kept back here, was left out by the bound
              // of requests, or by the stop; one sent, by the org.
              refused: (reason) =>
                settle(statement, () => {
                  if (sentSoqls.has(statement.soql) && !keptBack.has(statement.soql)) {
                    return statement.refused(reason);
                  }
                  const notRead = stopped ?? PAST_THE_MOST;
                  statement.refused(notRead.reason, notRead.unread);
                }),
            })),
            requests: DEFINITION_REQUESTS_MOST,
          },
        ],
        DEFINITION_REQUESTS_IN_FLIGHT,
      ),
      stoppedNow,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  for (const statement of statements) {
    const notRead = stopped ?? PAST_THE_MOST;
    settle(statement, () => statement.refused(notRead.reason, notRead.unread));
  }
  return sent;
}

/** Review's reads of the orgs `connect` opens. */
export interface ReviewOrgReads {
  /**
   * The reads of the `FieldDefinition` of `orgId`: a statement alone, as the
   * org pages it, or all of a read in Tooling composites, within `bounds`.
   */
  definitionsOf(orgId: string, bounds?: DefinitionReadBounds): DefinitionsReader;
  /**
   * How `orgId` is read, in one query, `sent` told as it goes. Never throws: a
   * read refused is permissions not read.
   */
  readAsOf(orgId: string, sent?: () => void): Promise<ReadAs>;
}

/** Review's reads of the orgs `connect` opens: see the module's comment. */
export function reviewOrgReads(
  connect: (orgId: string) => Promise<ReviewReadConnection>,
): ReviewOrgReads {
  return {
    definitionsOf: (orgId, bounds = {}) => ({
      tooling: async (soql) => {
        const conn = await connect(orgId);
        bounds.sent?.();
        const page = await conn.tooling.query(soql);
        return { done: page.done, records: page.records };
      },
      readAll: async (statements) =>
        readDefinitionsInComposites(
          statements,
          async (soqls) => {
            const conn = await connect(orgId);
            bounds.sent?.();
            return toolingQueriesOver(conn)(soqls);
          },
          bounds,
        ),
    }),
    readAsOf: (orgId, sent) =>
      readAsSaid(async () => {
        const conn = await connect(orgId);
        return readAsOf({
          query: (soql) => {
            sent?.();
            return conn.query(soql);
          },
        });
      }),
  };
}

/** The orgs Review compares, and the objects it compares them on. */
export interface ReviewComparison {
  sourceOrgId: string;
  targetOrgId: string;
  objectApiNames: string[];
}

/** The orgs the extension holds, whose connections the handler opens. */
export interface OrgsHeld {
  orgRegistry: OrgRegistry;
  orgManager: OrgManager;
}

/**
 * The requests a comparison sent beside the describes: the target's
 * `FieldDefinition` composites and its `EntityDefinition` read of who may
 * create an object closed there, and the read of how the source is read.
 */
export type ReviewRequests = { source: number; target: number };

/** What Review's comparison answers: the payload of `forge:metadata-diff:response`, as it is sent. */
export type ReviewCompared = {
  diffs: ForgeMetadataDiffEntry[];
  readAs: ReadAs;
  requests: ReviewRequests;
};

/** What a comparison that failed tells beside its error: `forge:metadata-diff:error`'s payload. */
export type ReviewFailed = { readAs: ReadAs; requests: ReviewRequests };

/** One comparison of Review, the read of the source started with it. */
export interface ReviewComparisonRun {
  /**
   * The two orgs' schemas compared, each field the target's describe leaves
   * out told by the target's `FieldDefinition`, with how the source is read
   * and what it sent. Throws what the comparison throws; `signal` stops its
   * reads of `FieldDefinition`.
   */
  compare(signal?: AbortSignal): Promise<ReviewCompared>;
  /**
   * How the source is read, whatever became of the comparison: started with
   * it, and said not read past its bound. Never throws.
   */
  readAs(): Promise<ReadAs>;
  /**
   * Of a comparison that failed or ran out of time, how the source is read
   * and the requests it had sent each org by then, the read of the source
   * among them once answered or past its bound. Never throws.
   */
  failed(): Promise<ReviewFailed>;
}

/** `read`, or `late` once `ms` have gone by without it. */
async function within<T>(read: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(late), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Review's comparison of the two orgs' schemas, and how the source is read,
 * within `limits` from the moment it starts: see the module's comment.
 *
 * @param connect - What opens an org's connection, or the orgs whose
 *   connections the extension opens.
 */
export function reviewComparison(
  diff: Pick<ForgeMetadataDiff, 'compare'>,
  { sourceOrgId, targetOrgId, objectApiNames }: ReviewComparison,
  connect: ((orgId: string) => Promise<ReviewReadConnection>) | OrgsHeld,
  limits: ReviewReadLimits = REVIEW_READ_LIMITS,
): ReviewComparisonRun {
  const reads = reviewOrgReads(
    typeof connect === 'function'
      ? connect
      : (orgId) => getJsforceConnection(orgId, connect.orgRegistry, connect.orgManager),
  );
  const requests = { source: 0, target: 0 };
  let readAs: Promise<ReadAs> | undefined;
  const readAsBounded = (): Promise<ReadAs> =>
    (readAs ??= within(
      reads.readAsOf(sourceOrgId, () => {
        requests.source++;
      }),
      limits.readAsWithinMs,
      {
        unread: `no answer within ${secondsOf(limits.readAsWithinMs)}`,
        code: 'NO_ANSWER_WITHIN',
        limit: limits.readAsWithinMs / 1000,
      },
    ));
  return {
    readAs: readAsBounded,
    failed: async () => ({ readAs: await readAsBounded(), requests: { ...requests } }),
    compare: async (signal) => {
      const asked = readAsBounded();
      const diffs = await diff.compare(sourceOrgId, targetOrgId, objectApiNames, {
        definitions: reads.definitionsOf(targetOrgId, {
          by: {
            at: Date.now() + limits.definitionsWithinMs,
            late: `not read within ${secondsOf(limits.definitionsWithinMs)}`,
            unread: { code: 'NOT_READ_WITHIN', limit: limits.definitionsWithinMs / 1000 },
          },
          ...(signal !== undefined ? { signal } : {}),
          sent: () => {
            requests.target++;
          },
        }),
        // The read of who may create an object the target user may not.
        sent: (sent) => {
          requests.target += sent;
        },
        ...(signal !== undefined ? { signal } : {}),
      });
      return { diffs, readAs: await asked, requests: { ...requests } };
    },
  };
}
