/**
 * TargetAutomationReader reads, before a Forge run writes, what the target org
 * runs on the objects the run writes: its active record-triggered flows, Apex
 * triggers, Process Builder processes, workflow rules, assignment rules and
 * duplicate rules; what of them runs once the save is committed, or sends
 * emails, notifications or text messages; and what keeps a flow quiet for the
 * user the run writes as.
 *
 * Run for real into a sandbox, a clone fired the target's record-triggered
 * flows on every record it created — on one object, flows that send an email
 * or a text message on creation — and nothing said so before the run. That
 * org kept its flows from starting for the users who held a custom permission,
 * `NOT({!$Permission.<name>})` in the start condition: assigned to the user
 * who cloned, it would have kept them quiet.
 *
 * Where each part comes from, as the orgs answered it:
 * - the flows from `FlowDefinitionView` over the regular API, whose
 *   `TriggerObjectOrEvent` names the object as an `EntityDefinition` —
 *   `TriggerObjectOrEventId` is the object's name for a standard one only —
 *   and whose `HasAsyncAfterCommitPath` says whether a flow has an
 *   asynchronous path before its metadata is read;
 * - the processes from the same view, `ProcessType = 'Workflow'`, in a query
 *   of their own: the view refuses an `OR` (`MALFORMED_QUERY`). A process
 *   keeps its object in its version's variables (`FlowVariableView`, the
 *   object of `myVariable_current`) and in its metadata;
 * - the triggers from `ApexTrigger` over the Tooling API, the one that gives
 *   it an `EntityDefinition`: the regular API's `ApexTrigger` has only
 *   `TableEnumOrId`;
 * - the workflow rules from `WorkflowRule` over the Tooling API, which names
 *   a standard object by its name and a custom one by its id, and has no
 *   `Active` of its own: active or not, and what a rule does, is in its
 *   `Metadata`;
 * - a start condition, the paths after commit, the actions and the objects
 *   its record-create elements create of a flow from
 *   the `Metadata` of its active version, `Flow` over the Tooling API, and a
 *   rule's from its own `Metadata`. The org gives `Metadata` one row per
 *   query: asked for two, it refuses with `MALFORMED_QUERY`. A Tooling
 *   composite retrieves {@link TOOLING_RETRIEVES_PER_REQUEST} flow versions
 *   or rules by id in one request, each with its `Metadata` — where it asks
 *   {@link TOOLING_QUERIES_PER_REQUEST} such queries at most, the most the
 *   org runs in one, to which a retrieve the org refuses falls back — and
 *   the read takes {@link CONDITION_REQUESTS_BOUND} requests of flows and
 *   {@link DEFINITION_REQUESTS_BOUND} of processes and rules at most, a
 *   subrequest the org halts sent again among them
 *   ({@link readInComposites}); one query a request, where no composite can
 *   be sent, it takes {@link CONDITIONS_BOUND} flows and
 *   {@link DEFINITIONS_BOUND} processes and rules. The definition a managed
 *   package hides comes with no refusal, emptied of all it does: it is told
 *   by what every definition holds ({@link holdsFlow}), never taken for a
 *   flow that does nothing;
 * - the actions and the creates of the flows a flow or a process calls, from
 *   their own versions, as its metadata holds the call alone
 *   (`calledFlows.ts`);
 * - the assignment rules from `AssignmentRule` (Case and Lead only), the
 *   duplicate rules from `DuplicateRule`, and the custom permissions of the
 *   user the read runs as — the user the run writes as — from
 *   `UserSetupEntityAccess`, all over the regular API;
 * - for a bypass that user does not hold, the permission sets that include
 *   it, from `SetupEntityAccess` joined to `PermissionSet`, and what each
 *   grants, counted from `SetupEntityAccess` and `ObjectPermissions`: the
 *   command that would assign the smallest is shown, never run;
 * - of those sets, the custom permissions each grants (`SetupEntityAccess`
 *   of the set, then `CustomPermission` by id), and the validation rules of
 *   the objects whose formula a custom permission keeps quiet, read as the
 *   gap reader reads them (`readValidationRuleBypasses`): what a run's mute,
 *   assigning a set for one bypass, lifts with it;
 * - with such a set, whether that user may assign it, from
 *   `UserPermissionAccess`, as the mute's lease asks it: a mute is not
 *   offered to a user who may not;
 * - which of the objects Change Data Capture publishes, from
 *   `PlatformEventChannelMember` over the Tooling API, and the triggers and
 *   flows on their change events, which run as the Automated Process user
 *   out of the mute's reach (`changeEventsRead.ts`): said apart from what
 *   fires, never asked about.
 *
 * A part the org refuses — no access, an API turned off — is said, and the
 * others are read all the same: the read never stops a run.
 */

import type {
  ForgeAutomationFired,
  ForgeCalledFlowUnread,
  ForgeBypassGrant,
  ForgeEmailLimit,
  ForgeFlowPath,
  ForgeFlowPermission,
  ForgeFlowStart,
  ForgeFlowSwitch,
  ForgeFlowTiming,
  ForgeGraph,
  ForgeMessageAction,
  ForgePermissionSetGrant,
  ForgeRunWrite,
  ForgeTargetAssignmentRule,
  ForgeTargetAutomation,
  ForgeTargetAutomationUnread,
  ForgeTargetDuplicateRule,
  ForgeTargetFlow,
  ForgeTargetObjectAutomation,
  ForgeTargetTrigger,
  ForgeTriggerEvent,
} from '@sandforge/shared';
import {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_OBJECT,
  SELLING_MODEL_OBJECT,
  SELLING_MODEL_OPTION_OBJECT,
  STATUS_NEEDS_CHILDREN,
  assignPermsetCommand,
  automationByWrite,
  automationMayCallOut,
  blindedBy,
  bypassAssignmentsOf,
  bypassPermissionsOf,
  heldBypassPermissionsOf,
  productionEndpointsToSay,
} from '@sandforge/shared';
import type { Connection } from 'jsforce';
import * as z from 'zod';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { networkFailureOf } from '../../core/common/isNetworkError.js';
import { TOOLING_REQUEST_WEIGHT } from '../../core/precheck/orgKindLive.js';
import {
  ASSIGN_RIGHT_SOQL,
  NO_ASSIGN_RIGHT,
  mayAssignPermissionSets,
} from './AutomationMuteLease.js';
import { CHANNEL_MEMBERS_QUERY } from '../realtime/publishingObjects.js';
import {
  CHANGE_EVENT_FLOWS_SOQL,
  changeEventsBeside,
  changeEventsLines,
  changeEventsOf,
  readsChangeEventFlows,
  rowsOrRefusal,
  type RowsOrRefusal,
} from './changeEventsRead.js';
import { auditTransportOf } from '../audit/auditOrg.js';
import { myDomainHostOf } from '../audit/orgHost.js';
import {
  outboundRefsOf,
  productionEndpointsLines,
  readRunEndpoints,
  RUN_ENDPOINTS_READ_MOST,
  withProductionEndpoints,
  type RunEndpointsRead,
} from '../audit/runEndpoints.js';
import { CALLED_QUERIES_MOST, flowsCalledBy, readCalledFlows } from './calledFlows.js';
import { recordCreatesOf } from './flowRecordCreates.js';
import { queryAllPages, type PagedQuerySource } from './queryAllPages.js';
import { resolveStageConfig } from './stages/ForgeStageConfig.js';
import { PRODUCT_OBJECT, catalogBeyond } from './stages/ScopeResolver.js';

/** What a query answered: the records of every page, and the requests that took. */
export interface QueryAnswer {
  records: Array<Record<string, unknown>>;
  requests: number;
}

/** Dependencies for {@link TargetAutomationReader}. */
export interface TargetAutomationDeps {
  /** A SOQL query on the regular API of an org, every page of it. */
  query: (orgId: string, soql: string) => Promise<QueryAnswer>;
  /** A SOQL query on the Tooling API of an org, every page of it. */
  toolingQuery: (orgId: string, soql: string) => Promise<QueryAnswer>;
  /**
   * Several queries of one page each on the Tooling API of an org, in one
   * request — {@link TOOLING_QUERIES_PER_REQUEST} at most, a Tooling
   * composite (`toolingCompositeBody`) — each answered on its own, in the
   * order asked (`toolingAnswersOf`). Without it, each start condition and
   * each definition takes a request of its own, and the read takes fewer.
   */
  toolingQueries?: (orgId: string, soqls: readonly string[]) => Promise<ToolingAnswer[]>;
  /**
   * Several flow versions or workflow rules of an org, retrieved whole by id
   * on its Tooling API in one request — {@link TOOLING_RETRIEVES_PER_REQUEST}
   * at most, a Tooling composite (`toolingRetrieveBody`) — each answered on
   * its own, in the order asked (`toolingRecordsOf`). Used beside
   * `toolingQueries`, whose queries read what the org refuses to retrieve.
   */
  toolingRetrieves?: (orgId: string, reads: readonly ToolingRetrieve[]) => Promise<ToolingAnswer[]>;
  /**
   * The integrations of an org that still name its production, and the
   * endpoints of the outbound messages a read names (`<Object>.<Name>`), read
   * once the automation is (`readRunEndpoints`); undefined of an org that is
   * no sandbox. Without it, nothing of them is read.
   */
  readEndpoints?: (
    orgId: string,
    outboundMessages: readonly string[],
  ) => Promise<RunEndpointsRead | undefined>;
}

/**
 * The Tooling objects a read retrieves by id: a flow version, a workflow rule,
 * a validation rule — each with its `Metadata`, which a query gives one row a
 * request.
 */
export type ToolingRetrievedObject = 'Flow' | 'WorkflowRule' | 'ValidationRule';

/** A record a Tooling composite retrieves whole by its id, its `Metadata` with it. */
export interface ToolingRetrieve {
  sobject: ToolingRetrievedObject;
  id: string;
}

/**
 * What one subrequest of a Tooling composite came to: a query's rows, or the
 * record a retrieve read as its one row; or the org's refusal of it alone —
 * `halted` when the org did not run it, its limit of queries a composite
 * reached ({@link TOOLING_QUERIES_PER_REQUEST}). `more` when the query's
 * answer says more pages follow (`done: false`): its rows are the first page
 * alone, which a composite never reads past.
 */
export type ToolingAnswer =
  | { records: Array<Record<string, unknown>>; more?: true }
  | { refused: string; halted?: true };

/**
 * Every page of `soql` from a connection, or from its Tooling API, and the
 * requests that took: one a page.
 */
export async function answerOf(
  source: PagedQuerySource<Record<string, unknown>>,
  soql: string,
): Promise<QueryAnswer> {
  const { records, pages } = await queryAllPages(source, soql);
  return { records, requests: pages };
}

/**
 * The most start conditions a read reads. The org gives a flow's metadata one
 * row per request; an org that runs many flows on the objects of a clone
 * would otherwise cost as many requests before Review shows anything.
 */
export const CONDITIONS_BOUND = 25;

/**
 * The most definitions of processes and workflow rules a read reads, one
 * request each, beside the start conditions of the flows: an org that still
 * runs its old automation often has dozens of rules on a case, many of them
 * inactive, which only a rule's definition tells.
 */
export const DEFINITIONS_BOUND = 15;

/**
 * The queries one Tooling composite holds: of the 25 subrequests a composite
 * takes, the org runs five queries at most, and halts every query after the
 * fifth with `PROCESSING_HALTED` ("Limit number of query or Collections in
 * Rest Operations reached."), as the Tooling API Developer Guide says of its
 * composite resource ("Up to five of these subrequests can be query
 * operations"). Run on a large client sandbox, a read that asked 25 a
 * composite had 20 of each halted, and the sweep of a removal said "20
 * flow(s) on the run's objects not read". Each query asks for one flow's or
 * one rule's `Metadata`, the one row a query of it gives.
 */
export const TOOLING_QUERIES_PER_REQUEST = 5;

/**
 * The flow versions or rules one Tooling composite retrieves by id
 * (`GET /tooling/sobjects/Flow/{id}`): every one of its subrequests. A
 * composite "can have up to 25 subrequests", of which "up to 5 … can be
 * sObject Collections or query operations, including Query and QueryAll
 * requests" (REST API Developer Guide, Composite); a retrieve is neither.
 * Asked on a Developer Edition, a composite of 25 retrieves of flow versions
 * came back with the `Metadata` of each, none halted, and one of 26 was
 * refused whole (`LIMIT_EXCEEDED`, "The request can’t contain more than 25
 * operations."). A workflow rule retrieved so comes with its `Metadata` too.
 */
export const TOOLING_RETRIEVES_PER_REQUEST = 25;

/**
 * The most requests a read sends for start conditions when it can send them
 * in composites: 1 500 flows retrieved, 300 by query. Run on a large client
 * sandbox, a clone's objects ran 242 record-triggered flows, and a read of
 * {@link CONDITIONS_BOUND}, one request each, left 217 of them "start
 * condition not read" — the org where the report matters most. Sixty
 * requests stay a sliver of a day's API budget, a subrequest the org halts
 * or refuses to retrieve is sent again among them, and the report says what
 * is still left unread past them.
 */
export const CONDITION_REQUESTS_BOUND = 60;

/**
 * The most requests a read sends for the definitions of processes and rules,
 * in composites: 500 retrieved, 100 by query.
 */
export const DEFINITION_REQUESTS_BOUND = 20;

/**
 * The most requests a read sends for the definitions of the flows other flows
 * call (`readCalledFlows`), none of them when no one calls another.
 */
export const CALLED_DEFINITION_REQUESTS_BOUND = 10;

/**
 * The most requests one read sends, of a page of each of its lists: the six
 * lists — flows, triggers, processes, workflow rules, assignment rules,
 * duplicate rules —, the start conditions and the definitions within their
 * bounds ({@link CONDITION_REQUESTS_BOUND}, {@link DEFINITION_REQUESTS_BOUND}),
 * the flows those call, listed then read
 * ({@link CALLED_DEFINITION_REQUESTS_BOUND}),
 * the custom permissions the user holds, the six reads of the permission sets
 * that grant a bypass the user lacks, and the validation rules such a set
 * lifts: their list, and their formulas within the gap reader's bound of
 * twenty requests (`FORMULA_REQUESTS_BOUND`); the two reads of Change
 * Data Capture: the objects it publishes, and the flows their events start;
 * and, of a sandbox, its integrations that still name production
 * ({@link RUN_ENDPOINTS_READ_MOST}). Counted as the org counts them: those
 * of the Tooling API — the triggers and the workflow rules, the conditions
 * and the definitions, the validation rules, what is published — twice.
 */
export const AUTOMATION_READ_MOST =
  4 +
  CALLED_QUERIES_MOST +
  1 +
  6 +
  1 +
  TOOLING_REQUEST_WEIGHT *
    (2 +
      CONDITION_REQUESTS_BOUND +
      DEFINITION_REQUESTS_BOUND +
      CALLED_DEFINITION_REQUESTS_BOUND +
      1 +
      20 +
      1) +
  RUN_ENDPOINTS_READ_MOST;

/**
 * Requests in flight at a time. Review compares the two orgs' metadata at the
 * same moment, two describes at a time: four more keep the target under the
 * six requests a Forge pass keeps in flight against an org
 * (`CONCURRENT_DESCRIBE_LIMIT`).
 */
const REQUESTS_IN_FLIGHT = 4;

/** The active record-triggered flows of an org, every object's. */
export const FLOWS_SOQL =
  'SELECT ApiName, NamespacePrefix, Label, TriggerType, RecordTriggerType, ' +
  'TriggerObjectOrEvent.QualifiedApiName, ActiveVersionId, HasAsyncAfterCommitPath ' +
  'FROM FlowDefinitionView WHERE IsActive = true ' +
  "AND TriggerType IN ('RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete')";

/** The active Apex triggers of an org, every object's, with the events each runs on. */
export const TRIGGERS_SOQL =
  'SELECT Name, NamespacePrefix, TableEnumOrId, EntityDefinition.QualifiedApiName, ' +
  'UsageBeforeInsert, UsageAfterInsert, UsageBeforeUpdate, UsageAfterUpdate, ' +
  "UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete FROM ApexTrigger WHERE Status = 'Active'";

/** The active Process Builder processes of an org, every object's. */
export const PROCESSES_SOQL =
  'SELECT ApiName, NamespacePrefix, Label, TriggerObjectOrEvent.QualifiedApiName, ' +
  "ActiveVersionId FROM FlowDefinitionView WHERE IsActive = true AND ProcessType = 'Workflow'";

/** The workflow rules of an org, every object's, active or not. */
export const WORKFLOW_RULES_SOQL =
  'SELECT Id, Name, NamespacePrefix, TableEnumOrId FROM WorkflowRule';

/** The active assignment rules of an org: Case and Lead have them. */
export const ASSIGNMENT_RULES_SOQL =
  'SELECT Name, SobjectType FROM AssignmentRule WHERE Active = true';

/** The active duplicate rules of an org, every object's. */
export const DUPLICATE_RULES_SOQL =
  'SELECT DeveloperName, MasterLabel, SobjectType FROM DuplicateRule WHERE IsActive = true';

/** The custom permissions the user the query runs as holds, `0CP` being theirs. */
export const USER_PERMISSIONS_SOQL =
  "SELECT DeveloperName, NamespacePrefix FROM UserSetupEntityAccess WHERE KeyPrefix = '0CP'";

/** The metadata of one version of a flow: the only way the org gives its start condition. */
export function conditionSoql(versionId: string): string {
  return `SELECT Metadata FROM Flow WHERE Id = '${versionId}'`;
}

/**
 * The body of a Tooling composite asking `soqls`, one query a subrequest,
 * each answered on its own: a query the org refuses fails alone.
 *
 * @param apiPath - The org's REST API path, `/services/data/vXX.X`.
 */
export function toolingCompositeBody(
  apiPath: string,
  soqls: readonly string[],
): {
  allOrNone: false;
  compositeRequest: Array<{ method: 'GET'; url: string; referenceId: string }>;
} {
  if (soqls.length > TOOLING_QUERIES_PER_REQUEST) {
    throw new Error(
      `A Tooling composite holds ${TOOLING_QUERIES_PER_REQUEST} queries, not ${soqls.length}`,
    );
  }
  return {
    allOrNone: false,
    compositeRequest: soqls.map((soql, index) => ({
      method: 'GET',
      url: `${apiPath}/tooling/query?q=${encodeURIComponent(soql)}`,
      referenceId: `q${index}`,
    })),
  };
}

/**
 * The body of a Tooling composite retrieving `reads` by id, one record a
 * subrequest, each answered on its own: a record the org will not give fails
 * alone.
 *
 * @param apiPath - The org's REST API path, `/services/data/vXX.X`.
 * @throws Past {@link TOOLING_RETRIEVES_PER_REQUEST} records, or for an id
 *   that is none.
 */
export function toolingRetrieveBody(
  apiPath: string,
  reads: readonly ToolingRetrieve[],
): {
  allOrNone: false;
  compositeRequest: Array<{ method: 'GET'; url: string; referenceId: string }>;
} {
  if (reads.length > TOOLING_RETRIEVES_PER_REQUEST) {
    throw new Error(
      `A Tooling composite retrieves ${TOOLING_RETRIEVES_PER_REQUEST} records, not ${reads.length}`,
    );
  }
  return {
    allOrNone: false,
    compositeRequest: reads.map(({ sobject, id }, index) => {
      // It goes into the subrequest's path: an id, or nothing.
      if (!SF_ID_RE.test(id)) throw new Error(`Not a record id: ${id}`);
      return {
        method: 'GET',
        url: `${apiPath}/tooling/sobjects/${sobject}/${id}`,
        referenceId: `r${index}`,
      };
    }),
  };
}

/** The code the org halts a subrequest of a composite with, past its limit of queries. */
const PROCESSING_HALTED = 'PROCESSING_HALTED';

const compositeAnswerSchema = z.object({
  compositeResponse: z.array(
    z.object({ body: z.unknown(), httpStatusCode: z.number(), referenceId: z.string() }).loose(),
  ),
});
const queryBodySchema = z
  .object({ done: z.boolean().optional(), records: z.array(z.record(z.string(), z.unknown())) })
  .loose();
const recordBodySchema = z.record(z.string(), z.unknown());
const refusalBodySchema = z.array(
  z.object({ errorCode: z.string().optional(), message: z.string().optional() }).loose(),
);

/**
 * The answers of a Tooling composite of `count` subrequests, each referenced
 * as `prefix` and its place, in the order asked: the rows `rowsOf` reads from
 * each one's body, or the org's refusal of it.
 *
 * @param what - What a subrequest is, as a refusal names it.
 * @throws When the answer is no composite answer.
 */
function compositeAnswersOf(
  raw: unknown,
  count: number,
  prefix: string,
  what: string,
  rowsOf: (body: unknown) => { records: Array<Record<string, unknown>>; more?: true } | undefined,
): ToolingAnswer[] {
  const parsed = compositeAnswerSchema.safeParse(raw);
  if (!parsed.success)
    throw new Error('The org answered the Tooling composite with no composite answer');
  const byRef = new Map(parsed.data.compositeResponse.map((sub) => [sub.referenceId, sub]));
  return Array.from({ length: count }, (_, index): ToolingAnswer => {
    const sub = byRef.get(`${prefix}${index}`);
    if (!sub) return { refused: `The org gave no answer to this ${what} of the composite` };
    if (sub.httpStatusCode < 400) {
      return (
        rowsOf(sub.body) ?? {
          refused: `The org answered with status ${sub.httpStatusCode} and no rows`,
        }
      );
    }
    const errors = refusalBodySchema.safeParse(sub.body);
    const first = errors.success ? errors.data[0] : undefined;
    return {
      refused: first
        ? [first.errorCode, first.message].filter(Boolean).join(': ')
        : `status ${sub.httpStatusCode}`,
      // Halted, the subrequest was not run. A composite's subrequests name
      // none of one another, so only the org's limit of queries halts one.
      ...(first?.errorCode === PROCESSING_HALTED ? { halted: true as const } : {}),
    };
  });
}

/**
 * The answers of a Tooling composite of `count` queries
 * ({@link toolingCompositeBody}), in the order asked: each query's rows, or
 * the org's refusal of it.
 *
 * @throws When the answer is no composite answer.
 */
export function toolingAnswersOf(raw: unknown, count: number): ToolingAnswer[] {
  return compositeAnswersOf(raw, count, 'q', 'query', (body) => {
    const parsed = queryBodySchema.safeParse(body);
    if (!parsed.success) return undefined;
    const { records, done } = parsed.data;
    return done === false ? { records, more: true } : { records };
  });
}

/**
 * The answers of a Tooling composite of `count` retrieves
 * ({@link toolingRetrieveBody}), in the order asked: each record as the one
 * row of its answer, or the org's refusal of it.
 *
 * @throws When the answer is no composite answer.
 */
export function toolingRecordsOf(raw: unknown, count: number): ToolingAnswer[] {
  return compositeAnswersOf(raw, count, 'r', 'retrieve', (body) => {
    const parsed = recordBodySchema.safeParse(body);
    return parsed.success ? { records: [parsed.data] } : undefined;
  });
}

/** A connection a Tooling composite is sent through, as jsforce's is. */
export interface CompositeConnection {
  version: string;
  request: (request: {
    method: 'POST';
    url: string;
    body: string;
    headers: Record<string, string>;
  }) => Promise<unknown>;
}

/**
 * Retrieves by id over a connection (`TargetAutomationDeps.toolingRetrieves`):
 * `POST /tooling/composite`, as the read's queries are sent.
 *
 * @param conn - The org's connection.
 */
export function toolingRetrievesOver(
  conn: CompositeConnection,
): (reads: readonly ToolingRetrieve[]) => Promise<ToolingAnswer[]> {
  return async (reads) =>
    toolingRecordsOf(
      await conn.request({
        method: 'POST',
        url: '/tooling/composite',
        body: JSON.stringify(toolingRetrieveBody(`/services/data/v${conn.version}`, reads)),
        headers: { 'Content-Type': 'application/json' },
      }),
      reads.length,
    );
}

/**
 * What reads an org's automation over the connection to it: the flows over
 * the regular API, the triggers and the start conditions over the Tooling
 * API, the start conditions and definitions many a request, the flow versions
 * and rules retrieved by id. Review's read in the extension, and a Seed
 * removal's sweep, read through it.
 *
 * @param connect - The connection to an org, by its id.
 */
export function targetAutomationQueries(
  connect: (orgId: string) => Promise<Connection>,
): Required<TargetAutomationDeps> {
  return {
    query: async (orgId, soql) => {
      const conn = await connect(orgId);
      return answerOf(
        {
          query: async (q) => conn.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
        },
        soql,
      );
    },
    toolingQuery: async (orgId, soql) => {
      const conn = await connect(orgId);
      return answerOf(
        {
          query: async (q) => conn.tooling.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.tooling.queryMore<Record<string, unknown>>(url),
        },
        soql,
      );
    },
    // The start conditions and definitions, many a request: one query each
    // left most flows of a large org unread.
    toolingQueries: async (orgId, soqls) => {
      const conn = await connect(orgId);
      const answer = await conn.request({
        method: 'POST',
        url: '/tooling/composite',
        body: JSON.stringify(toolingCompositeBody(`/services/data/v${conn.version}`, soqls)),
        headers: { 'Content-Type': 'application/json' },
      });
      return toolingAnswersOf(answer, soqls.length);
    },
    // The flow versions and rules themselves, retrieved by id: five times as
    // many a request as queries.
    toolingRetrieves: async (orgId, reads) => toolingRetrievesOver(await connect(orgId))(reads),
    // What still names production, of a sandbox: read through the connection
    // as `sandforge env audit` reads it.
    readEndpoints: async (orgId, outboundMessages) => {
      const conn = await connect(orgId);
      const host = myDomainHostOf(conn.instanceUrl);
      return readRunEndpoints(auditTransportOf(conn), {
        ...(host !== undefined ? { host } : {}),
        outboundMessages,
      });
    },
  };
}

/**
 * A query a read sends in a Tooling composite, and what becomes of its
 * answer. One that reads a record by its id names it (`retrieve`): the
 * record is retrieved instead, many more a composite than queries, and the
 * query is sent when the org will not retrieve it.
 */
export interface CompositeQuery {
  soql: string;
  retrieve?: ToolingRetrieve;
  /** Its rows; `more` when the org said more pages follow, the rows its first page alone. */
  take: (records: ReadonlyArray<Record<string, unknown>>, more?: true) => void;
  refused: (reason: string) => void;
}

/** Queries of one kind, and the most composites they may take, a halted query's again included. */
export interface CompositeBatch {
  queries: readonly CompositeQuery[];
  requests: number;
}

/** The two ways a composite reads: records retrieved by id, or queries. */
type CompositeRoute = 'retrieving' | 'waiting';

/** One batch's queries left to send, each way, and its requests left. */
interface CompositeQueue {
  /** The queries whose records are still to be retrieved. */
  retrieving: CompositeQuery[];
  /** The queries still to be sent as queries. */
  waiting: CompositeQuery[];
  left: number;
  /** Why a query the batch's requests leave unsent was not read. */
  reason?: string;
}

/**
 * Send `batches` in Tooling composites, `inFlightLimit` composites at a time,
 * the first batch's queries first; and return how many composites were sent.
 *
 * Given `retrieve`, the record a query names (`CompositeQuery.retrieve`) is
 * retrieved, {@link TOOLING_RETRIEVES_PER_REQUEST} a composite; one the org
 * will not retrieve is read by its query, and once a composite of retrieves
 * gives nothing back — refused whole, or each of them — every record left is:
 * the org will not take the route. Queries go
 * {@link TOOLING_QUERIES_PER_REQUEST} a composite at most. Room a batch leaves
 * in a composite goes to the batches after it that still have requests, for
 * none of theirs: run on a Developer Edition, a read's four start conditions
 * and one workflow rule took a composite each.
 *
 * A subrequest the org halts (`ToolingAnswer.halted`) was not run: it goes
 * again, before the queries not sent yet, and every composite sent its way
 * after it holds no more than the org ran of the one that halted it — an org
 * that runs fewer than it documents is read all the same, a few a request. A
 * query goes again only when the org ran another of its composite, so a read
 * always ends; and within its batch's requests, so the budget holds: a query
 * a batch's requests leave unsent is refused with the org's reason, and the
 * report says it was not read.
 */
export async function readInComposites(
  send: (soqls: readonly string[]) => Promise<ToolingAnswer[]>,
  batches: readonly CompositeBatch[],
  inFlightLimit: number,
  retrieve?: (reads: readonly ToolingRetrieve[]) => Promise<ToolingAnswer[]>,
): Promise<number> {
  const queues: CompositeQueue[] = batches.map((batch) => ({
    retrieving: retrieve ? batch.queries.filter((query) => query.retrieve !== undefined) : [],
    waiting: retrieve
      ? batch.queries.filter((query) => query.retrieve === undefined)
      : [...batch.queries],
    left: batch.requests,
  }));
  const size: Record<CompositeRoute, number> = {
    retrieving: TOOLING_RETRIEVES_PER_REQUEST,
    waiting: TOOLING_QUERIES_PER_REQUEST,
  };
  type Sent = { query: CompositeQuery; queue: CompositeQueue };
  /** Put `items` back first of their queue's `route`, in the order they were sent. */
  const back = (route: CompositeRoute, items: readonly Sent[]): void => {
    for (const queue of queues) {
      const own = items.filter((item) => item.queue === queue).map((item) => item.query);
      if (own.length > 0) queue[route].unshift(...own);
    }
  };
  /**
   * The org will not retrieve: every record left to retrieve is read by its
   * query, those of the composite it gave nothing back for first.
   */
  const retrieveNoMore = (reason: string, given: readonly Sent[]): void => {
    for (const queue of queues) {
      const own = given.filter((item) => item.queue === queue).map((item) => item.query);
      if (own.length === 0 && queue.retrieving.length === 0) continue;
      queue.reason ??= reason;
      queue.waiting.unshift(...own, ...queue.retrieving.splice(0));
    }
  };
  let sent = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const lead = queues.find(
        (q) => q.left > 0 && (q.retrieving.length > 0 || q.waiting.length > 0),
      );
      if (!lead) return;
      const route: CompositeRoute = lead.retrieving.length > 0 ? 'retrieving' : 'waiting';
      lead.left--;
      sent++;
      const chunk: Sent[] = [];
      for (const queue of queues) {
        if (queue !== lead && queue.left <= 0) continue;
        const room = size[route] - chunk.length;
        if (room <= 0) break;
        for (const query of queue[route].splice(0, room)) chunk.push({ query, queue });
      }
      let answers: ToolingAnswer[];
      try {
        answers =
          retrieve && route === 'retrieving'
            ? await retrieve(chunk.map(({ query }) => query.retrieve as ToolingRetrieve))
            : await send(chunk.map(({ query }) => query.soql));
      } catch (err: unknown) {
        const reason = extractErrorMessage(err);
        if (route === 'retrieving') retrieveNoMore(reason, chunk);
        else for (const { query } of chunk) query.refused(reason);
        continue;
      }
      const what = route === 'retrieving' ? 'retrieve' : 'query';
      const halted: Sent[] = [];
      const unretrieved: Sent[] = [];
      let taken = 0;
      let haltReason: string | undefined;
      let refusal: string | undefined;
      chunk.forEach((item, index) => {
        const answer: ToolingAnswer = answers[index] ?? {
          refused: `The org gave no answer to this ${what} of the composite`,
        };
        if ('records' in answer) {
          item.query.take(answer.records, answer.more);
          taken++;
        } else if (answer.halted) {
          halted.push(item);
          haltReason ??= answer.refused;
        } else if (route === 'retrieving') {
          unretrieved.push(item);
          refusal ??= answer.refused;
        } else item.query.refused(answer.refused);
      });
      if (route === 'retrieving' && taken === 0) {
        // Not one record given back: the org will not take the route.
        retrieveNoMore(refusal ?? haltReason ?? PROCESSING_HALTED, chunk);
        continue;
      }
      if (unretrieved.length > 0) {
        for (const { queue } of unretrieved) queue.reason ??= refusal;
        back('waiting', unretrieved);
      }
      if (halted.length === 0) continue;
      const ran = chunk.length - halted.length;
      if (ran === 0) {
        for (const { query } of halted) query.refused(haltReason ?? PROCESSING_HALTED);
        continue;
      }
      size[route] = Math.min(size[route], ran);
      for (const { queue } of halted) queue.reason = haltReason;
      back(route, halted);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, inFlightLimit) }, worker));
  for (const queue of queues) {
    for (const query of [...queue.retrieving, ...queue.waiting]) {
      query.refused(queue.reason ?? PROCESSING_HALTED);
    }
  }
  return sent;
}

/** The metadata of one workflow rule: the only way the org says whether it is active. */
export function ruleDefinitionSoql(ruleId: string): string {
  return `SELECT Metadata FROM WorkflowRule WHERE Id = '${ruleId}'`;
}

/** The variables of process versions, among which the object each process runs on. */
export function processObjectsSoql(versionIds: readonly string[]): string {
  const ids = versionIds.map((id) => `'${id}'`).join(', ');
  return `SELECT FlowVersionViewId, ApiName, ObjectType FROM FlowVariableView WHERE FlowVersionViewId IN (${ids})`;
}

/** The ids of custom objects, by which `WorkflowRule.TableEnumOrId` names them. */
export function customObjectIdsSoql(objectApiNames: readonly string[]): string {
  const names = objectApiNames.map((name) => `'${name}'`).join(', ');
  return `SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE QualifiedApiName IN (${names})`;
}

/** The custom permissions of these names, whatever their namespace: their ids and namespaces. */
export function customPermissionsSoql(developerNames: readonly string[]): string {
  const names = developerNames.map((name) => `'${name}'`).join(', ');
  return `SELECT Id, DeveloperName, NamespacePrefix FROM CustomPermission WHERE DeveloperName IN (${names})`;
}

/**
 * The permission sets that include these custom permissions and a user can be
 * assigned: a profile's own permission set, and one a permission set group
 * owns, cannot be.
 */
export function permissionSetsHoldingSoql(customPermissionIds: readonly string[]): string {
  const ids = customPermissionIds.map((id) => `'${id}'`).join(', ');
  return (
    'SELECT SetupEntityId, ParentId, Parent.Name, Parent.Label, Parent.NamespacePrefix ' +
    "FROM SetupEntityAccess WHERE SetupEntityType = 'CustomPermission' " +
    `AND SetupEntityId IN (${ids}) AND Parent.IsOwnedByProfile = false ` +
    'AND Parent.PermissionSetGroupId = null'
  );
}

/**
 * How much these permission sets grant, one count per object of `from`: the
 * setup entities they give access to (`SetupEntityAccess`), or the objects
 * they give permissions on (`ObjectPermissions`).
 */
export function permissionSetSizesSoql(
  from: 'SetupEntityAccess' | 'ObjectPermissions',
  permissionSetIds: readonly string[],
): string {
  const ids = permissionSetIds.map((id) => `'${id}'`).join(', ');
  return `SELECT ParentId, COUNT(Id) n FROM ${from} WHERE ParentId IN (${ids}) GROUP BY ParentId`;
}

/** A 15- or 18-character Salesforce id, as a flow version's must be before it goes in a query. */
const SF_ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;

/** An API name as it may go in a query: a custom object's, a namespace's included. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** The variable a process holds the record that started it in, of the process's object. */
const PROCESS_RECORD_VARIABLE = 'myvariable_current';

const TIMINGS: Readonly<Record<string, ForgeFlowTiming>> = {
  RecordBeforeSave: 'beforeSave',
  RecordAfterSave: 'afterSave',
  RecordBeforeDelete: 'beforeDelete',
};

const STARTS: Readonly<Record<string, ForgeFlowStart>> = {
  Create: 'create',
  Update: 'update',
  CreateAndUpdate: 'createAndUpdate',
  Delete: 'delete',
};

/**
 * The writes that start a process (its `TriggerType` metadata value) or a
 * workflow rule (its `triggerType`): an insert alone, or an insert and the
 * updates after it.
 */
const RULE_STARTS: Readonly<Record<string, ForgeFlowStart>> = {
  onCreateOnly: 'create',
  onAllChanges: 'createAndUpdate',
  onCreateOrTriggeringUpdate: 'createAndUpdate',
};

/** Each event of a trigger, by the `Usage…` flag that says it runs on it. */
const TRIGGER_EVENT_FLAGS: ReadonlyArray<[string, ForgeTriggerEvent]> = [
  ['UsageBeforeInsert', 'beforeInsert'],
  ['UsageAfterInsert', 'afterInsert'],
  ['UsageBeforeUpdate', 'beforeUpdate'],
  ['UsageAfterUpdate', 'afterUpdate'],
  ['UsageBeforeDelete', 'beforeDelete'],
  ['UsageAfterDelete', 'afterDelete'],
  ['UsageAfterUndelete', 'afterUndelete'],
];

/** What a flow's or a process's action sends, by its `actionType`. */
const MESSAGE_ACTIONS: Readonly<Record<string, ForgeMessageAction['kind']>> = {
  emailAlert: 'email',
  emailSimple: 'email',
  customNotificationAction: 'notification',
  outboundMessage: 'outbound',
};

/** The daily limit a flow's email counts against, by its `actionType`. */
const EMAIL_LIMITS: Readonly<Record<string, ForgeEmailLimit>> = {
  emailSimple: 'SingleEmail',
  emailAlert: 'DailyWorkflowEmails',
};

/** What a workflow rule's action sends, by its `type`. */
const RULE_MESSAGE_ACTIONS: Readonly<Record<string, ForgeMessageAction['kind']>> = {
  Alert: 'email',
  OutboundMessage: 'outbound',
};

/**
 * Words of an Apex action's name that say it sends text messages: the
 * platform has no action of its own for one, so an org sends them from a
 * class, often named after what it does or the provider it calls.
 */
const TEXT_MESSAGE_WORDS = new Set([
  'sms',
  'mms',
  'twilio',
  'whatsapp',
  'vonage',
  'nexmo',
  'messagebird',
  'plivo',
  'sinch',
]);

/** A flow, a process or a rule as the read holds it before its metadata is read. */
interface ReadFlow {
  /** The object it runs on; unknown for a process until its variables or metadata say. */
  objectApiName: string | undefined;
  /** The id its metadata is read by: a flow's or a process's version, a rule's own. */
  id: string | null;
  /** The namespace of the package that installed it, as its row says it; empty for the org's own. */
  namespace: string;
  /** The flows its metadata calls, by the names it writes them; absent when it calls none, or was not read. */
  calls?: string[];
  flow: ForgeTargetFlow;
}

/** The API name a relationship to an `EntityDefinition` names, if any. */
function entityName(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const name = (value as { QualifiedApiName?: unknown }).QualifiedApiName;
  return typeof name === 'string' && name !== '' ? name : undefined;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The value of `key` on what may be an object, unknown otherwise. */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** What may be a list of objects, as a list; none for anything else. */
function listOf(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item)
    : [];
}

/** A flow, a process or a rule as nothing of it has been read but its row. */
function unreadFlow(
  apiName: string,
  label: string,
  timing: ForgeFlowTiming,
  startsOn: ForgeFlowStart,
): ForgeTargetFlow {
  return {
    apiName,
    label: label || apiName,
    timing,
    startsOn,
    condition: 'notRead',
    permissions: [],
    paths: [],
    messages: [],
    switches: [],
  };
}

/**
 * A flow of `FlowDefinitionView`, or nothing for a row that names no object
 * or no timing the read knows. A save flow whose writes the org does not say
 * is taken as starting on both: said once too often rather than not at all.
 */
function flowOfRow(row: Record<string, unknown>): ReadFlow | undefined {
  const objectApiName = entityName(row.TriggerObjectOrEvent);
  const timing = TIMINGS[text(row.TriggerType)];
  if (!objectApiName || !timing) return undefined;
  const startsOn =
    timing === 'beforeDelete'
      ? 'delete'
      : (STARTS[text(row.RecordTriggerType)] ?? 'createAndUpdate');
  const versionId = text(row.ActiveVersionId);
  const flow = unreadFlow(text(row.ApiName), text(row.Label), timing, startsOn);
  // Known before the metadata is read: said of a flow past the bound too.
  if (row.HasAsyncAfterCommitPath === true) flow.paths = [{ kind: 'async' }];
  return {
    objectApiName,
    id: SF_ID_RE.test(versionId) ? versionId : null,
    namespace: text(row.NamespacePrefix),
    flow,
  };
}

/**
 * A process of `FlowDefinitionView`. Taken as starting on a record created or
 * updated until its definition says which: said once too often rather than
 * not at all.
 */
function processOfRow(row: Record<string, unknown>): ReadFlow {
  const versionId = text(row.ActiveVersionId);
  return {
    objectApiName: entityName(row.TriggerObjectOrEvent),
    id: SF_ID_RE.test(versionId) ? versionId : null,
    namespace: text(row.NamespacePrefix),
    flow: unreadFlow(text(row.ApiName), text(row.Label), 'afterSave', 'createAndUpdate'),
  };
}

/** A trigger of `ApexTrigger`, with its object, or nothing for a row that names neither. */
function triggerOfRow(
  row: Record<string, unknown>,
): { objectApiName: string; trigger: ForgeTargetTrigger } | undefined {
  const objectApiName = entityName(row.EntityDefinition) ?? (text(row.TableEnumOrId) || undefined);
  const name = text(row.Name);
  if (!objectApiName || !name) return undefined;
  const namespace = text(row.NamespacePrefix);
  return {
    objectApiName,
    trigger: {
      name: namespace ? `${namespace}.${name}` : name,
      events: TRIGGER_EVENT_FLAGS.filter(([flag]) => row[flag] === true).map(([, event]) => event),
    },
  };
}

/**
 * The order start conditions are read in, so the bound leaves out the least
 * telling: the flows after the save of a created record first — those send
 * the emails and the messages — then the ones before it, then the flows of an
 * update, then those of a delete.
 */
function conditionRank(flow: ForgeTargetFlow): number {
  const onInsert = flow.startsOn === 'create' || flow.startsOn === 'createAndUpdate';
  if (onInsert) return flow.timing === 'afterSave' ? 0 : 1;
  return flow.startsOn === 'update' ? 2 : 3;
}

/**
 * The custom permissions a flow's start condition names, each with whether it
 * keeps the flow from starting for the user who holds it.
 *
 * Any `$Permission.<name>` in the start counts as named: in its formula, or as
 * the value of a condition. One is a bypass when the formula requires it not
 * held: negated — `NOT({!$Permission.X})`, alone or among the terms the
 * formula requires together, or `NOT(OR(…))` over alternatives one of which
 * is the permission — or compared with false. Named any other way —
 * `{!$Permission.X}` alone starts the flow for the users who hold it —
 * assigning it would not keep the flow quiet.
 */
export function permissionsNamed(start: unknown): ForgeFlowPermission[] {
  const named = new Set(
    globalsIn(JSON.stringify(start ?? null))
      .filter((reference) => kindOf(reference) === 'Permission')
      .map(permissionName),
  );
  if (named.size === 0) return [];
  const formula = field(start, 'filterFormula');
  const bypassing = new Set(
    (typeof formula === 'string' ? deniedIn(formula) : [])
      .filter((test) => kindOf(test.reference) === 'Permission' && test.value === undefined)
      .map((test) => permissionName(test.reference)),
  );
  return [...named]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, bypass: bypassing.has(name) }));
}

/**
 * What else than a custom permission keeps a flow from starting, as its start
 * formula requires it — or a workflow rule's criteria: a custom setting, a
 * field of the user, the user's profile or a custom metadata record, negated
 * or compared, among the terms the formula requires together. One the start
 * only names — `$User.Id` in a filter on the owner — keeps nothing quiet, and
 * is left out.
 */
export function switchesNamed(formula: unknown): ForgeFlowSwitch[] {
  if (typeof formula !== 'string') return [];
  return dedupe(deniedIn(formula))
    .filter((test) => kindOf(test.reference) !== 'Permission')
    .map((test) => ({ ...test, where: 'start' as const, bypass: true }));
}

/**
 * The fields of the record a flow's start requires filled: in its formula,
 * `NOT(ISBLANK(…))` or `NOT(ISNULL(…))` of a field of `$Record` among the
 * terms it requires together; in its filters, "is null: false" when the
 * filters are required together. A record saved with one of them empty
 * does not start the flow: run for real, a flow that opens a task under each
 * contact created under an account was counted under contacts seeded with no
 * account, and a seed that fitted was refused for the tasks.
 */
export function fieldsRequiredFilled(start: unknown): string[] {
  const formula = field(start, 'filterFormula');
  if (typeof formula === 'string' && formula.trim() !== '') {
    return [
      ...new Set(
        conjuncts(formula).flatMap((term) => {
          const filled = filledBy(term);
          return filled ? [filled] : [];
        }),
      ),
    ];
  }
  const filters = listOf(field(start, 'filters'));
  if (filters.length === 0 || !requiredTogether(text(field(start, 'filterLogic')), filters.length))
    return [];
  return [
    ...new Set(
      filters
        .filter(
          (filter) =>
            text(filter.operator) === 'IsNull' && field(filter.value, 'booleanValue') === false,
        )
        .map((filter) => text(filter.field))
        .filter((name) => RECORD_FIELD_NAME.test(name)),
    ),
  ];
}

/** A field of the record, one level, no parent's: `AccountId`, `Parent__c`. */
const RECORD_FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** A field of `$Record` as a formula names it, merge field braces or not; the field captured. */
const RECORD_FIELD = /^(?:\{!\s*)?\$Record\.([A-Za-z][A-Za-z0-9_]*)\s*\}?$/i;

/** The field a term requires filled — `NOT(ISBLANK(<field>))`, `NOT(ISNULL(<field>))` — if it is one. */
function filledBy(term: string): string | undefined {
  const negated = callOf(term, 'NOT');
  if (negated === undefined) return undefined;
  const inner = unwrapped(negated);
  const tested = callOf(inner, 'ISBLANK') ?? callOf(inner, 'ISNULL');
  return tested === undefined ? undefined : RECORD_FIELD.exec(tested.trim())?.[1];
}

/**
 * Whether a start's filters are all required: its logic `and`, one filter
 * alone, or a logic of its own that joins every one of them with AND.
 */
function requiredTogether(logic: string, count: number): boolean {
  const said = logic.trim().toLowerCase();
  if (said === 'and' || (count === 1 && said !== 'or')) return true;
  if (!/^\d+(\s+and\s+\d+)*$/.test(said)) return false;
  const named = new Set(said.split(/\s+and\s+/).map(Number));
  return Array.from({ length: count }, (_, i) => i + 1).every((n) => named.has(n));
}

/** The kinds of global a condition tests of the user who writes or of the org's settings. */
type GlobalKind = 'Permission' | 'Setup' | 'User' | 'Profile' | 'CustomMetadata';

const GLOBAL_KINDS: Readonly<Record<string, GlobalKind>> = {
  permission: 'Permission',
  setup: 'Setup',
  user: 'User',
  profile: 'Profile',
  custommetadata: 'CustomMetadata',
};

/**
 * A global and the value that makes a test of it pass or fail: absent for a
 * checkbox, or a permission, held — true.
 */
interface GlobalTest {
  reference: string;
  value?: string;
}

/** The path of a global after its kind: `Bypass__c.Flows__c`, `Name`, `X`. */
const GLOBAL_PATH = String.raw`[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*`;

/** A global wherever it stands. */
const GLOBAL_REFERENCE = new RegExp(
  String.raw`\$(?:Permission|Setup|User|Profile|CustomMetadata)\.${GLOBAL_PATH}`,
  'gi',
);

/** A global as a formula writes it, merge field braces or not; the global captured. */
const GLOBAL_TERM = String.raw`(?:\{!\s*)?(\$(?:Permission|Setup|User|Profile|CustomMetadata)\.${GLOBAL_PATH})\s*\}?`;

/** A term that is one global and nothing else. */
const ONE_GLOBAL = new RegExp(`^${GLOBAL_TERM}$`, 'i');

/** One global after a NOT with no parentheses. */
const BARE_NOT = new RegExp(`^NOT\\s+${GLOBAL_TERM}$`, 'i');

/** A global compared with a boolean, either way round. */
const COMPARED = new RegExp(
  `^(?:${GLOBAL_TERM}\\s*(==?|<>|!=)\\s*(TRUE|FALSE)|(TRUE|FALSE)\\s*(==?|<>|!=)\\s*${GLOBAL_TERM})$`,
  'i',
);

/** A text a formula writes, in either quotes. */
const QUOTED = String.raw`("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')`;

/** A global compared with a text, either way round. */
const COMPARED_TEXT = new RegExp(
  `^(?:${GLOBAL_TERM}\\s*(==?|<>|!=)\\s*${QUOTED}|${QUOTED}\\s*(==?|<>|!=)\\s*${GLOBAL_TERM})$`,
  'i',
);

/** A global with its kind spelled as Salesforce spells it, its path as the flow wrote it. */
function canonical(reference: string): string {
  const dot = reference.indexOf('.');
  const kind = GLOBAL_KINDS[reference.slice(1, dot).toLowerCase()];
  return kind ? `$${kind}${reference.slice(dot)}` : reference;
}

/** The kind of a global, once canonical. */
function kindOf(reference: string): GlobalKind | undefined {
  return GLOBAL_KINDS[reference.slice(1, reference.indexOf('.')).toLowerCase()];
}

/** The name of a custom permission a `$Permission` global names. */
function permissionName(reference: string): string {
  return reference.slice(reference.indexOf('.') + 1);
}

/** Every global named in `source`, each once, canonical. */
function globalsIn(source: string): string[] {
  return [...new Set([...source.matchAll(GLOBAL_REFERENCE)].map((match) => canonical(match[0])))];
}

/** A value that is one global and nothing else. */
const ONLY_A_GLOBAL = new RegExp(`^${GLOBAL_REFERENCE.source}$`, 'i');

/** Whether `name` is a global. */
function isGlobal(name: unknown): name is string {
  return typeof name === 'string' && ONLY_A_GLOBAL.test(name);
}

/** Whether two globals are the same: a formula's merge fields are not case-sensitive. */
function sameGlobal(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The text a formula's quoted literal holds. */
function unquoted(literal: string): string {
  return literal.slice(1, -1).replace(/\\(.)/g, '$1');
}

/** The same tests, each once. */
function dedupe(tests: readonly GlobalTest[]): GlobalTest[] {
  const seen = new Map<string, GlobalTest>();
  for (const test of tests) seen.set(`${test.reference.toLowerCase()}=${test.value ?? ''}`, test);
  return [...seen.values()];
}

/** Whether `tests` hold `test`: the same global, the same value. */
function holds(tests: readonly GlobalTest[], test: GlobalTest): boolean {
  return tests.some((t) => sameGlobal(t.reference, test.reference) && t.value === test.value);
}

/**
 * The tests each of which, holding, makes `expression` false: a test denied
 * by one of the terms the expression requires together.
 */
function deniedIn(expression: string): GlobalTest[] {
  return conjuncts(expression).flatMap(denied);
}

/**
 * The tests each of which, holding, makes `expression` true: a test one of
 * its alternatives is alone.
 */
function affirmedIn(expression: string): GlobalTest[] {
  return disjuncts(expression).flatMap(affirmed);
}

/** The tests that, holding, make a single term false. */
function denied(term: string): GlobalTest[] {
  const compared = COMPARED.exec(term);
  if (compared) {
    const [, leftName, leftOp, leftValue, rightValue, rightOp, rightName] = compared;
    const op = leftOp ?? rightOp;
    const value = (leftValue ?? rightValue).toUpperCase();
    const negates = op.startsWith('=') ? value === 'FALSE' : value === 'TRUE';
    return negates ? [{ reference: canonical(leftName ?? rightName) }] : [];
  }
  const comparedText = COMPARED_TEXT.exec(term);
  if (comparedText) {
    const [, leftName, leftOp, leftText, rightText, rightOp, rightName] = comparedText;
    const op = leftOp ?? rightOp;
    return op.startsWith('=')
      ? []
      : [{ reference: canonical(leftName ?? rightName), value: unquoted(leftText ?? rightText) }];
  }
  const negated = callOf(term, 'NOT');
  if (negated === undefined) {
    // `NOT {!$Permission.X}`, as the condition is sometimes quoted: the
    // platform's NOT takes parentheses, and without them it is read for one
    // global only.
    const bare = BARE_NOT.exec(term);
    return bare ? [{ reference: canonical(bare[1]) }] : [];
  }
  return affirmedIn(negated);
}

/** The tests that, holding, make a single term true. */
function affirmed(term: string): GlobalTest[] {
  const one = ONE_GLOBAL.exec(term);
  if (one) return [{ reference: canonical(one[1]) }];
  const compared = COMPARED.exec(term);
  if (compared) {
    const [, leftName, leftOp, leftValue, rightValue, rightOp, rightName] = compared;
    const op = leftOp ?? rightOp;
    const value = (leftValue ?? rightValue).toUpperCase();
    const affirms = op.startsWith('=') ? value === 'TRUE' : value === 'FALSE';
    return affirms ? [{ reference: canonical(leftName ?? rightName) }] : [];
  }
  const comparedText = COMPARED_TEXT.exec(term);
  if (comparedText) {
    const [, leftName, leftOp, leftText, rightText, rightOp, rightName] = comparedText;
    const op = leftOp ?? rightOp;
    return op.startsWith('=')
      ? [{ reference: canonical(leftName ?? rightName), value: unquoted(leftText ?? rightText) }]
      : [];
  }
  const negated = callOf(term, 'NOT');
  return negated === undefined ? [] : deniedIn(negated);
}

/**
 * The terms a formula requires together: the arguments of a top-level
 * `AND(…)`, the operands of `&&`, each read again the same way.
 */
function conjuncts(expression: string): string[] {
  const term = unwrapped(expression);
  const call = callOf(term, 'AND');
  if (call) return splitTopLevel(call, ',').flatMap(conjuncts);
  const operands = splitTopLevel(term, '&&');
  if (operands.length > 1) return operands.flatMap(conjuncts);
  return [term];
}

/**
 * The alternatives of a formula: the arguments of a top-level `OR(…)`, the
 * operands of `||`, each read again the same way.
 */
function disjuncts(expression: string): string[] {
  const term = unwrapped(expression);
  const call = callOf(term, 'OR');
  if (call) return splitTopLevel(call, ',').flatMap(disjuncts);
  const operands = splitTopLevel(term, '||');
  if (operands.length > 1) return operands.flatMap(disjuncts);
  return [term];
}

/** The arguments of `name(…)` when the whole term is that call. */
function callOf(term: string, name: string): string | undefined {
  const match = new RegExp(`^${name}\\s*\\(([\\s\\S]*)\\)$`, 'i').exec(term);
  return match && balanced(match[1]) ? match[1] : undefined;
}

/** The term without the parentheses that wrap the whole of it. */
function unwrapped(expression: string): string {
  let term = expression.trim();
  while (term.startsWith('(') && term.endsWith(')') && balanced(term.slice(1, -1))) {
    term = term.slice(1, -1).trim();
  }
  return term;
}

/** Whether no parenthesis outside a string closes one not opened before it, and all are closed. */
function balanced(expression: string): boolean {
  let depth = 0;
  for (const { char, quoted } of characters(expression)) {
    if (quoted) continue;
    if (char === '(') depth++;
    else if (char === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

/** The parts of `expression` between the separators outside any parenthesis or string. */
function splitTopLevel(expression: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (const { char, index, quoted } of characters(expression)) {
    if (quoted) continue;
    if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (depth === 0 && expression.startsWith(separator, index)) {
      parts.push(expression.slice(from, index).trim());
      from = index + separator.length;
    }
  }
  parts.push(expression.slice(from).trim());
  return parts.filter((part) => part !== '');
}

/** Each character of a formula, and whether it stands inside a string literal. */
function* characters(
  expression: string,
): Generator<{ char: string; index: number; quoted: boolean }> {
  let quote: string | null = null;
  for (let index = 0; index < expression.length; index++) {
    const char = expression[index];
    if (quote) {
      if (char === '\\') index++;
      else if (char === quote) quote = null;
      yield { char, index, quoted: true };
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      yield { char, index, quoted: true };
      continue;
    }
    yield { char, index, quoted: false };
  }
}

/** A condition of a Decision's outcome, as a flow's metadata writes it. */
interface FlowCondition {
  leftValueReference?: unknown;
  operator?: unknown;
  rightValue?: unknown;
}

/** What a condition, a rule or a formula comes to while a global holds a value. */
type Verdict = 'true' | 'false' | 'unknown';

/**
 * The element a flow runs first, and whether every path of it starts there:
 * its immediate path's, unless a scheduled or asynchronous path starts
 * elsewhere. A process starts at its `startElementReference`, or at its
 * start's connector in a newer form of its metadata, and has no other path.
 */
function firstElementOf(metadata: unknown): { name: string | undefined; everyPath: boolean } {
  const start = field(metadata, 'start');
  if (typeof start === 'object' && start !== null) {
    const name = text(field(field(start, 'connector'), 'targetReference')) || undefined;
    const others = listOf(field(start, 'scheduledPaths')).map(
      (path) => text(field(field(path, 'connector'), 'targetReference')) || undefined,
    );
    return { name, everyPath: others.every((other) => other === name) };
  }
  return { name: text(field(metadata, 'startElementReference')) || undefined, everyPath: true };
}

/** The tests a condition can come to: the global it compares with a value, or its formula's. */
function testsOfCondition(condition: FlowCondition, formulas: Map<string, string>): GlobalTest[] {
  const left = condition.leftValueReference;
  const right = condition.rightValue;
  if (isGlobal(left)) {
    const reference = canonical(left);
    if (typeof field(right, 'booleanValue') === 'boolean') return [{ reference }];
    const value = field(right, 'stringValue');
    return typeof value === 'string' ? [{ reference, value }] : [];
  }
  const expression = typeof left === 'string' ? formulas.get(left) : undefined;
  return expression === undefined ? [] : [...affirmedIn(expression), ...deniedIn(expression)];
}

/** Every global a condition names: compared, compared with, or in its formula. */
function globalsOfCondition(condition: FlowCondition, formulas: Map<string, string>): string[] {
  const left = condition.leftValueReference;
  const expression = typeof left === 'string' ? formulas.get(left) : undefined;
  return globalsIn(
    [
      typeof left === 'string' ? left : '',
      text(field(condition.rightValue, 'elementReference')),
      expression ?? '',
    ].join(' '),
  );
}

/** What a condition comes to while `test` holds. */
function conditionVerdict(
  condition: FlowCondition,
  test: GlobalTest,
  formulas: Map<string, string>,
): Verdict {
  const { leftValueReference: left, operator, rightValue: right } = condition;
  if (operator !== 'EqualTo' && operator !== 'NotEqualTo') return 'unknown';
  const equal = operator === 'EqualTo';
  const booleanValue = field(right, 'booleanValue');
  if (isGlobal(left)) {
    if (!sameGlobal(left, test.reference)) return 'unknown';
    if (typeof booleanValue === 'boolean' && test.value === undefined) {
      return booleanValue === equal ? 'true' : 'false';
    }
    const stringValue = field(right, 'stringValue');
    if (typeof stringValue === 'string' && test.value !== undefined) {
      return (stringValue === test.value) === equal ? 'true' : 'false';
    }
    return 'unknown';
  }
  const expression = typeof left === 'string' ? formulas.get(left) : undefined;
  if (expression === undefined || typeof booleanValue !== 'boolean') return 'unknown';
  // The condition asks the formula to be true, or false.
  const wantsTrue = booleanValue === equal;
  if (holds(affirmedIn(expression), test)) return wantsTrue ? 'true' : 'false';
  if (holds(deniedIn(expression), test)) return wantsTrue ? 'false' : 'true';
  return 'unknown';
}

/** What an outcome's conditions come to while `test` holds, as their logic joins them. */
function ruleVerdict(
  rule: Record<string, unknown>,
  test: GlobalTest,
  formulas: Map<string, string>,
): Verdict {
  const conditions = listOf(rule.conditions);
  if (conditions.length === 0) return 'unknown';
  const verdicts = conditions.map((condition) => conditionVerdict(condition, test, formulas));
  const logic = text(rule.conditionLogic).toLowerCase() || 'and';
  if (logic === 'and') {
    if (verdicts.includes('false')) return 'false';
    return verdicts.every((verdict) => verdict === 'true') ? 'true' : 'unknown';
  }
  if (logic === 'or') {
    if (verdicts.includes('true')) return 'true';
    return verdicts.every((verdict) => verdict === 'false') ? 'false' : 'unknown';
  }
  // A logic of its own — `1 AND (2 OR 3)` — is not read.
  return 'unknown';
}

/**
 * Whether the Decision ends the flow while `test` holds: the outcomes are
 * taken in order, the first that holds wins, and one with nowhere to go ends
 * the flow — as does the default outcome when it has nowhere to go. An
 * outcome that may or may not hold and ends the flow either way decides
 * nothing; one that may hold and leads somewhere keeps the answer unknown.
 */
function endsWhile(
  decision: Record<string, unknown>,
  test: GlobalTest,
  formulas: Map<string, string>,
): boolean {
  for (const rule of listOf(decision.rules)) {
    const verdict = ruleVerdict(rule, test, formulas);
    const ends = !text(field(rule.connector, 'targetReference'));
    if (verdict === 'false') continue;
    if (verdict === 'true') return ends;
    if (!ends) return false;
  }
  return !text(field(decision.defaultConnector, 'targetReference'));
}

/**
 * What a flow's Decisions test of the user who writes and of the org: every
 * custom permission, custom setting, user field, profile and custom metadata
 * a condition of theirs names, and those the flow's first Decision ends it on
 * — when every path of the flow starts with it, the flow does nothing while
 * the global holds that value. Any other is only named: a Decision further on
 * may or may not be a way out.
 */
export function decisionChecks(metadata: unknown): {
  permissions: ForgeFlowPermission[];
  switches: ForgeFlowSwitch[];
} {
  const decisions = listOf(field(metadata, 'decisions'));
  const formulas = new Map(
    listOf(field(metadata, 'formulas'))
      .filter((formula) => typeof formula.expression === 'string')
      .map((formula) => [text(formula.name), text(formula.expression)]),
  );
  const conditionsOf = (decision: Record<string, unknown>): FlowCondition[] =>
    listOf(decision.rules).flatMap((rule) => listOf(rule.conditions));

  const named = [
    ...new Set(
      decisions.flatMap((decision) =>
        conditionsOf(decision).flatMap((condition) => globalsOfCondition(condition, formulas)),
      ),
    ),
  ];
  if (named.length === 0) return { permissions: [], switches: [] };

  const { name: first, everyPath } = firstElementOf(metadata);
  const firstDecision = everyPath ? decisions.find((d) => text(d.name) === first) : undefined;
  const bypasses = firstDecision
    ? dedupe(
        conditionsOf(firstDecision).flatMap((condition) => testsOfCondition(condition, formulas)),
      ).filter((test) => endsWhile(firstDecision, test, formulas))
    : [];

  const permissions = named
    .filter((reference) => kindOf(reference) === 'Permission')
    .map((reference) => ({
      name: permissionName(reference),
      bypass: bypasses.some((b) => sameGlobal(b.reference, reference) && b.value === undefined),
      where: 'decision' as const,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const switches = named
    .filter((reference) => kindOf(reference) !== 'Permission')
    .flatMap((reference): ForgeFlowSwitch[] => {
      const ways = bypasses.filter((b) => sameGlobal(b.reference, reference));
      return ways.length > 0
        ? ways.map((b) => ({ ...b, where: 'decision', bypass: true }))
        : [{ reference, where: 'decision', bypass: false }];
    })
    .sort((a, b) => a.reference.localeCompare(b.reference));
  return { permissions, switches };
}

/** The words of a name, split at its separators and where its case changes. */
function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

/** Whether an Apex action's name says it sends text messages. */
function soundsLikeTextMessages(...names: string[]): boolean {
  return names.some((name) => {
    const words = wordsOf(name);
    return (
      words.some((word) => TEXT_MESSAGE_WORDS.has(word)) ||
      words.some((word, i) => word === 'text' && /^messages?$/.test(words[i + 1] ?? ''))
    );
  });
}

/** The actions of a flow or a process that send something out of the org. */
export function messagesOf(metadata: unknown): ForgeMessageAction[] {
  return listOf(field(metadata, 'actionCalls')).flatMap((call): ForgeMessageAction[] => {
    const type = text(call.actionType);
    const name = text(call.label) || text(call.name) || text(call.actionName);
    const kind = MESSAGE_ACTIONS[type];
    const limit = EMAIL_LIMITS[type];
    // An outbound message's action names it `Object.Name`: its endpoint is read by it.
    const ref = kind === 'outbound' ? text(call.actionName) : '';
    if (kind) return [{ kind, name, ...(limit ? { limit } : {}), ...(ref ? { ref } : {}) }];
    if (type === 'apex' && soundsLikeTextMessages(text(call.actionName), text(call.name), name)) {
      return [{ kind: 'sms', name, guessed: true }];
    }
    return [];
  });
}

/** What of a flow runs once the save is committed, as its start's paths say. */
export function pathsOf(metadata: unknown): ForgeFlowPath[] {
  return listOf(field(field(metadata, 'start'), 'scheduledPaths')).map((path): ForgeFlowPath => {
    const label = text(path.label) || text(path.name) || undefined;
    if (text(path.pathType) === 'AsyncAfterCommit') return { kind: 'async', label };
    const offset = Number(path.offsetNumber);
    const recordField = text(path.timeSource) === 'RecordField' ? text(path.recordField) : '';
    return {
      kind: 'scheduled',
      label,
      ...(Number.isFinite(offset) ? { offset } : {}),
      ...(text(path.offsetUnit) ? { unit: text(path.offsetUnit) } : {}),
      ...(recordField ? { field: recordField } : {}),
    };
  });
}

/**
 * The objects a flow's or a process's record-create elements create, set on
 * it when there are any (`recordCreatesOf`): what a sweep of what the target's
 * automation created looks in.
 */
function setCreates(flow: ForgeTargetFlow, metadata: unknown): void {
  const creates = recordCreatesOf(metadata);
  if (creates.length > 0) flow.creates = creates;
}

/**
 * Whether an answer holds the definition of a record-triggered flow: its
 * `start`, which names the object and the save that start it, whether or not
 * it has conditions. Asked for a flow a managed package hides, an org refused
 * nothing: it gave a version with its real id and a `Metadata` of a label, a
 * description, an API version and a process type alone. Taken for a flow that
 * does nothing, it was said read, and the emails it may send were asked about
 * nowhere.
 */
function holdsFlow(metadata: unknown): boolean {
  const start = field(metadata, 'start');
  return typeof start === 'object' && start !== null;
}

/**
 * Whether an answer holds the definition of a process, a version of a flow
 * too: the object and the save it runs on (`processMetadataValues`), or where
 * it starts, by either form of its metadata.
 */
function holdsProcess(metadata: unknown): boolean {
  return (
    holdsFlow(metadata) ||
    listOf(field(metadata, 'processMetadataValues')).length > 0 ||
    text(field(metadata, 'startElementReference')) !== ''
  );
}

/**
 * Whether an answer holds the definition of a workflow rule: whether it is
 * active and what triggers it, which every rule says. Without them an active
 * rule was taken for one turned off, and left out.
 */
function holdsRule(metadata: unknown): boolean {
  return (
    typeof field(metadata, 'active') === 'boolean' && text(field(metadata, 'triggerType')) !== ''
  );
}

/**
 * A flow, a process or a rule whose definition the org gives no one: it may
 * send anything, and the package that hides it is named when there is one.
 */
function setHidden(read: ReadFlow): void {
  read.flow.condition = 'unreadable';
  if (read.namespace !== '') read.flow.hiddenByPackage = read.namespace;
}

/**
 * A flow's start condition, Decisions, paths and actions, read from its
 * version's metadata.
 */
function readFlowMetadata(flow: ForgeTargetFlow, metadata: unknown): void {
  const start = field(metadata, 'start');
  const decisions = decisionChecks(metadata);
  flow.permissions = [...permissionsNamed(start), ...decisions.permissions];
  flow.switches = [...switchesNamed(field(start, 'filterFormula')), ...decisions.switches];
  const requiresFilled = fieldsRequiredFilled(start);
  if (requiresFilled.length > 0) flow.requiresFilled = requiresFilled;
  // The asynchronous path the definition view said is among the start's paths.
  flow.paths = pathsOf(metadata);
  flow.messages = messagesOf(metadata);
  setCreates(flow, metadata);
}

/**
 * A process's writes, Decisions and actions, read from its version's
 * metadata; the object it runs on, as the metadata names it.
 */
function readProcessMetadata(flow: ForgeTargetFlow, metadata: unknown): string | undefined {
  const values = new Map(
    listOf(field(metadata, 'processMetadataValues')).map((value) => [
      text(value.name),
      text(field(value.value, 'stringValue')),
    ]),
  );
  flow.startsOn = RULE_STARTS[values.get('TriggerType') ?? ''] ?? 'createAndUpdate';
  const decisions = decisionChecks(metadata);
  flow.permissions = decisions.permissions;
  flow.switches = decisions.switches;
  flow.messages = messagesOf(metadata);
  setCreates(flow, metadata);
  return values.get('ObjectType') || undefined;
}

/**
 * A workflow rule's writes, criteria and actions, read from its metadata;
 * whether it is active, which only the metadata says.
 */
function readRuleMetadata(flow: ForgeTargetFlow, metadata: unknown): boolean {
  flow.startsOn = RULE_STARTS[text(field(metadata, 'triggerType'))] ?? 'createAndUpdate';
  const formula = field(metadata, 'formula');
  flow.permissions =
    typeof formula === 'string' ? permissionsNamed({ filterFormula: formula }) : [];
  flow.switches = switchesNamed(formula);
  const triggers = listOf(field(metadata, 'workflowTimeTriggers'));
  // A time-dependent action runs once its time comes, long after the save.
  flow.paths = triggers.map((trigger): ForgeFlowPath => {
    const offset = Number(trigger.timeLength);
    return {
      kind: 'scheduled',
      ...(Number.isFinite(offset) ? { offset } : {}),
      ...(text(trigger.workflowTimeTriggerUnit)
        ? { unit: text(trigger.workflowTimeTriggerUnit) }
        : {}),
      ...(text(trigger.offsetFromField) ? { field: text(trigger.offsetFromField) } : {}),
    };
  });
  flow.messages = [field(metadata, 'actions'), ...triggers.map((trigger) => trigger.actions)]
    .flatMap(listOf)
    .flatMap((action): ForgeMessageAction[] => {
      const kind = RULE_MESSAGE_ACTIONS[text(action.type)];
      if (!kind) return [];
      // A workflow rule's email alert counts against the workflow emails; its
      // outbound message is named as the rule's object holds it.
      return [
        {
          kind,
          name: text(action.name),
          ...(kind === 'email' ? { limit: 'DailyWorkflowEmails' as const } : {}),
          ...(kind === 'outbound' && text(action.name) ? { ref: text(action.name) } : {}),
        },
      ];
    });
  return field(metadata, 'active') === true;
}

/** The key a custom permission is held under: its namespace's prefix before its name. */
export function permissionKey(namespace: string, name: string): string {
  return (namespace ? `${namespace}__${name}` : name).toLowerCase();
}

/**
 * A part the read could not read, and why: in the org's words, or, where the
 * org could not be reached at all, in the network's word for it alone. The
 * failed request's own words name its URL, the org's host among it, and every
 * module said them twice, as automation it could not read: "The Process
 * Builder processes of … could not be read (request to https://… failed,
 * reason: getaddrinfo EAI_AGAIN …)… Add --accept-automation to undo all the
 * same", where a minute later the same undo read them and went.
 */
export function unreadPartOf(
  part: ForgeTargetAutomationUnread['part'],
  err: unknown,
): ForgeTargetAutomationUnread {
  const unreachable = networkFailureOf(err);
  return unreachable === undefined
    ? { part, reason: extractErrorMessage(err) }
    : { part, reason: `the org could not be reached (${unreachable})`, unreachable };
}

/** The processes a reason names before it says how many more there are. */
const PROCESSES_NAMED = 10;

/** Which processes nothing read places on an object, and what hides them: what they do is not known either. */
function placedNowhere(processes: readonly ReadFlow[]): string {
  const names = processes
    .map(({ flow }) =>
      flow.hiddenByPackage !== undefined
        ? `${flow.label} (hidden by the package ${flow.hiddenByPackage})`
        : flow.label,
    )
    .sort((a, b) => a.localeCompare(b));
  const more = names.length > PROCESSES_NAMED ? ` and ${names.length - PROCESSES_NAMED} more` : '';
  const [object, runs, does] =
    names.length === 1 ? ['object', 'runs', 'it does'] : ['objects', 'run', 'they do'];
  return (
    `neither the ${object} ${names.slice(0, PROCESSES_NAMED).join(', ')}${more} ${runs} on ` +
    `nor what ${does} could be read`
  );
}

/** Where each part of the read that could not be read is said, in the order the read asks them. */
const UNREAD_PART_ORDER: Readonly<Record<ForgeTargetAutomationUnread['part'], number>> = {
  flows: 0,
  triggers: 1,
  conditions: 2,
  processes: 3,
  workflowRules: 4,
  definitions: 5,
  assignmentRules: 6,
  duplicateRules: 7,
  userPermissions: 8,
  permissionSets: 9,
};

/**
 * The parts the read could not read in one order whatever order the org
 * answered in: by part, then by the words of each. The reads go in parallel,
 * and two identical dry runs said them in two orders.
 */
function unreadInOrder(
  unread: readonly ForgeTargetAutomationUnread[],
): ForgeTargetAutomationUnread[] {
  return [...unread].sort(
    (a, b) =>
      UNREAD_PART_ORDER[a.part] - UNREAD_PART_ORDER[b.part] ||
      (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0),
  );
}

/** Each task run, `limit` at a time at most, their answers in the order of the tasks. */
export async function inFlight<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  limit: number,
): Promise<T[]> {
  const answers: T[] = new Array<T>(tasks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const index = next++;
      answers[index] = await tasks[index]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return answers;
}

/** The price a line names, and what that price names: what a line cannot be written without. */
const PRICE_OBJECTS: readonly string[] = [
  PRICEBOOK_ENTRY_OBJECT,
  PRODUCT_OBJECT,
  SELLING_MODEL_OBJECT,
  SELLING_MODEL_OPTION_OBJECT,
  PRICEBOOK_OBJECT,
];

/** The category a product's assignment names, and the catalog that holds it. */
const CATEGORY_OBJECTS: readonly string[] = ['ProductCategory', 'ProductCatalog'];

/**
 * The objects a run of `graph` writes, as far as the graph tells before a row
 * is read: those it includes, but the reference data it matches by name and
 * never inserts; the items of its orders when discovery stopped before them,
 * which the run adds for the orders past Draft; and the catalog past the graph
 * when a record it writes cannot be written without a row of it — a line's
 * price, and that price's product, book and selling model, or an assignment's
 * category and its catalog — which the run adds wherever discovery stopped.
 *
 * @param leftOut - The objects the run leaves out by name.
 */
export function objectsTheRunWrites(
  graph: Pick<ForgeGraph, 'nodes' | 'edges'>,
  leftOut: ReadonlySet<string> = new Set(),
): string[] {
  const { referenceDataObjects } = resolveStageConfig(undefined);
  const written = graph.nodes
    .filter(
      (node) =>
        node.included &&
        !leftOut.has(node.objectApiName) &&
        !referenceDataObjects.has(node.objectApiName),
    )
    .map((node) => node.objectApiName);
  const writing = new Set(written);
  const held = new Set(graph.nodes.map((node) => node.objectApiName));
  const items = Object.entries(STATUS_NEEDS_CHILDREN)
    .filter(
      ([parent, { object }]) => writing.has(parent) && !held.has(object) && !leftOut.has(object),
    )
    .map(([, { object }]) => object);
  const beyond = catalogBeyond(graph, leftOut);
  const needed = (family: readonly string[]): boolean =>
    graph.edges.some(
      (edge) =>
        edge.required === true &&
        family.includes(edge.sourceObject) &&
        beyond.has(edge.sourceObject) &&
        writing.has(edge.targetObject),
    );
  // An order's items cannot be written without their price either.
  const prices = items.length > 0 || needed(PRICE_OBJECTS);
  return [
    ...new Set([
      ...written,
      ...items,
      ...(prices ? PRICE_OBJECTS.filter((object) => beyond.has(object)) : []),
      ...(needed(CATEGORY_OBJECTS) ? CATEGORY_OBJECTS.filter((object) => beyond.has(object)) : []),
    ]),
  ];
}

/** How {@link TargetAutomationReader.read} reads. */
export interface TargetAutomationReadOptions {
  /**
   * What is read for brings records back from the recycle bin — a Sync run's
   * removal does: a trigger that runs on an undelete alone fires on it, and
   * is kept. A Forge run never undeletes, and its read leaves one out.
   */
  undeletes?: boolean;
}

/**
 * Reads what the target org runs on the objects a Forge run writes.
 */
export class TargetAutomationReader {
  private readonly deps: TargetAutomationDeps;

  constructor(deps: TargetAutomationDeps) {
    this.deps = deps;
  }

  /**
   * What `targetOrgId` runs on the objects a run of `graph` writes
   * ({@link objectsTheRunWrites}).
   *
   * @param leftOut - The objects the run leaves out by name.
   */
  async readForGraph(
    targetOrgId: string,
    graph: Pick<ForgeGraph, 'nodes' | 'edges'>,
    leftOut: ReadonlySet<string> = new Set(),
  ): Promise<ForgeTargetAutomation> {
    return this.read(targetOrgId, objectsTheRunWrites(graph, leftOut));
  }

  /**
   * What `targetOrgId` runs on `objectApiNames`.
   *
   * @param targetOrgId - The org the run writes to.
   * @param objectApiNames - The objects the run writes ({@link objectsTheRunWrites}).
   * @param options - Whether what is read for undeletes records.
   */
  async read(
    targetOrgId: string,
    objectApiNames: readonly string[],
    options: TargetAutomationReadOptions = {},
  ): Promise<ForgeTargetAutomation> {
    const unread: ForgeTargetAutomationUnread[] = [];
    // As the org counts them: one of the Tooling API is two of its day's.
    let requests = 0;
    // API names are the org's to spell: matched whatever their case.
    const wanted = new Map(objectApiNames.map((name) => [name.toLowerCase(), name]));
    const ofTheRun = (name: string | undefined): string | undefined =>
      name === undefined ? undefined : wanted.get(name.toLowerCase());

    const ask =
      (
        part: ForgeTargetAutomationUnread['part'],
        run: () => Promise<QueryAnswer>,
        weight = 1,
      ): (() => Promise<Array<Record<string, unknown>>>) =>
      async () => {
        try {
          const answer = await run();
          requests += weight * answer.requests;
          return answer.records;
        } catch (err: unknown) {
          requests += weight;
          unread.push(unreadPartOf(part, err));
          return [];
        }
      };
    const query = (soql: string) => () => this.deps.query(targetOrgId, soql);
    const tooling = (soql: string) => () => this.deps.toolingQuery(targetOrgId, soql);
    const none = async (): Promise<Array<Record<string, unknown>>> => [];

    // Only Case and Lead take assignment rules: a run that writes neither
    // sends no request for them.
    const assigned = objectApiNames.some((name) => /^(case|lead)$/i.test(name));
    // What Change Data Capture publishes of the run's objects, read beside
    // the lists: its refusal is said on its own, as it stops nothing.
    const count = (sent: number): void => {
      requests += sent;
    };
    const countTooling = (sent: number): void => count(TOOLING_REQUEST_WEIGHT * sent);
    let members: RowsOrRefusal = [];
    const [flowRows, triggerRows, processRows, ruleRows, assignmentRows, duplicateRows] =
      await inFlight(
        [
          ask('flows', query(FLOWS_SOQL)),
          ask('triggers', tooling(TRIGGERS_SOQL), TOOLING_REQUEST_WEIGHT),
          ask('processes', query(PROCESSES_SOQL)),
          ask('workflowRules', tooling(WORKFLOW_RULES_SOQL), TOOLING_REQUEST_WEIGHT),
          assigned ? ask('assignmentRules', query(ASSIGNMENT_RULES_SOQL)) : none,
          ask('duplicateRules', query(DUPLICATE_RULES_SOQL)),
          async () => {
            members = await rowsOrRefusal(tooling(CHANNEL_MEMBERS_QUERY), countTooling);
            return [];
          },
        ],
        REQUESTS_IN_FLIGHT,
      );

    const flows = flowRows
      .map(flowOfRow)
      .filter((read): read is ReadFlow => read !== undefined)
      .flatMap((read) => {
        const objectApiName = ofTheRun(read.objectApiName);
        return objectApiName ? [{ ...read, objectApiName }] : [];
      });
    // A trigger that runs on an undelete alone fires on no write a run makes,
    // only on a removal's undelete, when what is read for makes one.
    const triggerReads = triggerRows.map(triggerOfRow).filter((read) => read !== undefined);
    const triggers = triggerReads.flatMap((read) => {
      const objectApiName = ofTheRun(read.objectApiName);
      const fires = read.trigger.events.some(
        (event) => event !== 'afterUndelete' || options.undeletes === true,
      );
      return objectApiName && fires ? [{ ...read, objectApiName }] : [];
    });

    // A process the definition view names no object for is matched by the
    // object of its version's record variable, every version in one request.
    const processes = processRows.map(processOfRow);
    const unplaced = processes
      .filter((read) => read.objectApiName === undefined && read.id !== null)
      .map((read) => read.id!);
    // Custom objects are named by their ids in the rules: asked only when a
    // rule names one and the run writes a custom object.
    const customWritten = objectApiNames.filter(
      (name) => name.includes('__') && API_NAME_RE.test(name),
    );
    const rulesById = ruleRows.some((row) => /^01I/.test(text(row.TableEnumOrId)));
    // The flows a change event starts, asked only when an object of the run
    // publishes one, or nobody could say whether it does.
    let eventFlows: RowsOrRefusal | undefined;
    const [variableRows, entityRows] = await inFlight(
      [
        unplaced.length > 0 ? ask('processes', query(processObjectsSoql(unplaced))) : none,
        rulesById && customWritten.length > 0
          ? ask('workflowRules', query(customObjectIdsSoql(customWritten)))
          : none,
        async () => {
          if (readsChangeEventFlows(members, objectApiNames)) {
            eventFlows = await rowsOrRefusal(query(CHANGE_EVENT_FLOWS_SOQL), count);
          }
          return [];
        },
      ],
      REQUESTS_IN_FLIGHT,
    );
    const changeEvents = changeEventsOf(objectApiNames, {
      members,
      triggers: triggerReads.map((read) => ({
        objectApiName: read.objectApiName,
        name: read.trigger.name,
      })),
      ...(eventFlows !== undefined ? { flows: eventFlows } : {}),
    });
    const objectOfVersion = new Map(
      variableRows
        .filter((row) => text(row.ApiName).toLowerCase() === PROCESS_RECORD_VARIABLE)
        .map((row) => [text(row.FlowVersionViewId), text(row.ObjectType)]),
    );
    for (const read of processes) {
      if (read.objectApiName === undefined && read.id !== null) {
        read.objectApiName = objectOfVersion.get(read.id) || undefined;
      }
    }
    const nameOfEntity = new Map(
      entityRows.map((row) => [text(row.DurableId), text(row.QualifiedApiName)]),
    );
    const rules = ruleRows.flatMap((row): ReadFlow[] => {
      const table = text(row.TableEnumOrId);
      const objectApiName = ofTheRun(nameOfEntity.get(table) ?? table);
      const name = text(row.Name);
      const id = text(row.Id);
      if (!objectApiName || !name) return [];
      const namespace = text(row.NamespacePrefix);
      const label = namespace ? `${namespace}.${name}` : name;
      return [
        {
          objectApiName,
          id: SF_ID_RE.test(id) ? id : null,
          namespace,
          flow: unreadFlow(label, label, 'afterSave', 'createAndUpdate'),
        },
      ];
    });
    // A process placed on an object the run does not write is none of its
    // business; one still unplaced is read, its metadata naming its object.
    const candidates = processes.filter(
      (read) => read.objectApiName === undefined || ofTheRun(read.objectApiName) !== undefined,
    );

    // Nearest the record first: the run's objects come in the order discovery
    // reached them, and what is not placed yet comes last.
    const order = new Map(objectApiNames.map((name, index) => [name, index]));
    const objectRank = (read: ReadFlow): number =>
      order.get(ofTheRun(read.objectApiName) ?? '') ?? objectApiNames.length;
    const toRead = flows
      .filter((read) => read.id !== null)
      .sort(
        (a, b) =>
          conditionRank(a.flow) - conditionRank(b.flow) ||
          objectRank(a) - objectRank(b) ||
          a.flow.label.localeCompare(b.flow.label),
      );
    // In composites when the host can send them, many flows a request —
    // retrieved by id where it can, five times as many as queries; one a
    // request otherwise, as the read always did.
    const toolingQueries = this.deps.toolingQueries;
    const toolingRetrieves = toolingQueries ? this.deps.toolingRetrieves : undefined;
    const perRequest = toolingRetrieves
      ? TOOLING_RETRIEVES_PER_REQUEST
      : TOOLING_QUERIES_PER_REQUEST;
    const conditionsBound = toolingQueries
      ? CONDITION_REQUESTS_BOUND * perRequest
      : CONDITIONS_BOUND;
    const definitionsBound = toolingQueries
      ? DEFINITION_REQUESTS_BOUND * perRequest
      : DEFINITIONS_BOUND;
    const reading = toRead.slice(0, conditionsBound);
    // The root's processes and rules first, a process before a rule: a rule
    // may well be inactive, which only its definition says.
    const definitionsToRead = [
      ...candidates.map((read) => ({ read, kind: 'process' as const })),
      ...rules.map((read) => ({ read, kind: 'rule' as const })),
    ]
      .filter(({ read }) => read.id !== null)
      .sort(
        (a, b) =>
          objectRank(a.read) - objectRank(b.read) ||
          (a.kind === b.kind ? 0 : a.kind === 'process' ? -1 : 1) ||
          a.read.flow.label.localeCompare(b.read.flow.label),
      );
    const definitionsReading = definitionsToRead.slice(0, definitionsBound);

    let refusal: string | undefined;
    let definitionRefusal: string | undefined;
    const inactive = new Set<ForgeTargetFlow>();
    const metadataOf = (records: ReadonlyArray<Record<string, unknown>>): unknown =>
      records[0]?.Metadata;
    const takeCondition = (read: ReadFlow, records: ReadonlyArray<Record<string, unknown>>) => {
      const metadata = metadataOf(records);
      if (!holdsFlow(metadata)) {
        setHidden(read);
        return;
      }
      read.flow.condition = 'read';
      readFlowMetadata(read.flow, metadata);
      read.calls = flowsCalledBy(metadata);
    };
    const conditionRefused = (read: ReadFlow, reason: string): void => {
      read.flow.condition = 'unreadable';
      refusal ??= reason;
    };
    type DefinitionToRead = (typeof definitionsReading)[number];
    const definitionSoql = ({ read, kind }: DefinitionToRead): string =>
      kind === 'process' ? conditionSoql(read.id!) : ruleDefinitionSoql(read.id!);
    const takeDefinition = (
      { read, kind }: DefinitionToRead,
      records: ReadonlyArray<Record<string, unknown>>,
    ): void => {
      const metadata = metadataOf(records);
      if (!(kind === 'process' ? holdsProcess(metadata) : holdsRule(metadata))) {
        setHidden(read);
        return;
      }
      read.flow.condition = 'read';
      if (kind === 'process') {
        const objectOfMetadata = readProcessMetadata(read.flow, metadata);
        read.calls = flowsCalledBy(metadata);
        read.objectApiName ??= objectOfMetadata;
      } else if (!readRuleMetadata(read.flow, metadata)) {
        inactive.add(read.flow);
      }
    };
    const definitionRefused = ({ read }: DefinitionToRead, reason: string): void => {
      read.flow.condition = 'unreadable';
      definitionRefusal ??= reason;
    };
    /** The queries that read `items`, each answered on its own, and the record each reads. */
    const queriesOf = <T>(
      items: readonly T[],
      soqlOf: (item: T) => string,
      retrieveOf: (item: T) => ToolingRetrieve,
      take: (item: T, records: ReadonlyArray<Record<string, unknown>>) => void,
      refused: (item: T, reason: string) => void,
    ): CompositeQuery[] =>
      items.map((item) => ({
        soql: soqlOf(item),
        retrieve: retrieveOf(item),
        take: (records) => take(item, records),
        refused: (reason) => refused(item, reason),
      }));
    const conditionQueries = queriesOf(
      reading,
      (read) => conditionSoql(read.id!),
      (read) => ({ sobject: 'Flow', id: read.id! }),
      takeCondition,
      conditionRefused,
    );
    const definitionQueries = queriesOf(
      definitionsReading,
      definitionSoql,
      ({ read, kind }) => ({ sobject: kind === 'process' ? 'Flow' : 'WorkflowRule', id: read.id! }),
      takeDefinition,
      definitionRefused,
    );
    /** Send `batches`, each within its requests, and return how many they took. */
    const readQueries = async (batches: readonly CompositeBatch[]): Promise<number> => {
      // In composites, many records or a few queries a request, what the org
      // halts or will not retrieve sent again within the same bound of
      // requests.
      if (toolingQueries) {
        const sent = await readInComposites(
          (soqls) => toolingQueries(targetOrgId, soqls),
          batches,
          REQUESTS_IN_FLIGHT,
          toolingRetrieves && ((reads) => toolingRetrieves(targetOrgId, reads)),
        );
        countTooling(sent);
        return sent;
      }
      const queries = batches.flatMap((batch) => batch.queries.slice(0, batch.requests));
      await inFlight(
        queries.map((query) => async () => {
          try {
            const answer = await this.deps.toolingQuery(targetOrgId, query.soql);
            countTooling(answer.requests);
            query.take(answer.records);
          } catch (err: unknown) {
            countTooling(1);
            query.refused(extractErrorMessage(err));
          }
        }),
        REQUESTS_IN_FLIGHT,
      );
      return queries.length;
    };
    await readQueries([
      { queries: conditionQueries, requests: CONDITION_REQUESTS_BOUND },
      { queries: definitionQueries, requests: DEFINITION_REQUESTS_BOUND },
    ]);
    if (refusal !== undefined) unread.push(unreadPartOf('conditions', refusal));
    if (definitionRefusal !== undefined) {
      unread.push(unreadPartOf('definitions', definitionRefusal));
    }
    // A version the org named in no form an id takes cannot be read either.
    for (const read of [...flows, ...candidates, ...rules]) {
      if (read.id === null) setHidden(read);
    }
    // A process whose definition alone would have named its object may run on
    // one of the run's: left out without a word, it was said nowhere.
    const nowhere = candidates.filter(
      (read) => read.objectApiName === undefined && read.flow.condition !== 'read',
    );
    if (nowhere.length > 0 && !unread.some((u) => u.part === 'processes')) {
      unread.push({ part: 'processes', reason: placedNowhere(nowhere) });
    }

    const placedProcesses = candidates.flatMap((read) => {
      const objectApiName = ofTheRun(read.objectApiName);
      return objectApiName ? [{ ...read, objectApiName }] : [];
    });
    const activeRules = rules.filter((read) => !inactive.has(read.flow));

    // What the flows they call do: read as theirs, or said unread. One that
    // runs before the save sends nothing and creates nothing.
    let calledRequests = CALLED_DEFINITION_REQUESTS_BOUND;
    await readCalledFlows(
      [...flows, ...placedProcesses].flatMap(({ flow, namespace, calls = [] }) =>
        calls.length > 0 && flow.timing !== 'beforeSave' ? [{ flow, namespace, calls }] : [],
      ),
      {
        rows: async (soql) => {
          try {
            const answer = await this.deps.query(targetOrgId, soql);
            requests += answer.requests;
            return answer.records;
          } catch {
            // Unnamed by the view, they are said unread on what calls them.
            requests++;
            return [];
          }
        },
        metadataOf: async (versionIds) => {
          const metadata = new Map<string, unknown>();
          const queries = queriesOf(
            versionIds,
            conditionSoql,
            (id) => ({ sobject: 'Flow', id }),
            (id, records) => metadata.set(id, metadataOf(records)),
            () => undefined,
          );
          const sent = await readQueries([{ queries, requests: calledRequests }]);
          calledRequests -= sent;
          return metadata;
        },
        messagesOf,
        holdsDefinition: holdsProcess,
      },
    );

    // Whether the user the run writes as holds the permissions named: one
    // request, sent only when a condition names one.
    const named = [...flows, ...placedProcesses, ...activeRules].flatMap(
      (read) => read.flow.permissions,
    );
    /** The custom permissions the user holds, by their key; undefined when not read. */
    let heldKeys: Set<string> | undefined;
    if (named.length > 0) {
      const [held] = await inFlight(
        [ask('userPermissions', query(USER_PERMISSIONS_SOQL))],
        REQUESTS_IN_FLIGHT,
      );
      if (!unread.some((u) => u.part === 'userPermissions')) {
        const keys = new Set(
          held.map((row) => permissionKey(text(row.NamespacePrefix), text(row.DeveloperName))),
        );
        heldKeys = keys;
        for (const permission of named) {
          permission.held = keys.has(permission.name.toLowerCase());
        }
      }
    }

    // The permission sets that would give the user the bypasses it does not
    // hold, for the command that assigns the smallest of them: four requests
    // at most, sent only when such a bypass is named; and, of those sets,
    // the custom permissions each grants, two more: a set assigned for one
    // bypass lifts every other it holds.
    const missing = [
      ...new Set(named.filter((p) => p.bypass && p.held !== true).map((p) => p.name)),
    ];
    const bypassGrants =
      missing.length > 0
        ? await readBypassGrants(
            missing,
            (soql) => ask('permissionSets', query(soql))(),
            () => unread.some((u) => u.part === 'permissionSets'),
            async (soql) => {
              try {
                const answer = await this.deps.query(targetOrgId, soql);
                requests += answer.requests;
                return answer.records;
              } catch (err: unknown) {
                requests++;
                throw err;
              }
            },
          )
        : undefined;

    // What a set a mute would assign lifts beside the bypass it holds: the
    // validation rules a custom permission keeps quiet, read only when a set
    // is there to assign. On the trap org, the set a mute assigned for a
    // flow's bypass held two validation rules' too.
    const lifts: Pick<
      ForgeTargetAutomation,
      'validationRuleBypasses' | 'validationRulesNotRead' | 'validationRulesUnread'
    > = {};
    if (bypassGrants?.some((grant) => grant.permissionSets.length > 0)) {
      const { toolingQueries, toolingRetrieves } = this.deps;
      try {
        // Imported as it is needed: the gap reader imports this one.
        const { readValidationRuleBypasses } = await import('./TargetGapReader.js');
        const read = await readValidationRuleBypasses(
          (soql) => this.deps.toolingQuery(targetOrgId, soql),
          objectApiNames,
          toolingQueries && ((soqls) => toolingQueries(targetOrgId, soqls)),
          toolingRetrieves && ((reads) => toolingRetrieves(targetOrgId, reads)),
        );
        countTooling(read.requests);
        lifts.validationRuleBypasses = read.rules.flatMap((rule) => {
          // What the user holds keeps the rule quiet already: the mute changes nothing of it.
          if (rule.permissions.some((name) => heldKeys?.has(name.toLowerCase()))) return [];
          return [rule];
        });
        if (read.notRead > 0) lifts.validationRulesNotRead = read.notRead;
      } catch (err: unknown) {
        countTooling(1);
        lifts.validationRulesUnread = extractErrorMessage(err);
      }
    }

    // Whether that user may assign such a set at all: one request, sent only
    // when a set is there to assign. Read only as a run asked to mute took
    // its lease, the right was missing from every page and dry run that
    // offered the mute, and the run they started was refused, nothing
    // written. What the org will not say is left to the lease, which asks
    // again and says why it refuses.
    let cannotAssign = false;
    if (bypassGrants?.some((grant) => grant.permissionSets.length > 0)) {
      try {
        const answer = await this.deps.query(targetOrgId, ASSIGN_RIGHT_SOQL);
        requests += answer.requests;
        const [row] = answer.records;
        cannotAssign = row !== undefined && !mayAssignPermissionSets(row);
      } catch {
        requests++;
      }
    }

    const assignmentRules = (object: string): ForgeTargetAssignmentRule[] =>
      assignmentRows
        .filter((row) => text(row.SobjectType).toLowerCase() === object.toLowerCase())
        .map((row) => ({ name: text(row.Name) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const duplicateRules = (object: string): ForgeTargetDuplicateRule[] =>
      duplicateRows
        .filter((row) => text(row.SobjectType).toLowerCase() === object.toLowerCase())
        .map((row) => ({
          name: text(row.MasterLabel) || text(row.DeveloperName),
          developerName: text(row.DeveloperName),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const byLabel = (a: ForgeTargetFlow, b: ForgeTargetFlow): number =>
      a.label.localeCompare(b.label);
    const on = (list: readonly ReadFlow[], objectApiName: string): ForgeTargetFlow[] =>
      list
        .filter((read) => read.objectApiName === objectApiName)
        .map((read) => read.flow)
        .sort(byLabel);

    // Past the bound, the flows whose start condition is left unread, per
    // object, in the run's order: a report that said only how many left the
    // reader to guess where.
    const unreadPerObject = new Map<string, number>();
    for (const read of toRead.slice(reading.length)) {
      unreadPerObject.set(read.objectApiName, (unreadPerObject.get(read.objectApiName) ?? 0) + 1);
    }
    const notReadOn = objectApiNames.flatMap((objectApiName) => {
      const flowsLeft = unreadPerObject.get(objectApiName);
      return flowsLeft ? [{ objectApiName, flows: flowsLeft }] : [];
    });

    const objects: ForgeTargetObjectAutomation[] = objectApiNames
      .map((objectApiName) => ({
        objectApiName,
        flows: on(flows, objectApiName),
        triggers: triggers
          .filter((read) => read.objectApiName === objectApiName)
          .map((read) => read.trigger)
          .sort((a, b) => a.name.localeCompare(b.name)),
        processes: on(placedProcesses, objectApiName),
        workflowRules: on(activeRules, objectApiName),
        assignmentRules: assignmentRules(objectApiName),
        duplicateRules: duplicateRules(objectApiName),
      }))
      .filter(
        (object) =>
          object.flows.length > 0 ||
          object.triggers.length > 0 ||
          object.processes.length > 0 ||
          object.workflowRules.length > 0 ||
          object.assignmentRules.length > 0 ||
          object.duplicateRules.length > 0,
      );

    const read: ForgeTargetAutomation = {
      objectsRead: [...objectApiNames],
      objects,
      unread: unreadInOrder(unread),
      conditionsNotRead: toRead.length - reading.length,
      conditionsBound,
      ...(notReadOn.length > 0 ? { conditionsNotReadOn: notReadOn } : {}),
      definitionsNotRead: definitionsToRead.length - definitionsReading.length,
      definitionsBound,
      ...(bypassGrants ? { bypassGrants } : {}),
      ...(cannotAssign ? { cannotAssign: true as const } : {}),
      ...lifts,
      ...(changeEvents ? { changeEvents } : {}),
      requests,
    };
    return this.withEndpoints(targetOrgId, read);
  }

  /**
   * The read, with what of the target's integrations still names production
   * and where its outbound messages go, when the reader reads them. A part
   * not read is said in the read's `endpoints`, and never stops it.
   */
  private async withEndpoints(
    targetOrgId: string,
    read: ForgeTargetAutomation,
  ): Promise<ForgeTargetAutomation> {
    const readEndpoints = this.deps.readEndpoints;
    // Nothing fires on what the run writes: nothing calls them, and no request is spent.
    if (readEndpoints === undefined || !automationMayCallOut(read)) return read;
    try {
      const endpoints = await readEndpoints(targetOrgId, outboundRefsOf(read));
      return endpoints !== undefined ? withProductionEndpoints(read, endpoints) : read;
    } catch (err: unknown) {
      return {
        ...read,
        endpoints: { productionHosts: [], found: [], unread: extractErrorMessage(err) },
      };
    }
  }
}

/** The same record whichever length its id is written in. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The permission sets of the target that include each of `bypasses`, the
 * smallest first: the custom permissions by name, the permission sets a user
 * can be assigned that include them (`SetupEntityAccess` joined to
 * `PermissionSet`), and what each grants — the setup entities it gives access
 * to and the objects it gives permissions on — by which the smallest is the
 * one that gives the least beside the bypass. Undefined when one of the
 * queries failed, which `failed` says once it is recorded: nothing is said
 * then of a permission set that may hold it.
 *
 * @param read - Runs one query on the target, every page.
 * @param failed - Whether a query of this read failed.
 */
export async function readBypassGrants(
  bypasses: readonly string[],
  read: (soql: string) => Promise<Array<Record<string, unknown>>>,
  failed: () => boolean,
  readGranted?: (soql: string) => Promise<Array<Record<string, unknown>>>,
): Promise<ForgeBypassGrant[] | undefined> {
  // `ns__Name` names the custom permission `Name` of the namespace `ns`.
  const named = bypasses.flatMap((name) => {
    const at = name.indexOf('__');
    const namespace = at > 0 ? name.slice(0, at) : '';
    const developerName = at > 0 ? name.slice(at + 2) : name;
    const safe = API_NAME_RE.test(developerName) && (!namespace || API_NAME_RE.test(namespace));
    return safe ? [{ name, developerName }] : [];
  });
  if (named.length === 0) return undefined;
  const permissions = await read(
    customPermissionsSoql([...new Set(named.map((p) => p.developerName))]),
  );
  if (failed()) return undefined;
  const idOf = new Map<string, string>();
  for (const row of permissions) {
    const id = text(row.Id);
    if (SF_ID_RE.test(id)) {
      idOf.set(permissionKey(text(row.NamespacePrefix), text(row.DeveloperName)), id);
    }
  }
  const ids = named.flatMap((p) => {
    const id = idOf.get(p.name.toLowerCase());
    return id ? [id] : [];
  });
  const holding = ids.length > 0 ? await read(permissionSetsHoldingSoql(ids)) : [];
  if (failed()) return undefined;
  const setIds = [
    ...new Set(holding.map((row) => text(row.ParentId)).filter((id) => SF_ID_RE.test(id))),
  ];
  const grants = new Map<string, number>();
  // One after the other: a failure is said once, and the next is not sent.
  for (const from of ['SetupEntityAccess', 'ObjectPermissions'] as const) {
    if (setIds.length === 0) break;
    const counts = await read(permissionSetSizesSoql(from, setIds));
    if (failed()) return undefined;
    for (const row of counts) {
      const key = idKey(text(row.ParentId));
      const n = typeof row.n === 'number' ? row.n : Number(row.n);
      grants.set(key, (grants.get(key) ?? 0) + (Number.isFinite(n) ? n : 0));
    }
  }
  const nameOf = new Map<string, string>();
  for (const row of permissions) {
    const id = text(row.Id);
    if (SF_ID_RE.test(id)) {
      nameOf.set(
        idKey(id),
        withNamespacePrefix(text(row.NamespacePrefix), text(row.DeveloperName)),
      );
    }
  }
  const granted =
    readGranted && setIds.length > 0
      ? await customPermissionsGranted(setIds, nameOf, readGranted)
      : undefined;
  return named.map(({ name }) => {
    const id = idOf.get(name.toLowerCase());
    const sets = new Map<string, ForgePermissionSetGrant>();
    for (const row of holding) {
      if (!id || idKey(text(row.SetupEntityId)) !== idKey(id)) continue;
      const setId = idKey(text(row.ParentId));
      const parent = row.Parent;
      const apiName = text(field(parent, 'Name'));
      if (!apiName || sets.has(setId)) continue;
      const namespace = text(field(parent, 'NamespacePrefix'));
      sets.set(setId, {
        name: namespace ? `${namespace}__${apiName}` : apiName,
        label: text(field(parent, 'Label')) || apiName,
        grants: grants.get(setId) ?? 0,
        ...(granted === undefined
          ? {}
          : 'refused' in granted
            ? { customPermissionsUnread: granted.refused }
            : { customPermissions: granted.bySet.get(setId) ?? [] }),
      });
    }
    return {
      permission: name,
      permissionSets: [...sets.values()].sort(
        (a, b) => a.grants - b.grants || a.name.localeCompare(b.name),
      ),
    };
  });
}

/** A custom permission's name as `$Permission.<name>` gives it: after its namespace and two underscores. */
function withNamespacePrefix(namespace: string, developerName: string): string {
  return namespace ? `${namespace}__${developerName}` : developerName;
}

/** The custom permissions these permission sets grant, as `SetupEntityAccess` lists them. */
export function setCustomPermissionsSoql(permissionSetIds: readonly string[]): string {
  const ids = permissionSetIds.map((id) => `'${id}'`).join(', ');
  return (
    "SELECT ParentId, SetupEntityId FROM SetupEntityAccess WHERE SetupEntityType = 'CustomPermission' " +
    `AND ParentId IN (${ids})`
  );
}

/** Custom permissions by id: their names and namespaces. */
export function customPermissionsByIdSoql(customPermissionIds: readonly string[]): string {
  const ids = customPermissionIds.map((id) => `'${id}'`).join(', ');
  return `SELECT Id, DeveloperName, NamespacePrefix FROM CustomPermission WHERE Id IN (${ids})`;
}

/**
 * What each of the permission sets `setIds` grants of custom permissions, by
 * set (`PermissionSet` → `SetupEntityAccess` → `CustomPermission`): the
 * permissions it gives access to, then the names of those not named already.
 * A refusal of either is said, and nothing guessed of any set.
 *
 * @param named - Custom permission names already read, by id.
 * @param read - Runs one query on the target, every page; throws on a refusal.
 */
async function customPermissionsGranted(
  setIds: readonly string[],
  named: ReadonlyMap<string, string>,
  read: (soql: string) => Promise<Array<Record<string, unknown>>>,
): Promise<{ bySet: Map<string, string[]> } | { refused: string }> {
  try {
    const rows = await read(setCustomPermissionsSoql(setIds));
    const names = new Map(named);
    const unknown = [
      ...new Set(
        rows
          .map((row) => text(row.SetupEntityId))
          .filter((id) => SF_ID_RE.test(id) && !names.has(idKey(id))),
      ),
    ];
    if (unknown.length > 0) {
      for (const row of await read(customPermissionsByIdSoql(unknown))) {
        const id = text(row.Id);
        if (SF_ID_RE.test(id)) {
          names.set(
            idKey(id),
            withNamespacePrefix(text(row.NamespacePrefix), text(row.DeveloperName)),
          );
        }
      }
    }
    const bySet = new Map<string, string[]>();
    for (const row of rows) {
      const setId = idKey(text(row.ParentId));
      const name = names.get(idKey(text(row.SetupEntityId)));
      if (!name) continue;
      const list = bySet.get(setId) ?? [];
      if (!list.includes(name)) list.push(name);
      bySet.set(setId, list);
    }
    for (const list of bySet.values()) list.sort((a, b) => a.localeCompare(b));
    return { bySet };
  } catch (err: unknown) {
    return { refused: extractErrorMessage(err) };
  }
}

/** How each write and timing reads in the command's lines. */
const WRITE_WORDS = { insert: 'on insert', update: 'on update', delete: 'on delete' } as const;
const WHEN_WORDS = {
  insert: { before: 'before save', after: 'after save', beforeAndAfter: 'before and after save' },
  update: { before: 'before save', after: 'after save', beforeAndAfter: 'before and after save' },
  delete: {
    before: 'before delete',
    after: 'after delete',
    beforeAndAfter: 'before and after delete',
  },
} as const;
const KIND_WORDS: Readonly<Record<ForgeAutomationFired['kind'], (name: string) => string>> = {
  flow: (name) => `flow "${name}"`,
  trigger: (name) => `Apex trigger ${name}`,
  process: (name) => `process "${name}"`,
  workflowRule: (name) => `workflow rule "${name}"`,
};
const PART_WORDS: Readonly<Record<ForgeTargetAutomationUnread['part'], string>> = {
  flows: 'the flows',
  triggers: 'the Apex triggers',
  conditions: 'the start conditions of some flows',
  processes: 'the Process Builder processes',
  workflowRules: 'the workflow rules',
  definitions: 'the definitions of some processes or workflow rules',
  assignmentRules: 'the assignment rules',
  duplicateRules: 'the duplicate rules',
  userPermissions: 'the custom permissions of the user the run writes as',
  permissionSets: 'the permission sets that hold a bypass the user the run writes as does not',
};
const MESSAGE_WORDS: Readonly<Record<ForgeMessageAction['kind'], string>> = {
  email: 'email',
  notification: 'custom notification',
  outbound: 'outbound message',
  sms: 'text message',
};

/** A message action as the command's lines say it: an outbound message to production, with its endpoint. */
function messageWords(message: ForgeMessageAction): string {
  const guess = message.guessed ? ' (guessed from the name of an Apex action)' : '';
  const production =
    message.production !== undefined ? ` to ${message.production.url}, a production host` : '';
  return `${MESSAGE_WORDS[message.kind]} "${message.name}"${production}${guess}`;
}

/** A path after commit as the command's lines say it. */
function pathWords(path: ForgeFlowPath): string {
  const label = path.label ? ` "${path.label}"` : '';
  if (path.kind === 'async') return `asynchronous path${label}`;
  if (path.offset === undefined || path.unit === undefined) return `scheduled path${label}`;
  const size = Math.abs(path.offset);
  const unit = size === 1 ? path.unit.replace(/s$/, '') : path.unit;
  const side = path.offset < 0 ? 'before' : 'after';
  return `scheduled path${label} (${size} ${unit} ${side} ${path.field ?? 'the save'})`;
}

/** What a switch is when it keeps the flow quiet, as the command's lines say it. */
function switchWords(test: ForgeFlowSwitch): string {
  const value = test.value === undefined ? 'true' : `'${test.value}'`;
  return test.where === 'decision'
    ? `its first decision ends it when ${test.reference} is ${value}`
    : `not when ${test.reference} is ${value}`;
}

/** A flow called that could not be read, with the package that hides it. */
export function calledUnreadWords({ name, hiddenByPackage }: ForgeCalledFlowUnread): string {
  return hiddenByPackage === undefined
    ? name
    : `${name} (hidden by the package ${hiddenByPackage})`;
}

/** What the command's lines say of one flow, trigger, process or rule a write fires. */
function firedNotes(fired: ForgeAutomationFired, write: ForgeRunWrite): string[] {
  const flow = fired.flow;
  const permissions = flow?.permissions ?? [];
  const switches = flow?.switches ?? [];
  const messages = flow?.messages ?? [];
  const paths = flow?.paths ?? [];
  const held = (p: ForgeFlowPermission): string =>
    p.held === true ? ' (held)' : p.held === false ? ' (not held)' : '';
  const startBypass = permissions.filter((p) => p.bypass && p.where !== 'decision');
  const decisionBypass = permissions.filter((p) => p.bypass && p.where === 'decision');
  const startNamed = permissions.filter((p) => !p.bypass && p.where !== 'decision');
  const tested = [
    ...permissions.filter((p) => !p.bypass && p.where === 'decision').map((p) => p.name),
    ...switches.filter((s) => !s.bypass).map((s) => s.reference),
  ];
  const definition = fired.kind === 'flow' ? 'start condition' : 'definition';
  return [
    WHEN_WORDS[write][fired.when],
    ...(messages.length > 0 ? [`SENDS MESSAGES: ${messages.map(messageWords).join(', ')}`] : []),
    ...(paths.length > 0 ? [`then after commit: ${paths.map(pathWords).join(', ')}`] : []),
    ...(startBypass.length > 0
      ? [`not for a user with ${startBypass.map((p) => p.name + held(p)).join(', ')}`]
      : []),
    ...(decisionBypass.length > 0
      ? [
          `its first decision ends it for a user with ${decisionBypass.map((p) => p.name + held(p)).join(', ')}`,
        ]
      : []),
    ...switches.filter((s) => s.bypass).map(switchWords),
    ...(fired.keptQuiet ? ['quiet for this run'] : []),
    ...(startNamed.length > 0
      ? [`its start condition names ${startNamed.map((p) => p.name).join(', ')}`]
      : []),
    ...(tested.length > 0 ? [`its decisions test ${tested.join(', ')}`] : []),
    ...(flow?.condition === 'notRead' ? [`${definition} not read`] : []),
    ...(flow?.condition === 'unreadable'
      ? [
          flow.hiddenByPackage !== undefined
            ? `${definition} hidden by the package ${flow.hiddenByPackage}`
            : `${definition} unreadable`,
        ]
      : []),
    ...(flow?.callsUnread !== undefined
      ? [`it calls ${flow.callsUnread.map(calledUnreadWords).join(', ')}, not read`]
      : []),
  ];
}

/**
 * What the clone command says of the target's automation before it writes:
 * per object, what each write fires — the inserts of the records it creates,
 * the updates of those it writes again, the deletes of a removal of the run —
 * with what of it sends messages or runs after commit, and the assignment and
 * duplicate rules; the custom permissions that keep a flow quiet, and
 * `--mute-automation` offered for them unless the user the run writes as
 * cannot assign permission sets, which is said instead; what the read could
 * not read or left unread, and what it cost.
 *
 * @param target - The alias of the target, as the command names it.
 * @param options - Whether the run applies the target's assignment rules,
 *   the user the run writes as, whom a bypass's command assigns it to, and
 *   whether the command's reader can mute (`--mute-automation`) and apply
 *   the rules (`--apply-assignment-rules`): relayed by an environment, which
 *   takes neither, the lines named both flags. `rowsUnread` says that the
 *   run has yet to read its records: some of the objects may have none.
 */
export function automationLines(
  automation: ForgeTargetAutomation,
  target: string,
  options: {
    applyAssignmentRules?: boolean;
    username?: string;
    mayMute?: boolean;
    mayApplyAssignmentRules?: boolean;
    rowsUnread?: boolean;
  } = {},
): string[] {
  const lines = [
    `target automation: what ${target} runs on the ${automation.objectsRead.length} object(s) ` +
      `the run ${options.rowsUnread === true ? 'may write' : 'writes'}`,
  ];
  for (const object of automation.objects) {
    lines.push(`  ${object.objectApiName}`);
    for (const { write, fired } of automationByWrite(object)) {
      const entries = fired.map(
        (entry) => `${KIND_WORDS[entry.kind](entry.name)} (${firedNotes(entry, write).join('; ')})`,
      );
      lines.push(`    ${WRITE_WORDS[write]}: ${entries.join(', ')}`);
    }
    const flag = options.mayApplyAssignmentRules !== false;
    for (const rule of object.assignmentRules ?? []) {
      lines.push(
        options.applyAssignmentRules
          ? `    assignment rule "${rule.name}": applied${flag ? ' (--apply-assignment-rules)' : ''}: it can give the records it routes another owner, and mail that owner`
          : `    assignment rule "${rule.name}": not applied: the run sends Sforce-Auto-Assign: FALSE and keeps the owner it sets${flag ? ' (--apply-assignment-rules applies it)' : ''}`,
      );
    }
    const duplicates = object.duplicateRules ?? [];
    if (duplicates.length > 0) {
      lines.push(
        `    duplicate rules: ${duplicates.map((rule) => `"${rule.name}"`).join(', ')}: the run ` +
          'saves a record a rule only alerts on; a rule that blocks still refuses it',
      );
    }
  }
  if (automation.objects.length === 0) {
    lines.push(
      (blindedBy(automation.unread)
        ? '  nothing found in what could be read'
        : '  no active flow, process, workflow rule, Apex trigger, assignment rule or duplicate rule runs on them') +
        changeEventsBeside(automation.changeEvents),
    );
  }
  // What leaves the org as the run writes, and what runs on it out of the
  // save: said, never asked about.
  lines.push(...changeEventsLines(automation.changeEvents, target));
  const held = heldBypassPermissionsOf(automation);
  const toAssign = bypassPermissionsOf(automation).filter((name) => !held.includes(name));
  if (toAssign.length > 0) {
    lines.push(
      `  bypass: assign ${toAssign.join(', ')} to the user the run writes as, and the flows ` +
        'whose start condition excludes them stay quiet' +
        (options.mayMute === false
          ? ''
          : automation.cannotAssign === true
            ? `; --mute-automation would be refused: ${NO_ASSIGN_RIGHT}`
            : '; --mute-automation assigns them for the run alone, and takes them back as it ends'),
    );
    // What would assign each, as the read found it: shown, never run.
    for (const { permission, permissionSet, others } of bypassAssignmentsOf(automation, toAssign)) {
      if (!permissionSet) {
        lines.push(
          `    ${permission}: no permission set of ${target} holds it: an admin creates one ` +
            'that includes it',
        );
        continue;
      }
      const also =
        others.length > 0 ? `; also held by ${others.map((o) => o.name).join(', ')}` : '';
      const command = options.username
        ? `: ${assignPermsetCommand(permissionSet.name, target, options.username)}`
        : '';
      lines.push(
        `    ${permission}: held by permission set ${permissionSet.name}, the smallest${also}${command}`,
      );
    }
  }
  if (held.length > 0) {
    lines.push(
      `  bypass held: the user the run writes as holds ${held.join(', ')}, and what excludes ` +
        'them stays quiet for this run',
    );
  }
  if (automation.conditionsNotRead > 0) {
    const on = (automation.conditionsNotReadOn ?? [])
      .map(({ objectApiName, flows }) => `${objectApiName} (${flows})`)
      .join(', ');
    lines.push(
      `  ${automation.conditionsNotRead} start condition(s) not read: the read takes ` +
        `${automation.conditionsBound} at most` +
        (on ? `; left unread on ${on}` : ''),
    );
  }
  if ((automation.definitionsNotRead ?? 0) > 0) {
    lines.push(
      `  ${automation.definitionsNotRead} process or workflow rule definition(s) not read: the ` +
        `read takes ${automation.definitionsBound ?? DEFINITIONS_BOUND} at most`,
    );
  }
  for (const { part, reason } of automation.unread) {
    lines.push(`  ${PART_WORDS[part]} could not be read: ${reason}`);
  }
  const endpoints = productionEndpointsToSay(automation);
  if (endpoints !== undefined) lines.push(...productionEndpointsLines(endpoints, target));
  lines.push(`  read in ${automation.requests} request(s) to ${target}`);
  return lines;
}
