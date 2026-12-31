/**
 * The rows a run of a plan reads and leaves to the platform, of every object,
 * told before it runs: a tracked change and the comments on it, the relation
 * of a task or of an event to its what, the relation of an email by address
 * alone, an event's copy in an invitee's calendar, a series whose occurrences
 * are rows of their own, and what names a user, whom no plan copies, in a
 * lookup it may not leave empty: the relation of an event to one, a post on
 * the profile of one.
 *
 * The scan counts an object's rows, whatever they are: a plan of two emails
 * and their five relations, two of them by address alone, said eight records
 * to write with their contact, and its run wrote six.
 */

import type { ApiName, EventInvitesNobody, ExecutionPlan } from '@sandforge/shared';
import { EVENT_RELATION } from '../../core/common/calendarRows.js';
import { EMAIL_RELATION, TIED_TO } from '../../core/common/emailRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  A_USER,
  hangingFromThePlatforms,
  leftToThePlatformNote,
  notSentByACopy,
  rulesOfRowsNotSent,
  type RowsLeftOut,
  type RowsNotSentRule,
} from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { logger } from '../../logger.js';
import {
  copiedWhole,
  relationsLeftOut,
  relationsNotWritten,
  type RelationsLeftOut,
} from './planEmailRelations.js';
import { planRowsOf, type PlanRows, type PlanSource } from './planRows.js';
import { IDS_PER_READ, type SchemaScanResult } from './SchemaScanner.js';

/** Why an Autopilot run invites no user in the target: it copies none. */
export const INVITES_NOBODY: EventInvitesNobody = 'never';

/** All the rows of a plan its run does not write, and what counting them took. */
export interface RowsLeftOutOfThePlan extends RelationsLeftOut {
  /** Those the run leaves to the platform, by object and reason; none where the source would not say. */
  ofThePlatform: readonly RowsLeftOut[];
  /** The requests sent to the source to count them, beside those of the relations (`requests`). */
  platformRequests: number;
}

type Describes = SchemaScanResult['objectDescribes'];

/** What tells them: the plan, and what its scan found. */
interface Planned {
  plan: Pick<ExecutionPlan, 'waves'>;
  scan: Pick<
    SchemaScanResult,
    'objectDescribes' | 'recordCounts' | 'parentIds' | 'scope' | 'emailRelationsKept'
  >;
}

/** The object of a user, whom no plan copies. */
const USER = 'User';

/** The rows whose lookup, by the name of its relationship, names a user, left out through `through`. */
const ofAUser = (relationship: string, through: string): RowsNotSentRule => ({
  why: { rows: A_USER, through },
  left: `${assertSoqlIdentifier(relationship)}.Type = '${USER}'`,
  sent: `${assertSoqlIdentifier(relationship)}.Type != '${USER}'`,
});

/**
 * Of the rows of an object, those that name a user in a lookup they may not
 * leave empty, as the run tells them: the relation of an event says whom it is
 * to, whatever its describe says, and any other lookup counts where the source
 * requires it and it may name a record of the plan. An owner is the target's
 * to give.
 */
function rulesOfUsers(objectApiName: string, describes: Describes): RowsNotSentRule[] {
  const fields = describes.get(objectApiName as ApiName)?.fields ?? [];
  return fields.flatMap(({ name, nillable, referenceTo = [], relationshipName }) => {
    const ofTheRelation = objectApiName === EVENT_RELATION && name === TIED_TO;
    const required = !nillable && referenceTo.some((other) => describes.has(other as ApiName));
    if (!referenceTo.includes(USER) || name === 'OwnerId' || !relationshipName) return [];
    return ofTheRelation || required ? [ofAUser(relationshipName, name)] : [];
  });
}

/** The kinds of rows of an object the run leaves to the platform, those of the objects the plan `copies`. */
function rulesOf(
  objectApiName: string,
  copies: (name: string) => boolean,
  describes: Describes,
): RowsNotSentRule[] {
  const rules = rulesOfRowsNotSent(objectApiName, copies, INVITES_NOBODY);
  const hanging = hangingFromThePlatforms(objectApiName);
  if (hanging && copies(hanging.parent)) {
    const { why, condition } = hanging;
    rules.push({ why, left: condition, sent: condition.replace(' IN (', ' NOT IN (') });
    // And what hangs from a post on the profile of a user, which goes with it.
    const [ofTheirs] = rulesOfUsers(hanging.parent, describes);
    const { through } = ofTheirs?.why ?? {};
    const own = describes
      .get(objectApiName as ApiName)
      ?.fields.find(({ name }) => through !== undefined && name === through);
    if (own?.relationshipName) {
      rules.push(ofAUser(own.relationshipName, `${why.through}.${own.name}`));
    }
  }
  return [...rules, ...rulesOfUsers(objectApiName, describes)];
}

/** What holds of the rows a plan copies of an object it does not copy whole, a condition for each statement. */
async function boundsOf(name: string, scan: Planned['scan'], rows: PlanRows): Promise<string[]> {
  const ids = scan.parentIds.get(name as ApiName);
  if (ids === undefined) {
    // Its first records by Id: up to the last of them.
    const last = (await rows.rowsOf(name, [])).at(-1)?.['Id'];
    return typeof last === 'string' ? [`Id <= '${sanitizeSoqlValue(last)}'`] : [];
  }
  return Array.from({ length: Math.ceil(ids.length / IDS_PER_READ) }, (_, at) => {
    const list = ids.slice(at * IDS_PER_READ, (at + 1) * IDS_PER_READ);
    return `Id IN (${list.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ')})`;
  });
}

const all = (conditions: readonly string[]): string =>
  conditions.map((condition) => `(${condition})`).join(' AND ');

/** Count them in the source, object by object: a count it refuses leaves its rows among those to write. */
async function platformRowsOf(
  source: PlanSource,
  { plan, scan }: Planned,
): Promise<{ left: RowsLeftOut[]; requests: number }> {
  const rows = planRowsOf(source, scan);
  const planned = new Set<string>(plan.waves.flatMap(({ objects }) => objects));
  const copied = (name: string): number =>
    planned.has(name) ? (scan.recordCounts.get(name as ApiName) ?? 0) : 0;
  const left: RowsLeftOut[] = [];
  for (const name of planned) {
    let most = copied(name);
    if (most === 0) continue;
    const kept = name === EMAIL_RELATION ? scan.emailRelationsKept : undefined;
    const fields = scan.objectDescribes.get(name as ApiName)?.fields;
    // Whom each names, hidden by the source: the run leaves them all.
    const hidden =
      name === EMAIL_RELATION && fields?.every((field) => field.name !== TIED_TO) === true;
    const others: string[] = [];
    let bounds: string[] | undefined;
    for (const { why, left: condition, sent } of rulesOf(
      name,
      (other) => copied(other) > 0,
      scan.objectDescribes,
    )) {
      try {
        const conditions = [...others, condition];
        let count: number;
        if (hidden) {
          count = most;
        } else if (kept) {
          count = kept.filter((row) => notSentByACopy(name, row) !== undefined).length;
        } else {
          count = await rows.countOf(name, all(conditions));
          if (count > 0 && !copiedWhole(scan, name)) {
            bounds ??= await boundsOf(name, scan, rows);
            count = 0;
            for (const bound of bounds)
              count += await rows.countOf(name, all([bound, ...conditions]));
          }
        }
        others.push(sent);
        count = Math.min(count, most);
        most -= count;
        if (count > 0) left.push({ objectApiName: name, why, count });
      } catch (err: unknown) {
        logger.warn('Autopilot could not count the records of its plan it leaves to the platform', {
          objectApiName: name,
          error: extractErrorMessage(err),
        });
      }
    }
  }
  return { left, requests: rows.requests() };
}

/**
 * All the rows of a plan its run does not write: the relations of emails it
 * ties to nobody or goes without the address of ({@link relationsLeftOut}),
 * and what it leaves to the platform of every object.
 */
export async function rowsLeftOutOfThePlan(
  reads: Parameters<typeof relationsLeftOut>[0],
  planned: Parameters<typeof relationsLeftOut>[1],
): Promise<RowsLeftOutOfThePlan> {
  const relations = await relationsLeftOut(reads, planned);
  const { left, requests } = await platformRowsOf(reads.source, planned);
  const { mayBeUntied: atMost, ...told } = relations;
  const leftOut = { ...told, ofThePlatform: left, platformRequests: requests };
  if (atMost === undefined) return leftOut;
  // Of those to write alone: none by address alone may be tied to anybody.
  const counted = planned.scan.recordCounts.get(EMAIL_RELATION as ApiName) ?? 0;
  const open = counted - (rowsNotWritten(leftOut).get(EMAIL_RELATION) ?? 0);
  const mayBeUntied = Math.min(atMost, open);
  return { ...leftOut, ...(mayBeUntied > 0 ? { mayBeUntied } : {}) };
}

/** How many rows of each object of a plan its run does not write. */
export function rowsNotWritten(
  leftOut: Pick<RelationsLeftOut, 'count' | 'tiedToNobody'> &
    Partial<Pick<RowsLeftOutOfThePlan, 'ofThePlatform'>>,
): Map<string, number> {
  const rows = new Map<string, number>();
  const add = (name: string, count: number): void => {
    if (count > 0) rows.set(name, (rows.get(name) ?? 0) + count);
  };
  add(EMAIL_RELATION, relationsNotWritten(leftOut));
  for (const { objectApiName, count } of leftOut.ofThePlatform ?? []) add(objectApiName, count);
  return rows;
}

/** The rows of {@link rowsNotWritten}, of every object. */
export const rowsIn = (notWritten: ReadonlyMap<string, number>): number =>
  [...notWritten.values()].reduce((sum, count) => sum + count, 0);

/** Rows of a plan its run leaves to the platform, as the plan says them beside its counts. */
export interface LeftToThePlatformSaid {
  objectApiName: string;
  rows: number;
  /** The reason, as the object says it once the run read them. */
  note: string;
}

/** {@link RowsLeftOutOfThePlan.ofThePlatform} as a plan says them; undefined for none. */
export function leftToThePlatformOf({
  ofThePlatform,
}: Pick<RowsLeftOutOfThePlan, 'ofThePlatform'>): LeftToThePlatformSaid[] | undefined {
  if (ofThePlatform.length === 0) return undefined;
  return ofThePlatform.map(({ objectApiName, count, why }) => ({
    objectApiName,
    rows: count,
    note: leftToThePlatformNote(count, why),
  }));
}

/** As many of each object, whatever the reason: what the panel says beside its plan. */
export function leftToThePlatformByObject({
  ofThePlatform,
}: Pick<RowsLeftOutOfThePlan, 'ofThePlatform'>): Array<{ objectApiName: string; rows: number }> {
  const byObject = rowsNotWritten({ count: 0, tiedToNobody: new Set(), ofThePlatform });
  return [...byObject].map(([objectApiName, rows]) => ({ objectApiName, rows }));
}

/** What a command line says of them under the records of its plan. */
export const leftToThePlatformLines = (
  leftOut: Pick<RowsLeftOutOfThePlan, 'ofThePlatform'>,
): string[] =>
  (leftToThePlatformOf(leftOut) ?? []).map(
    ({ objectApiName, note }) => `  not counted: ${objectApiName}, ${note}`,
  );
