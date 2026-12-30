/**
 * The relation the platform makes with a contact and its account, and the
 * rule every module that writes relations gives it the source's fields by.
 *
 * In an org with Contacts to Multiple Accounts, a contact taken with its
 * account gets the direct relation of the two (`AccountContactRelation`) from
 * the platform, active and with no role. The relation the source holds of
 * them is that one: sent beside it, on a real org, it is refused — "This
 * contact already has a relationship with this account" — for a relation the
 * refusal does not name.
 *
 * So before it writes relations, a run reads the direct ones the target
 * holds of their contacts, takes each for the source's of the same contact
 * and account, and gives it by an update the source's fields it lacks. That
 * of a contact the run created is as the platform made it, unless its dates
 * say someone has written to it since. That of a contact the target held
 * already may hold what someone put there. Either is given only the fields it
 * holds empty, and keeps the others, which is said; what someone writes
 * between that read and the update is theirs, and is kept too
 * (`UpdatesHeld`).
 *
 * A clone linked to that relation and gave it nothing: seen on a real org,
 * the copy of a "Decision Maker" had no role and that of a former employee
 * was active, under a run that ended in success. A Sync gave both.
 *
 * No relation taken so was created by the run: removing the run deletes none
 * but with the contact it goes with, and gives back what the update wrote.
 */

import { limitCauseOf, type ForgeRelationWrites, type SyncObjectResult } from '@sandforge/shared';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { refusedForALock } from '../engine/lockedRows.js';
import type { SaveErrorDetail } from './existingRecordMatch.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import type { OrgClock } from './orgClock.js';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT_FIELD,
  idsOfInList,
  type SoqlQuery,
} from './platformRecords.js';
import { madeWithIt } from './relationCurrency.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from './soqlValidator.js';
import {
  CHANGED_EACH_TIME,
  readFrom,
  updateUnlessChanged,
  type RecordRead,
  type WriteCondition,
} from './updateUnlessChanged.js';

/** The lookup of a contact, and of a relation, at its account. */
export const ACCOUNT_FIELD = 'AccountId';

/** The contacts one read of their direct relations names. */
export const RELATION_READS_PER_STATEMENT = 200;

/** What a relation is told by, or the platform sets itself: never given by an update. */
const NOT_GIVEN: ReadonlySet<string> = new Set([
  'Id',
  'IsDirect',
  ACCOUNT_FIELD,
  CONTACT_FIELD,
  'attributes',
]);

/** When a record was made and last written: what tells a relation nobody wrote to since. */
const MADE_AT = 'CreatedDate';
const DATES = [MADE_AT, 'LastModifiedDate'] as const;

/** When a record was last modified, and by whom. */
export const LAST_WRITE = ['LastModifiedDate', 'LastModifiedById'] as const;

/** A relation as the write would send it, its lookups at the target's records. */
export interface RelationRow {
  /** Its place among the records handed to the write. */
  at: number;
  payload: Readonly<Record<string, unknown>>;
}

/** What a run knows of a contact it wrote. */
export interface ContactOfTheRun {
  /** The account it went in with, the target's id of it. */
  account?: string;
  /** Whether the run created it. */
  created: boolean;
  /**
   * Whether the run created it before it was stopped and taken up, or before
   * this retry of it: someone may have written to its relation since. One
   * written to since it was made is given only the fields it holds empty.
   */
  earlier?: boolean;
}

/** The direct relation a row stands for. */
export interface DirectRelation {
  /**
   * Its id in the target; absent in a simulation, of a contact the run would
   * write: created, it has none yet, and matched by a key, the simulation
   * knows its record is there and not which one it is.
   */
  id?: string;
  /** What it holds of the fields the row carries; absent as `id` is. */
  held?: Readonly<Record<string, unknown>>;
  /**
   * In a simulation, the currency the platform will make it in
   * (`currencyOfNewRelations`); absent when no row carries one, or not known.
   */
  currency?: string;
  /** Whether the run created its contact, the platform having made the relation with it. */
  ofItsContact: boolean;
  /**
   * Set when someone has written to the relation of such a contact since the
   * platform made it: it is given only the fields it holds empty.
   */
  changed?: true;
}

/** Whether what a relation holds is what the platform made it with: the source's values go over it. */
const asMadeByThePlatform = ({ ofItsContact, changed }: DirectRelation): boolean =>
  ofItsContact && changed !== true;

/** What an update gives the relations taken for the source's, and what they keep. */
export interface RelationsGiven {
  /** One entry a relation that lacks something, with its `Id` when it has one. */
  updates: Array<Record<string, unknown>>;
  /** The relations that keep a value the source holds another of, and those fields. */
  kept: { records: number; fields: string[] };
  /** The relations that lack a field no update of the target sets, and those fields; absent when none does. */
  fixed?: { records: number; fields: string[] };
}

/** What taking the platform's relations for the source's came to. */
export type DirectRelationsSaid = NonNullable<SyncObjectResult['directRelations']>;

/** What the target answered the update of one relation. */
export interface RelationAnswer {
  success: boolean;
  errors: readonly string[];
  errorDetails?: readonly SaveErrorDetail[];
}

/**
 * An update of relations that did not go to its end — a stop between two of
 * its calls, or a call whose answer was lost —, with the answers that came,
 * each in the place of its relation: none for one that never went, or that
 * the lost answer was of.
 */
export class RelationsUpdateStopped extends Error {
  constructor(
    message: string,
    readonly written: ReadonlyArray<RelationAnswer | undefined>,
  ) {
    super(message);
    this.name = 'RelationsUpdateStopped';
  }
}

/** The fields of a relation the target takes, as its describe says. */
export interface RelationFields {
  creatable: ReadonlySet<string>;
  updatable?: ReadonlySet<string>;
}

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
export const idKey = (id: unknown): string => String(id).slice(0, 15);
/** Whether a field holds a value. */
export const isFilled = (value: unknown): boolean =>
  value !== null && value !== undefined && value !== '';
/** The account and the contact a relation names, as one key; nothing where it lacks one. */
export const pairOf = (row: Readonly<Record<string, unknown>>): string | undefined =>
  isFilled(row[ACCOUNT_FIELD]) && isFilled(row[CONTACT_FIELD])
    ? `${idKey(row[ACCOUNT_FIELD])}|${idKey(row[CONTACT_FIELD])}`
    : undefined;
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** Whether a relation holds the value a row carries, an id by either of its lengths. */
export function holds(held: unknown, value: unknown): boolean {
  if (!isFilled(held) || !isFilled(value)) return isFilled(held) === isFilled(value);
  const [a, b] = [String(held), String(value)];
  if (RECORD_ID.test(a) && RECORD_ID.test(b)) return idKey(a) === idKey(b);
  return a === b;
}

/** Whether a row read is the relation of a contact with its own account, as its org says. */
export function isDirectRelation(row: Readonly<Record<string, unknown>>): boolean {
  return row['IsDirect'] === true && pairOf(row) !== undefined;
}

/** The fields the rows carry, without what tells a relation. */
function carriedBy(rows: readonly RelationRow[]): string[] {
  return [...new Set(rows.flatMap(({ payload }) => Object.keys(payload)))]
    .filter((field) => !NOT_GIVEN.has(field))
    .sort();
}

/** The fields the target takes as a relation is created and lets no update set. */
function setOnlyAtCreation({ creatable, updatable }: RelationFields): ReadonlySet<string> {
  return new Set(updatable ? [...creatable].filter((field) => !updatable.has(field)) : []);
}

/** The fields the rows carry, as the target takes them: on an update, all but `fixed`. */
export function relationFieldsBut(
  rows: readonly RelationRow[],
  fixed: ReadonlySet<string>,
): RelationFields {
  const creatable = new Set(rows.flatMap(({ payload }) => Object.keys(payload)));
  return { creatable, updatable: new Set([...creatable].filter((field) => !fixed.has(field))) };
}

/**
 * The fields of the rows an update may give a relation: those the target
 * takes on an update, without what tells the relation.
 */
export function givenFieldsOf(
  rows: readonly RelationRow[],
  target: RelationFields | null,
): string[] {
  const createOnly = target ? setOnlyAtCreation(target) : new Set<string>();
  return carriedBy(rows).filter((field) => !createOnly.has(field));
}

/**
 * The others: carried by the rows, taken only as a relation is created. The
 * platform created this one, so what the source holds of them is lost.
 */
export function fixedFieldsOf(
  rows: readonly RelationRow[],
  target: RelationFields | null,
): string[] {
  const createOnly = target ? setOnlyAtCreation(target) : new Set<string>();
  return carriedBy(rows).filter((field) => createOnly.has(field));
}

/** Whether nobody wrote to a relation since it was made, as its dates say; not known, somebody may have. */
function untouched(held: Readonly<Record<string, unknown>>): boolean {
  const [made, written] = DATES.map((date) => held[date]);
  return isFilled(made) && made === written;
}

/** Whether an earlier part of the run, or the run it retries, was the last to write to a relation. */
function lastWrittenBy(
  held: Readonly<Record<string, unknown>>,
  writes: readonly ForgeRelationWrites[],
): boolean {
  const [at, by] = LAST_WRITE.map((field) => String(held[field] ?? ''));
  const written = Date.parse(at);
  return writes.some(
    (run) =>
      idKey(run.by) === idKey(by) &&
      written >= Date.parse(run.first) &&
      written <= Date.parse(run.last),
  );
}

/** The span that covers both of two runs of updates by one user: a run writes relations a page at a time. */
export function relationWritesSum(
  before: ForgeRelationWrites | undefined,
  more: ForgeRelationWrites,
): ForgeRelationWrites {
  if (!before) return more;
  const [first, last] = [
    Math.min(Date.parse(before.first), Date.parse(more.first)),
    Math.max(Date.parse(before.last), Date.parse(more.last)),
  ];
  return { first: new Date(first).toISOString(), last: new Date(last).toISOString(), by: more.by };
}

/**
 * When the target dated the updates of these relations, just written one
 * after the other by one user: read of the first and of the last. Undefined
 * where it does not say, and nobody then knows whose their last write is.
 */
export async function relationWritesOf(
  query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>,
  ids: readonly string[],
): Promise<ForgeRelationWrites | undefined> {
  const ends = [...new Set([ids[0], ids[ids.length - 1]])]
    .filter((id) => id !== undefined)
    .map((id) => `'${sanitizeSoqlValue(id)}'`);
  if (ends.length === 0) return undefined;
  const read = await query(
    `SELECT Id, ${LAST_WRITE.join(', ')} FROM ${ACCOUNT_CONTACT_RELATION} ` +
      `WHERE Id IN (${ends.join(', ')})`,
  ).catch(() => []);
  return read.reduce<ForgeRelationWrites | undefined>((sum, row) => {
    const [at, by] = LAST_WRITE.map((field) => row[field]);
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof by !== 'string') {
      return sum;
    }
    return relationWritesSum(sum, { first: at, last: at, by });
  }, undefined);
}

/**
 * The direct relations the target holds of these contacts, with `fields`
 * beside what tells each: {@link RELATION_READS_PER_STATEMENT} contacts a read.
 *
 * @param all - Whether the relations of the contacts with other accounts are
 *   read too, told apart by `IsDirect`.
 * @throws What the target answered a read it refused.
 */
export async function directRelationsOfContacts(
  query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>,
  contacts: readonly string[],
  fields: readonly string[],
  all = false,
): Promise<Record<string, unknown>[]> {
  const columns = [
    ...new Set(['Id', ACCOUNT_FIELD, CONTACT_FIELD, ...fields, ...(all ? ['IsDirect'] : [])]),
  ].map((field) => assertSoqlIdentifier(field));
  const relations: Record<string, unknown>[] = [];
  for (let from = 0; from < contacts.length; from += RELATION_READS_PER_STATEMENT) {
    const named = contacts
      .slice(from, from + RELATION_READS_PER_STATEMENT)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const read = await query(
      `SELECT ${columns.join(', ')} FROM ${ACCOUNT_CONTACT_RELATION} ` +
        `WHERE ${all ? '' : 'IsDirect = true AND '}${CONTACT_FIELD} IN (${named})`,
    );
    for (const relation of read) relations.push(relation);
  }
  return relations;
}

const RELATIONS_SOQL_RE =
  /^SELECT ([\w, ]+) FROM AccountContactRelation WHERE (?:IsDirect = true AND )?ContactId IN (\(.*\))$/;

/**
 * The fields and the contacts a read of {@link directRelationsOfContacts}
 * asks about; undefined for any other query. What answers it in place of the
 * target — a dry run, which wrote no contact — reads it so.
 */
export function relationsOfSoql(
  soql: string,
): { fields: string[]; contacts: string[] } | undefined {
  const asked = RELATIONS_SOQL_RE.exec(soql);
  return asked ? { fields: asked[1].split(', '), contacts: idsOfInList(asked[2]) } : undefined;
}

/**
 * Of the rows a write would send, those the target holds the direct relation
 * of, by their place. An upsert's row whose relation holds the row's key is
 * left out: the upsert finds that relation itself.
 *
 * @param input.fields - The fields to read of each relation (`givenFieldsOf`).
 * @param input.contactOf - What the run wrote of a contact, by its id in the
 *   target and the place of the row that names it, if it wrote it.
 * @param input.keys - The fields an upsert matches its rows by.
 * @param input.ownWrites - When the parts of the run before this one, or the
 *   run it retries, wrote to relations: one they were the last to write to is
 *   the run's still.
 * @param input.others - Given, takes the target's relation of each row whose
 *   contact the run did not just create and joins an account that is not the
 *   contact's own, by the row's place: sent, the target refuses it as a
 *   duplicate it does not name.
 * @param input.simulated - Whether nothing is written: the relation of a
 *   contact the run would write is told from the account it would go in with.
 * @param input.currency - The currency the platform will make that relation
 *   in, once `simulated` (`currencyOfNewRelations`).
 * @throws What the target answered a read it refused.
 */
export async function findDirectRelations(input: {
  rows: readonly RelationRow[];
  fields: readonly string[];
  contactOf: (contactId: string, at: number) => ContactOfTheRun | undefined;
  keys?: readonly string[];
  query?: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  ownWrites?: readonly ForgeRelationWrites[];
  others?: Map<number, string>;
  simulated?: boolean;
  currency?: string;
}): Promise<Map<number, DirectRelation>> {
  const { rows, fields, contactOf, keys = [], query, ownWrites = [], simulated = false } = input;
  const found = new Map<number, DirectRelation>();
  const toRead = new Set<string>();
  let dated = false;
  let heldBefore = false;
  for (const { at, payload } of rows) {
    if (pairOf(payload) === undefined) continue;
    const contact = String(payload[CONTACT_FIELD]);
    const written = contactOf(contact, at);
    heldBefore ||= written?.created !== true || written.earlier === true;
    if (!simulated || !written || (!written.created && written.account === undefined)) {
      toRead.add(contact);
      dated ||= written?.created === true;
    } else if (
      written.account !== undefined &&
      idKey(written.account) === idKey(payload[ACCOUNT_FIELD])
    ) {
      found.set(at, {
        ofItsContact: written.created,
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
      });
    }
  }
  if (toRead.size === 0 || !query) return found;
  const byPair = new Map<string, Record<string, unknown>>();
  const otherByPair = new Map<string, string>();
  const relations = await directRelationsOfContacts(
    query,
    [...toRead],
    [...fields, ...keys, ...(dated ? DATES : []), ...(ownWrites.length > 0 ? LAST_WRITE : [])],
    input.others !== undefined && heldBefore,
  );
  for (const relation of relations) {
    const pair = pairOf(relation);
    if (pair === undefined || typeof relation['Id'] !== 'string') continue;
    if (relation['IsDirect'] === false) otherByPair.set(pair, relation['Id']);
    else byPair.set(pair, relation);
  }
  for (const { at, payload } of rows) {
    const pair = pairOf(payload);
    const held = pair === undefined || found.has(at) ? undefined : byPair.get(pair);
    const other = pair === undefined ? undefined : otherByPair.get(pair);
    if (!held && other !== undefined) input.others?.set(at, other);
    if (!held) continue;
    const byItsKey =
      keys.length > 0 && keys.every((key) => isFilled(held[key]) && holds(held[key], payload[key]));
    if (byItsKey) continue;
    const { created = false, earlier = false } =
      contactOf(String(payload[CONTACT_FIELD]), at) ?? {};
    const asMade = untouched(held) || lastWrittenBy(held, ownWrites);
    found.set(at, {
      id: String(held['Id']),
      held,
      ofItsContact: created && (!earlier || asMade),
      ...(created && !earlier && !asMade && isFilled(held[MADE_AT]) ? { changed: true } : {}),
    });
  }
  return found;
}

/**
 * What to give each relation taken for a row's: the fields it holds another
 * value of, when its contact came with the run and nobody has written to it
 * since; those it holds empty otherwise. Two rows that stand for one relation —
 * two accounts of the source the target takes for one — give it the first's.
 *
 * @param fixedFields - The fields of the rows no update sets
 *   (`fixedFieldsOf`), read of each relation too: one that lacks some is counted.
 */
export function relationsGiven(
  rows: readonly RelationRow[],
  found: ReadonlyMap<number, DirectRelation>,
  fields: readonly string[],
  fixedFields: readonly string[] = [],
): RelationsGiven {
  const updates: Array<Record<string, unknown>> = [];
  const keptFields = new Set<string>();
  let kept = 0;
  const lost = { records: 0, fields: new Set<string>() };
  const taken = new Set<string>();
  for (const { at, payload } of rows) {
    const relation = found.get(at);
    if (!relation) continue;
    if (relation.id !== undefined) {
      if (taken.has(relation.id)) continue;
      taken.add(relation.id);
    }
    const given: Record<string, unknown> = {};
    let keeps = false;
    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
      const value = payload[field];
      if (value === undefined) continue;
      if (relation.held === undefined) {
        if (isFilled(value) && !madeWithIt(field, value, relation.currency)) given[field] = value;
        continue;
      }
      if (holds(relation.held[field], value)) continue;
      if (asMadeByThePlatform(relation) || !isFilled(relation.held[field])) given[field] = value;
      else if (isFilled(value)) {
        keeps = true;
        keptFields.add(field);
      }
    }
    if (keeps) kept++;
    const lacks = fixedFields.filter(
      (field) => isFilled(payload[field]) && !isFilled(relation.held?.[field]),
    );
    if (lacks.length > 0) lost.records++;
    for (const field of lacks) lost.fields.add(field);
    if (Object.keys(given).length > 0) {
      updates.push({ ...(relation.id !== undefined ? { Id: relation.id } : {}), ...given });
    }
  }
  return {
    updates,
    kept: { records: kept, fields: [...keptFields].sort() },
    ...(lost.records > 0
      ? { fixed: { records: lost.records, fields: [...lost.fields].sort() } }
      : {}),
  };
}

/** Why a field the target takes only as a relation is created is lost. */
const SET_AT_CREATION =
  'the platform created the relation, and no update sets a field of its creation';

/** Whether a contact is still at the account. */
const IS_ACTIVE = 'IsActive';

/**
 * Whether what the target refused an update for is none of its fields: a
 * record it could not lock, or a limit its automation met. Written without
 * one, the relation would lose a field the target takes.
 */
function refusedForNoField({ errors, errorDetails }: RelationAnswer): boolean {
  const coded = errorDetails?.length === errors.length ? errorDetails : undefined;
  return refusedForALock(errors, coded) || limitCauseOf([...errors]) !== undefined;
}

/**
 * The fields to send an update again without, once the target refused it:
 * those its answer names, and where it names none the record carries,
 * `IsActive`. A real org takes a direct relation made inactive; one whose own
 * automation refuses it, in words that name no field, would refuse the role
 * beside it too. None when the refusal is of no field
 * ({@link refusedForNoField}), or nothing would be left to send.
 */
function refusedOf(record: Readonly<Record<string, unknown>>, answer: RelationAnswer): string[] {
  const sent = Object.keys(record).filter((field) => field !== 'Id');
  const named = new Set(
    (answer.errorDetails ?? []).flatMap(({ fields }) => fields.map((field) => field.toLowerCase())),
  );
  const refused = sent.filter((field) => named.has(field.toLowerCase()));
  if (refused.length === 0 && refusedForNoField(answer)) return [];
  const out = refused.length > 0 ? refused : sent.filter((field) => field === IS_ACTIVE);
  return out.length < sent.length ? out : [];
}

/** What holds the updates of relations to the read of them. */
export interface UpdatesHeld {
  /** Reads the target: a relation it refuses as changed since is read again. */
  query: SoqlQuery;
  clock: OrgClock;
  /**
   * When the relations were read, by `monotonicNow`, their `LastModifiedDate`
   * beside their fields: without it, the update goes held to nothing.
   */
  began: number;
}

/** An update of a relation: what it gives, and what of it the target refused before. */
interface RelationSent {
  record: Record<string, unknown>;
  out: string[];
  words?: string;
}

/** The update of relations a run makes, in as many calls as it takes, held to `condition` when given one. */
type UpdateRelations = (
  records: Record<string, unknown>[],
  condition?: WriteCondition,
) => Promise<ReadonlyArray<RelationAnswer | undefined>>;

/** What an update that threw answered before it did. */
function writtenBefore(err: unknown): ReadonlyArray<RelationAnswer | undefined> {
  return err instanceof WriteCancelledError || err instanceof RelationsUpdateStopped
    ? err.written
    : [];
}

/** The relations of these ids, with `fields` and when they were last modified. */
async function relationsById(
  query: SoqlQuery,
  ids: readonly unknown[],
  fields: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const columns = [...new Set(['Id', 'LastModifiedDate', ...fields])].map((field) =>
    assertSoqlIdentifier(field),
  );
  const read = new Map<string, Record<string, unknown>>();
  for (let from = 0; from < ids.length; from += RELATION_READS_PER_STATEMENT) {
    const named = ids
      .slice(from, from + RELATION_READS_PER_STATEMENT)
      .map((id) => `'${sanitizeSoqlValue(String(id))}'`)
      .join(', ');
    const rows = await query(
      `SELECT ${columns.join(', ')} FROM ${ACCOUNT_CONTACT_RELATION} WHERE Id IN (${named})`,
    );
    for (const row of rows) read.set(idKey(row['Id']), row);
  }
  return read;
}

/**
 * Update relations, each as it was read. One someone wrote to since is refused
 * by the org alone (`updateUnlessChanged`), read again, and sent what it still
 * holds empty, and, of one the platform made with a contact of the run, what
 * it still holds as the platform made it; none when nothing is left to give it.
 *
 * @param sent - The updates; what someone filled meanwhile is taken out of their records.
 * @param now - Told each relation read again, by its id: what the target holds of it.
 * @param found - The relations as read before, by their ids.
 * @param tell - Told, before an update goes again, what it is to give each relation.
 * @throws What the update threw, with the answers that came before it.
 */
async function updateAsRead(
  sent: readonly RelationSent[],
  { query, clock, began }: UpdatesHeld,
  found: (id: unknown) => DirectRelation | undefined,
  now: Map<string, Readonly<Record<string, unknown>>>,
  update: UpdateRelations,
  tell: (records: Array<Record<string, unknown>>) => void,
): Promise<Array<RelationAnswer | undefined>> {
  const readOf = (
    { record }: RelationSent,
    relation: Readonly<Record<string, unknown>> | undefined,
  ): RecordRead<'filled'> => ({
    at: Date.parse(String(relation?.['LastModifiedDate'])),
    ...(Object.keys(record).length > 1 ? {} : { theirs: 'filled' }),
  });
  const answers = new Map<RelationSent, RelationAnswer | undefined>();
  let failed: { err: unknown } | undefined;
  let calls = 0;
  const outcomes = await updateUnlessChanged<
    RelationSent,
    { errors: readonly SaveErrorDetail[]; answer: RelationAnswer | undefined },
    'filled'
  >({
    rows: sent,
    clock,
    read: {
      began,
      of: new Map(sent.map((one) => [one, readOf(one, found(one.record['Id'])?.held)])),
    },
    readAgain: (rows) =>
      readFrom(async () => {
        const fields = rows.flatMap(({ record }) => Object.keys(record));
        const read = await relationsById(
          query,
          rows.map(({ record }) => record['Id']),
          fields,
        );
        const reread = new Map<RelationSent, RecordRead<'filled'>>();
        for (const one of rows) {
          const key = idKey(one.record['Id']);
          const relation = read.get(key);
          if (!relation) continue;
          const before = found(one.record['Id']);
          const asMade = before && asMadeByThePlatform(before) ? before.held : undefined;
          one.record = Object.fromEntries(
            Object.entries(one.record).filter(
              ([field]) =>
                field === 'Id' ||
                !isFilled(relation[field]) ||
                (asMade !== undefined && holds(relation[field], asMade[field])),
            ),
          );
          // What it is still given is none it keeps a value of its own of.
          now.set(key, { ...relation, ...one.record });
          reread.set(one, readOf(one, relation));
        }
        const left = rows.filter((one) => reread.get(one)?.theirs !== undefined);
        if (left.length > 0) tell(left.map(({ record }) => record));
        return reread;
      }),
    send: async (rows, condition) => {
      const records = rows.map(({ record }) => record);
      if (++calls > 1) tell(records);
      try {
        const came = await update(records, condition);
        return rows.map((_, at) => ({ errors: came[at]?.errorDetails ?? [], answer: came[at] }));
      } catch (err: unknown) {
        const written = writtenBefore(err);
        if (condition && !written.some((answer) => answer !== undefined)) throw err;
        rows.forEach((one, at) => answers.set(one, written[at]));
        failed = { err };
        return undefined;
      }
    },
  });
  for (const [one, outcome] of outcomes) {
    if ('answer' in outcome) answers.set(one, outcome.answer.answer);
    else if ('failed' in outcome) failed = { err: outcome.failed };
    else if ('changing' in outcome) {
      answers.set(one, { success: false, errors: [CHANGED_EACH_TIME] });
    } else if ('unread' in outcome) {
      answers.set(one, { success: false, errors: [extractErrorMessage(outcome.unread)] });
    }
  }
  const inOrder = sent.map((one) => answers.get(one));
  if (failed) throw new RelationsUpdateStopped(extractErrorMessage(failed.err), inOrder);
  return inOrder;
}

/**
 * Give the relations the target holds the source's fields they lack, and say
 * what it came to. The emails and phone numbers among them are made
 * unreachable first (`neutralize`), as those of the rows the write sends are.
 *
 * An update the target refuses goes again without the fields it refused
 * ({@link refusedOf}), so that one field does not keep the others out, and
 * the fields it went without are named with the target's words. One that
 * nothing is left of leaves the relation as it is, taken for the source's all
 * the same, with the target's words too.
 */
export async function giveRelationsTheirFields(input: {
  rows: readonly RelationRow[];
  found: ReadonlyMap<number, DirectRelation>;
  fields: readonly string[];
  /** The fields of the rows no update sets: what a relation lacks of them is said lost. */
  fixedFields?: readonly string[];
  neutralize?: (payloads: Record<string, unknown>[]) => void;
  /** Told each row whose relation took an update, as `neutralize` left it, and what of it was sent last. */
  wrote?: (row: RelationRow, sent: Readonly<Record<string, unknown>>) => void;
  /**
   * Told, before an update goes, what it is to give each relation: nothing,
   * one that someone filled meanwhile and no update goes to any more.
   */
  beforeUpdate?: (records: ReadonlyArray<Readonly<Record<string, unknown>>>) => void;
  /**
   * Given, what someone writes to a relation between its read and its update
   * is kept. Left out where `update` itself reads them again (`now`).
   */
  heldTo?: UpdatesHeld;
  /**
   * What the target holds now of the relations someone wrote to since they
   * were read, by the first fifteen characters of their ids, where `update`
   * itself reads them again and leaves out what it finds filled.
   */
  now?: Map<string, Readonly<Record<string, unknown>>>;
  update: UpdateRelations;
}): Promise<DirectRelationsSaid> {
  const { found, fields, fixedFields, neutralize, wrote, beforeUpdate, heldTo, update } = input;
  const { now = new Map<string, Readonly<Record<string, unknown>>>() } = input;
  const rows = input.rows.flatMap(({ at, payload }) =>
    found.has(at) ? [{ at, payload: { ...payload } }] : [],
  );
  neutralize?.(rows.map(({ payload }) => payload));
  const { updates, fixed, ...asRead } = relationsGiven(rows, found, fields, fixedFields);
  const relationOf = new Map([...found.values()].map((relation) => [relation.id, relation]));
  /** The row each relation is given the fields of. */
  const rowOf = new Map<unknown, RelationRow>(
    // Of two rows that name one relation, the first gives it its fields.
    [...rows].reverse().map((row) => [found.get(row.at)?.id, row]),
  );
  let given = 0;
  let refusal: string | undefined;
  const without = { records: 0, fields: new Set<string>(), refusal: '' };
  /** What the answers leave to send again, each without what it was refused on. */
  const settle = (
    sent: readonly RelationSent[],
    answers: ReadonlyArray<RelationAnswer | undefined>,
  ): RelationSent[] =>
    sent.flatMap(({ record, out, words }, at): RelationSent[] => {
      const answer = answers[at];
      if (!answer) return [];
      // Someone filled all it was to be given, once it was read: none of it went.
      if (answer.success && Object.keys(record).length === 1) return [];
      if (answer.success) {
        given++;
        const row = rowOf.get(record['Id']);
        if (row) wrote?.(row, record);
        if (words !== undefined) {
          without.records++;
          without.refusal ||= words;
          for (const field of out) without.fields.add(field);
        }
        return [];
      }
      const said = words ?? `${String(record['Id'])}: ${answer.errors[0] ?? 'not updated'}`;
      const refused = refusedOf(record, answer);
      if (refused.length === 0) {
        refusal ??= said;
        return [];
      }
      const left = Object.entries(record).filter(([field]) => !refused.includes(field));
      return [{ record: Object.fromEntries(left), out: [...out, ...refused], words: said }];
    });
  const recordsOf = (sent: readonly RelationSent[]): Array<Record<string, unknown>> =>
    sent.map(({ record }) => record);
  const send = async (
    sent: readonly RelationSent[],
  ): Promise<ReadonlyArray<RelationAnswer | undefined>> => {
    beforeUpdate?.(recordsOf(sent));
    const ofItsContact = ({ record }: RelationSent): boolean =>
      relationOf.get(record['Id'] as string)?.ofItsContact === true;
    if (!heldTo) return update(recordsOf(sent));
    // Those of the contacts the run created go in a call of their own: made a
    // moment ago, they would have the others read again with them.
    const groups = [sent.filter((one) => !ofItsContact(one)), sent.filter(ofItsContact)];
    const answers = new Map<RelationSent, RelationAnswer | undefined>();
    for (const of of groups.filter((group) => group.length > 0)) {
      let came: ReadonlyArray<RelationAnswer | undefined>;
      try {
        came = await updateAsRead(
          of,
          heldTo,
          (id) => relationOf.get(id as string),
          now,
          update,
          (records) => beforeUpdate?.(records),
        );
      } catch (err: unknown) {
        writtenBefore(err).forEach((answer, at) => answers.set(of[at], answer));
        throw new RelationsUpdateStopped(
          extractErrorMessage(err),
          sent.map((one) => answers.get(one)),
        );
      }
      of.forEach((one, at) => answers.set(one, came[at]));
    }
    return sent.map((one) => answers.get(one));
  };
  let toSend = updates.map((record): RelationSent => ({ record, out: [] }));
  while (toSend.length > 0) {
    const sent = toSend;
    try {
      toSend = settle(sent, await send(sent));
    } catch (err: unknown) {
      // A cancel, or a call that failed: what was answered before it stands.
      settle(sent, writtenBefore(err));
      refusal ??= err instanceof Error ? err.message : String(err);
      break;
    }
  }
  // What someone wrote meanwhile is theirs, as what the relations held before.
  const withTheirs = [...found].map(([at, relation]): [number, DirectRelation] => {
    const theirs = now.get(idKey(relation.id));
    return [at, theirs ? { ...relation, held: theirs, ofItsContact: false } : relation];
  });
  const kept =
    now.size === 0 ? asRead.kept : relationsGiven(rows, new Map(withTheirs), fields).kept;
  if (fixed) {
    without.records += fixed.records;
    without.refusal ||= SET_AT_CREATION;
    for (const field of fixed.fields) without.fields.add(field);
  }
  return {
    records: found.size,
    given,
    ...(refusal !== undefined ? { refusal } : {}),
    ...(without.records > 0 ? { without: { ...without, fields: [...without.fields].sort() } } : {}),
    ...(kept.records > 0 ? { kept } : {}),
  };
}

/**
 * {@link giveRelationsTheirFields}, for a run that writes nothing to a record
 * it found in the target: those of the contacts it created are given what
 * they lack, and those of a contact the target held are left whole, a field
 * they hold empty included. Removing the run has then nothing to give back:
 * a relation it wrote to goes with its contact. What the others hold another
 * value of, or none, is said under `kept`.
 */
export async function giveRelationsOfItsContacts(
  input: Parameters<typeof giveRelationsTheirFields>[0],
): Promise<DirectRelationsSaid> {
  const { found, fields, fixedFields = [] } = input;
  const made = new Map([...found].filter(([, relation]) => relation.ofItsContact));
  const held = [...found].filter(([, relation]) => !relation.ofItsContact);
  const said = await giveRelationsTheirFields({ ...input, found: made });
  const { updates } = relationsGiven(
    input.rows.map(({ at, payload }) => ({
      at,
      payload: Object.fromEntries(Object.entries(payload).filter(([, value]) => isFilled(value))),
    })),
    // What each would be given were its contact the run's own.
    new Map(held.map(([at, relation]) => [at, { ...relation, ofItsContact: true }])),
    [...fields, ...fixedFields],
  );
  const { kept = { records: 0, fields: [] } } = said;
  return {
    ...said,
    records: found.size,
    ...(updates.length > 0
      ? {
          kept: {
            records: kept.records + updates.length,
            fields: [...new Set([...kept.fields, ...fieldsGiven(updates)])].sort(),
          },
        }
      : {}),
  };
}

/** The fields these updates give, whichever relation each is for. */
export function fieldsGiven(updates: ReadonlyArray<Readonly<Record<string, unknown>>>): string[] {
  return [...new Set(updates.flatMap((record) => Object.keys(record)))]
    .filter((field) => field !== 'Id')
    .sort();
}

/**
 * What several writes of a run's relations came to, as one: a run reads and
 * gives them a page at a time. Of the target's words the first stand for them.
 */
export function directRelationsSum(
  before: DirectRelationsSaid | undefined,
  said: DirectRelationsSaid,
): DirectRelationsSaid {
  if (!before) return said;
  const refusal = before.refusal ?? said.refusal;
  const fieldsOf = (...lists: ReadonlyArray<readonly string[] | undefined>): string[] =>
    [...new Set(lists.flatMap((list) => list ?? []))].sort();
  const without = before.without ?? said.without;
  return {
    records: before.records + said.records,
    given: before.given + said.given,
    ...(refusal !== undefined ? { refusal } : {}),
    ...(without
      ? {
          without: {
            records: (before.without?.records ?? 0) + (said.without?.records ?? 0),
            fields: fieldsOf(before.without?.fields, said.without?.fields),
            refusal: without.refusal,
          },
        }
      : {}),
    ...(before.kept || said.kept
      ? {
          kept: {
            records: (before.kept?.records ?? 0) + (said.kept?.records ?? 0),
            fields: fieldsOf(before.kept?.fields, said.kept?.fields),
          },
        }
      : {}),
  };
}

/**
 * Whether the target kept out something of the source's the run was to give
 * the relations linked, all of it or a field: a role the target lacks is not
 * a run that copied everything. A value a relation keeps as its own is not
 * one: the run leaves it by rule.
 */
export function directRelationsFell(said: SyncObjectResult['directRelations']): boolean {
  return said?.refusal !== undefined || said?.without !== undefined;
}

/** Why a relation keeps its own value. */
const HELD_BEFORE =
  'the target held the contact before the run, or someone has written to the relation since it was made';

/**
 * The lines the command prints of the relations a run took for the source's.
 *
 * @param why - Why some keep their own value of a field.
 */
export function directRelationsLines(
  said: SyncObjectResult['directRelations'],
  why: string = HELD_BEFORE,
): string[] {
  if (!said) return [];
  const { records, given, refusal, without, kept } = said;
  return [
    `${records} record(s) linked to the relation the platform makes of their contact with its ` +
      `account, not written; ${given} given the source's fields ${given === 1 ? 'it' : 'they'} ` +
      `lacked${refusal !== undefined ? `, the others left as they are (${refusal})` : ''}.`,
    ...(without
      ? [
          `${without.records} of them given without ${without.fields.join(', ')}, which the ` +
            `target refused (${without.refusal}).`,
        ]
      : []),
    ...(kept ? [`${kept.records} of them ${keepsWords(kept.records, kept.fields, why)}.`] : []),
  ];
}

const keepsWords = (records: number, fields: readonly string[], why: string): string =>
  `${records === 1 ? 'keeps its' : 'keep their'} own value of ${fields.join(', ')}, which the ` +
  `source holds another of: ${why}`;

/** What a simulation says of the relations a run would take for the source's. */
export function directRelationsNotes(
  rows: readonly RelationRow[],
  found: ReadonlyMap<number, DirectRelation>,
  fields: readonly string[],
): string[] {
  const notes: string[] = [];
  const namesOf = ({ updates }: RelationsGiven): string[] => fieldsGiven(updates);
  const only = (which: (relation: DirectRelation) => boolean): Map<number, DirectRelation> =>
    new Map([...found].filter(([, relation]) => which(relation)));
  const made = only((relation) => relation.ofItsContact);
  if (made.size > 0) {
    const names = namesOf(relationsGiven(rows, made, fields));
    notes.push(
      `${made.size} record(s) would be linked to the relation the platform makes with their ` +
        'contact, for its account, not inserted' +
        (names.length > 0
          ? `: an update gives it the source's fields it lacks (${names.join(', ')}).`
          : '.'),
    );
  }
  const matched = only((relation) => !relation.ofItsContact && relation.held === undefined);
  if (matched.size > 0) {
    notes.push(
      `${matched.size} record(s) would be linked to the relation the target holds of their ` +
        'contact with its account, not inserted: an update gives it the fields it holds empty, ' +
        'and it keeps its own value of the others.',
    );
  }
  const earlier = only((relation) => !relation.ofItsContact && relation.held !== undefined);
  if (earlier.size > 0) {
    const given = relationsGiven(rows, earlier, fields);
    const names = namesOf(given);
    const said = [
      ...(names.length > 0
        ? [`an update gives it the fields it holds empty (${names.join(', ')})`]
        : []),
      ...(given.kept.records > 0
        ? [
            `it keeps its own value of ${given.kept.fields.join(', ')}, which the source holds ` +
              'another of',
          ]
        : []),
    ];
    notes.push(
      `${earlier.size} record(s) would be linked to the relation the target holds of their ` +
        `contact with its account, not inserted${said.length > 0 ? `: ${said.join(', and ')}` : ''}.`,
    );
  }
  return notes;
}
