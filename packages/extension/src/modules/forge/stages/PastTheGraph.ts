/**
 * What goes with the records of a clone and its graph stopped before, counted
 * in the source and said among the run's notes.
 *
 * A graph ends where its depth does, at its cap on objects, or at the objects
 * of a template: the clone of an account one level deep wrote its
 * opportunities without their lines, contacts and team, its cases without
 * their comments and emails, and ended `success` without naming one of them.
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { logger } from '../../../logger.js';
import type { ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { ChildRelationship } from '../GraphDiscoveryService.js';
import { leftOutStatements, type InClause } from '../ScopedSoqlBuilder.js';
import { isNeverCopied } from '../excludedObjects.js';
import { noteOf, type RowsRead } from './LeftOutOfScope.js';
import { CATALOG_OBJECTS } from './ScopeResolver.js';

/** How the rows of an object that go with a record are told from those the platform writes itself. */
interface GoesWith {
  /** Its lookups at the records they go with. */
  readonly lookups: readonly string[];
  /** What a row nobody but the platform writes does not meet; said of an org whose object has the field. */
  readonly unless?: { readonly field: string; readonly where: string };
  /** The lookup of the parent that the platform writes one of the rows from. */
  readonly oneFor?: string;
}

/**
 * The rows of the platform's objects that are part of the record they name, by
 * object: its lines, its people, what was said of it. An object an org's admin
 * made says so itself: it is deleted with its parent. The share of a sale is
 * not among them: a member of its team has it, and is.
 */
const GOES_WITH_ITS_RECORD: ReadonlyMap<string, GoesWith> = new Map<string, GoesWith>([
  ['AccountContactRole', { lookups: ['AccountId'] }],
  [
    'AccountContactRelation',
    {
      lookups: ['AccountId', 'ContactId'],
      unless: { field: 'IsDirect', where: 'IsDirect = false' },
    },
  ],
  ['AccountTeamMember', { lookups: ['AccountId'] }],
  ['OpportunityLineItem', { lookups: ['OpportunityId'] }],
  ['OpportunityContactRole', { lookups: ['OpportunityId'] }],
  [
    'OpportunityTeamMember',
    {
      lookups: ['OpportunityId'],
      unless: { field: 'TeamMemberRole', where: "TeamMemberRole != 'Opportunity Owner'" },
    },
  ],
  ['OpportunityCompetitor', { lookups: ['OpportunityId'] }],
  ['QuoteLineItem', { lookups: ['QuoteId'] }],
  ['OrderItem', { lookups: ['OrderId'] }],
  ['ContractContactRole', { lookups: ['ContractId'] }],
  ['ContractLineItem', { lookups: ['ServiceContractId'] }],
  ['EntitlementContact', { lookups: ['EntitlementId'] }],
  ['WorkOrderLineItem', { lookups: ['WorkOrderId'] }],
  ['CampaignMember', { lookups: ['CampaignId'] }],
  ['CaseComment', { lookups: ['ParentId'] }],
  ['CaseContactRole', { lookups: ['CasesId'] }],
  ['CaseTeamMember', { lookups: ['ParentId'] }],
  ['EmailMessage', { lookups: ['ParentId'] }],
  ['FeedComment', { lookups: ['FeedItemId'] }],
  ['Note', { lookups: ['ParentId'] }],
  // The platform writes the ones of the task's or the event's own lookups.
  [
    'TaskRelation',
    { lookups: ['TaskId'], unless: { field: 'IsWhat', where: 'IsWhat = false' }, oneFor: 'WhoId' },
  ],
  [
    'EventRelation',
    { lookups: ['EventId'], unless: { field: 'IsWhat', where: 'IsWhat = false' }, oneFor: 'WhoId' },
  ],
]);

/** Most counts asked of the rows of one object: past it, what they count is "at least". */
const MAX_COUNTS = 10;

/** Most counts asked of a run: past it, the objects left are said without their number. */
const MAX_COUNTS_OF_A_RUN = 60;

/** Whether the rows of a child relationship go with the record they name. */
function goesWithItsRecord({ childSObject, field, isCascadeDelete }: ChildRelationship): boolean {
  if (isNeverCopied(childSObject)) return false;
  const known = GOES_WITH_ITS_RECORD.get(childSObject);
  return known ? known.lookups.includes(field) : isCascadeDelete && childSObject.endsWith('__c');
}

/** The rows of an object no node of the graph reads, by the records of the clone they go with. */
interface PastTheGraph {
  readonly under: InClause[];
  /** The objects of those records. */
  readonly parents: string[];
  /** The levels a graph needs to reach them. */
  levels: number;
  /** Those the platform writes from a lookup of the records themselves. */
  own: number;
}

/** Of the records read, the objects of the rows that go with them and that no node reads. */
async function pastTheGraph(
  run: RowsRead,
  childrenOf: NonNullable<ForgeExecutorDeps['childrenOf']>,
): Promise<Map<string, PastTheGraph>> {
  const inTheGraph = new Set(run.graph.nodes.map((node) => node.objectApiName));
  const past = new Map<string, PastTheGraph>();
  for (const { objectApiName, level } of run.graph.nodes) {
    const records = run.preread.get(objectApiName)?.records ?? [];
    if (CATALOG_OBJECTS.has(objectApiName) || run.failedObjects.has(objectApiName)) continue;
    const ids = new Set(records.flatMap(({ Id }) => (typeof Id === 'string' ? [Id] : [])));
    if (ids.size === 0) continue;
    // An object whose describe fails says nothing of its children: its own read says why.
    const children = await childrenOf(run.sourceOrgId, objectApiName).catch(() => []);
    for (const child of children) {
      const { childSObject, field } = child;
      if (!goesWithItsRecord(child)) continue;
      if (inTheGraph.has(childSObject) || run.config.excludedObjects.has(childSObject)) continue;
      const rows = past.get(childSObject) ?? { under: [], parents: [], levels: 0, own: 0 };
      rows.under.push({ field, ids });
      if (!rows.parents.includes(objectApiName)) rows.parents.push(objectApiName);
      rows.levels = Math.max(rows.levels, level + 1);
      const from = GOES_WITH_ITS_RECORD.get(childSObject)?.oneFor;
      if (from) rows.own += records.filter((row) => (row[from] ?? null) !== null).length;
      past.set(childSObject, rows);
    }
  }
  return past;
}

/**
 * Add to the run's notes, for each object no node of its graph reads, how
 * many of its rows go with the records read, and what brings them. Nothing
 * for an object the user left out, nor for one that has no such row.
 */
export async function sayWhatIsPastTheGraph(
  run: RowsRead,
  deps: Pick<ForgeExecutorDeps, 'childrenOf' | 'countRecords' | 'describeFields'>,
): Promise<void> {
  const { childrenOf, countRecords } = deps;
  if (!run.scopeCache || !childrenOf || !countRecords) return;
  let asked = 0;
  for (const [objectApiName, rows] of await pastTheGraph(run, childrenOf)) {
    const of = `of the ${rows.parents.join(' and ')} records cloned`;
    const how =
      `A clone ${rows.levels} level${rows.levels === 1 ? '' : 's'} deep` +
      `${run.graph.truncated === true ? ', with a higher cap on its objects,' : ''} brings them.`;
    try {
      const { unless } = GOES_WITH_ITS_RECORD.get(objectApiName) ?? {};
      const told =
        unless !== undefined &&
        (await deps.describeFields(run.sourceOrgId, objectApiName)).some(
          ({ name }) => name === unless.field,
        );
      const statements = leftOutStatements(
        objectApiName,
        { under: rows.under, held: [], catalog: [] },
        told ? unless.where : undefined,
      );
      const sent = statements.slice(0, MAX_COUNTS);
      if (asked + sent.length > MAX_COUNTS_OF_A_RUN) {
        throw new Error(
          `${asked + sent.length} counts would be asked, past ${MAX_COUNTS_OF_A_RUN}`,
        );
      }
      asked += sent.length;
      const counts: number[] = [];
      for (const statement of sent) counts.push(await countRecords(run.sourceOrgId, statement));
      // Under two lookups, two statements may count the same row.
      const apart = rows.under.length === 1;
      const exact = sent.length === statements.length && (apart || sent.length === 1);
      const left =
        (apart ? counts.reduce((sum, n) => sum + n, 0) : Math.max(...counts)) -
        (told ? rows.own : 0);
      if (left <= 0) {
        if (exact) continue;
        throw new Error('more ids than its counts take');
      }
      const one = left === 1;
      run.errors.push(
        noteOf(
          objectApiName,
          `${exact ? '' : 'at least '}${left} left out, past the graph`,
          `${exact ? '' : 'At least '}${left} ${objectApiName} ${one ? 'record' : 'records'} ` +
            `${of} ${one ? 'was' : 'were'} left out: the graph of this clone stops before ` +
            `${objectApiName}. ${one ? how.replace('them.', 'it.') : how}`,
        ),
      );
    } catch (err) {
      logger.warn(
        `[forge] the ${objectApiName} records ${of} could not be counted: ${extractErrorMessage(err)}`,
      );
      run.errors.push(
        noteOf(
          objectApiName,
          'left out, past the graph, not counted',
          `The ${objectApiName} records ${of} could not be counted: any there is was left out, ` +
            `as the graph of this clone stops before ${objectApiName}. ${how}`,
        ),
      );
    }
  }
}
