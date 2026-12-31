/**
 * The rows a clone's gate does not count as the run reads them and leaves them
 * to the platform: the relations of emails it cannot tie, and, of a run that
 * counts its tables before it reads one, those the platform writes itself — a
 * tracked change, the relation of a task or of an event to its what, the
 * relation of an email by address alone — and the comments on a tracked change.
 *
 * Counted among the records to write, they were in the total of a dry run, in
 * the question before a run, in `--max-total` and in the target's storage,
 * where the run wrote none of them: a clone told to leave out
 * `EmailMessage.ToAddress` said 17 records to write and wrote 15.
 *
 * Told by what the run itself goes by (`untiedRelations`,
 * `settleEmailRelations`), never counting fewer than it writes: what the
 * target or the source will not say leaves them counted.
 */

import type { EmailRelationMissing } from '@sandforge/shared';
import {
  EMAIL_RELATION,
  RECIPIENTS,
  RELATION_ADDRESS,
  TIED_TO,
  emailRelationUntied,
  settleEmailRelations,
  untiedRelations,
} from '../../../core/common/emailRelations.js';
import { EmailsAsSent } from '../../../core/common/emailsAsSent.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  CONTACT,
  EMAIL_MESSAGE,
  LEAD,
  PLATFORM_WRITTEN_ROWS,
  hangingFromThePlatforms,
  leftToThePlatformNote,
  platformRowsCondition,
  type LeftToThePlatform,
  type SoqlQuery,
} from '../../../core/common/platformRecords.js';
import { USER_KEY_PREFIX } from '../../../core/common/sameOwners.js';
import { logger } from '../../../logger.js';
import type {
  FieldInfo,
  ForgeCountedObject,
  ForgeProgressEvent,
  ForgeWriteBoundary,
} from '../ForgeExecutor.js';
import type { OwnersInTarget } from '../ownersInTarget.js';
import { tieToTheSameUsers } from './EmailRelationsTied.js';

type Row = Readonly<Record<string, unknown>>;
type GateObject = ForgeWriteBoundary['objects'][number];

/** Rows of an object a run leaves to the platform, as its gate tells them. */
export interface RowsLeftAtTheGate {
  readonly rows: number;
  /** Of the relations of emails, what is missing to tie them: none of those the platform writes itself. */
  readonly untied?: EmailRelationMissing;
  /** Of rows that hang from one the platform writes itself, the lookup that names it. */
  readonly through?: string;
  /** Of rows in hand, the rows: the run asks the target of them before it leaves them out. */
  readonly read?: readonly Row[];
}

/** What a gate says of the rows of an object left to the platform. */
export interface LeftAtTheGate {
  readonly leftToThePlatform?: readonly RowsLeftAtTheGate[];
}

/** The same, of a plan of what a run writes. */
export interface LeftOfThePlan extends Pick<RowsLeftAtTheGate, 'rows' | 'untied' | 'through'> {
  objectApiName: string;
}

/** What the command line says of them after their object. */
export function leftAtTheGateWords({
  objectApiName,
  rows,
  untied,
  through,
}: LeftOfThePlan): string {
  const hanging = through === undefined ? undefined : hangingFromThePlatforms(objectApiName);
  if (hanging) return leftToThePlatformNote(rows, hanging.why);
  const [own] = PLATFORM_WRITTEN_ROWS[objectApiName] ?? [];
  const why: LeftToThePlatform =
    untied !== undefined || own === undefined
      ? emailRelationUntied(untied ?? 'target')
      : { rows: own };
  return leftToThePlatformNote(rows, why);
}

/** The rows of an object a run asks the target of: those it writes, and those it leaves out once it asked. */
export function rowsAskedAbout({ rows, leftOut }: Pick<GateObject, 'rows' | 'leftOut'>): Row[] {
  return [...rows, ...(leftOut?.leftToThePlatform ?? []).flatMap(({ read = [] }) => read)];
}

/** What the gate knows of the run. */
export interface RunLeavingRows {
  readonly sourceOrgId?: string;
  readonly targetOrgId: string;
  readonly remapper: { get(sourceId: string): string | undefined };
  readonly idsRead: { has(sourceId: string): boolean };
  readonly sameOwners?: Pick<OwnersInTarget, 'learn' | 'userId'>;
  readonly config: {
    readonly expandOrphanParents?: boolean;
    readonly ownerMappings?: Readonly<Record<string, string>>;
    readonly fieldExclusions: Readonly<Record<string, readonly string[]>>;
    readonly fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
  };
}

/** How the gate asks the two orgs. */
export interface OrgsAtTheGate {
  queryRecords?(orgId: string, soql: string): Promise<Record<string, unknown>[]>;
  describeFields?(orgId: string, objectApiName: string): Promise<FieldInfo[]>;
  countRecords?(orgId: string, soql: string): Promise<number>;
}

/** Per field a run writes of an object, the field of the source it writes there. */
type WrittenFrom = ReadonlyMap<string, string>;

/**
 * What the run writes of an object, by the field: one the source lists, no
 * exclusion leaves out, and the target lets it write, under the name a mapping
 * gives it. Undefined when an org does not say what it has.
 */
async function writtenFrom(
  objectApiName: string,
  run: Pick<RunLeavingRows, 'sourceOrgId' | 'targetOrgId' | 'config'>,
  orgs: OrgsAtTheGate,
): Promise<WrittenFrom | undefined> {
  const { sourceOrgId } = run;
  if (sourceOrgId === undefined || !orgs.describeFields) return undefined;
  const { fieldExclusions, fieldMappings } = run.config;
  try {
    const [source, target] = await Promise.all([
      orgs.describeFields(sourceOrgId, objectApiName),
      orgs.describeFields(run.targetOrgId, objectApiName),
    ]);
    if (source.length === 0 || target.length === 0) return undefined;
    const taken = new Set(target.filter((field) => field.createable).map(({ name }) => name));
    const excluded = new Set(fieldExclusions[objectApiName] ?? []);
    const renamed = fieldMappings[objectApiName] ?? {};
    return new Map(
      source.flatMap(({ name, createable }) => {
        const to = renamed[name] ?? name;
        return createable && !excluded.has(name) && taken.has(to) ? [[to, name] as const] : [];
      }),
    );
  } catch {
    return undefined;
  }
}

/** A row as the run writes it, of `fields`. */
const asWritten = (
  row: Row,
  from: WrittenFrom,
  fields: readonly string[],
): Record<string, unknown> =>
  Object.fromEntries(
    fields.map((field) => {
      const read = from.get(field);
      return [field, read === undefined ? null : row[read]];
    }),
  );

const idOf = (row: Row): string => String(row['Id'] ?? '');
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Take off what a gate counts of an object `rows` the platform writes with a record of the run, and say them apart. */
export function countOut(object: TableAtTheGate, rows: number): void {
  const taken = Math.max(0, Math.min(rows, object.counted.rows));
  if (taken === 0) return;
  const { byThePlatform = 0 } = object.leftOut ?? {};
  object.counted = { ...object.counted, rows: object.counted.rows - taken };
  object.leftOut = { ...object.leftOut, byThePlatform: byThePlatform + taken };
}

/** Put `left` beside what an object's gate leaves out already. */
function withLeft<T extends { leftOut?: GateObject['leftOut'] }>(
  object: T,
  left: readonly RowsLeftAtTheGate[],
): T {
  const { leftOut } = object;
  const leftToThePlatform = [...(leftOut?.leftToThePlatform ?? []), ...left];
  return { ...object, leftOut: { ...leftOut, leftToThePlatform } };
}

/**
 * `objects`, every row of them in hand, less the relations of emails the run
 * sends none of: tied to nobody the target holds, or of an address their email
 * goes in without.
 */
export async function withoutUntiedRelations(
  objects: GateObject[],
  run: RunLeavingRows,
  orgs: OrgsAtTheGate,
): Promise<GateObject[]> {
  const relations = objects.find(({ objectApiName }) => objectApiName === EMAIL_RELATION);
  if (!relations || relations.rows.length === 0) return objects;
  const { queryRecords } = orgs;
  const [from, ofEmails] = await Promise.all(
    [EMAIL_RELATION, EMAIL_MESSAGE].map((name) => writtenFrom(name, run, orgs)),
  );
  if (!from || !ofEmails || !queryRecords) return objects;
  const query: SoqlQuery = (soql) => queryRecords(run.targetOrgId, soql);
  let missing: ReadonlyMap<number, EmailRelationMissing | undefined>;
  try {
    missing = await notSent(relations.rows, objects, { run, query, from, ofEmails, orgs });
  } catch (err) {
    logger.warn(
      `[forge] the relations of emails the run leaves out could not be told at the gate: ${extractErrorMessage(err)}`,
    );
    return objects;
  }
  if (missing.size === 0) return objects;
  const left = new Map<EmailRelationMissing | undefined, Row[]>();
  for (const [index, untied] of missing) {
    left.set(untied, [...(left.get(untied) ?? []), relations.rows[index]]);
  }
  const counted = withLeft(
    { ...relations, rows: relations.rows.filter((_, index) => !missing.has(index)) },
    [...left].map(([untied, read]) => ({ rows: read.length, ...(untied ? { untied } : {}), read })),
  );
  return objects.map((object) => (object === relations ? counted : object));
}

/** Which of the relations in hand the run does not send, by the index of each, and what is missing to tie it. */
async function notSent(
  relations: readonly Row[],
  objects: readonly GateObject[],
  {
    run,
    query,
    from,
    ofEmails,
    orgs,
  }: {
    run: RunLeavingRows;
    query: SoqlQuery;
    from: WrittenFrom;
    ofEmails: WrittenFrom;
    orgs: OrgsAtTheGate;
  },
): Promise<Map<number, EmailRelationMissing | undefined>> {
  const { remapper, sameOwners, config } = run;
  const rowsOf = (name: string): readonly Row[] =>
    objects.find(({ objectApiName }) => objectApiName === name)?.rows ?? [];
  // The people and the emails the run is to write go by the id they are read
  // under, which the target is not asked about.
  const asSent = new EmailsAsSent();
  const written = new Set<string>();
  for (const name of [CONTACT, LEAD]) {
    const rows = rowsOf(name);
    if (rows.length === 0) continue;
    const ofPeople = await writtenFrom(name, run, orgs);
    for (const row of rows) {
      written.add(idOf(row));
      if (ofPeople) asSent.note(name, idOf(row), asWritten(row, ofPeople, ['Email']));
    }
  }
  const emails = new Set<string>();
  for (const row of rowsOf(EMAIL_MESSAGE)) {
    emails.add(idOf(row));
    asSent.note(EMAIL_MESSAGE, idOf(row), asWritten(row, ofEmails, RECIPIENTS));
  }
  const toTie = relations.map((row) => {
    const read = text(row[TIED_TO]);
    const user = read.startsWith(USER_KEY_PREFIX)
      ? (config.ownerMappings?.[read] ?? sameOwners?.userId(read))
      : undefined;
    // Read and not among the rows shown, or a parent the run may yet bring: tied, as far as the gate can tell.
    const maybe = run.idsRead.has(read) || config.expandOrphanParents === true;
    const copy = remapper.get(read) ?? user ?? (written.has(read) || maybe ? 'copied' : undefined);
    return { sent: { [TIED_TO]: copy } as Record<string, unknown>, read };
  });
  const untied = await untiedRelations(toTie, query, from.has(TIED_TO));
  if (sameOwners) await tieToTheSameUsers(toTie, untied, sameOwners);
  const missing = new Map([...untied].map(([index, why]) => [index, why.untied] as const));
  const payloads = new Map<number, Record<string, unknown>>();
  relations.forEach((row, index) => {
    if (missing.has(index)) return;
    const email = text(row['EmailMessageId']);
    const inTarget = emails.has(email) ? email : remapper.get(email);
    const { sent, read } = toTie[index];
    const who = written.has(read) ? read : sent[TIED_TO];
    if (inTarget === undefined || who === 'copied') return;
    payloads.set(index, {
      ...asWritten(row, from, ['RelationType', RELATION_ADDRESS]),
      EmailMessageId: inTarget,
      [TIED_TO]: who,
    });
  });
  const settled = await settleEmailRelations(query, [...payloads.values()], asSent);
  const indexes = [...payloads.keys()];
  for (const [at, why] of settled.untied) missing.set(indexes[at], why.untied);
  return missing;
}

/**
 * Say, of a dry run, how many fewer records of each object it would insert
 * than its read announced: those its gate leaves out.
 */
export function sayFewerWritten(
  before: readonly GateObject[],
  after: readonly GateObject[],
  run: {
    readonly config: { readonly dryRun?: boolean };
    readonly onProgress?: (event: ForgeProgressEvent) => void;
  },
): void {
  if (run.config.dryRun !== true) return;
  const left = new Map(after.map(({ objectApiName, rows }) => [objectApiName, rows.length]));
  for (const { objectApiName, rows } of before) {
    const fewer = rows.length - (left.get(objectApiName) ?? rows.length);
    if (fewer <= 0) continue;
    run.onProgress?.({
      objectName: objectApiName,
      status: 'running',
      progress: 0,
      message: `[dry-run] ${objectApiName}: ${fewer} fewer would be inserted, which the run does not send`,
    });
  }
}

/** An object as the gate of a run read page by page counts it. */
export interface TableAtTheGate {
  objectApiName: string;
  counted: ForgeCountedObject;
  leftOut?: GateObject['leftOut'];
  mayBeByThePlatform?: GateObject['mayBeByThePlatform'];
}

/** What the gate of such a run knows of it. */
export interface RunCountingTables extends Pick<RunLeavingRows, 'targetOrgId'> {
  readonly sourceOrgId: string;
  /** Of a sample, the objects its plan holds the ids of. */
  readonly sample?:
    | {
        readonly drawn: { has(objectApiName: string): boolean };
        readonly ids: { get(objectApiName: string): ReadonlySet<string> | undefined };
      }
    | undefined;
  readonly config: RunLeavingRows['config'] & {
    readonly objectSoqlFilters?: Readonly<Record<string, string>>;
    readonly stream?: {
      readonly resumeAfter: ReadonlyMap<string, { readonly lastId: string }>;
    };
  };
}

const SALESFORCE_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** Ids of a sample's plan per statement that counts them. */
const IDS_PER_COUNT = 400;

const quoted = (values: Iterable<string>): string =>
  [...values].map((value) => `'${value}'`).join(', ');

/**
 * Of a run that counts its tables before it reads one, the rows its gate
 * leaves out as the run leaves them to the platform, counted by the source and
 * taken off what it is shown; and, of the relations of emails left, how many
 * may be tied to nobody the target holds, counted in and said.
 *
 * An object read in part is counted as it is: which of its rows are read is
 * not known. The rows the gate held back or left aside already, which may be
 * some of these, are taken off them, said too few rather than too many.
 *
 * @returns The requests it sent the source.
 */
export async function platformRowsOfTheTables(
  objects: TableAtTheGate[],
  readInPart: ReadonlySet<string>,
  run: RunCountingTables,
  orgs: OrgsAtTheGate,
): Promise<number> {
  const { countRecords } = orgs;
  if (!countRecords) return 0;
  const { config, sample } = run;
  let requests = 0;
  for (const object of objects) {
    const { objectApiName } = object;
    const hanging = hangingFromThePlatforms(objectApiName);
    // Left out with what they hang from, where the run copies it too.
    const theirs = objects.some((each) => each.objectApiName === hanging?.parent);
    const own = platformRowsCondition(objectApiName) ?? (theirs ? hanging?.condition : undefined);
    if (own === undefined || object.counted.rows <= 0 || readInPart.has(objectApiName)) continue;
    // A sample's plan told those of a task or of an event, drawn with them.
    if ((object.leftOut?.byThePlatform ?? 0) > 0) continue;
    const drawn = sample?.drawn.has(objectApiName) === true;
    const filter = config.objectSoqlFilters?.[objectApiName];
    const lastId = config.stream?.resumeAfter.get(objectApiName)?.lastId;
    const terms = [
      ...(filter ? [`(${filter})`] : []),
      ...(lastId && SALESFORCE_ID.test(lastId) ? [`Id > '${lastId}'`] : []),
    ];
    const ids = [...(sample?.ids.get(objectApiName) ?? [])].filter((id) => SALESFORCE_ID.test(id));
    const lists = drawn
      ? Array.from({ length: Math.ceil(ids.length / IDS_PER_COUNT) }, (_, at) => [
          `Id IN (${quoted(ids.slice(at * IDS_PER_COUNT, (at + 1) * IDS_PER_COUNT))})`,
        ])
      : [[]];
    /** How many of the rows the run reads meet `condition`; none when the source does not say. */
    const count = async (condition: string): Promise<number> => {
      let rows = 0;
      try {
        for (const list of lists) {
          requests++;
          rows += await countRecords(
            run.sourceOrgId,
            `SELECT COUNT() FROM ${objectApiName} WHERE ${[...terms, ...list, condition].join(' AND ')}`,
          );
        }
        return rows;
      } catch (err) {
        logger.warn(
          `[forge] the ${objectApiName} records the platform writes itself could not be counted at the gate: ${extractErrorMessage(err)}`,
        );
        return 0;
      }
    };
    const { withoutParent = 0, noParentInSource = 0, outsideFilter = 0 } = object.leftOut ?? {};
    let heldAlready = withoutParent + noParentInSource + outsideFilter;
    const leave = (
      counted: number,
      why: Pick<RowsLeftAtTheGate, 'untied' | 'through'> = {},
    ): void => {
      const rows = Math.min(Math.max(0, counted - heldAlready), object.counted.rows);
      heldAlready = Math.max(0, heldAlready - counted);
      if (rows === 0) return;
      object.counted = { ...object.counted, rows: object.counted.rows - rows };
      object.leftOut = withLeft(object, [{ rows, ...why }]).leftOut;
    };
    const from =
      objectApiName === EMAIL_RELATION ? await writtenFrom(EMAIL_RELATION, run, orgs) : undefined;
    // Tied by nothing the run sends, every relation is the platform's to write.
    if (from && !from.has(TIED_TO)) {
      leave(object.counted.rows + heldAlready);
      continue;
    }
    leave(await count(own), hanging ? { through: hanging.why.through } : {});
    if (objectApiName !== EMAIL_RELATION || object.counted.rows === 0) continue;
    const ofEmails = objects.some((each) => each.objectApiName === EMAIL_MESSAGE)
      ? await writtenFrom(EMAIL_MESSAGE, run, orgs)
      : undefined;
    const without = ofEmails ? RECIPIENTS.filter((list) => !ofEmails.has(list)) : [];
    const tied = `${TIED_TO} != null`;
    if (without.length > 0) {
      leave(await count(`${tied} AND RelationType IN (${quoted(without)})`), {
        untied: 'address',
      });
    }
    if (object.counted.rows === 0) continue;
    const copied = [CONTACT, LEAD].filter((name) =>
      objects.some((each) => each.objectApiName === name),
    );
    const toOthers = await count(
      [
        tied,
        ...(copied.length > 0 ? [`RelationObjectType NOT IN (${quoted(copied)})`] : []),
        ...(without.length > 0 ? [`RelationType NOT IN (${quoted(without)})`] : []),
      ].join(' AND '),
    );
    const rows = Math.min(toOthers, object.counted.rows);
    if (rows > 0) object.mayBeByThePlatform = { rows };
  }
  return requests;
}
