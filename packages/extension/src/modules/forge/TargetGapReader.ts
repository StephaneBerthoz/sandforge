/**
 * TargetGapReader reads, from the target org's metadata and before a Forge run
 * reads a row, what of the target will refuse the run's rows or surprise the
 * user: its active validation rules, and what in their formulas keeps them
 * quiet; its active duplicate rules, and whether each blocks an insert or
 * lets it through; the fields only the target requires, which the run does
 * not write; the lookup filters of the lookups it writes; and its daily API
 * budget against what the run will spend. Each is a `ForgeGap` read from
 * metadata (`source: 'metadata'`, `rows: 0`): a simulation finds the same
 * kinds row by row, under the same ids, and the two merge.
 *
 * Run for real, a clone learned of each of these only from the target's
 * refusals, row after row: a required field the source does not have refused
 * every row of its object, and what hung from those rows failed with them.
 *
 * Where each part comes from, as the Salesforce documentation gives it:
 * - the validation rules from `ValidationRule` over the Tooling API, whose
 *   formula is in its `Metadata`, which the org gives one row per query: the
 *   rules are retrieved by id in Tooling composites, 25 a request, as the
 *   automation read retrieves flows — by query, five a composite, where the
 *   org will not retrieve — {@link FORMULAS_IN_COMPOSITES_BOUND} at most; and
 *   given no way to send composites, one request each,
 *   {@link FORMULAS_BOUND} at most;
 * - the duplicate rules from `DuplicateRule` over the regular API, which says
 *   whether a rule is active and on which object, but not what it does: whether
 *   it blocks an insert or allows it, with an alert or a report, is in its
 *   Metadata API definition (`actionOnInsert`, `operationsOnInsert`). Forge
 *   writes with `allowSave=true`, which saves a record a rule allows and never
 *   one it blocks;
 * - the fields from the describes of both orgs, which the run and Review's
 *   metadata diff share: a describe already held costs nothing;
 * - the budget from `/limits` (`DailyApiRequests`), which the org may refuse
 *   to a user without Manage Users: that is said, never taken for enough;
 * - the custom permissions of the user the read runs as — the user the run
 *   writes as — from `UserSetupEntityAccess`, when a formula names one;
 * - for a bypass a formula names that this user does not hold, the
 *   permission sets that include it, smallest first, as the automation read
 *   finds them for a flow (`readBypassGrants`): the command that would assign
 *   the smallest is shown, never run.
 *
 * A part the org refuses is said, with its reason, and the others are read all
 * the same: the read never stops a run.
 */

import type {
  ForgeBypassGrant,
  ForgeConfig,
  ForgeGap,
  ForgeGapDecisionKind,
  ForgeGapKind,
  ForgeGapSeverity,
  ForgeGraph,
  ForgePicklistRefusal,
  ForgeTargetGaps,
  MutedAutomationAlsoLifted,
} from '@sandforge/shared';
import {
  accountNamesOf,
  countedEmpty,
  type FORGE_GAP_DETAIL_VALUES,
  ignoredGapEntry,
  picklistMappingEntry,
  skippedRowsEntry,
  assignPermsetCommand,
  forgeGapId,
  gapAssignEntry,
  gapAssignments,
  gapLiftedBy,
  isRecordScoped,
  mergeGaps,
} from '@sandforge/shared';
import * as z from 'zod';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ForgePlanGenerator } from './ForgePlanGenerator.js';
import {
  USER_PERMISSIONS_SOQL,
  inFlight,
  objectsTheRunWrites,
  permissionKey,
  permissionsNamed,
  readBypassGrants,
  readInComposites,
  switchesNamed,
  toolingAnswersOf,
  toolingCompositeBody,
  TOOLING_RETRIEVES_PER_REQUEST,
  type QueryAnswer,
  type ToolingAnswer,
  type ToolingRetrieve,
} from './TargetAutomationReader.js';
import {
  noUserCreates,
  notCreatableBy,
  parentsToEdit,
  readCreateFacts,
  readEverCreatable,
  type CreateFacts,
  type NotCreatableBy,
} from './targetCreators.js';
import { fieldsReadBy, holdsOnlyOnChange } from './validationRuleFormula.js';
import { contactPointOf } from '../../core/precheck/PIIDetector.js';
import { contactPointRuleWords } from './stages/contactPointForms.js';
import { ROWS_SENT_ALONE } from '../../core/common/rowsSentAlone.js';
import { objectsARuleMayBlock } from './ruledRows.js';
import type { SecondPassRule, SecondPassRules } from './stages/SimulatedSecondPass.js';
import { gapsHeldToPersonAccounts } from './personAccountGaps.js';
import { lookupsOfARequiredCycle } from './stages/targetRequiredLookups.js';
import { ACCOUNT, accountKindRequiring } from '../../core/common/platformRecords.js';

/**
 * The most validation rule formulas a read reads one request each, when it is
 * given no way to send Tooling composites. The org gives a rule's metadata one
 * row per query; an org with dozens of rules on the objects of a clone would
 * otherwise cost as many requests before Review shows anything.
 */
export const FORMULAS_BOUND = 25;

/**
 * The most requests a read sends for the formulas of the rules, in Tooling
 * composites: 25 rules retrieved by id a composite, five by query where the
 * org will not retrieve them. Run on a large client sandbox, one object of a
 * Frozen preview had fourteen rules; read five a composite, a hundred rules
 * took the twenty requests.
 */
export const FORMULA_REQUESTS_BOUND = 20;

/**
 * The most validation rule formulas a read reads in composites: as many as
 * {@link FORMULA_REQUESTS_BOUND} composites retrieve, 500. Read one request
 * each, the clone's read of the target stopped at 25 and left the others
 * "not read".
 */
export const FORMULAS_IN_COMPOSITES_BOUND = FORMULA_REQUESTS_BOUND * TOOLING_RETRIEVES_PER_REQUEST;

/**
 * Requests in flight at a time. Review reads the target's automation and
 * compares the two orgs' metadata at the same moment: this read keeps four of
 * its own, as the automation read does.
 */
const REQUESTS_IN_FLIGHT = 4;

/** The duplicate rules one Metadata API `readMetadata` call takes. */
const DUPLICATE_RULES_PER_READ = 10;

/** The rows one page of a query gives: the floor of the reads a run makes. */
const ROWS_PER_READ = 2_000;

/** Past this share of its daily limit, a run brings the org near the end of it. */
const BUDGET_NEAR_SHARE = 0.8;

/** The parts of the read the org may refuse, in the order `ForgeTargetGaps.unread` says them. */
const GAP_UNREAD_PARTS = [
  'validationRules',
  'validationRuleFormulas',
  'duplicateRules',
  'duplicateRuleActions',
  'userPermissions',
  'permissionSets',
  'targetFields',
  'sourceFields',
  'apiBudget',
] as const;

/** A part of the read the org may refuse, as `ForgeTargetGaps.unread` names it. */
export type GapUnreadPart = (typeof GAP_UNREAD_PARTS)[number];

/** A field as the read needs it from an org's describe. */
export interface GapField {
  name: string;
  type: string;
  createable: boolean;
  nillable: boolean;
  /** Whether the org fills the field in at insert when a record leaves it out. */
  defaultedOnCreate: boolean;
  referenceTo: string[];
  /** Active picklist values only. */
  picklistValues: string[];
  /**
   * The lookup filter of a reference field, `optional` when the filter itself
   * is (`filteredLookupInfo.optionalFilter`); `null` when it has none.
   */
  lookupFilter: { optional: boolean } | null;
}

/** A field of a describe as the org answers it, as far as {@link gapFieldOf} reads it. */
export interface DescribedField {
  name: string;
  type: unknown;
  createable?: boolean | null;
  nillable?: boolean | null;
  defaultedOnCreate?: boolean | null;
  referenceTo?: unknown[] | null;
  picklistValues?: ReadonlyArray<{ value?: unknown; active?: unknown } | null> | null;
  filteredLookupInfo?: unknown;
}

/**
 * The lookup filter a describe gives a field (`filteredLookupInfo`), `null`
 * for a field that has none.
 */
function lookupFilterOf(info: unknown): GapField['lookupFilter'] {
  if (typeof info !== 'object' || info === null) return null;
  return { optional: (info as { optionalFilter?: unknown }).optionalFilter === true };
}

/** A field of a describe as the read takes it. A flag the org leaves out reads as its default. */
export function gapFieldOf(field: DescribedField): GapField {
  return {
    name: field.name,
    type: String(field.type),
    createable: field.createable === true,
    nillable: field.nillable !== false,
    defaultedOnCreate: field.defaultedOnCreate === true,
    referenceTo: (field.referenceTo ?? []).filter((r): r is string => typeof r === 'string'),
    picklistValues: (field.picklistValues ?? [])
      .filter((p) => p?.active !== false && typeof p?.value === 'string')
      .map((p) => p?.value as string),
    lookupFilter: lookupFilterOf(field.filteredLookupInfo),
  };
}

/** Dependencies for {@link TargetGapReader}. */
export interface TargetGapDeps {
  /** A SOQL query on the regular API of an org, every page of it. */
  query: (orgId: string, soql: string) => Promise<QueryAnswer>;
  /** A SOQL query on the Tooling API of an org, every page of it. */
  toolingQuery: (orgId: string, soql: string) => Promise<QueryAnswer>;
  /**
   * The fields of an object as an org describes them, and whether this call
   * sent the describe: one already held, or under way for another reader,
   * costs this read nothing.
   */
  describeFields: (
    orgId: string,
    objectApiName: string,
  ) => Promise<{ fields: GapField[]; sent: boolean; createable?: boolean }>;
  /**
   * The Metadata API definitions of duplicate rules, by full name
   * (`<Object>.<DeveloperName>`), {@link DUPLICATE_RULES_PER_READ} at most a
   * call: one request.
   */
  readDuplicateRules: (orgId: string, fullNames: string[]) => Promise<unknown[]>;
  /** The org's `/limits`: one request. */
  readLimits: (orgId: string) => Promise<unknown>;
  /**
   * Several queries of one page each on the Tooling API of an org in one
   * request — a Tooling composite (`toolingCompositeBody`) — each answered on
   * its own: what the formulas are read with, five a request, where the org
   * will not retrieve them. Without it, each formula takes a request of its
   * own, {@link FORMULAS_BOUND} at most.
   */
  toolingQueries?: (orgId: string, soqls: readonly string[]) => Promise<ToolingAnswer[]>;
  /**
   * Validation rules retrieved whole by id on the Tooling API of an org, 25 a
   * request (`toolingRetrieveBody`), their `Metadata` with them: what the
   * formulas are read with beside `toolingQueries`.
   */
  toolingRetrieves?: (orgId: string, reads: readonly ToolingRetrieve[]) => Promise<ToolingAnswer[]>;
  /**
   * What the target says of who may be given Create (`readCreateFacts`), read
   * once for the read and the metadata comparison Review runs beside it.
   * Without it, the read asks the target itself, through `describeFields` and
   * `query`.
   */
  createFacts?: (orgId: string) => Promise<CreateFacts>;
}

/** What of a run's config tells what it writes, and how much. */
export type GapRunScope = Partial<
  Pick<
    ForgeConfig,
    | 'inputMode'
    | 'recordId'
    | 'soqlQuery'
    | 'queryScope'
    | 'maxRecordsPerObject'
    | 'fieldExclusions'
    | 'fieldMappings'
    | 'excludedObjects'
    | 'keepContactPoints'
  >
>;

/** The active validation rules of the objects named, over the Tooling API. */
export function validationRulesSoql(objectApiNames: readonly string[]): string {
  const names = objectApiNames.map((name) => `'${name}'`).join(', ');
  return (
    'SELECT Id, ValidationName, NamespacePrefix, ErrorDisplayField, ErrorMessage, ' +
    'EntityDefinition.QualifiedApiName FROM ValidationRule WHERE Active = true ' +
    `AND EntityDefinition.QualifiedApiName IN (${names})`
  );
}

/**
 * The fields of an object with their labels, over the Tooling API: the labels
 * a validation rule's `ErrorDisplayField` names its field by, in the org's
 * language. A name a query cannot hold safely asks for none.
 */
export function fieldLabelsSoql(objectApiName: string): string {
  const name = API_NAME_RE.test(objectApiName) ? objectApiName : '';
  return (
    'SELECT QualifiedApiName, Label FROM FieldDefinition ' +
    `WHERE EntityDefinition.QualifiedApiName = '${name}'`
  );
}

/** The metadata of one validation rule: the only way the org gives its formula. */
export function validationFormulaSoql(ruleId: string): string {
  return `SELECT Metadata FROM ValidationRule WHERE Id = '${ruleId}'`;
}

/** The active duplicate rules of an org, every object's, with the namespace of a packaged one. */
export const ACTIVE_DUPLICATE_RULES_SOQL =
  'SELECT DeveloperName, MasterLabel, NamespacePrefix, SobjectType FROM DuplicateRule ' +
  'WHERE IsActive = true';

/** A 15- or 18-character Salesforce id, as a rule's must be before it goes in a query. */
const SF_ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;

/** An API name as it may go in a query. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What `/limits` says of an org's daily API requests. */
const dailyApiRequestsSchema = z
  .object({
    DailyApiRequests: z.object({ Max: z.number(), Remaining: z.number() }).loose(),
  })
  .loose();

type Row = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The API name a relationship to an `EntityDefinition` names, if any. */
function entityName(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const name = (value as { QualifiedApiName?: unknown }).QualifiedApiName;
  return typeof name === 'string' && name !== '' ? name : undefined;
}

/** A name with its package's namespace before it, as the org spells a packaged one. */
function withNamespace(namespace: string, name: string): string {
  return namespace ? `${namespace}__${name}` : name;
}

/** The texts a value holds: one text, or a list of them. */
function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * The graph as the read takes it: an object the user left out counts as
 * written, so one taken back in on Review has its gaps read already, as its
 * automation has.
 */
function takenBackIn(
  graph: Pick<ForgeGraph, 'nodes' | 'edges'>,
): Pick<ForgeGraph, 'nodes' | 'edges'> {
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.leftOutByUser === true ? { ...node, included: true } : node,
    ),
  };
}

/** A validation rule as the read holds it while its formula is read. */
interface ReadRule {
  id: string | null;
  name: string;
  objectApiName: string;
  field?: string;
  message: string;
  formula: 'read' | 'notRead' | 'unreadable';
  /** What keeps the rule from refusing a row, as its formula requires it not to hold. */
  bypasses: string[];
  /** The custom permissions among them, by name. */
  permissions: string[];
  /** The fields of the record its formula reads (`fieldsReadBy`), once read. */
  reads?: string[];
  /** Its formula, once read. */
  condition?: string;
}

/** A rule as a dry run evaluates it on the updates of its second pass. */
function ruleToJudge(
  rule: Pick<ActiveValidationRule, 'name' | 'message' | 'field' | 'condition'>,
): SecondPassRule {
  return {
    name: rule.name,
    message: rule.message,
    ...fieldKey(rule.field),
    ...(rule.condition !== undefined ? { formula: rule.condition } : {}),
  };
}

/** The custom permissions the rows of {@link USER_PERMISSIONS_SOQL} say the user holds. */
function permissionsHeld(rows: readonly Row[]): Set<string> {
  return new Set(
    rows.map((row) => permissionKey(text(row.NamespacePrefix), text(row.DeveloperName))),
  );
}

/**
 * The field a rule shows its error on, as the target names it: the Tooling
 * API gives its API name, sometimes after the object's. A rule that shows its
 * error at the top of the page has none, and the API gives the label of that
 * place instead, in the language of the user it answers — "Haut de la page",
 * run against a real sandbox — which a field of the object's describe tells
 * from a field. Without the describe, a name the API could not give a field
 * is left out all the same.
 *
 * @param fields - The object's fields in the target, when it was described.
 */
function displayFieldOf(
  value: unknown,
  fields: readonly GapField[] | undefined,
): string | undefined {
  const name = text(value).trim();
  const field = name.slice(name.lastIndexOf('.') + 1);
  if (!API_NAME_RE.test(field)) return undefined;
  if (!fields) return field;
  return fields.find((f) => f.name.toLowerCase() === field.toLowerCase())?.name;
}

/**
 * What in a validation rule's formula keeps it from refusing a row: a term
 * the formula requires together with the rest that, holding, makes it false —
 * `NOT($Permission.Bypass)`, `$Setup.Switches__c.Off__c = FALSE`,
 * `$Profile.Name <> 'Integration'`. Read as a flow's start condition is read,
 * the formula of a rule being the condition on which it refuses.
 */
export function bypassesOf(formula: string): { bypasses: string[]; permissions: string[] } {
  const permissions = permissionsNamed({ filterFormula: formula })
    .filter((permission) => permission.bypass)
    .map((permission) => permission.name);
  const switches = switchesNamed(formula).map((test) =>
    test.value === undefined ? test.reference : `${test.reference} = '${test.value}'`,
  );
  return {
    bypasses: [...permissions.map((name) => `$Permission.${name}`), ...switches],
    permissions,
  };
}

/** What a run's rows give the read to estimate its calls by, and how far that holds. */
interface CallsEstimate {
  writes: number;
  reads: number;
  /** `atMost` for a run whose counts bound its rows; `unknown` when an object was never counted. */
  bound: (typeof FORGE_GAP_DETAIL_VALUES)['estimate'][number];
}

/**
 * The calls a run of `graph` makes, as far as its counts tell before a row is
 * read: its writes, 200 rows a call as the writer sends them
 * (`ForgePlanGenerator`), and a read of each object for each 2 000 rows it
 * holds. Each table counts for no more than the cap on each object.
 *
 * Discovery counts whole tables: a clone of one record, or of the records a
 * query chooses, reads the few rows of each table they reach, so its estimate
 * is what it makes at most. A graph with an object never counted — a starter
 * template's — and no cap cannot be estimated.
 */
export function callsEstimateOf(graph: ForgeGraph, scope: GapRunScope = {}): CallsEstimate {
  const cap = scope.maxRecordsPerObject;
  const included = graph.nodes.filter((node) => node.included);
  let bound: CallsEstimate['bound'] = isRecordScoped(scope) ? 'atMost' : 'exact';
  const capped = included.map((node) => {
    if (node.recordCountUnknown === true) {
      if (cap === undefined) bound = 'unknown';
      else if (bound === 'exact') bound = 'atMost';
      return { ...node, recordCount: cap ?? 0 };
    }
    return {
      ...node,
      recordCount: cap === undefined ? node.recordCount : Math.min(node.recordCount, cap),
    };
  });
  const writes = new ForgePlanGenerator().generate({ ...graph, nodes: capped }).totalApiCalls;
  const reads = capped.reduce(
    (sum, node) => sum + Math.max(1, Math.ceil(node.recordCount / ROWS_PER_READ)),
    0,
  );
  return { writes, reads, bound };
}

/** A gap read from the target's metadata: it touches no row yet. */
function gapOf(gap: Omit<ForgeGap, 'source' | 'rows' | 'id'> & { idValue?: string }): ForgeGap {
  const { idValue, ...rest } = gap;
  return {
    id: forgeGapId(gap.kind, gap.objectApiName, gap.field, gap.recordType, idValue ?? gap.value),
    source: 'metadata',
    rows: 0,
    ...rest,
  };
}

/** Its own `field` key only when there is one: a gap's detail holds no undefined. */
function fieldKey(field: string | undefined): { field?: string } {
  return field ? { field } : {};
}

/** An active validation rule of the target, as a read that does not evaluate it lists it. */
export interface ActiveValidationRule {
  /** The object the rule is on, as the caller named it. */
  objectApiName: string;
  /** The rule's name, after its package's namespace for a packaged one. */
  name: string;
  /** What the rule says when it refuses a record. */
  message: string;
  /** The field it shows its error on; absent for the top of the page. */
  field?: string;
  /**
   * Set when the rule's formula was read and holds only on a change of a
   * record (`holdsOnlyOnChange`): the rule refuses an update, never an insert.
   * Absent for a rule whose formula may hold on an insert, or was not read.
   */
  onChangeOnly?: true;
  /**
   * The custom permissions whose holder the rule's formula keeps out of it
   * (`NOT($Permission.X)`), as {@link bypassesOf} names them: empty when it
   * names none. Set only for a reader that asks for them
   * ({@link ActiveRulesOptions}), and a rule whose formula was read.
   */
  liftedBy?: string[];
  /**
   * The fields of the record the rule's formula reads (`fieldsReadBy`), read
   * off its words and never evaluated: what tells a rule that may refuse an
   * address or a number a run makes unreachable. Absent when the formula was
   * not read, or reads no field of the record.
   */
  reads?: string[];
  /** The rule's formula, for a reader that evaluates it: see {@link ActiveRulesOptions}. */
  condition?: string;
}

/** What a read of the active validation rules keeps beside them. */
export interface ActiveRulesOptions {
  /**
   * Keep, of each rule whose formula is read, the custom permissions that
   * lift it (`ActiveValidationRule.liftedBy`): an Autopilot plan says, of
   * each rule, whether the user the run writes as holds one.
   */
  liftedBy?: boolean;
  /**
   * Keep, of each rule whose formula is read, the fields of the record it
   * reads (`ActiveValidationRule.reads`): Sync's simulation, a seed's dry run
   * and an Autopilot plan name a rule that reads an email or a phone the run
   * writes unreachable.
   */
  reads?: boolean;
  /**
   * Keep the formula of each rule read (`ActiveValidationRule.condition`): a
   * dry run evaluates it on the updates of its second pass.
   */
  condition?: boolean;
}

/**
 * Several queries of one page each on a Tooling API, in one request — a
 * Tooling composite of {@link TOOLING_QUERIES_PER_REQUEST} at most — each
 * answered on its own, in the order asked.
 */
export type ToolingQueries = (soqls: readonly string[]) => Promise<ToolingAnswer[]>;

/**
 * {@link ToolingQueries} over a jsforce connection: `POST /tooling/composite`,
 * as Forge's reader of the target's automation sends it.
 *
 * @param conn - The org's connection.
 */
export function toolingQueriesOver(conn: {
  version: string;
  request: (request: {
    method: 'POST';
    url: string;
    body: string;
    headers: Record<string, string>;
  }) => Promise<unknown>;
}): ToolingQueries {
  return async (soqls) =>
    toolingAnswersOf(
      await conn.request({
        method: 'POST',
        url: '/tooling/composite',
        body: JSON.stringify(toolingCompositeBody(`/services/data/v${conn.version}`, soqls)),
        headers: { 'Content-Type': 'application/json' },
      }),
      soqls.length,
    );
}

/**
 * Validation rules retrieved by id over a connection, 25 a Tooling composite
 * (`toolingRetrievesOver`): what a rule's formula is read with, beside the
 * queries the org answers where it will not retrieve.
 */
export type ToolingRetrieves = (reads: readonly ToolingRetrieve[]) => Promise<ToolingAnswer[]>;

/**
 * Mark, among `rules`, those whose formula holds only on a change of a record,
 * the formulas read in Tooling composites — retrieved by id 25 a request when
 * the reader can, five queries a request otherwise or where the org will not
 * retrieve, {@link FORMULA_REQUESTS_BOUND} requests at most, a query the org
 * halts sent again among them. A rule whose formula is not read — past the
 * bound, refused, or with no id a query can hold — is left as it is: one that
 * may refuse an insert. Asked to, it keeps what lifts each rule read
 * (`liftedBy`).
 */
async function markChangeOnlyRules(
  rules: ReadonlyArray<{ id: string; rule: ActiveValidationRule }>,
  toolingQueries: ToolingQueries,
  toolingRetrieves?: ToolingRetrieves,
  options: ActiveRulesOptions = {},
): Promise<void> {
  const readable = rules.filter(({ id }) => SF_ID_RE.test(id));
  if (readable.length === 0) return;
  await readInComposites(
    toolingQueries,
    [
      {
        queries: readable.map(({ id, rule }) => ({
          soql: validationFormulaSoql(id),
          retrieve: { sobject: 'ValidationRule' as const, id },
          take: (records) => {
            const metadata = records[0]?.Metadata;
            const formula =
              typeof metadata === 'object' && metadata !== null
                ? (metadata as { errorConditionFormula?: unknown }).errorConditionFormula
                : undefined;
            if (typeof formula !== 'string') return;
            if (holdsOnlyOnChange(formula)) rule.onChangeOnly = true;
            if (options.liftedBy) rule.liftedBy = bypassesOf(formula).permissions;
            if (options.condition) rule.condition = formula;
            const reads = options.reads ? fieldsReadBy(formula) : undefined;
            if (reads && reads.length > 0) rule.reads = reads;
          },
          // Unread, the rule stays one that may refuse an insert.
          refused: () => undefined,
        })),
        requests: FORMULA_REQUESTS_BOUND,
      },
    ],
    REQUESTS_IN_FLIGHT,
    toolingRetrieves,
  );
}

/**
 * The active validation rules of the objects named, in the order they are
 * named and then by name, read as {@link TargetGapReader} reads them — the same
 * query, the same names: a reader that cannot evaluate a rule, as a simulation
 * cannot, lists it beside what it predicts.
 *
 * Given a way to send Tooling composites, it reads each rule's formula too,
 * and marks the rules whose formula holds only on a change of a record
 * (`onChangeOnly`): the caveat of an insert leaves those out. Run on a large
 * client sandbox, a Frozen preview listed fourteen rules of one object, most
 * of them `ISCHANGED` and `PRIORVALUE` guards no insert meets.
 *
 * The field a rule shows its error on comes back as the org names it, which
 * may be the field's label in the org's language: read on a French Developer
 * Edition, `Adresse e-mail` for a rule displayed on `Email`, and `Haut de la
 * page` for one on the top of the page. Given the fields of the object, the
 * label is read back to the field's API name, and what names no field — the
 * top of the page — is no field. Without them, only a value that is an API
 * name is taken for one.
 *
 * @param toolingQuery - A SOQL query on the target's Tooling API, every page of it.
 * @param objectApiNames - The objects whose rules are read; one the query
 *   could not name safely is left out.
 * @param fieldsOf - The fields of an object, with their labels as the org's
 *   field definitions give them (`fieldLabelsSoql`) — a describe's can differ;
 *   an object whose fields cannot be read has its rules listed with the fields
 *   that are API names alone.
 * @param toolingQueries - Tooling composites on the same org, which the
 *   formulas are read through; without it, no formula is read and no rule is
 *   marked.
 * @param toolingRetrieves - Rules retrieved by id on the same org, 25 a
 *   composite; without it, the formulas are read by query, five a composite.
 * @param options - What to keep beside the rules: see {@link ActiveRulesOptions}.
 */
export async function readActiveValidationRules(
  toolingQuery: (soql: string) => Promise<Row[]>,
  objectApiNames: readonly string[],
  fieldsOf?: (objectApiName: string) => Promise<ReadonlyArray<{ name: string; label?: string }>>,
  toolingQueries?: ToolingQueries,
  toolingRetrieves?: ToolingRetrieves,
  options: ActiveRulesOptions = {},
): Promise<ActiveValidationRule[]> {
  const queryable = [...new Set(objectApiNames)].filter((name) => API_NAME_RE.test(name));
  if (queryable.length === 0) return [];
  const wanted = new Map(queryable.map((name) => [name.toLowerCase(), name]));
  const order = new Map(queryable.map((name, index) => [name, index]));
  const rows = await toolingQuery(validationRulesSoql(queryable));
  const described = new Map<string, Promise<ReadonlyArray<{ name: string; label?: string }>>>();
  const shownOn = async (objectApiName: string, value: unknown): Promise<string | undefined> => {
    const asApiName = displayFieldOf(value, undefined);
    if (!fieldsOf) return asApiName;
    let fields = described.get(objectApiName);
    if (!fields) {
      fields = fieldsOf(objectApiName).catch(() => []);
      described.set(objectApiName, fields);
    }
    const shown = text(value).trim().toLowerCase();
    if (!shown) return undefined;
    const byName = asApiName?.toLowerCase();
    const of = await fields;
    if (of.length === 0) return asApiName;
    return (
      of.find((f) => f.name.toLowerCase() === byName)?.name ??
      of.find((f) => f.label?.trim().toLowerCase() === shown)?.name
    );
  };
  const listed = await Promise.all(
    rows.map(async (row): Promise<Array<{ id: string; rule: ActiveValidationRule }>> => {
      const named = entityName(row.EntityDefinition);
      const objectApiName = named === undefined ? undefined : wanted.get(named.toLowerCase());
      const name = text(row.ValidationName);
      if (!objectApiName || !name) return [];
      return [
        {
          id: text(row.Id),
          rule: {
            objectApiName,
            name: withNamespace(text(row.NamespacePrefix), name),
            message: text(row.ErrorMessage),
            ...fieldKey(await shownOn(objectApiName, row.ErrorDisplayField)),
          },
        },
      ];
    }),
  );
  const sorted = listed
    .flat()
    .sort(
      (a, b) =>
        (order.get(a.rule.objectApiName) ?? 0) - (order.get(b.rule.objectApiName) ?? 0) ||
        a.rule.name.localeCompare(b.rule.name),
    );
  if (toolingQueries) {
    await markChangeOnlyRules(sorted, toolingQueries, toolingRetrieves, options);
  }
  return sorted.map(({ rule }) => rule);
}

/** What {@link readValidationRuleBypasses} found. */
export interface ValidationRuleBypassRead {
  /** The rules whose formula a custom permission keeps quiet, with those permissions. */
  rules: Array<{ objectApiName: string; name: string; permissions: string[] }>;
  /** The rules whose formula was not read — past the bound, or refused — so what they test is not known. */
  notRead: number;
  /** The requests the read sent. */
  requests: number;
}

/**
 * The active validation rules of the objects named whose formula keeps them
 * from refusing a record for the user who holds a custom permission, read as
 * {@link TargetGapReader} reads them — the same query, the same formulas,
 * retrieved 25 a Tooling composite or queried five a composite, one request
 * each without composites — for the read of the target's automation: what a
 * permission set a run's mute assigns lifts beside the bypass it is assigned
 * for. Run on the trap org, the set assigned for a flow's bypass held two
 * validation rules' as well, and they let through a contact they refused
 * without it, which nothing said.
 *
 * @param toolingQuery - A SOQL query on the target's Tooling API, every page
 *   of it; a refusal of the list of the rules is thrown.
 * @param objectApiNames - The objects whose rules are read; one the query
 *   could not name safely is left out.
 */
export async function readValidationRuleBypasses(
  toolingQuery: (soql: string) => Promise<QueryAnswer>,
  objectApiNames: readonly string[],
  toolingQueries?: ToolingQueries,
  toolingRetrieves?: ToolingRetrieves,
): Promise<ValidationRuleBypassRead> {
  const queryable = [...new Set(objectApiNames)].filter((name) => API_NAME_RE.test(name));
  if (queryable.length === 0) return { rules: [], notRead: 0, requests: 0 };
  const wanted = new Map(queryable.map((name) => [name.toLowerCase(), name]));
  const listed = await toolingQuery(validationRulesSoql(queryable));
  let requests = listed.requests;
  const rules = listed.records.flatMap((row) => {
    const named = entityName(row.EntityDefinition);
    const objectApiName = named === undefined ? undefined : wanted.get(named.toLowerCase());
    const name = text(row.ValidationName);
    if (!objectApiName || !name) return [];
    return [
      {
        id: text(row.Id),
        objectApiName,
        name: withNamespace(text(row.NamespacePrefix), name),
        read: false,
        permissions: [] as string[],
      },
    ];
  });
  const readable = rules.filter((rule) => SF_ID_RE.test(rule.id));
  const take = (rule: (typeof rules)[number], metadata: unknown): void => {
    const formula =
      typeof metadata === 'object' && metadata !== null
        ? (metadata as { errorConditionFormula?: unknown }).errorConditionFormula
        : undefined;
    if (typeof formula !== 'string') return;
    rule.read = true;
    rule.permissions = bypassesOf(formula).permissions;
  };
  if (toolingQueries) {
    requests += await readInComposites(
      toolingQueries,
      [
        {
          queries: readable.slice(0, FORMULAS_IN_COMPOSITES_BOUND).map((rule) => ({
            soql: validationFormulaSoql(rule.id),
            retrieve: { sobject: 'ValidationRule' as const, id: rule.id },
            take: (records) => take(rule, records[0]?.Metadata),
            // Unread, the rule is counted among those whose test is not known.
            refused: () => undefined,
          })),
          requests: FORMULA_REQUESTS_BOUND,
        },
      ],
      REQUESTS_IN_FLIGHT,
      toolingRetrieves,
    );
  } else {
    await inFlight(
      readable.slice(0, FORMULAS_BOUND).map((rule) => async () => {
        try {
          const answer = await toolingQuery(validationFormulaSoql(rule.id));
          requests += answer.requests;
          take(rule, answer.records[0]?.Metadata);
        } catch {
          requests++;
        }
      }),
      REQUESTS_IN_FLIGHT,
    );
  }
  return {
    rules: rules
      .filter((rule) => rule.permissions.length > 0)
      .map(({ objectApiName, name, permissions }) => ({ objectApiName, name, permissions })),
    notRead: rules.filter((rule) => !rule.read).length,
    requests,
  };
}

/**
 * {@link readActiveValidationRules} over one Tooling API, with the fields of
 * each object read there too (`fieldLabelsSoql`): the reader Sync's
 * simulation, its command line, Frozen's load preview and an Autopilot plan
 * list the target's rules with. Wired in one of them alone, a French target's
 * rules reached the others with their field missing — the label the org
 * answers names no API name — while the load preview named it.
 *
 * @param toolingQuery - A SOQL query on the target's Tooling API, every page of it.
 * @param toolingQueries - Tooling composites on the target, which each rule's
 *   formula is read through, to mark the rules that refuse an update only.
 * @param toolingRetrieves - Rules retrieved by id on the target, 25 a
 *   composite, beside those queries.
 * @param options - What to keep beside the rules: see {@link ActiveRulesOptions}.
 */
export function toolingValidationRules(
  toolingQuery: (soql: string) => Promise<Row[]>,
  toolingQueries?: ToolingQueries,
  toolingRetrieves?: ToolingRetrieves,
  options: ActiveRulesOptions = {},
): (objectApiNames: readonly string[]) => Promise<ActiveValidationRule[]> {
  // The field a rule shows its error on comes back as its label in the org's
  // language, read back to its API name by the labels the org's field
  // definitions give. The describe's can differ: on a French org,
  // `Téléphone` there, `Téléphone (bureau)` in the describe of a contact.
  const fieldsOf = async (
    objectApiName: string,
  ): Promise<Array<{ name: string; label?: string }>> =>
    (await toolingQuery(fieldLabelsSoql(objectApiName))).flatMap((row) =>
      typeof row.QualifiedApiName === 'string'
        ? [
            {
              name: row.QualifiedApiName,
              ...(typeof row.Label === 'string' ? { label: row.Label } : {}),
            },
          ]
        : [],
    );
  return (objectApiNames) =>
    readActiveValidationRules(
      toolingQuery,
      objectApiNames,
      fieldsOf,
      toolingQueries,
      toolingRetrieves,
      options,
    );
}

/**
 * Reads, from the target org's metadata, what will refuse or surprise a run.
 */
export class TargetGapReader {
  private readonly deps: TargetGapDeps;
  /** Of each target read last, the objects a duplicate rule may refuse a record of. */
  private readonly ruled = new Map<string, ReadonlySet<string>>();
  /** Of each target read last, its validation rules, with the objects they were read of. */
  private readonly validation = new Map<
    string,
    { objects: ReadonlySet<string>; rules: readonly ReadRule[]; permissions?: ReadonlySet<string> }
  >();

  constructor(deps: TargetGapDeps) {
    this.deps = deps;
  }

  /**
   * The objects a duplicate rule of the target may refuse a record of, as the
   * last read of it said (`objectsARuleMayBlock`): what a run's gate counts
   * the requests of. Undefined for a target not read.
   */
  mayBlock(targetOrgId: string): ReadonlySet<string> | undefined {
    return this.ruled.get(targetOrgId);
  }

  /**
   * The active validation rules of an object of the target, with the formulas
   * a dry run evaluates on the updates of its second pass
   * (`SimulatedSecondPass`): those the last read of the target found, or read
   * here for an object it did not cover.
   */
  async secondPassRules(targetOrgId: string, objectApiName: string): Promise<SecondPassRules> {
    const known = this.validation.get(targetOrgId);
    if (known?.objects.has(objectApiName)) {
      return {
        rules: known.rules.filter((rule) => rule.objectApiName === objectApiName).map(ruleToJudge),
        ...(known.permissions ? { permissions: known.permissions } : {}),
      };
    }
    const { query, toolingQuery, toolingQueries, toolingRetrieves, describeFields } = this.deps;
    const rules = await readActiveValidationRules(
      async (soql) => (await toolingQuery(targetOrgId, soql)).records,
      [objectApiName],
      async (name) => (await describeFields(targetOrgId, name)).fields,
      toolingQueries ? (soqls) => toolingQueries(targetOrgId, soqls) : undefined,
      toolingRetrieves ? (reads) => toolingRetrieves(targetOrgId, reads) : undefined,
      { condition: true },
    );
    const asksPermissions = rules.some(({ condition }) => /\$permission\./i.test(condition ?? ''));
    return {
      rules: rules.map(ruleToJudge),
      ...(asksPermissions
        ? {
            permissions: permissionsHeld((await query(targetOrgId, USER_PERMISSIONS_SOQL)).records),
          }
        : {}),
    };
  }

  /**
   * What `targetOrgId` holds against the rows a run of `graph` writes, from
   * `sourceOrgId`, under `scope`.
   *
   * @param sourceOrgId - The org the run reads, whose describes say what it writes.
   * @param targetOrgId - The org the run writes to.
   * @param graph - The run's graph; an object the user left out is read too,
   *   and one whose table was counted empty is not.
   * @param scope - What of the run's config tells what it writes, and how much.
   */
  async read(
    sourceOrgId: string,
    targetOrgId: string,
    graph: ForgeGraph,
    scope: GapRunScope = {},
  ): Promise<ForgeTargetGaps> {
    const excluded = new Set(scope.excludedObjects ?? []);
    // One whose table was counted empty writes no row a gap could be about: its
    // target closed to the user, it held Execute on a question of no record.
    const empty = new Set(graph.nodes.filter(countedEmpty).map((node) => node.objectApiName));
    const objects = objectsTheRunWrites(takenBackIn(graph), excluded).filter(
      (objectApiName) => !empty.has(objectApiName),
    );
    const unread: Array<{ part: GapUnreadPart; reason: string; objectApiName?: string }> = [];
    if (objects.length === 0) return { gaps: [], unread: [], requests: 0 };
    let requests = 0;
    const said = (part: GapUnreadPart, reason: string, objectApiName?: string): void => {
      unread.push({ part, reason, ...(objectApiName !== undefined ? { objectApiName } : {}) });
    };
    // API names are the org's to spell: matched whatever their case.
    const wanted = new Map(objects.map((name) => [name.toLowerCase(), name]));
    const ofTheRun = (name: string | undefined): string | undefined =>
      name === undefined ? undefined : wanted.get(name.toLowerCase());
    const order = new Map(objects.map((name, index) => [name, index]));
    const queryable = objects.filter((name) => API_NAME_RE.test(name));

    let ruleRows: Row[] = [];
    let rulesListed = false;
    let duplicateRows: Row[] = [];
    let limits: unknown;
    let limitsRefusal: string | undefined;
    const targetFields = new Map<string, GapField[]>();
    const sourceFields = new Map<string, GapField[]>();
    /** The objects of the run the target's user may not create, as its describe says. */
    const closedInTarget = new Set<string>();
    const ask =
      (part: GapUnreadPart, run: () => Promise<QueryAnswer>, keep: (rows: Row[]) => void) =>
      async (): Promise<void> => {
        try {
          const answer = await run();
          requests += answer.requests;
          keep(answer.records);
        } catch (err: unknown) {
          requests++;
          said(part, extractErrorMessage(err));
        }
      };
    const describe =
      (orgId: string, objectApiName: string, part: GapUnreadPart, into: Map<string, GapField[]>) =>
      async (): Promise<void> => {
        try {
          const { fields, sent, createable } = await this.deps.describeFields(orgId, objectApiName);
          if (sent) requests++;
          into.set(objectApiName, fields);
          if (into === targetFields && createable === false) closedInTarget.add(objectApiName);
        } catch (err: unknown) {
          requests++;
          said(part, `${objectApiName}: ${extractErrorMessage(err)}`, objectApiName);
        }
      };

    await inFlight(
      [
        ...(queryable.length > 0
          ? [
              ask(
                'validationRules',
                () => this.deps.toolingQuery(targetOrgId, validationRulesSoql(queryable)),
                (rows) => {
                  ruleRows = rows;
                  rulesListed = true;
                },
              ),
            ]
          : []),
        ask(
          'duplicateRules',
          () => this.deps.query(targetOrgId, ACTIVE_DUPLICATE_RULES_SOQL),
          (rows) => {
            duplicateRows = rows;
          },
        ),
        async () => {
          try {
            requests++;
            limits = await this.deps.readLimits(targetOrgId);
          } catch (err: unknown) {
            limitsRefusal = extractErrorMessage(err);
          }
        },
        ...objects.flatMap((name) => [
          describe(targetOrgId, name, 'targetFields', targetFields),
          describe(sourceOrgId, name, 'sourceFields', sourceFields),
        ]),
      ],
      REQUESTS_IN_FLIGHT,
    );

    // The rules nearest the record first: the run's objects come in the order
    // discovery reached them.
    const rules: ReadRule[] = ruleRows
      .flatMap((row): ReadRule[] => {
        const objectApiName = ofTheRun(entityName(row.EntityDefinition));
        const name = text(row.ValidationName);
        if (!objectApiName || !name) return [];
        const id = text(row.Id);
        return [
          {
            id: SF_ID_RE.test(id) ? id : null,
            name: withNamespace(text(row.NamespacePrefix), name),
            objectApiName,
            ...fieldKey(displayFieldOf(row.ErrorDisplayField, targetFields.get(objectApiName))),
            message: text(row.ErrorMessage),
            formula: 'notRead',
            bypasses: [],
            permissions: [],
          },
        ];
      })
      .sort(
        (a, b) =>
          (order.get(a.objectApiName) ?? 0) - (order.get(b.objectApiName) ?? 0) ||
          a.name.localeCompare(b.name),
      );
    // Read in composites when the reader can send them, a request each
    // otherwise: the most each way reads.
    const { toolingQueries, toolingRetrieves } = this.deps;
    const reading = rules
      .filter((rule) => rule.id !== null)
      .slice(0, toolingQueries ? FORMULAS_IN_COMPOSITES_BOUND : FORMULAS_BOUND);
    for (const rule of rules) if (rule.id === null) rule.formula = 'unreadable';

    const duplicates = duplicateRows.flatMap((row) => {
      const objectApiName = ofTheRun(text(row.SobjectType));
      const developerName = withNamespace(text(row.NamespacePrefix), text(row.DeveloperName));
      if (!objectApiName || !text(row.DeveloperName)) return [];
      return [
        {
          objectApiName,
          developerName,
          label: text(row.MasterLabel) || developerName,
          fullName: `${text(row.SobjectType)}.${developerName}`,
        },
      ];
    });
    const definitions = new Map<string, Row>();
    const chunks: string[][] = [];
    for (let at = 0; at < duplicates.length; at += DUPLICATE_RULES_PER_READ) {
      chunks.push(duplicates.slice(at, at + DUPLICATE_RULES_PER_READ).map((d) => d.fullName));
    }

    let formulaRefusal: string | undefined;
    let actionRefusal: string | undefined;
    /** What a rule's metadata says, once read: its formula, and the field it shows on. */
    const takeFormula = (rule: ReadRule, metadata: unknown): void => {
      const formula =
        typeof metadata === 'object' && metadata !== null
          ? (metadata as { errorConditionFormula?: unknown }).errorConditionFormula
          : undefined;
      if (typeof formula !== 'string') {
        rule.formula = 'unreadable';
        return;
      }
      rule.formula = 'read';
      rule.condition = formula;
      Object.assign(rule, bypassesOf(formula));
      const reads = fieldsReadBy(formula);
      if (reads && reads.length > 0) rule.reads = reads;
      // The definition names the field by its API name, where the rule's row
      // gives its label in the org's language: on a French org, "Adresse
      // e-mail" for Email, which matched no field, and the rule offered no
      // leave-empty decision.
      const display = displayFieldOf(
        (metadata as { errorDisplayField?: unknown }).errorDisplayField,
        targetFields.get(rule.objectApiName),
      );
      if (display) rule.field = display;
    };
    // The formulas in composites: retrieved by id, 25 a request, as the flows
    // of the automation read are; by query, five a request, where the org
    // will not retrieve. Read one request each, the formulas of a clone's
    // three rules on a Developer Edition took three requests, and the read of
    // the target eighteen; retrieved, one, and sixteen.
    const formulasInComposites = async (): Promise<void> => {
      if (!toolingQueries || reading.length === 0) return;
      // Counted once the composites are back: added across the wait, the
      // requests the duplicate rules' reads counted meanwhile were lost.
      const sent = await readInComposites(
        (soqls) => toolingQueries(targetOrgId, soqls),
        [
          {
            queries: reading.map((rule) => ({
              soql: validationFormulaSoql(rule.id!),
              retrieve: { sobject: 'ValidationRule' as const, id: rule.id! },
              take: (records) => takeFormula(rule, records[0]?.Metadata),
              refused: (reason) => {
                rule.formula = 'unreadable';
                formulaRefusal ??= reason;
              },
            })),
            requests: FORMULA_REQUESTS_BOUND,
          },
        ],
        REQUESTS_IN_FLIGHT,
        toolingRetrieves && ((reads) => toolingRetrieves(targetOrgId, reads)),
      );
      requests += sent;
    };
    /**
     * Who may create the objects of the run the target's user may not
     * (`notCreatableBy`): whether any user ever can, as the target's
     * EntityDefinition says, and what a permission set can give Create on
     * and whether the user holds Modify All Data. Three requests at most,
     * whatever the number of objects, sent only when the user may not create
     * one. A fact unanswered leaves the object blocking with the grant that
     * opens it: the user may not create it either way, and another one might.
     */
    const everCreatable = new Map<string, boolean>();
    let createFacts: CreateFacts = {};
    const closed = [...closedInTarget].filter((name) => API_NAME_RE.test(name));
    const whoCreates = async (): Promise<void> => {
      const [ever, facts] = await Promise.all([
        readEverCreatable(
          (orgId, soql) => this.deps.toolingQuery(orgId, soql),
          targetOrgId,
          closed,
        ),
        this.deps.createFacts
          ? this.deps
              .createFacts(targetOrgId)
              .then((read) => ({ facts: read, requests: 0 }))
              .catch(() => ({ facts: {}, requests: 0 }))
          : readCreateFacts(this.deps, targetOrgId),
      ]);
      requests += ever.requests + facts.requests;
      for (const [name, answer] of ever.answered) everCreatable.set(name, answer);
      createFacts = facts.facts;
    };
    await inFlight(
      [
        ...(closed.length > 0 ? [whoCreates] : []),
        ...(toolingQueries ? [formulasInComposites] : []),
        ...(toolingQueries ? [] : reading).map((rule) => async () => {
          try {
            const answer = await this.deps.toolingQuery(
              targetOrgId,
              validationFormulaSoql(rule.id!),
            );
            requests += answer.requests;
            takeFormula(rule, answer.records[0]?.Metadata);
          } catch (err: unknown) {
            requests++;
            rule.formula = 'unreadable';
            formulaRefusal ??= extractErrorMessage(err);
          }
        }),
        ...chunks.map((fullNames) => async () => {
          try {
            requests++;
            for (const record of await this.deps.readDuplicateRules(targetOrgId, fullNames)) {
              if (typeof record !== 'object' || record === null) continue;
              const definition = record as Row;
              const fullName = text(definition.fullName);
              if (fullName) definitions.set(fullName.toLowerCase(), definition);
            }
          } catch (err: unknown) {
            actionRefusal ??= extractErrorMessage(err);
          }
        }),
      ],
      REQUESTS_IN_FLIGHT,
    );
    if (formulaRefusal !== undefined) said('validationRuleFormulas', formulaRefusal);
    if (actionRefusal !== undefined) said('duplicateRuleActions', actionRefusal);

    // Whether the user the run writes as holds the permissions a formula
    // requires not held: one request, sent only when a formula names one.
    let held: ReadonlySet<string> = new Set<string>();
    let heldKnown = false;
    if (rules.some((rule) => rule.permissions.length > 0)) {
      await ask(
        'userPermissions',
        () => this.deps.query(targetOrgId, USER_PERMISSIONS_SOQL),
        (rows) => {
          heldKnown = true;
          held = permissionsHeld(rows);
        },
      )();
    }

    // The permission sets that would give the user the bypasses of the rules
    // it does not hold, for the command that assigns the smallest: four
    // requests at most, sent only when such a bypass is named. A rule kept
    // quiet for a flow's bypass was read before; this rule's own was named
    // without what holds it, and finding that was left to the user.
    const missing = [
      ...new Set(
        rules.flatMap((rule) => rule.permissions.filter((name) => !held.has(name.toLowerCase()))),
      ),
    ];
    const grants =
      missing.length > 0
        ? await readBypassGrants(
            missing,
            async (soql) => {
              let rows: Row[] = [];
              await ask(
                'permissionSets',
                () => this.deps.query(targetOrgId, soql),
                (answered) => {
                  rows = answered;
                },
              )();
              return rows;
            },
            () => unread.some((u) => u.part === 'permissionSets'),
          )
        : undefined;

    // A field only a person account holds is asked of the source, one request
    // at most: a company's account goes in without it.
    const fieldGapsOf = new Map<string, ForgeGap[]>();
    for (const [objectApiName, target] of targetFields) {
      const source = sourceFields.get(objectApiName);
      if (!source || closedInTarget.has(objectApiName)) continue;
      const found = fieldGaps(objectApiName, target, source, scope);
      fieldGapsOf.set(
        objectApiName,
        objectApiName !== ACCOUNT
          ? found
          : await gapsHeldToPersonAccounts(found, {
              source,
              target,
              scope,
              ask: async (soql) => {
                requests++;
                return (await this.deps.query(sourceOrgId, soql)).records.length > 0;
              },
            }),
      );
    }

    // Two objects each waiting for a record of the other: no order writes both.
    const written = new Map([...targetFields].filter(([name]) => !closedInTarget.has(name)));
    for (const { objectApiName, field, parent } of lookupsOfARequiredCycle(written)) {
      const found = fieldGapsOf.get(objectApiName) ?? [];
      if (found.some((gap) => gap.kind === 'required_field_missing' && gap.field === field)) {
        continue;
      }
      fieldGapsOf.set(objectApiName, [
        ...found,
        gapOf({
          kind: 'required_field_missing',
          severity: 'blocking',
          objectApiName,
          field,
          detail: { type: 'reference', reason: 'requiredCycle', referenceTo: [parent] },
          decisions: ['set_default', 'exclude_object', 'ignore'],
        }),
      ]);
    }

    const gaps: ForgeGap[] = [
      ...rules.map((rule) =>
        validationGap(
          rule,
          heldKnown ? held : undefined,
          grants,
          scope.keepContactPoints === true
            ? []
            : unreachableReadBy(rule, targetFields.get(rule.objectApiName)),
        ),
      ),
      ...duplicates.map((rule) => duplicateGap(rule, definitions.get(rule.fullName.toLowerCase()))),
      ...objects.flatMap((objectApiName) => {
        // An object the target's user may not create: one gap, which holds
        // Execute until the user leaves it out. Nothing said it before the
        // run, which wrote its parents, then skipped it. One no user can
        // ever create is said so, and holds nothing: no grant would open it.
        if (closedInTarget.has(objectApiName)) {
          return [
            notCreatableGap(
              objectApiName,
              notCreatableBy(
                objectApiName,
                createFacts,
                everCreatable.get(objectApiName.toLowerCase()),
              ),
              targetFields.get(objectApiName) ?? [],
              createFacts,
            ),
          ];
        }
        return fieldGapsOf.get(objectApiName) ?? [];
      }),
    ];
    this.ruled.set(targetOrgId, objectsARuleMayBlock(gaps));
    if (rulesListed) {
      this.validation.set(targetOrgId, {
        objects: new Set(queryable),
        rules,
        ...(heldKnown ? { permissions: held } : {}),
      });
    } else this.validation.delete(targetOrgId);
    // An answer without the daily requests is no more an answer than a refusal.
    const parsed = dailyApiRequestsSchema.safeParse(limits);
    const budget =
      limitsRefusal === undefined && parsed.success ? parsed.data.DailyApiRequests : undefined;
    if (!budget) {
      said('apiBudget', limitsRefusal ?? 'the limits the org answered hold no DailyApiRequests');
    }
    gaps.push(budgetGap(graph, scope, objects[0], budget));
    return { gaps: mergeGaps(gaps), unread: unreadInOrder(unread, order), requests };
  }
}

/**
 * What the read could not read, in one order whatever order the orgs
 * answered in: what is of no object first, then per object in the order of
 * the run, each by its part, then by its words. The reads go in parallel, and
 * two identical dry runs said them in two orders.
 */
function unreadInOrder(
  unread: ReadonlyArray<{ part: GapUnreadPart; reason: string; objectApiName?: string }>,
  order: ReadonlyMap<string, number>,
): ForgeTargetGaps['unread'] {
  const at = (objectApiName: string | undefined): number =>
    objectApiName === undefined ? -1 : (order.get(objectApiName) ?? order.size);
  return [...unread]
    .sort(
      (a, b) =>
        at(a.objectApiName) - at(b.objectApiName) ||
        GAP_UNREAD_PARTS.indexOf(a.part) - GAP_UNREAD_PARTS.indexOf(b.part) ||
        (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0),
    )
    .map(({ part, reason }) => ({ part, reason }));
}

/** The gap of each answer to who may create an object the user may not. */
const NOT_CREATABLE_KINDS = {
  platform: 'object_platform_only',
  setup: 'object_setup_only',
  feature: 'object_feature_off',
  parent: 'object_through_parent',
  user: 'object_not_createable',
} as const satisfies Record<NotCreatableBy, ForgeGapKind>;

/**
 * An object the user the run writes as may not create, as a gap: info, and
 * holding nothing, when no user can; blocking otherwise, until the user
 * leaves it out, with what would open it — Create on it, Edit on the records
 * it hangs from, the feature it comes with.
 *
 * @param fields - The object's fields in the target: its required lookups
 *   name what Edit would open it.
 */
function notCreatableGap(
  objectApiName: string,
  by: NotCreatableBy,
  fields: readonly GapField[],
  facts: CreateFacts,
): ForgeGap {
  const editOn = by === 'parent' ? parentsToEdit(fields, facts) : [];
  return gapOf({
    kind: NOT_CREATABLE_KINDS[by],
    severity: noUserCreates(by) ? 'info' : 'blocking',
    objectApiName,
    ...(editOn.length > 0 ? { detail: { editOn } } : {}),
    decisions: ['exclude_object'],
  });
}

/**
 * The fields of the target a rule's formula reads that a run makes
 * unreachable before it writes them — its email and phone fields, and the
 * texts their API name gives to either (`contactPointOf`) — by their API
 * names, in the formula's order. Read off the formula's words, never
 * evaluated: a rule of `\.[A-Z]{2,4}$` on `Email`, the commonest of
 * Salesforce orgs, refuses `.invalid`, and a run into a client sandbox met
 * it unannounced. Nothing for a rule whose formula was not read, or an object
 * the target would not describe.
 */
function unreachableReadBy(rule: ReadRule, fields: readonly GapField[] | undefined): string[] {
  if (!rule.reads || !fields) return [];
  const byName = new Map(fields.map((field) => [field.name.toLowerCase(), field]));
  const read: string[] = [];
  for (const name of rule.reads) {
    const field = byName.get(name.toLowerCase());
    if (field && contactPointOf(field.name, field.type) && !read.includes(field.name)) {
      read.push(field.name);
    }
  }
  return read;
}

/**
 * A validation rule as a gap: a warning, rows may be refused — written again
 * without the field it shows its error on, which is what the writer does with
 * a row a rule refuses on a field. A rule the user the run writes as is kept
 * out of by a permission they hold refuses nothing: an info. For a bypass
 * the user does not hold, the permission sets that hold it, as `grants`
 * found them (`detail.assign`, {@link gapAssignEntry}); nothing when they
 * could not be read, or the user holds a bypass of the rule already. The
 * fields its formula reads that the run makes unreachable (`unreachable`),
 * whose form it may refuse: a row it refuses on one goes again in other
 * forms, as unreachable, before it goes without the field
 * (`detail.readsUnreachable`).
 */
function validationGap(
  rule: ReadRule,
  held: ReadonlySet<string> | undefined,
  grants: readonly ForgeBypassGrant[] | undefined,
  unreachable: readonly string[] = [],
): ForgeGap {
  const heldBypasses = held ? rule.permissions.filter((name) => held.has(name.toLowerCase())) : [];
  const assign =
    heldBypasses.length > 0
      ? []
      : rule.permissions.flatMap((name) => {
          const grant = grants?.find((g) => g.permission.toLowerCase() === name.toLowerCase());
          return grant ? [gapAssignEntry(grant)] : [];
        });
  const decisions: ForgeGapDecisionKind[] = rule.field ? ['leave_empty', 'ignore'] : ['ignore'];
  return gapOf({
    kind: 'validation_rule',
    severity: heldBypasses.length > 0 ? 'info' : 'warning',
    objectApiName: rule.objectApiName,
    ...fieldKey(rule.field),
    idValue: rule.name,
    detail: {
      rule: rule.name,
      message: rule.message,
      formula: rule.formula,
      ...(rule.bypasses.length > 0 ? { bypasses: rule.bypasses } : {}),
      ...(heldBypasses.length > 0 ? { heldBypasses } : {}),
      ...(assign.length > 0 ? { assign } : {}),
      ...(unreachable.length > 0 ? { readsUnreachable: [...unreachable] } : {}),
    },
    decisions,
    // Refused on a field the run makes unreachable, a row goes again in another
    // form before it goes without the field.
    ...(rule.field
      ? {
          defaultDecision: unreachable.some(
            (field) => field.toLowerCase() === rule.field?.toLowerCase(),
          )
            ? ('ignore' as const)
            : ('leave_empty' as const),
        }
      : {}),
  });
}

/**
 * A duplicate rule as a gap, by what it does on insert. Forge saves with
 * `allowSave=true`: a rule that allows the insert, with an alert or a report,
 * saves the record — an info; one that blocks refuses whatever the header the
 * rows it matches, the row linked to the record it matched when the refusal
 * names exactly one — a warning, as a validation rule's: whether a row
 * matches depends on what the target holds, which the metadata does not say.
 * Read as blocking, it was said of objects the run then wrote no row of; a
 * rehearsal that meets a refusal makes it blocking, with its rows. A rule
 * whose definition was not read may do either.
 */
function duplicateGap(
  rule: { objectApiName: string; developerName: string; label: string },
  definition: Row | undefined,
): ForgeGap {
  const action = text(definition?.actionOnInsert).toLowerCase();
  const known: (typeof FORGE_GAP_DETAIL_VALUES)['action'][number] =
    action === 'block' || action === 'allow' ? action : 'unknown';
  const operations = textsOf(definition?.operationsOnInsert).map((op) => op.toLowerCase());
  const severity: ForgeGapSeverity = known === 'allow' ? 'info' : 'warning';
  return gapOf({
    kind: 'duplicate_rule',
    severity,
    objectApiName: rule.objectApiName,
    idValue: rule.developerName,
    detail: {
      rule: rule.label,
      developerName: rule.developerName,
      action: known,
      ...(known === 'allow' ? { alert: operations.includes('alert') } : {}),
      ...(known === 'allow' ? { report: operations.includes('report') } : {}),
    },
    decisions: known === 'allow' ? ['ignore'] : ['ignore', 'exclude_object'],
    ...(known === 'allow' ? { defaultDecision: 'ignore' as const } : {}),
  });
}

/** Why the run does not write a field the target has. */
type NotWritten = Exclude<
  (typeof FORGE_GAP_DETAIL_VALUES)['reason'][number],
  ForgePicklistRefusal | 'requiredCycle'
>;

/**
 * The fields only the target requires, and the lookup filters of the lookups
 * the run writes, on one object.
 *
 * A field the run writes is one the source can give and the target takes, as
 * the cleaner writes it (`RecordCleaner`): createable in the source and not
 * left out, or written under the name a field map gives a source field. A
 * field the target requires — not nillable, createable, not filled in by the
 * org at insert — that the run does not write refuses every row of the
 * object (`REQUIRED_FIELD_MISSING`).
 */
function fieldGaps(
  objectApiName: string,
  target: readonly GapField[],
  source: readonly GapField[],
  scope: GapRunScope,
): ForgeGap[] {
  const lower = (name: string): string => name.toLowerCase();
  const excluded = new Set((scope.fieldExclusions?.[objectApiName] ?? []).map(lower));
  const rename = new Map(
    Object.entries(scope.fieldMappings?.[objectApiName] ?? {}).map(([from, to]) => [
      lower(from),
      lower(to),
    ]),
  );
  const renamedTo = new Set(
    [...rename].filter(([from]) => !excluded.has(from)).map(([, to]) => to),
  );
  const inSource = new Map(source.map((field) => [lower(field.name), field]));
  const notWritten = (name: string): NotWritten | undefined => {
    const key = lower(name);
    if (renamedTo.has(key)) return undefined;
    const sourced = inSource.get(key);
    if (!sourced) return 'notInSource';
    if (excluded.has(key) || rename.has(key)) return 'excluded';
    return sourced.createable ? undefined : 'notCreateableInSource';
  };

  // An org with person accounts calls the name of either kind optional, and
  // refuses the account that goes without its own.
  const names = accountNamesOf(objectApiName, target);

  return target.flatMap((field): ForgeGap[] => {
    const why = notWritten(field.name);
    const asked = !field.nillable || field === names?.business || field === names?.person;
    if (field.createable && asked && !field.defaultedOnCreate && why) {
      return [
        gapOf({
          kind: 'required_field_missing',
          severity: 'blocking',
          objectApiName,
          field: field.name,
          detail: {
            type: field.type,
            reason: why,
            ...(field.referenceTo.length > 0 ? { referenceTo: field.referenceTo } : {}),
            ...(field.picklistValues.length > 0 ? { values: field.picklistValues } : {}),
          },
          decisions: ['set_default', 'exclude_object'],
        }),
      ];
    }
    if (field.type === 'reference' && field.lookupFilter && !why) {
      // The writer leaves out a lookup a filter refused when the target lets
      // the row go without it; one it requires leaves the row refused.
      const optional = field.nillable;
      return [
        gapOf({
          kind: 'lookup_filter',
          severity: 'warning',
          objectApiName,
          field: field.name,
          detail: {
            referenceTo: field.referenceTo,
            optional,
            filterOptional: field.lookupFilter.optional,
          },
          decisions: optional ? ['leave_empty', 'ignore'] : ['ignore', 'exclude_object'],
          ...(optional ? { defaultDecision: 'leave_empty' as const } : {}),
        }),
      ];
    }
    return [];
  });
}

/**
 * The run's calls against what the target has left of its daily API
 * requests: blocking past what is left, a warning when the run would bring
 * the org past {@link BUDGET_NEAR_SHARE} of its daily limit, an info
 * otherwise. A run whose estimate only bounds it — a clone of one record —
 * is never said to be refused for it, only that it may be; one that cannot
 * be estimated, and a budget the target would not say, are warnings: neither
 * is taken for enough.
 */
function budgetGap(
  graph: ForgeGraph,
  scope: GapRunScope,
  root: string,
  budget: { Max: number; Remaining: number } | undefined,
): ForgeGap {
  const objectApiName = graph.nodes[0]?.objectApiName ?? root;
  const estimate = callsEstimateOf(graph, scope);
  const calls = estimate.writes + estimate.reads;
  let severity: ForgeGapSeverity = 'warning';
  if (budget && estimate.bound !== 'unknown') {
    const over = calls > budget.Remaining;
    const near = budget.Max - budget.Remaining + calls > BUDGET_NEAR_SHARE * budget.Max;
    severity = over && estimate.bound === 'exact' ? 'blocking' : over || near ? 'warning' : 'info';
  }
  return gapOf({
    kind: 'api_budget',
    severity,
    objectApiName,
    detail: {
      calls,
      writes: estimate.writes,
      reads: estimate.reads,
      estimate: estimate.bound,
      ...(budget ? { max: budget.Max, remaining: budget.Remaining } : { budgetRead: false }),
    },
    decisions: ['ignore'],
  });
}

/** How a severity reads in the command's lines. */
const SEVERITY_WORDS: Readonly<Record<ForgeGapSeverity, string>> = {
  blocking: 'BLOCKING',
  warning: 'warning',
  info: 'info',
};

/** The decisions of a run's config a gap may be answered by: Review's, or a file's. */
export type GapDecisions = Partial<
  Pick<
    ForgeConfig,
    | 'ignoredGaps'
    | 'excludedObjects'
    | 'skippedRows'
    | 'picklistValueMappings'
    | 'recordTypeMappings'
    | 'defaultValues'
    | 'truncateFields'
    | 'fieldExclusions'
  >
> & {
  /** Whether a default is said given without its value: the lines go to a log no one gave it to. */
  defaultsUnsaid?: boolean;
};

/** Kinds of gap about one value of a picklist, which `value` names: a currency code is one. */
const VALUE_KINDS: ReadonlySet<ForgeGapKind> = new Set<ForgeGapKind>([
  'picklist_value_refused',
  'dependent_value_invalid',
  'picklist_value_absent',
  'currency_inactive',
]);

/** Kinds of gap about a source record type, which `value` names. */
const RECORD_TYPE_KINDS: ReadonlySet<ForgeGapKind> = new Set<ForgeGapKind>([
  'record_type_unmapped',
  'record_type_unavailable',
]);

/**
 * The decision of the run that answers `gap`, in the command's words —
 * `default "EMEA"`, or `default given` where values are not to be said
 * (`defaultsUnsaid`) — or undefined while none does.
 *
 * Answered by the rules Review's Gaps tab reads a decision back by, for the
 * gaps the same read hands it (`decisionOf` in the webview's
 * `utils/forgeGapDecisions.ts`): a gap the user ignored, or of an object the
 * run leaves out, is answered whatever else it is; otherwise an entry answers
 * the gap only when the read offered its kind of decision on it — a default
 * given to a field does not answer a value of that field the target refuses —
 * and a mapping of a value for one record type comes before one for every
 * record type. Review shows such a gap decided, and leaves it out of the gaps
 * it says will refuse rows; the command said it BLOCKING beside the line that
 * applied the default to every row.
 *
 * @param read - The ids of the gaps the same read found, `gap`'s alone when
 *   not said: an entry kept under the id a package's gap had before its
 *   namespace answers it only when it can be no other's of them.
 */
export function gapAnsweredBy(
  gap: ForgeGap,
  decisions: GapDecisions,
  read: Iterable<string> = [gap.id],
): string | undefined {
  if (ignoredGapEntry(decisions.ignoredGaps, gap.id, read) !== undefined) return 'left as it is';
  const object = gap.objectApiName;
  if (decisions.excludedObjects?.includes(object)) return `${object} left out of the run`;
  const offers = new Set(gap.decisions);
  const { field, value } = gap;
  if (
    offers.has('skip_rows') &&
    skippedRowsEntry(
      (decisions.skippedRows ?? []).filter((entry) => entry.object === object),
      gap.id,
      read,
    )
  ) {
    return 'these rows held back';
  }
  if (
    VALUE_KINDS.has(gap.kind) &&
    field !== undefined &&
    value !== undefined &&
    (offers.has('map_value') || offers.has('leave_empty'))
  ) {
    const mappings = (decisions.picklistValueMappings ?? []).filter(
      (m) => m.object === object && m.field === field && m.from === value,
    );
    const entry = picklistMappingEntry(mappings, gap, read);
    if (entry?.to === null && offers.has('leave_empty'))
      return 'the field left empty in these rows';
    if (entry && entry.to !== null && offers.has('map_value')) return `written as "${entry.to}"`;
  }
  const from = RECORD_TYPE_KINDS.has(gap.kind) ? (gap.value ?? gap.recordType) : undefined;
  if (from !== undefined && offers.has('map_record_type')) {
    const entry = decisions.recordTypeMappings?.find((m) => m.object === object && m.from === from);
    if (entry) {
      return entry.to === null
        ? "written with the object's default record type"
        : `written as record type ${entry.to}`;
    }
  }
  if (field === undefined) return undefined;
  const sameField = (ref: { object: string; field: string }): boolean =>
    ref.object === object && ref.field === field;
  const byDefault = offers.has('set_default')
    ? decisions.defaultValues?.find(sameField)
    : undefined;
  if (byDefault) {
    return decisions.defaultsUnsaid === true
      ? 'default given'
      : `default "${String(byDefault.value)}"`;
  }
  if (offers.has('truncate') && decisions.truncateFields?.some(sameField)) {
    return "cut to the field's length";
  }
  if (offers.has('leave_empty') && decisions.fieldExclusions?.[object]?.includes(field)) {
    return 'the field left out of the rows';
  }
  return undefined;
}

/**
 * The read's gaps, each a decision of the run answers carrying it in its own
 * words (`answeredBy`): what the command's `--json` gives a job, which would
 * otherwise count among the gaps that refuse rows one the run answers.
 */
export function gapsWithAnswers(
  read: ForgeTargetGaps,
  decisions: GapDecisions,
): Omit<ForgeTargetGaps, 'gaps'> & { gaps: Array<ForgeGap & { answeredBy?: string }> } {
  const ids = read.gaps.map((gap) => gap.id);
  return {
    ...read,
    gaps: read.gaps.map((gap) => {
      const answeredBy = gapAnsweredBy(gap, decisions, ids);
      return answeredBy === undefined ? gap : { ...gap, answeredBy };
    }),
  };
}

/**
 * A gap's line: its severity, or the decision of the run that answers it, or
 * the mute that lifts it, then what it is.
 */
function gapLine(
  gap: ForgeGap,
  decisions: GapDecisions | undefined,
  read: readonly string[],
  lifted?: MutedAutomationAlsoLifted,
  upsertKeys?: readonly string[],
): string {
  if (lifted) {
    return `the mute lifts it (${lifted.permission}, in ${lifted.permissionSet}): ${gapWords(gap, true)}`;
  }
  const answer = decisions ? gapAnsweredBy(gap, decisions, read) : undefined;
  return answer === undefined
    ? `${SEVERITY_WORDS[gap.severity]}: ${gapWords(gap, false, upsertKeys)}`
    : `answered by the run's decision: ${answer} — ${gapWords(gap, false, upsertKeys)}`;
}

/** How each part the read could not read is said in the command's lines. */
const PART_WORDS: Readonly<Record<GapUnreadPart, string>> = {
  validationRules: 'the validation rules',
  validationRuleFormulas: 'the formulas of some validation rules',
  duplicateRules: 'the duplicate rules',
  duplicateRuleActions: 'what the duplicate rules do on insert',
  userPermissions: 'the custom permissions of the user the run writes as',
  permissionSets:
    'the permission sets that hold a bypass of a validation rule the user the run writes as does not',
  targetFields: 'the fields of an object in the target',
  sourceFields: 'the fields of an object in the source',
  apiBudget: 'the daily API requests left',
};

/** Why the run does not write a field, as the command's lines say it. */
const NOT_WRITTEN_WORDS: Readonly<Record<string, string>> = {
  notInSource: 'the source has no such field',
  notCreateableInSource: 'the source cannot give it',
  excluded: 'the run leaves it out',
};

/** A number as the command's lines write it. */
const count = (value: unknown): string => (typeof value === 'number' ? String(value) : '?');

/**
 * What the command's lines say of one gap. A validation rule the run's mute
 * lifts refuses no row of it, and goes again without nothing. A duplicate rule
 * that blocks links no row upserted by one of `upsertKeys`, the external ids
 * the run matches the object's rows by: none of those is sent again on its own.
 */
function gapWords(gap: ForgeGap, lifted = false, upsertKeys: readonly string[] = []): string {
  const detail = gap.detail ?? {};
  switch (gap.kind) {
    case 'required_field_missing':
      if (detail.reason === 'requiredCycle') {
        return (
          `required field ${gap.field ?? ''} (${text(detail.type)}): the target requires it, and ` +
          `the ${textsOf(detail.referenceTo).join(', ')} it names cannot be written before the ` +
          `${gap.objectApiName}: the target requires a lookup the other way too, and no order ` +
          'writes both: every row is refused unless it is given a value'
        );
      }
      return (
        `required field ${gap.field ?? ''} (${text(detail.type)}): only the target requires it, ` +
        `and the run does not write it (${NOT_WRITTEN_WORDS[text(detail.reason)] ?? text(detail.reason)}): ` +
        (detail.personAccountsOnly === true
          ? "every person account is refused unless it is given a value, and a company's account " +
            'goes in without it'
          : `every ${accountKindRequiring(gap.objectApiName, gap.field ?? '') === 'business' ? 'business account' : 'row'} ` +
            'is refused unless it is given a value')
      );
    case 'validation_rule': {
      const on = gap.field ? ` on ${gap.field}` : '';
      const unreachable = textsOf(detail.readsUnreachable);
      const notes = [
        ...textsOf(detail.bypasses).map((bypass) => `not when ${bypass}`),
        ...(textsOf(detail.heldBypasses).length > 0
          ? [
              `kept quiet for this run: the user it writes as holds ${textsOf(detail.heldBypasses).join(', ')}`,
            ]
          : []),
        ...(detail.formula === 'notRead' ? ['formula not read'] : []),
        ...(detail.formula === 'unreadable' ? ['formula unreadable'] : []),
        ...(unreachable.length > 0 && !lifted
          ? [
              contactPointRuleWords(
                unreachable.map((field) => ({ field })),
                gap.field,
              ),
            ]
          : []),
        ...(gap.field && !lifted && unreachable.length === 0
          ? [`a row it refuses goes again without ${gap.field}`]
          : []),
      ];
      const message = text(detail.message) ? `: "${text(detail.message)}"` : '';
      return `validation rule "${text(detail.rule)}"${on}${message}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
    }
    case 'duplicate_rule': {
      const name = `duplicate rule "${text(detail.rule)}"`;
      if (detail.action === 'block') {
        const upserted =
          upsertKeys.length > 0
            ? `a row upserted by ${upsertKeys.join(' or ')} is refused, never linked; of those ` +
              'that go in without a key, inserted, '
            : '';
        return (
          `${name}: blocks an insert it matches, whatever allowSave says: ${upserted}` +
          `${ROWS_SENT_ALONE} rows of the object at most are linked to the record it matched, ` +
          'each only if it matched on values written as read, and the others are refused'
        );
      }
      if (detail.action === 'allow') {
        const with_ = [
          detail.alert === true ? 'an alert' : '',
          detail.report === true ? 'a report' : '',
        ]
          .filter(Boolean)
          .join(' and ');
        return `${name}: allows an insert it matches${with_ ? `, with ${with_}` : ''}: the run saves it (allowSave=true)`;
      }
      return `${name}: what it does on insert was not read: a rule that blocks refuses a row it matches`;
    }
    case 'lookup_filter':
      return (
        `lookup filter on ${gap.field ?? ''}: not checked before the run; ` +
        (detail.optional === true
          ? 'a lookup it refuses is left empty'
          : 'the lookup is required, and a row it refuses is refused')
      );
    case 'object_not_createable':
      return (
        'the user the run writes as may not create its records in the target: every row is ' +
        'skipped, after the objects written before it, unless the object is left out'
      );
    case 'object_platform_only':
      return (
        'no user can create its records in the target, the platform writes them itself: ' +
        'the run skips every row of it'
      );
    case 'object_setup_only':
      return (
        'no user can create its records in the target, not even one with Modify All Data, and ' +
        "no permission set gives Create on it: setup the org keeps as records, or the platform's " +
        'own; the run skips every row of it'
      );
    case 'object_feature_off':
      return (
        'even a user with Modify All Data may not create its records in the target, though a ' +
        'permission set can give Create on it: a feature or licence the target has not turned ' +
        'on for that user keeps it closed; turn it on, or every row is skipped, after the ' +
        'objects written before it, unless the object is left out'
      );
    case 'object_through_parent': {
      const editOn = textsOf(detail.editOn);
      const through =
        editOn.length > 0
          ? `the user the run writes as creates its records with Edit on ${editOn.join(' and ')}, which they hang from, or no user can`
          : 'the records they hang from may open it to the user the run writes as, or no user can: read as a user with Modify All Data, the target would tell';
      return (
        `no permission set gives Create on it: ${through}; every row is skipped, after the ` +
        'objects written before it, unless the object is left out'
      );
    }
    case 'api_budget': {
      const calls = `about ${count(detail.calls)} call(s) (${count(detail.writes)} write(s) of 200 rows, ${count(detail.reads)} read(s))`;
      const bound =
        detail.estimate === 'atMost'
          ? `at most ${calls}, counted on whole tables`
          : detail.estimate === 'unknown'
            ? 'an unknown number of calls: an object was never counted'
            : calls;
      const left =
        detail.budgetRead === false
          ? 'the daily requests left could not be read'
          : `${count(detail.remaining)} of ${count(detail.max)} daily requests left`;
      return `API budget: the run takes ${bound}; ${left}`;
    }
    default:
      return gap.kind;
  }
}

/**
 * What would keep a validation rule quiet, as the command's lines say it
 * under the rule: per bypass the user does not hold, the smallest permission
 * set that holds it and the command that would assign it, shown and never
 * run, or that none holds it.
 */
function assignLines(gap: ForgeGap, target: string, username: string | undefined): string[] {
  return gapAssignments(gap).map(({ permission, permissionSet, others }) => {
    if (!permissionSet) {
      return (
        `      ${permission}: no permission set of ${target} holds it: an admin creates one ` +
        'that includes it'
      );
    }
    const also = others.length > 0 ? `; also held by ${others.map((o) => o.name).join(', ')}` : '';
    const command = username
      ? `: ${assignPermsetCommand(permissionSet.name, target, username)}`
      : '';
    return `      ${permission}: held by permission set ${permissionSet.name}, the smallest${also}${command}`;
  });
}

/**
 * What the clone command says of the target's gaps before it writes: per
 * object, each gap with its severity — or the decision of the run that
 * answers it, which is then no longer said to refuse rows — and under a
 * validation rule what would keep it quiet for the user the run writes as;
 * the API budget; the validation rule formulas the bound left unread; what
 * the read could not read, and what it cost.
 *
 * @param read - What the read found.
 * @param target - The alias of the target, as the command names it.
 * @param options - The user the run writes as, whom the command that assigns
 *   a bypass names; without it, the permission set is named and no command.
 *   The most formulas the read took, when it read them one request each
 *   ({@link FORMULAS_BOUND}). And the run's decisions, from `--config` or
 *   `--template`, which answer the gaps they decide ({@link gapAnsweredBy}).
 *   And what the run's mute lifts beside what it silences
 *   (`MutePlan.alsoLifts`): a validation rule it lifts is said lifted, with
 *   the permission and the set, rather than refusing rows that go again
 *   without a field — on the trap org, the line said the rule's rows would
 *   go again without Email while the mute let them through whole. And, per
 *   object the run upserts, the external ids it matches its rows by: a
 *   duplicate rule that blocks refuses those rows, and links none.
 */
export function gapLines(
  read: ForgeTargetGaps,
  target: string,
  options: {
    username?: string;
    formulasBound?: number;
    decisions?: GapDecisions;
    lifted?: readonly MutedAutomationAlsoLifted[];
    upsertKeys?: ReadonlyMap<string, readonly string[]>;
  } = {},
): string[] {
  const lines = [`target gaps: what ${target} holds against the rows, read from its metadata`];
  const ids = read.gaps.map((gap) => gap.id);
  const budget = read.gaps.filter((gap) => gap.kind === 'api_budget');
  const others = read.gaps.filter((gap) => gap.kind !== 'api_budget');
  const objects = [...new Set(others.map((gap) => gap.objectApiName))].sort((a, b) =>
    a.localeCompare(b),
  );
  for (const object of objects) {
    lines.push(`  ${object}`);
    for (const gap of others.filter((g) => g.objectApiName === object)) {
      const lifted = gapLiftedBy(gap, options.lifted);
      const upsertKeys = options.upsertKeys?.get(object);
      lines.push(`    ${gapLine(gap, options.decisions, ids, lifted, upsertKeys)}`);
      // The mute assigns the set for the run: no command to show.
      if (!lifted) lines.push(...assignLines(gap, target, options.username));
    }
  }
  if (others.length === 0) {
    lines.push(
      read.unread.length > 0
        ? '  nothing found in what could be read'
        : '  no validation rule, duplicate rule, field only the target requires or lookup filter',
    );
  }
  for (const gap of budget) lines.push(`  ${gapLine(gap, options.decisions, ids)}`);
  const formulasNotRead = others.filter((gap) => gap.detail?.formula === 'notRead').length;
  if (formulasNotRead > 0) {
    lines.push(
      `  ${formulasNotRead} validation rule formula(s) not read: the read takes ` +
        `${options.formulasBound ?? FORMULAS_IN_COMPOSITES_BOUND} at most`,
    );
  }
  for (const { part, reason } of read.unread) {
    lines.push(`  ${PART_WORDS[part as GapUnreadPart] ?? part} could not be read: ${reason}`);
  }
  lines.push(`  read in ${read.requests} request(s) to ${target}`);
  return lines;
}
