/**
 * An Apex test class that creates again the records a clone of one record
 * creates: the rows a rehearsal's writer kept, as the run would send them
 * (read, cleaned, anonymized, its picklists checked), written as one
 * `@TestSetup` method, parents first, and one test method that checks the
 * records are there.
 *
 * A test sees none of the org's records: every id that is not one of the
 * writer's placeholders names a record the class does not create, and is left
 * out and named in the class's header — the owners and users aside, which the
 * user who runs the test stands for, and the standard price book, which a test
 * reaches by `Test.getStandardPricebookId()`. A required field that names such
 * a record refuses the class: it would never insert.
 */
import { canonicalRecordId } from '../../../core/common/existingRecordMatch.js';
import {
  ACCOUNT_CONTACT_RELATION,
  ACTIVITY_OF_RELATION,
} from '../../../core/common/platformRecords.js';
import { holdsRecordId } from '../../../core/common/salesforceId.js';
import type { NamespacedRecordType } from '../../../core/metadata/recordTypeNames.js';
import type { CLASSIFICATION_UNREAD } from '../../../core/precheck/unreadClassification.js';
import { isNeverCopiedWhenPicked } from '../excludedObjects.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import type { ForgeRunGateErrorCode } from '../ForgeRunGate.js';
import type { RehearsedRow, RehearsedUpdate } from '../rehearsal/RehearsalWriter.js';
import {
  OPPORTUNITY_LINE_OBJECT,
  OPPORTUNITY_OBJECT,
  SYNCED_QUOTE_FIELD,
} from '../stages/SyncedQuoteLines.js';
import type { PersonalValues } from './personalValues.js';

/** The most records one class creates: past it, a smaller depth is the way. */
export const APEX_TEST_CLASS_MAX_ROWS = 200;

/**
 * What every text area holds in the class, whatever the record held — free text
 * is a person's story —, and a one-line text a personal value or an Id was found in.
 */
export const APEX_TEXT_LITERAL = 'Text written for the test.';

/** What every web address holds in the class: a site or a profile says whose it is. */
export const APEX_URL_LITERAL = 'https://example.invalid';

/** What the class reads of a field: the org's describe of it. */
export type ApexFieldFacts = Pick<
  FieldInfo,
  | 'name'
  | 'type'
  | 'length'
  | 'nillable'
  | 'defaultedOnCreate'
  | 'createable'
  | 'referenceTo'
  | 'isReference'
  | 'unique'
  | 'externalId'
>;

/** What one class is written from. */
export interface ApexTestClassInput {
  className: string;
  /** The org's API version, `62.0`, for the class's `-meta.xml`. */
  apiVersion: string;
  /** The rows the clone creates, in the order it creates them. */
  rows: readonly RehearsedRow[];
  /** The updates it makes after its inserts, in order. */
  updated: readonly RehearsedUpdate[];
  /** The org's fields of each object of the rows. */
  fieldsOf: ReadonlyMap<string, readonly ApexFieldFacts[]>;
  /** The org's record types, as `RecordType` names them. */
  recordTypes: readonly NamespacedRecordType[];
  /** The id of the org's standard price book, when a row names it. */
  standardPricebookId?: string;
  /**
   * The account row whose contact a value stands for, when it is the
   * placeholder of the contact the platform writes with a person account.
   */
  personContactOf?: (value: unknown) => RehearsedRow | undefined;
  /** The personal values of the records read, looked for in every value of the class. */
  personal: PersonalValues;
  /**
   * What the org holds in a field of a row: a text the clone took a name out
   * of holds none any more, and is no text as the org holds it either.
   */
  readOf?: (row: RehearsedRow, field: string) => unknown;
  /**
   * The key prefixes of the objects the clone read: they tell an Id of fifteen
   * characters, which has no checksum, from a code of that length.
   */
  keyPrefixes?: ReadonlySet<string>;
  /**
   * Per object, the fields the clone wrote a made-up value in: the others
   * hold the org's own values, which the header lists to be read.
   */
  anonymized?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The fields the clone itself left out of its rows, as many times as rows. */
  leftOutOfRows?: ReadonlyArray<Omit<ApexLeftOut, 'records'>>;
  /** The records of the clone it does not create, or did not read, per object. */
  notCreated?: readonly ApexNotCreated[];
  /** The objects whose classification by the org was not read: their personal fields are those named so. */
  judgedByName?: readonly string[];
  /** The objects discovery took, when it stopped with others still to look at. */
  stoppedAtObjects?: number;
}

/** Why records of the clone are not in the class. */
export type ApexNotCreatedWhy =
  /** The clone holds them back, as a run of it would. */
  | 'heldBack'
  /** The org did not answer for the object, or takes no new record of it. */
  | 'notRead'
  /**
   * Members of one team, or the like: the user who runs the test stands for
   * every user, and the org keeps one of them per user and per record.
   */
  | 'sameUser'
  /**
   * Each must name a record of the org's setup, which no class of a clone
   * creates and no test sees: a case team's role, a split's type.
   */
  | 'setupRecord'
  /** Past the records asked for of each object: never read, so never counted. */
  | 'capped'
  /** Past the most one read of an org brings back. */
  | 'truncated';

/** Records of an object the clone set out to create and the class does not. */
export interface ApexNotCreated {
  objectApiName: string;
  /** How many, or undefined when they were never counted. */
  records?: number;
  why: ApexNotCreatedWhy;
  /** With `capped`, the records asked for of each object. */
  most?: number;
  /** With `setupRecord`, the object of the setup each must name a record of. */
  names?: string;
}

/** Why a field of the rows is not in the class. */
export type ApexLeftOutWhy =
  /** An owner, a user, a queue: the user who runs the test owns what it creates. */
  | 'user'
  /** A record of the org the class does not create, which a test does not see. */
  | 'orgRecord'
  /** A record type the org does not name. */
  | 'recordType'
  /** A file's content, or a value of a type a class does not write. */
  | 'notWritten'
  /** Personal data a class writes no made-up value of: a birthdate, a coordinate. */
  | 'personal'
  /** A value the clone does not carry: the platform sets it, or refuses it on a new record. */
  | 'notCarried'
  /** An update of a record the org already holds: the class creates its own. */
  | 'orgRecordUpdate'
  /** The quote an opportunity syncs with, which would replace the products the class gives it. */
  | 'quoteSync';

/** A field the class leaves out, of how many of an object's records. */
export interface ApexLeftOut {
  objectApiName: string;
  field: string;
  records: number;
  why: ApexLeftOutWhy;
}

/** A class written, and what it says it creates and leaves out. */
export interface ApexTestClassWritten {
  ok: true;
  className: string;
  /** The `.cls` file. */
  cls: string;
  /** The `.cls-meta.xml` file. */
  meta: string;
  /** Per object, the records the class creates, in the order it first creates them. */
  objects: Array<{ objectApiName: string; records: number }>;
  /** The fields left out, by object then field. */
  leftOut: ApexLeftOut[];
  /** The fields written with a fixed value in place of the record's, as `Object.Field`. */
  textsReplaced: string[];
  /** The one-line texts written as the org holds them, as `Object.Field`: to read before a commit. */
  textsAsRead: string[];
  /**
   * The picklists, numbers, dates, times and checkboxes written as the org
   * holds them, as `Object.Field`: to read before a commit.
   */
  valuesAsRead: string[];
  /** The objects whose personal fields were told by their names alone: to read before a commit. */
  judgedByName: string[];
  /** The records of the clone the class does not create. */
  notCreated: ApexNotCreated[];
  /** Whether the clone stopped with related objects still to look at, none of which is named. */
  moreObjects: boolean;
  /** The records the class updates once every record exists. */
  updates: number;
}

/** Why no class was written. Nothing is written for any of them. */
export interface ApexTestClassRefused {
  ok: false;
  code:
    | 'APEX_NOTHING_TO_CREATE'
    | 'APEX_TOO_MANY_RECORDS'
    | 'APEX_REQUIRED_RECORD'
    | 'APEX_RECORD_NOT_CREATED'
    | 'APEX_NOT_ANONYMIZED'
    // The org did not say how it classifies the fields of an object no one accepted.
    | typeof CLASSIFICATION_UNREAD
    // The clone itself refused, as any clone of the record would be: `NO_ROOTS`.
    | ForgeRunGateErrorCode;
  message: string;
  /**
   * With `APEX_REQUIRED_RECORD`, set when every field it names must name a
   * record no clone creates, whatever its depth: one of the org's setup, or
   * its hours.
   */
  noDepthHelps?: true;
}

export type ApexTestClass = ApexTestClassWritten | ApexTestClassRefused;

/** An Apex class name: a letter first, letters, digits and single underscores, 40 at most. */
export function isApexClassName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name) && !name.includes('__') && !name.endsWith('_');
}

/** The name an object gives a variable or a class: its API name without namespace marks or suffix. */
function baseNameOf(objectApiName: string): string {
  const bare = objectApiName.replace(/__[A-Za-z]+$/, '').replace(/[^A-Za-z0-9]/g, '');
  const name = /^[A-Za-z]/.test(bare) ? bare : `Record${bare}`;
  return name.length > 0 ? name : 'Record';
}

/** The class name a record of `rootObjectApiName` gives by default: `CaseTestSetup`. */
export function defaultApexClassName(rootObjectApiName: string): string {
  const base = baseNameOf(rootObjectApiName);
  return `${base.charAt(0).toUpperCase()}${base.slice(1, 40 - 'TestSetup'.length)}TestSetup`;
}

/** A text as an Apex string literal: quoted, its backslashes, quotes and breaks escaped. */
export function apexString(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\') out += '\\\\';
    else if (ch === "'") out += "\\'";
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    // A control character, or a line separator an editor breaks the line at.
    else if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) out += ' ';
    else out += ch;
  }
  return `'${out}'`;
}

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;
const ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * What Email-to-Case puts in the subject of a reply to find its case again:
 * the Ids of the org and of the case, in full or cut short, or a token.
 */
const EMAIL_THREAD_RE = /\bref:\S+:ref\b|\bthread::\S+/i;

/** Whether a text holds the Id of a record or of the org. */
const holdsOrgId = (text: string): boolean => EMAIL_THREAD_RE.test(text) || holdsRecordId(text);

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z?$/;

/** A number as Apex reads it into a field of `type`; undefined for what is no number. */
function apexNumber(value: unknown, type: string): string | undefined {
  const text =
    typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : typeof value === 'string' && DECIMAL_RE.test(value.trim())
        ? value.trim()
        : undefined;
  if (text === undefined) return undefined;
  if (type === 'int') return String(Math.trunc(Number(text)));
  if (type === 'long') return `${Math.trunc(Number(text))}L`;
  // A literal of Apex holds no exponent, and one without a point past an
  // Integer's range does not compile.
  if (/e/i.test(text)) return `Decimal.valueOf(${apexString(text)})`;
  return text.includes('.') ? text : `${text}.0`;
}

/** A date or a time of day as Apex builds it; undefined for a value of another shape. */
function apexDateOrTime(value: unknown, type: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (type === 'date') {
    const m = DATE_RE.exec(value);
    return m ? `Date.newInstance(${+m[1]}, ${+m[2]}, ${+m[3]})` : undefined;
  }
  if (type === 'time') {
    const m = TIME_RE.exec(value);
    return m
      ? `Time.newInstance(${+m[1]}, ${+m[2]}, ${+m[3]}, ${+(m[4] ?? '0').padEnd(3, '0')})`
      : undefined;
  }
  // `+0000`, as the API writes an offset, read as `+00:00`.
  const at = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(at.getTime())) return undefined;
  return (
    `DateTime.newInstanceGmt(${at.getUTCFullYear()}, ${at.getUTCMonth() + 1}, ` +
    `${at.getUTCDate()}, ${at.getUTCHours()}, ${at.getUTCMinutes()}, ${at.getUTCSeconds()})`
  );
}

/**
 * The days a date or a date and time may stand for: that of a time in UTC, and
 * the next where the org's own day started before it does in UTC.
 */
function daysOf(value: unknown, type: string): string[] {
  if (typeof value !== 'string') return [];
  if (type === 'date') return [value];
  const at = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).getTime();
  if (Number.isNaN(at)) return [value.slice(0, 10)];
  return [0, 14].map((hours) => new Date(at + hours * 3_600_000).toISOString().slice(0, 10));
}

/** Types a class writes nothing of: a file's body, an address read whole, a value of no shape. */
const NOT_WRITTEN_TYPES = new Set(['base64', 'address', 'location', 'anyType', 'complexvalue']);

/**
 * The stamps of a record, which a class cannot set: `Field is not writeable`,
 * whatever the describe says to a user allowed to set them on creation.
 */
export const RECORD_STAMPS: ReadonlySet<string> = new Set([
  'CreatedDate',
  'CreatedById',
  'LastModifiedDate',
  'LastModifiedById',
  'SystemModstamp',
]);

/** Whether the org refuses a record that leaves the field empty. */
export function isRequired(facts: ApexFieldFacts | undefined): boolean {
  return (
    facts !== undefined &&
    facts.nillable === false &&
    facts.defaultedOnCreate !== true &&
    facts.createable !== false
  );
}

/**
 * The objects of the setup a record of a clone may have to name: a clone
 * creates none of them, and a test sees none of the org's.
 */
const SETUP_OBJECTS: ReadonlySet<string> = new Set(['CaseTeamRole', 'OpportunitySplitType']);

/** The object of the setup a field must name a record of, when it is all it may name. */
function setupObjectOf(facts: ApexFieldFacts | undefined): string | undefined {
  const to = facts?.referenceTo ?? [];
  return isRequired(facts) && to.length > 0 && to.every((object) => SETUP_OBJECTS.has(object))
    ? to[0]
    : undefined;
}

/** What a clone matches in the org it writes to and never creates: its hours. */
const MATCHED_OBJECTS: ReadonlySet<string> = new Set(['BusinessHours', 'OperatingHours']);

/** The object a field names a record of, when no clone creates one of any object it may name. */
function neverCreatedObjectOf(facts: ApexFieldFacts | undefined): string | undefined {
  const to = facts?.referenceTo ?? [];
  const never = (object: string): boolean =>
    SETUP_OBJECTS.has(object) || MATCHED_OBJECTS.has(object) || isNeverCopiedWhenPicked(object);
  return to.length > 0 && to.every(never) ? to[0] : undefined;
}

/** Whether a field names a user, a queue or a group: who owns a record, who it is assigned to. */
export function namesAUser(field: string, facts: ApexFieldFacts | undefined): boolean {
  const to = facts?.referenceTo ?? [];
  return to.includes('User') || to.includes('Group') || field === 'OwnerId';
}

/**
 * Whether the class gives a lookup the user who runs the test: one that must
 * name a user, none of which a test creates.
 */
const givenTheTester = (field: string, f: ApexFieldFacts | undefined): boolean =>
  namesAUser(field, f) && isRequired(f) && (f?.referenceTo ?? []).includes('User');

/** The master record type: what an object without record types holds. */
const MASTER_RECORD_TYPE = /^012000000000000/;

/**
 * Where an expression's value comes from, when the header says it: a fixed
 * one, or the org's own, a one-line text or a value of another type.
 */
type ValueFrom = 'fixed' | 'asRead' | 'valueAsRead';

/**
 * What a value becomes in the class: an expression, nothing, or a reason it is
 * left out.
 */
type Written =
  | { expr: string; after?: RehearsedRow; text?: ValueFrom }
  | { skip: true }
  | { leftOut: ApexLeftOutWhy; required: boolean };

/**
 * The Apex test class of the rows, or why none: no row, more than
 * {@link APEX_TEST_CLASS_MAX_ROWS}, or a required field naming a record of
 * the org the class does not create.
 */
export function apexTestClassOf(input: ApexTestClassInput): ApexTestClass {
  const { className } = input;
  if (input.rows.length === 0) {
    return {
      ok: false,
      code: 'APEX_NOTHING_TO_CREATE',
      message:
        'The clone of this record creates no record: the record was not read, or every record ' +
        'was held back. Check the Record ID and that you can see it. No class was written.',
    };
  }
  if (input.rows.length > APEX_TEST_CLASS_MAX_ROWS) {
    return {
      ok: false,
      code: 'APEX_TOO_MANY_RECORDS',
      message:
        `The record and what the clone takes with it make ${input.rows.length} records, past the ` +
        `${APEX_TEST_CLASS_MAX_ROWS} a test class holds. Take fewer: the depth Direct only, a ` +
        'smaller number of records per object, or a record with less under it. No class was ' +
        'written.',
    };
  }

  const byId = new Map(input.rows.map((row) => [row.placeholderId.slice(0, 15), row]));
  const rowOf = (value: unknown): RehearsedRow | undefined =>
    typeof value === 'string' && (value.length === 15 || value.length === 18)
      ? byId.get(value.slice(0, 15))
      : undefined;
  const facts = new Map<string, Map<string, ApexFieldFacts>>();
  const factsOf = (objectApiName: string, field: string): ApexFieldFacts | undefined => {
    let fields = facts.get(objectApiName);
    if (!fields) {
      fields = new Map(
        (input.fieldsOf.get(objectApiName) ?? []).map((f) => [f.name.toLowerCase(), f]),
      );
      facts.set(objectApiName, fields);
    }
    return fields.get(field.toLowerCase());
  };

  // A member of a case team must name its role, a split of an opportunity its
  // type: records of the org's setup, which refused the whole class of the case
  // or of the opportunity. Such a row is left aside and said, unless another
  // row of the class names it, or it is all the clone creates.
  const setAside = new Map<RehearsedRow, string>();
  for (const row of input.rows) {
    const needs = (input.fieldsOf.get(row.objectApiName) ?? []).find(
      (f) => setupObjectOf(f) !== undefined && rowOf(row.fields[f.name]) === undefined,
    );
    const names = setupObjectOf(needs);
    if (names !== undefined) setAside.set(row, names);
  }
  if (setAside.size === input.rows.length) setAside.clear();
  /** The rows another names, or an update of one, which it cannot go without. */
  const namedBy = (fields: Readonly<Record<string, unknown>>): RehearsedRow[] =>
    Object.values(fields).flatMap((value) => rowOf(value) ?? []);
  for (let kept = true; kept;) {
    kept = false;
    const named = [
      ...input.rows.filter((row) => !setAside.has(row)).map((row) => row.fields),
      ...input.updated
        .filter(({ recordId }) => !setAside.has(rowOf(recordId) as RehearsedRow))
        .map((update) => update.fields),
    ].flatMap(namedBy);
    for (const row of named) kept = setAside.delete(row) || kept;
  }
  const setAsideIds = new Set([...setAside.keys()].map((row) => row.placeholderId.slice(0, 15)));
  for (const id of setAsideIds) byId.delete(id);
  const taken = input.rows.filter((row) => !setAside.has(row));
  const takenObjects = new Set(taken.map((row) => row.objectApiName));

  // What the org writes itself with a record the class inserts: a contact's
  // relation with its own account, a task's or an event's with its who and its
  // what. Inserted as well, the first was refused as a duplicate, and the
  // whole method with it.
  const oneRow = (a: unknown, b: unknown): boolean => {
    const row = rowOf(a);
    return row !== undefined && row === rowOf(b);
  };
  const madeByTheOrg = new Set(
    taken.filter(({ objectApiName, fields }) => {
      if (objectApiName === ACCOUNT_CONTACT_RELATION) {
        return oneRow(fields['AccountId'], rowOf(fields['ContactId'])?.fields['AccountId']);
      }
      const activityField = ACTIVITY_OF_RELATION[objectApiName];
      const activity = activityField === undefined ? undefined : rowOf(fields[activityField]);
      return ['WhoId', 'WhatId'].some((of) => oneRow(fields['RelationId'], activity?.fields[of]));
    }),
  );
  for (const row of madeByTheOrg) byId.delete(row.placeholderId.slice(0, 15));

  // The members of a team, once the user who runs the test stands for each:
  // the org keeps one per user and per record, and gives the first again for
  // the second, so the records counted would be fewer than those written. An
  // object of the org's own holds to no such rule, and keeps all of its records.
  const repeated = new Set<RehearsedRow>();
  const members = new Map<string, RehearsedRow>();
  for (const row of taken) {
    if (row.objectApiName.endsWith('__c') || madeByTheOrg.has(row)) continue;
    let ofTheTester = false;
    const under = [row.objectApiName];
    for (const [field, value] of Object.entries(row.fields)) {
      const f = factsOf(row.objectApiName, field);
      if (typeof value !== 'string' || value === '' || f?.isReference !== true) continue;
      const parent = rowOf(value) ?? input.personContactOf?.(value);
      if (!parent && givenTheTester(field, f)) ofTheTester = true;
      else under.push(`${field}=${parent ? parent.seq : value}`);
    }
    if (!ofTheTester) continue;
    const key = under.sort().join(' ');
    const first = members.get(key);
    if (first) {
      repeated.add(row);
      byId.set(row.placeholderId.slice(0, 15), first);
    } else members.set(key, row);
  }
  const rows = taken.filter((row) => !repeated.has(row) && !madeByTheOrg.has(row));
  const notCreated = [...(input.notCreated ?? [])];
  for (const [{ objectApiName }, names] of setAside) {
    const said = notCreated.find(
      (o) => o.objectApiName === objectApiName && o.why === 'setupRecord' && o.names === names,
    );
    if (said) said.records = (said.records ?? 0) + 1;
    else notCreated.push({ objectApiName, records: 1, why: 'setupRecord', names });
  }
  for (const { objectApiName } of repeated) {
    const said = notCreated.find((o) => o.objectApiName === objectApiName && o.why === 'sameUser');
    if (said) said.records = (said.records ?? 0) + 1;
    else notCreated.push({ objectApiName, records: 1, why: 'sameUser' });
  }

  const recordTypes = new Map(input.recordTypes.map((type) => [type.id.slice(0, 15), type]));
  const standardPricebook = input.standardPricebookId?.slice(0, 15);

  // Variables: the object's name and a number, `account1`, unique per object.
  const bases = new Map<string, string>();
  const counts = new Map<string, number>();
  const varOf = new Map<number, string>();
  for (const row of rows) {
    let base = bases.get(row.objectApiName);
    if (base === undefined) {
      const name = baseNameOf(row.objectApiName);
      // `product2_1`: run together, the first of Product2 and the 21st of a
      // Product object would share a name.
      base = `${name.charAt(0).toLowerCase()}${name.slice(1)}${/\d$/.test(name) ? '_' : ''}`;
      if ([...bases.values()].includes(base)) base = `${base}${bases.size + 1}x`;
      bases.set(row.objectApiName, base);
    }
    const n = (counts.get(row.objectApiName) ?? 0) + 1;
    counts.set(row.objectApiName, n);
    varOf.set(row.seq, `${base}${n}`);
  }

  const { personal } = input;
  /** Whether the clone wrote a value of its own in the field. */
  const madeUp = (objectApiName: string, f: ApexFieldFacts | undefined): boolean =>
    f !== undefined && input.anonymized?.get(objectApiName)?.has(f.name) === true;
  /** A text of one line: the org's own, or a fixed one when it holds a personal value or an Id. */
  const oneLineText = (
    row: RehearsedRow,
    f: ApexFieldFacts | undefined,
    value: string,
  ): Written => {
    const fixed = (text: string): Written => ({
      expr: apexString(f?.length && f.length > 0 ? text.slice(0, f.length) : text),
      text: 'fixed',
    });
    const type = f?.type ?? '';
    if (type === 'url') return fixed(APEX_URL_LITERAL);
    // Encrypted at rest, or masked to whoever read it: not for a repository.
    if (type === 'encryptedstring') return fixed(APEX_TEXT_LITERAL);
    const own = !madeUp(row.objectApiName, f);
    const read = own && f ? input.readOf?.(row, f.name) : undefined;
    const held = typeof read === 'string' && read !== value && personal.foundIn(read);
    if (!held && !personal.foundIn(value) && !holdsOrgId(value)) {
      return { expr: apexString(value), ...(own ? { text: 'asRead' as const } : {}) };
    }
    const name = varOf.get(row.seq) ?? '';
    if (type === 'email') return fixed(`${name}@example.invalid`);
    if (type === 'phone' && !isRequired(f)) return { leftOut: 'personal', required: false };
    // One text for every record would be a duplicate in a field held unique.
    return fixed(f?.unique === true || f?.externalId === true ? name : APEX_TEXT_LITERAL);
  };

  /** The variable each packaged record type is read into, by its id, and the line that reads it. */
  const packagedTypes = new Map<string, { name: string; line: string }>();
  // Apex's map by DeveloperName holds one record type a name, a package's or
  // the org's own: the RecordType table, which a test reads, tells them apart.
  // No record's variable ends in a letter, so none is named as these are.
  const packagedTypeOf = (type: NamespacedRecordType, objectApiName: string): string => {
    const kept = packagedTypes.get(type.id);
    if (kept) return kept.name;
    const name = `recordType${packagedTypes.size + 1}Id`;
    const line =
      `Id ${name} = [SELECT Id FROM RecordType WHERE ` +
      `SobjectType = ${apexString(type.sobjectType ?? objectApiName)} ` +
      `AND DeveloperName = ${apexString(type.developerName)} ` +
      `AND NamespacePrefix = ${apexString(type.namespacePrefix ?? '')}].Id;`;
    packagedTypes.set(type.id, { name, line });
    return name;
  };

  const written = (row: RehearsedRow, field: string, value: unknown): Written => {
    const { objectApiName } = row;
    if (value === null || value === undefined || field === 'Id' || field === 'attributes') {
      return { skip: true };
    }
    if (RECORD_STAMPS.has(field)) return { skip: true };
    const f = factsOf(objectApiName, field);
    const type = f?.type ?? '';
    // A field the describe does not give, holding an id, is taken for a lookup:
    // written as a text, it would name a record no test sees.
    const reference =
      f?.isReference === true ||
      type === 'reference' ||
      (f === undefined && typeof value === 'string' && ID_RE.test(value) && /Id$/.test(field));
    const named = rowOf(value);
    if (named) return { expr: `${varOf.get(named.seq)}.Id`, after: named };
    const account = input.personContactOf?.(value);
    if (account) {
      return {
        expr: `[SELECT PersonContactId FROM Account WHERE Id = :${varOf.get(account.seq)}.Id].PersonContactId`,
        after: account,
      };
    }
    if (field === 'RecordTypeId' || (f?.referenceTo ?? []).includes('RecordType')) {
      if (typeof value === 'string' && MASTER_RECORD_TYPE.test(value)) return { skip: true };
      const recordType =
        typeof value === 'string' ? recordTypes.get(value.slice(0, 15)) : undefined;
      if (!recordType) return { leftOut: 'recordType', required: false };
      if (recordType.namespacePrefix) return { expr: packagedTypeOf(recordType, objectApiName) };
      return {
        expr:
          `Schema.SObjectType.${objectApiName}.getRecordTypeInfosByDeveloperName()` +
          `.get(${apexString(recordType.developerName)}).getRecordTypeId()`,
      };
    }
    if (reference) {
      if (typeof value === 'string' && value.slice(0, 15) === standardPricebook) {
        return { expr: 'Test.getStandardPricebookId()' };
      }
      if (namesAUser(field, f)) {
        return givenTheTester(field, f)
          ? { expr: 'UserInfo.getUserId()' }
          : { leftOut: 'user', required: false };
      }
      return { leftOut: 'orgRecord', required: isRequired(f) };
    }
    if (NOT_WRITTEN_TYPES.has(type)) return { leftOut: 'notWritten', required: false };
    if (type === 'textarea') {
      const max = f?.length && f.length > 0 ? f.length : APEX_TEXT_LITERAL.length;
      return { expr: apexString(APEX_TEXT_LITERAL.slice(0, max)), text: 'fixed' };
    }
    /** A value of a type of its own: the clone's, or the org's, which the header names. */
    const typed = (expr: string | undefined): Written => {
      if (expr === undefined) return { leftOut: 'notWritten', required: false };
      return madeUp(objectApiName, f) ? { expr } : { expr, text: 'valueAsRead' };
    };
    if (type === 'boolean' || typeof value === 'boolean') {
      return typed(value === true || value === 'true' ? 'true' : 'false');
    }
    const number = ['int', 'long', 'double', 'currency', 'percent'].includes(type);
    if (number || typeof value === 'number') {
      const numberType = number ? type : 'double';
      // The mobile of a contact, or their birthdate, kept as a number.
      if (personal.inNumber(value)) {
        if (!isRequired(f)) return { leftOut: 'personal', required: false };
        const fixed = f?.unique === true || f?.externalId === true ? row.seq + 1 : 0;
        return { expr: apexNumber(fixed, numberType) ?? '0', text: 'fixed' };
      }
      return typed(apexNumber(value, numberType));
    }
    // The day a contact was born, held by a field no rule names.
    if (type === 'date' || type === 'datetime' || type === 'time') {
      if (type !== 'time' && daysOf(value, type).some((day) => personal.is(day))) {
        if (!isRequired(f)) return { leftOut: 'personal', required: false };
        return type === 'date'
          ? { expr: 'Date.newInstance(2000, 1, 1)', text: 'fixed' }
          : { expr: 'DateTime.newInstanceGmt(2000, 1, 1, 0, 0, 0)', text: 'fixed' };
      }
      return typed(apexDateOrTime(value, type));
    }
    if (typeof value !== 'string') return { leftOut: 'notWritten', required: false };
    if (type === 'picklist' || type === 'multipicklist') {
      if (!personal.foundIn(value)) return typed(apexString(value));
      // The org takes none but the words of its list: one the record cannot go
      // without stays, and is named to be read.
      if (!isRequired(f)) return { leftOut: 'personal', required: false };
      return { expr: apexString(value), text: 'valueAsRead' };
    }
    // The Id of a record kept as a text: no test sees the record, and it is the org's.
    if (
      canonicalRecordId(value) !== undefined &&
      (value.length === 18 || input.keyPrefixes?.has(value.slice(0, 3)) === true)
    ) {
      return { leftOut: 'orgRecord', required: isRequired(f) };
    }
    return oneLineText(row, f, value);
  };

  const leftOut = new Map<string, ApexLeftOut>();
  const leave = (objectApiName: string, field: string, why: ApexLeftOutWhy): void => {
    const key = `${objectApiName}.${field}.${why}`;
    const kept = leftOut.get(key);
    if (kept) kept.records++;
    else leftOut.set(key, { objectApiName, field, records: 1, why });
  };
  // A quote put in sync makes its lines the products of its opportunity: set
  // once those the class inserts are in, it took them all away. A run sets it
  // before them (`SyncedQuoteLines.ts`), and the org then writes the quote's
  // lines, which a class that inserts its own would hold twice.
  const withProducts = new Set(
    rows
      .filter((row) => row.objectApiName === OPPORTUNITY_LINE_OBJECT)
      .map((row) => rowOf(row.fields['OpportunityId'])),
  );
  const replacesProducts = (row: RehearsedRow, field: string): boolean =>
    row.objectApiName === OPPORTUNITY_OBJECT &&
    field === SYNCED_QUOTE_FIELD &&
    withProducts.has(row);
  const required = new Set<string>();
  const texts = new Set<string>();
  const asRead = new Set<string>();
  const valuesAsRead = new Set<string>();
  const saidIn = { fixed: texts, asRead, valueAsRead: valuesAsRead };
  const noteText = (objectApiName: string, field: string, text?: ValueFrom): void => {
    if (text !== undefined) saidIn[text].add(`${objectApiName}.${field}`);
  };
  for (const { objectApiName, field, why } of input.leftOutOfRows ?? []) {
    // Of rows left aside, which the class says it does not create.
    if (setAside.size > 0 && !takenObjects.has(objectApiName)) continue;
    if (why === 'orgRecord' && isRequired(factsOf(objectApiName, field))) {
      required.add(`${objectApiName}.${field}`);
    }
    leave(objectApiName, field, why);
  }
  /** What is set once every record exists, by record, in the order first set. */
  const later = new Map<number, { row: RehearsedRow; sets: Array<[string, string]> }>();
  const setLater = (row: RehearsedRow, field: string, expr: string): void => {
    const entry = later.get(row.seq) ?? { row, sets: [] };
    entry.sets = [...entry.sets.filter(([name]) => name !== field), [field, expr]];
    later.set(row.seq, entry);
  };

  // Each record's fields; a value naming a record created after it, set once all exist.
  const assignments = new Map<number, Array<[string, string]>>();
  /** The records each record's fields name, which must be inserted before it. */
  const namesOf = new Map<number, Set<number>>();
  for (const row of rows) {
    const sets: Array<[string, string]> = [];
    const names = new Set<number>();
    for (const [field, value] of Object.entries(row.fields)) {
      const out: Written = replacesProducts(row, field)
        ? { leftOut: 'quoteSync', required: false }
        : written(row, field, value);
      if ('skip' in out) continue;
      if ('leftOut' in out) {
        if (out.required) required.add(`${row.objectApiName}.${field}`);
        leave(row.objectApiName, field, out.leftOut);
        continue;
      }
      noteText(row.objectApiName, field, out.text);
      if (out.after && out.after.seq >= row.seq) {
        setLater(row, field, out.expr);
        continue;
      }
      if (out.after) names.add(out.after.seq);
      sets.push([field, out.expr]);
    }
    assignments.set(row.seq, sets);
    namesOf.set(row.seq, names);
  }
  for (const update of input.updated) {
    if (setAsideIds.has(update.recordId.slice(0, 15))) continue;
    const row = rowOf(update.recordId);
    if (row && row.placeholderId.slice(0, 15) !== update.recordId.slice(0, 15)) continue;
    if (!row) {
      for (const field of Object.keys(update.fields)) {
        leave(update.objectApiName, field, 'orgRecordUpdate');
      }
      continue;
    }
    for (const [field, value] of Object.entries(update.fields)) {
      const out: Written = replacesProducts(row, field)
        ? { leftOut: 'quoteSync', required: false }
        : written(row, field, value);
      if ('skip' in out) continue;
      if ('leftOut' in out) {
        leave(row.objectApiName, field, out.leftOut);
        continue;
      }
      noteText(row.objectApiName, field, out.text);
      setLater(row, field, out.expr);
    }
  }
  if (required.size > 0) {
    return requiredRecordRefusal([...required].sort(), (name) => {
      const dot = name.indexOf('.');
      return neverCreatedObjectOf(factsOf(name.slice(0, dot), name.slice(dot + 1)));
    });
  }

  // Inserts: the rows in order, those of one object together until one names
  // a record of the group, which must exist first. A price of a book of its own
  // needs the standard price of its product there as well.
  const inStandardBook = (row: RehearsedRow): boolean => {
    const book = row.fields['Pricebook2Id'];
    return (
      row.objectApiName === 'PricebookEntry' &&
      typeof book === 'string' &&
      book.slice(0, 15) === standardPricebook
    );
  };
  const groups: RehearsedRow[][] = [];
  for (const row of rows) {
    const group = groups[groups.length - 1];
    const named = namesOf.get(row.seq) ?? new Set<number>();
    const namesTheGroup = group?.some((member) => named.has(member.seq)) === true;
    const together =
      group !== undefined &&
      group[0].objectApiName === row.objectApiName &&
      inStandardBook(group[0]) === inStandardBook(row) &&
      !namesTheGroup;
    if (together) group.push(row);
    else groups.push([row]);
  }
  const body: string[] = [];
  if (packagedTypes.size > 0) {
    body.push("// The record types a package brings, told by its namespace from the org's own.");
    for (const { line } of packagedTypes.values()) body.push(line);
    body.push('');
  }
  for (const group of groups) {
    const type = group[0].objectApiName;
    for (const row of group) {
      const sets = assignments.get(row.seq) ?? [];
      const name = varOf.get(row.seq) ?? '';
      if (sets.length === 0) {
        body.push(`${type} ${name} = new ${type}();`);
        continue;
      }
      body.push(`${type} ${name} = new ${type}(`);
      sets.forEach(([field, expr], i) => {
        body.push(`    ${field} = ${expr}${i < sets.length - 1 ? ',' : ''}`);
      });
      body.push(');');
    }
    const names = group.map((row) => varOf.get(row.seq) ?? '');
    body.push(
      names.length === 1
        ? `insert ${names[0]};`
        : `insert new List<${type}>{ ${names.join(', ')} };`,
    );
    body.push('');
  }
  if (later.size > 0) {
    body.push('// Set once every record exists: lookups between them, values given back.');
    const byObject = new Map<string, string[]>();
    for (const { row, sets } of later.values()) {
      const name = varOf.get(row.seq) ?? '';
      for (const [field, expr] of sets) body.push(`${name}.${field} = ${expr};`);
      byObject.set(row.objectApiName, [...(byObject.get(row.objectApiName) ?? []), name]);
    }
    for (const [type, names] of byObject) {
      body.push(
        names.length === 1
          ? `update ${names[0]};`
          : `update new List<${type}>{ ${names.join(', ')} };`,
      );
    }
    body.push('');
  }
  while (body[body.length - 1] === '') body.pop();

  const objects = [...counts].map(([objectApiName, records]) => ({ objectApiName, records }));
  const left = [...leftOut.values()].sort(
    (a, b) => a.objectApiName.localeCompare(b.objectApiName) || a.field.localeCompare(b.field),
  );
  const cls = [
    ...headerOf(input, objects, countedByObject(madeByTheOrg), left, notCreated, {
      fixed: [...texts].sort(),
      asRead: [...asRead].sort(),
      valuesAsRead: [...valuesAsRead].sort(),
      keys: keysOf(rows, factsOf, texts),
    }),
    '@IsTest',
    `global class ${className} {`,
    '    @TestSetup',
    '    static void createRecords() {',
    ...body.map((line) => (line === '' ? '' : `        ${line}`)),
    '    }',
    '',
    '    @IsTest',
    '    static void createsTheRecords() {',
    ...objects.map(
      ({ objectApiName, records }) =>
        `        System.assert([SELECT COUNT() FROM ${objectApiName}] >= ${records}, ` +
        `${apexString(`The setup creates ${records} ${objectApiName} record(s).`)});`,
    ),
    '    }',
    '}',
    '',
  ].join('\n');
  const meta = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">',
    `    <apiVersion>${input.apiVersion}</apiVersion>`,
    '    <status>Active</status>',
    '</ApexClass>',
    '',
  ].join('\n');
  return {
    ok: true,
    className,
    cls,
    meta,
    objects,
    leftOut: left,
    textsReplaced: [...texts].sort(),
    textsAsRead: [...asRead].sort(),
    valuesAsRead: [...valuesAsRead].sort(),
    judgedByName: [...(input.judgedByName ?? [])],
    notCreated,
    moreObjects: input.stoppedAtObjects !== undefined,
    updates: later.size,
  };
}

/**
 * Why no class is written over fields that must name a record it does not
 * create, and what to do: a deeper clone creates a record of the org's data,
 * and never one of its setup or its hours.
 *
 * @param fields - The fields, as `Object.Field`.
 * @param neverCreated - The object a field must name a record of, when no clone creates one.
 */
function requiredRecordRefusal(
  fields: readonly string[],
  neverCreated: (field: string) => string | undefined,
): ApexTestClassRefused {
  const never = fields.filter((field) => neverCreated(field) !== undefined);
  const others = fields.filter((field) => neverCreated(field) === undefined);
  const objects = [...new Set(never.flatMap((field) => neverCreated(field) ?? []))];
  const said = [
    ...(others.length > 0
      ? [
          `${others.join(', ')} must name a record, and the one ` +
            `${others.length === 1 ? 'it names' : 'they name'} is not created by the class: the ` +
            "org already holds it, and a test does not see the org's records. Start from that " +
            'record instead, or choose the depth Deep.',
        ]
      : []),
    ...(never.length > 0
      ? [
          `${never.join(', ')} must name a record of ${objects.join(', ')}, which no clone ` +
            "creates, whatever its depth, and a test does not see the org's own. Start from " +
            'another record, such as the one it belongs to, or choose the depth Direct when ' +
            'the one set is deeper.',
        ]
      : []),
  ];
  return {
    ok: false,
    code: 'APEX_REQUIRED_RECORD',
    message: `${said.join(' ')} No class was written.`,
    ...(others.length === 0 ? { noDepthHelps: true as const } : {}),
  };
}

/** Per object, the field a flow test finds its records by: a unique one, else its name or subject. */
function keysOf(
  rows: readonly RehearsedRow[],
  factsOf: (objectApiName: string, field: string) => ApexFieldFacts | undefined,
  fixed: ReadonlySet<string>,
): string[] {
  const keys = new Map<string, string>();
  for (const row of rows) {
    if (keys.has(row.objectApiName)) continue;
    const set = Object.keys(row.fields).filter((field) => {
      const value = row.fields[field];
      const facts = factsOf(row.objectApiName, field);
      const type = facts?.type ?? '';
      // One fixed text for every record finds none of them.
      if (fixed.has(`${row.objectApiName}.${field}`) && !facts?.unique && !facts?.externalId) {
        return false;
      }
      return (
        typeof value === 'string' && value !== '' && type !== 'textarea' && type !== 'reference'
      );
    });
    const unique = set.find((field) => {
      const f = factsOf(row.objectApiName, field);
      return f?.unique === true || f?.externalId === true;
    });
    const key = unique ?? ['Name', 'Subject', 'LastName', 'Title'].find((f) => set.includes(f));
    if (key) keys.set(row.objectApiName, `${row.objectApiName}.${key}`);
  }
  return [...keys.values()];
}

const WHY_WORDS: Record<ApexLeftOutWhy, string> = {
  user: 'the user who runs the test owns what it creates',
  orgRecord: 'names a record of the org the class does not create',
  recordType: 'a record type the class cannot name: the org default applies',
  notWritten: 'a value of a type the class does not write',
  personal: 'personal data',
  notCarried: 'set by the platform, or not taken on a new record',
  orgRecordUpdate: 'an update of a record the org already holds',
  quoteSync: 'a quote put in sync replaces the products of its opportunity',
};

/** How many of `rows` each object has, in the order first met. */
function countedByObject(
  rows: Iterable<RehearsedRow>,
): Array<{ objectApiName: string; records: number }> {
  const counts = new Map<string, number>();
  for (const { objectApiName } of rows) {
    counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + 1);
  }
  return [...counts].map(([objectApiName, records]) => ({ objectApiName, records }));
}

/** The line that names records the class does not create, with why. */
function notCreatedLine({ objectApiName, records, why, most, names }: ApexNotCreated): string {
  const which = records === undefined ? objectApiName : `${records} ${objectApiName}`;
  switch (why) {
    case 'heldBack':
      return `// Not created: ${which}, which the clone holds back.`;
    case 'notRead':
      return `// Not created: ${which}, not read, or not taken by the org.`;
    case 'sameUser':
      return (
        `// Not created: ${which}, which names another user: the one who runs the test stands ` +
        'for every user.'
      );
    case 'setupRecord':
      return `// Not created: ${which}: each must name a ${names} of the org's setup, which no class creates.`;
    case 'capped':
      return (
        `// Not all created: ${which}, read up to the ${most} record(s) asked for of each ` +
        'object.'
      );
    case 'truncated':
      return `// Not all created: ${which}, whose read stopped before its last record.`;
  }
}

/** The comment at the top of the class: what it creates, how to find it, what it leaves out. */
function headerOf(
  { className, stoppedAtObjects, judgedByName = [] }: ApexTestClassInput,
  objects: ReadonlyArray<{ objectApiName: string; records: number }>,
  madeByTheOrg: ReadonlyArray<{ objectApiName: string; records: number }>,
  leftOut: readonly ApexLeftOut[],
  notCreated: readonly ApexNotCreated[],
  texts: Record<'fixed' | 'asRead' | 'valuesAsRead' | 'keys', readonly string[]>,
): string[] {
  const lines = [
    '// Test data made by SandForge from one record of an org, anonymized: every field told as',
    '// personal holds a made-up value or none, every text area a fixed text. A test sees none of',
    "// the org's records: this class creates its own in @TestSetup, and every test method of the",
    '// class reads them.',
    '//',
    `// Creates: ${objects.map((o) => `${o.records} ${o.objectApiName}`).join(', ')}.`,
  ];
  if (texts.keys.length > 0) lines.push(`// Find them by: ${texts.keys.join(', ')}.`);
  if (madeByTheOrg.length > 0) {
    const made = madeByTheOrg.map((o) => `${o.records} ${o.objectApiName}`).join(', ');
    lines.push(
      `// Made by the org with them, so not inserted, nor given values of their own: ${made}.`,
    );
  }
  lines.push(...notCreated.map(notCreatedLine));
  if (stoppedAtObjects !== undefined) {
    lines.push(
      `// The clone stopped at ${stoppedAtObjects} objects, others related to them still to look at: their`,
      '// records may be missing, and are not named here.',
    );
  }
  if (leftOut.length > 0) {
    lines.push('// Left out:');
    for (const left of leftOut) {
      lines.push(
        `//   ${left.objectApiName}.${left.field} (${left.records} record(s)): ${WHY_WORDS[left.why]}.`,
      );
    }
  }
  if (texts.fixed.length > 0) lines.push(`// Fixed value in place of: ${texts.fixed.join(', ')}.`);
  if (texts.asRead.length > 0) {
    lines.push(
      `// As the org holds them: ${texts.asRead.join(', ')}.`,
      '// The names, addresses, emails and phones of the records read were looked for in them, and a',
      '// text one was found in was replaced. One written another way, or of anyone else, stays: read',
      '// these fields before you commit the class.',
    );
  }
  if (texts.valuesAsRead.length > 0) {
    lines.push('// Picklists, numbers, dates, times and checkboxes as the org holds them:');
    for (const { objectApiName } of objects) {
      const own = texts.valuesAsRead.filter((name) => name.startsWith(`${objectApiName}.`));
      if (own.length > 0) lines.push(`//   ${own.join(', ')}`);
    }
    lines.push(
      '// Nothing told these fields as personal, and one may still be: a diagnosis, a salary, a sick',
      '// leave. A picklist the record cannot go without keeps its value, even one that holds a name',
      '// of the records read. Read them too before you commit the class.',
    );
  }
  if (judgedByName.length > 0) {
    lines.push(
      `// Personal fields told by their names alone: ${judgedByName.join(', ')}.`,
      '// How the org classifies the fields of these objects was not read: read every value of',
      '// theirs before you commit the class.',
    );
  }
  lines.push(
    '//',
    '// Check it in the org, nothing saved, from the project that holds it:',
    `//   ${apexCheckLine(className, '<alias>')}`,
    '',
  );
  return lines;
}

/** The line that checks a class in an org, its test run, nothing saved. */
export function apexCheckLine(className: string, org: string): string {
  return (
    `sf project deploy start --dry-run --metadata ApexClass:${className} ` +
    `--test-level RunSpecifiedTests --tests ${className} --target-org ${org}`
  );
}
