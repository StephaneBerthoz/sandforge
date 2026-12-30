/**
 * What goes with the records of a clone and the clone left, counted in the
 * source and said among the run's notes.
 *
 * A graph ends where its depth does, at its cap on objects, or at the objects
 * of a template: the clone of an account one level deep wrote its
 * opportunities without their lines, contacts and team, its cases without
 * their comments and emails, and ended `success` without naming one of them.
 *
 * And an object of the graph is not read under every record it goes with. The
 * run adds an order's lines for the orders it activates, and an order in
 * Draft arrived without its own; a record read by its id, for a row that
 * needs it, brings nothing under it. Both passed for whole: the graph held
 * the object, and its count said it was done.
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { logger } from '../../../logger.js';
import type { ExecutionObjectError, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { ChildRelationship } from '../GraphDiscoveryService.js';
import { countsUnderAlone, type InClause } from '../ScopedSoqlBuilder.js';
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

/** The rows of an object the run did not read, by the records of the clone they go with. */
interface RowsLeft {
  readonly under: InClause[];
  /** The objects of those records. */
  readonly parents: string[];
  /** The levels a graph needs to reach them. */
  levels: number;
  /** Those the platform writes from a lookup of the records themselves. */
  own: number;
  /** Whether a node of the graph reads the object, under other records than these. */
  readonly inTheGraph: boolean;
}

/**
 * Note, as a read of `objectApiName` goes, the parents whose rows in scope it
 * looks under: every one an edge joins it to, or those of `only`. The root's
 * object is read by its ids alone.
 */
export function noteReadUnder(
  run: Pick<RowsRead, 'config' | 'graph' | 'scopeCache'>,
  objectApiName: string,
  only?: ReadonlySet<string>,
): void {
  if (!run.scopeCache || (!only && objectApiName === run.config.rootObjectApiName)) return;
  const parents = run.graph.edges.flatMap(({ sourceObject, targetObject }) =>
    targetObject === objectApiName &&
    sourceObject !== objectApiName &&
    (!only || only.has(sourceObject))
      ? [sourceObject]
      : [],
  );
  run.scopeCache.addReadUnder(objectApiName, parents, CATALOG_OBJECTS);
}

/** Of the records read, the objects of the rows that go with them and that no read looked for. */
async function rowsLeft(
  run: RowsRead,
  childrenOf: NonNullable<ForgeExecutorDeps['childrenOf']>,
): Promise<Map<string, RowsLeft>> {
  const nodes = new Map(run.graph.nodes.map((node) => [node.objectApiName, node]));
  const left = new Map<string, RowsLeft>();
  for (const { objectApiName, level } of run.graph.nodes) {
    const records = run.preread.get(objectApiName)?.records ?? [];
    if (CATALOG_OBJECTS.has(objectApiName) || run.failedObjects.has(objectApiName)) continue;
    const ids = new Set(records.flatMap(({ Id }) => (typeof Id === 'string' ? [Id] : [])));
    if (ids.size === 0) continue;
    // An object whose describe fails says nothing of its children: its own read says why.
    const children = await childrenOf(run.sourceOrgId, objectApiName).catch(() => []);
    for (const child of children) {
      const { childSObject, field } = child;
      if (!goesWithItsRecord(child) || run.config.excludedObjects.has(childSObject)) continue;
      const node = nodes.get(childSObject);
      // One the graph leaves out, that failed, that the target takes none of,
      // or that is found there by name: said elsewhere, or not the run's to bring.
      if (
        node &&
        (!node.included ||
          CATALOG_OBJECTS.has(childSObject) ||
          run.failedObjects.has(childSObject) ||
          run.notCreatable.has(childSObject) ||
          run.config.referenceDataObjects.has(childSObject))
      ) {
        continue;
      }
      const readUnder = node && run.scopeCache?.readUnderOf(childSObject, objectApiName);
      const notReadUnder = readUnder ? new Set([...ids].filter((id) => !readUnder.has(id))) : ids;
      if (notReadUnder.size === 0) continue;
      const rows = left.get(childSObject) ?? {
        under: [],
        parents: [],
        levels: 0,
        own: 0,
        inTheGraph: node !== undefined,
      };
      rows.under.push({ field, ids: notReadUnder });
      if (!rows.parents.includes(objectApiName)) rows.parents.push(objectApiName);
      rows.levels = Math.max(rows.levels, level + 1);
      const from = GOES_WITH_ITS_RECORD.get(childSObject)?.oneFor;
      if (from) {
        rows.own += records.filter(
          (row) => (row[from] ?? null) !== null && notReadUnder.has(String(row['Id'])),
        ).length;
      }
      left.set(childSObject, rows);
    }
  }
  return left;
}

/** The other lookups the rows of an object of the graph were read by, each with the ids it was read under. */
function readBeside(run: RowsRead, objectApiName: string, under: readonly InClause[]): InClause[] {
  const fields = run.preread.get(objectApiName)?.fieldInfos ?? [];
  return fields.flatMap(({ name, isReference, referenceTo = [] }) => {
    if (!isReference || under.some(({ field }) => field === name)) return [];
    const ids = new Set(
      referenceTo.flatMap((parent) => [
        ...(run.scopeCache?.readUnderOf(objectApiName, parent) ?? []),
      ]),
    );
    return ids.size > 0 ? [{ field: name, ids }] : [];
  });
}

/** Whether a row names, in one of the lookups of `terms`, one of its ids. */
function namesOneOf(row: Readonly<Record<string, unknown>>, terms: readonly InClause[]): boolean {
  return terms.some(({ field, ids }) => ids.has(String(row[field] ?? '')));
}

/** The words of a note: how many rows were left, why, and what brings them. */
interface Words {
  /** After the count, in a list. */
  readonly summary: string;
  /** After "left out", for `one` row or several. */
  readonly why: (one: boolean) => string;
  /** The sentence of rows the source would not count. */
  readonly uncounted: string;
}

/** What is said of the rows left of an object no node of the graph reads, and of one a node does. */
function wordsOf(objectApiName: string, rows: RowsLeft, truncated: boolean): Words {
  const parents = rows.parents.join(' and ');
  if (rows.inTheGraph) {
    const from = `A clone that starts from those ${parents} records brings`;
    return {
      summary: `left out, not read under ${parents}`,
      why: (one) =>
        `the clone did not go down to ${objectApiName} from the ${parents} ` +
        `${one ? 'record it goes' : 'records they go'} with. ${from} ${one ? 'it' : 'them'}.`,
      uncounted:
        `any the clone did not read was left out, as it did not go down to ${objectApiName} ` +
        `from each of them. ${from} them.`,
    };
  }
  const how = (one: boolean): string => bringsThem(rows.levels, truncated, one);
  return {
    summary: 'left out, past the graph',
    why: (one) => `the graph of this clone stops before ${objectApiName}. ${how(one)}`,
    uncounted:
      `any there is was left out, as the graph of this clone stops before ${objectApiName}. ` +
      how(false),
  };
}

/** What brings the rows of an object past the graph: a depth, and a higher cap where that is what stopped it. */
function bringsThem(levels: number, truncated: boolean, one: boolean): string {
  return (
    `A clone ${levels} level${levels === 1 ? '' : 's'} deep` +
    `${truncated ? ', with a higher cap on its objects,' : ''} brings ${one ? 'it' : 'them'}.`
  );
}

/**
 * Add to the run's notes, for each object whose rows go with the records read
 * and were not read under them, how many there are and what brings them.
 * Nothing for an object the user left out, nor for one that has no such row.
 */
export async function sayWhatIsPastTheGraph(
  run: RowsRead,
  deps: Pick<ForgeExecutorDeps, 'childrenOf' | 'countRecords' | 'describeFields'>,
): Promise<void> {
  const { childrenOf, countRecords } = deps;
  if (!run.scopeCache || !childrenOf || !countRecords) return;
  let asked = 0;
  const count = async (statements: readonly string[]): Promise<number> => {
    let sum = 0;
    for (const statement of statements) sum += await countRecords(run.sourceOrgId, statement);
    return sum;
  };
  for (const [objectApiName, rows] of await rowsLeft(run, childrenOf)) {
    const words = wordsOf(objectApiName, rows, run.graph.truncated === true);
    const of = `of the ${rows.parents.join(' and ')} records cloned`;
    try {
      const { unless } = GOES_WITH_ITS_RECORD.get(objectApiName) ?? {};
      const told =
        unless !== undefined &&
        (await deps.describeFields(run.sourceOrgId, objectApiName)).some(
          ({ name }) => name === unless.field,
        );
      const filter = rows.inTheGraph ? run.config.objectSoqlFilters?.[objectApiName] : undefined;
      const where = [...(told ? [unless.where] : []), ...(filter ? [filter] : [])];
      const beside = rows.inTheGraph ? readBeside(run, objectApiName, rows.under) : [];
      const counts = countsUnderAlone(
        objectApiName,
        rows.under,
        beside,
        where.length > 1 ? where.map((term) => `(${term})`).join(' AND ') : where[0],
      );
      const statements = counts.parts.reduce((n, p) => n + p.plus.length + p.minus.length, 0);
      // Past the most asked, the first of them say "at least": those that take
      // rows away are asked with the ones they take from, or none is.
      const cut = statements > MAX_COUNTS;
      if (cut && beside.length > 0) throw new Error(`${statements} counts would be asked`);
      if (asked + Math.min(statements, MAX_COUNTS) > MAX_COUNTS_OF_A_RUN) {
        throw new Error(`more counts would be asked than the ${MAX_COUNTS_OF_A_RUN} of a run`);
      }
      asked += Math.min(statements, MAX_COUNTS);
      const parts: number[] = [];
      let room = MAX_COUNTS;
      for (const { plus, minus } of counts.parts) {
        const sent = plus.slice(0, room);
        room -= sent.length + minus.length;
        parts.push((await count(sent)) - (await count(minus)));
      }
      const exact = counts.disjoint && !cut;
      // Read by its id, a row the run holds under one of these records was not left.
      const held = rows.inTheGraph
        ? (run.preread.get(objectApiName)?.records ?? []).filter(
            (row) => namesOneOf(row, rows.under) && !namesOneOf(row, beside),
          ).length
        : 0;
      const left =
        (counts.disjoint ? parts.reduce((sum, n) => sum + n, 0) : Math.max(...parts)) -
        (told ? rows.own : 0) -
        held;
      if (left <= 0) {
        if (exact) continue;
        throw new Error('more ids than its counts take');
      }
      const one = left === 1;
      const least = exact ? '' : 'at least ';
      run.errors.push(
        noteOf(
          objectApiName,
          `${least}${left} ${words.summary}`,
          `${exact ? '' : 'At least '}${left} ${objectApiName} ${one ? 'record' : 'records'} ` +
            `${of} ${one ? 'was' : 'were'} left out: ${words.why(one)}`,
        ),
      );
    } catch (err) {
      logger.warn(
        `[forge] the ${objectApiName} records ${of} could not be counted: ${extractErrorMessage(err)}`,
      );
      run.errors.push(
        noteOf(
          objectApiName,
          `${words.summary}, not counted`,
          `The ${objectApiName} records ${of} could not be counted: ${words.uncounted}`,
        ),
      );
    }
  }
}

/** The object a run adds rows of for the status of another's records. */
interface ChildOfAStatus {
  /** The object whose status needs the rows. */
  readonly parent: string;
}

/**
 * The rows of an object the run added for a status — an order's lines — that
 * its read took and the run left out: those of the records that need none, an
 * order in Draft. Known without a request to the source.
 */
export class RowsNoStatusNeeds {
  private readonly byObject = new Map<string, { ids: Set<string>; ofPages: number }>();

  /**
   * Note a row left out.
   *
   * @param once - Whether no read takes it again: of whole tables read page by
   *   page, whose rows are counted and none of their ids kept.
   */
  add(objectApiName: string, id: string, once: boolean): void {
    let rows = this.byObject.get(objectApiName);
    if (!rows) {
      rows = { ids: new Set(), ofPages: 0 };
      this.byObject.set(objectApiName, rows);
    }
    if (once) rows.ofPages++;
    else rows.ids.add(id);
  }

  /**
   * The run's note of each such object. The graph stopped before it: a deeper
   * one reads the rows of every record.
   */
  notes(
    added: ReadonlyMap<string, ChildOfAStatus>,
    graph: RowsRead['graph'],
  ): ExecutionObjectError[] {
    return [...this.byObject].flatMap(([objectApiName, { ids, ofPages }]) => {
      const left = ids.size + ofPages;
      const parent = added.get(objectApiName)?.parent;
      const node = graph.nodes.find((n) => n.objectApiName === objectApiName);
      if (left === 0 || parent === undefined || !node) return [];
      const one = left === 1;
      return [
        noteOf(
          objectApiName,
          `${left} left out, past the graph`,
          `${left} ${objectApiName} ${one ? 'record' : 'records'} of the ${parent} records cloned ` +
            `${one ? 'was' : 'were'} left out: the graph of this clone stops before ` +
            `${objectApiName}, and the clone added only those of the ${parent} records past ` +
            `Draft, which need them to get their status back. ` +
            bringsThem(node.level, graph.truncated === true, one),
        ),
      ];
    });
  }
}
