/**
 * What a real org refuses, from its describes: one table of facts the fake
 * orgs of the tests consult, rather than each knowing its own part of
 * Salesforce.
 *
 * The fake orgs were written by hand and accepted what Salesforce refuses
 * unless a test said otherwise. A file link keeps no creator and no creation
 * date: one fake knew it, the read after a run's test did not, and the line
 * that says the target's automation made nothing could never be printed on a
 * real org. A feed item keeps no last modifier: a read that asked for it
 * passed every test and fell back, live, to a stamp that kept 404
 * opportunities a removal had to give back.
 *
 * `describes/` holds the describes of the standard objects the modules read
 * and write, captured once by `scripts/capture-describes.mjs` from a scratch
 * org with person accounts and multiple currencies, at the API version its
 * `index.json` names; an object that org did not have is listed there as
 * absent. Each keeps its standard fields only, as its type followed by the
 * flags it holds (`create`, `update`, `filter`, `group`, `sort`). From them a
 * read or a write is refused as the org refuses it:
 *
 * - a standard column the object does not have, `INVALID_FIELD`, in any
 *   clause of a read and in a write;
 * - a field the org will not filter, sort or group by, in that clause;
 * - a field it will not let a user set at an insert, or change at an update,
 *   `INVALID_FIELD_FOR_INSERT_UPDATE`, every such field of the record named.
 *
 * It judges no custom field (a name with `__`), no relationship path and no
 * object the catalogue does not hold: a fake org's custom objects and fields
 * are the test's to say.
 *
 * The catalogue is one org's configuration, not what every org has: a column
 * another configuration adds is missing from it, and a flag is that of the
 * user who captured it. So what comes with a configuration is not judged as
 * that org answered it:
 *
 * - the fields of an org function are switches ({@link OrgFunctions}): person
 *   accounts, multiple currencies and state and country picklists on unless
 *   told, since an org that has them refuses less; the audit fields a user may
 *   set at an insert off, since most users may not. The state and country
 *   codes are not in the catalogue, whose org had no such picklists: a code is
 *   read as its text field is written, wherever the object holds the text;
 * - a configuration column the catalogue's object lacks is not judged at all
 *   ({@link CONFIGURATION_COLUMNS}): a record type on an object that org gave
 *   none, a territory, a partner account, the counts of shared activities, and
 *   a permission column of a license or feature that org did not have
 *   ({@link PERMISSION_OBJECTS}).
 *
 * A fake org consults it in one of two modes. In `refuse`, the mode of every
 * fake org unless a test, or `SANDFORGE_DESCRIBES_MODE` for a whole run, says
 * otherwise ({@link realDescribesMode}), it answers the org's refusal, and
 * describes an object it gives default columns with those the real one keeps
 * ({@link realColumns}): a module that decides from a describe — no creator,
 * no read by creator — decides as on a real org. In `survey`, it answers all
 * the same and counts what the org would have refused, against the test file
 * it served (`surveyed`), and, when `SANDFORGE_DESCRIBES_SURVEY` names a
 * file, adds a line there for each: what a run of many test files reads to
 * say, by file, how many refusals each would meet, once a fake org starts to
 * consult the catalogue. A fake consults it once its own refusals are passed, just
 * before it would read or write, so what the survey counts is what the fake
 * accepted and the org would not, and a refusal a test told the fake to answer
 * is the one it answers.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { expect } from 'vitest';

/** A flag of a field, as the catalogue words its describe's key. */
export type RealFieldFlag = 'create' | 'update' | 'filter' | 'group' | 'sort';

/** An object of the catalogue: what a user may do with its records, and its standard fields. */
export interface RealDescribe {
  readonly name: string;
  readonly can: readonly string[];
  /** By field name: its type, then the flags it holds. */
  readonly fields: Readonly<Record<string, readonly string[]>>;
}

/** The org functions some standard fields, or their flags, come with. */
export interface OrgFunctions {
  readonly personAccounts: boolean;
  readonly multiCurrency: boolean;
  readonly stateAndCountryPicklists: boolean;
  /**
   * Whether the user may set a record's creator, last modifier and their
   * dates at its insert: the org's setting to let them, and the user's Set
   * Audit Fields upon Record Creation. Never at an update. Both orgs' flags
   * are what Forge reads before it copies audit dates (`auditDatesCopied`).
   */
  readonly auditFieldsOnInsert: boolean;
}

/**
 * The functions of an org unless a test says otherwise: those whose fields an
 * org without them refuses on, and the audit fields off, which the user who
 * captured the catalogue could not set and most users cannot.
 */
const DEFAULT_FUNCTIONS: OrgFunctions = {
  personAccounts: true,
  multiCurrency: true,
  stateAndCountryPicklists: true,
  auditFieldsOnInsert: false,
};

/** The fields a user who may set audit fields sets at an insert. */
const AUDIT_FIELDS: ReadonlySet<string> = new Set([
  'createddate',
  'createdbyid',
  'lastmodifieddate',
  'lastmodifiedbyid',
]);

/**
 * The columns a configuration adds to an object, by object (`*` for every
 * object), which the catalogue does not judge where its own object lacks
 * them. Its org had record types on Account and Opportunity alone, no
 * territories, no partner or customer portal and no shared activities, so the
 * catalogue refused `RecordTypeId` on Contact, Case, Lead, Task and Campaign,
 * `Opportunity.Territory2Id`, `Account.IsPartner` and `Task.WhoCount`, which
 * an org with those has; the rest of each list comes with the same function.
 * A Developer Edition compared on 2026-12-06 added the columns of its own
 * functions: the source of a case, the service appointment of an event, the
 * routing of a queue, priority records, product classes. The relations of an
 * event come with shared activities as its counts do, and the classification
 * of a product and the selling model of a price or a quote line with the
 * product catalog of Revenue Cloud, which none of the orgs read had: those
 * are named here from Salesforce's documentation.
 */
export const CONFIGURATION_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  '*': ['RecordTypeId'],
  Account: ['IsPartner', 'IsCustomerPortal'],
  Case: ['SourceId'],
  Contact: ['IsPriorityRecord'],
  Event: ['WhoCount', 'WhatCount', 'ServiceAppointmentId'],
  EventRelation: ['IsParent', 'IsWhat', 'IsInvitee'],
  Group: ['QueueRoutingConfigId'],
  Lead: ['PartnerAccountId', 'IsPriorityRecord'],
  Opportunity: ['Territory2Id', 'IsExcludedFromTerritory2Filter', 'PartnerAccountId'],
  PricebookEntry: ['ProductSellingModelId'],
  Product2: ['ProductClass', 'Type', 'BasedOnId'],
  QuoteLineItem: ['ProductSellingModelId'],
  Task: ['WhoCount', 'WhatCount'],
};

/**
 * The objects whose `Permissions…` columns are those of the org's licenses and
 * features: the same Developer Edition had some three hundred the catalogue's
 * org did not, and lacked some thirty it had. One the catalogue lacks there is
 * not judged.
 */
const PERMISSION_OBJECTS: ReadonlySet<string> = new Set([
  'permissionset',
  'profile',
  'userpermissionaccess',
]);

/** What a fake org does with what the org would refuse. */
export type RealDescribesMode = 'survey' | 'refuse';

/** The mode of every fake org unless a test, or {@link MODE_VARIABLE}, tells it otherwise. */
export const REAL_DESCRIBES_MODE: RealDescribesMode = 'refuse';

/**
 * The variable that puts every fake org of a run in a mode, `survey` or
 * `refuse`, but those a test tells otherwise: a run told to survey counts, on
 * every test file, what a fake org would refuse.
 */
export const MODE_VARIABLE = 'SANDFORGE_DESCRIBES_MODE';

/**
 * The mode a fake org told `options` answers in: the test's word, else the
 * run's ({@link MODE_VARIABLE}), else {@link REAL_DESCRIBES_MODE}. Every fake
 * reads it here, for what it refuses as for what it describes.
 *
 * @throws Error when the variable names another mode: a run meant to refuse
 *   must not survey unseen.
 */
export function realDescribesMode(options: RealDescribesOptions): RealDescribesMode {
  if (options.mode) return options.mode;
  const run = process.env[MODE_VARIABLE];
  if (run === undefined || run === '') return REAL_DESCRIBES_MODE;
  if (run === 'survey' || run === 'refuse') return run;
  throw new Error(`${MODE_VARIABLE} must be survey or refuse, not '${run}'`);
}

/** How a fake org consults the catalogue. */
export interface RealDescribesOptions {
  readonly mode?: RealDescribesMode;
  readonly functions?: Partial<OrgFunctions>;
}

/** Where a field meets the org: a clause of a read, or a write. */
export type RealClause = 'select' | 'where' | 'orderBy' | 'groupBy' | 'create' | 'update';

/** What a read names, clause by clause. */
export interface RealRead {
  readonly object: string;
  readonly select: readonly string[];
  readonly where?: readonly string[];
  readonly orderBy?: readonly string[];
  readonly groupBy?: readonly string[];
}

/** A refusal the org would answer, in its words. */
export interface RealRefusal {
  readonly object: string;
  readonly fields: readonly string[];
  readonly meets: RealClause;
  readonly errorCode: string;
  readonly message: string;
}

/** A refusal a fake org let pass, as the survey counts it. */
export interface SurveyedRefusal {
  /** The test file it served, from the package's folder, with `/`. */
  readonly testFile: string;
  /** The fake org that let it pass, as it names itself: `memory` for `memoryRemovalOrg.ts` and those built on it. */
  readonly fake: string;
  readonly object: string;
  readonly fields: readonly string[];
  readonly meets: RealClause;
  readonly errorCode: string;
  /**
   * Its fields are columns the fake gave the object by default, which its own
   * describe offered: told to refuse, it describes the object as the real one
   * is, and a module that reads the describe no longer asks for them.
   */
  readonly byDefault?: true;
}

/** Who asks, as the survey names it, and what it knows of the refusal's fields. */
export interface AskedBy {
  readonly fake: string;
  /** See {@link SurveyedRefusal.byDefault}. */
  readonly byDefault?: boolean;
}

/** The variable that names the file a survey adds its lines to. */
export const SURVEY_FILE_VARIABLE = 'SANDFORGE_DESCRIBES_SURVEY';

/** The most refusals {@link surveyed} keeps: a file of thousands of reads would hold them all. */
const SURVEY_KEPT = 1_000;

const CATALOGUE = join(__dirname, 'describes');
const PACKAGE = join(__dirname, '..', '..');

/** The catalogue's index: the objects it holds, and those its org did not have. */
interface CatalogueIndex {
  readonly objects: readonly string[];
}

/** A field as a check reads it: its name as described, its type and its flags. */
interface HeldField {
  readonly name: string;
  readonly type: string;
  readonly flags: ReadonlySet<string>;
}

/** An object as a check reads it: its describe and its fields by lower-cased name. */
interface HeldObject {
  readonly describe: RealDescribe;
  readonly fields: ReadonlyMap<string, HeldField>;
}

let index: ReadonlyMap<string, string> | undefined;
const held = new Map<string, HeldObject>();
const survey: SurveyedRefusal[] = [];

/** The objects of the catalogue, by lower-cased name. */
function objectNames(): ReadonlyMap<string, string> {
  if (!index) {
    const read = JSON.parse(readFileSync(join(CATALOGUE, 'index.json'), 'utf8')) as CatalogueIndex;
    index = new Map(read.objects.map((name) => [name.toLowerCase(), name]));
  }
  return index;
}

/** An object of the catalogue as a check reads it, or none. */
function heldObject(object: string): HeldObject | undefined {
  const name = objectNames().get(object.toLowerCase());
  if (name === undefined) return undefined;
  let found = held.get(name);
  if (!found) {
    const file = join(CATALOGUE, `${name}.json`);
    if (!existsSync(file)) return undefined;
    const describe = JSON.parse(readFileSync(file, 'utf8')) as RealDescribe;
    found = {
      describe,
      fields: new Map(
        Object.entries(describe.fields).map(([fieldName, [type, ...flags]]) => [
          fieldName.toLowerCase(),
          { name: fieldName, type, flags: new Set(flags) },
        ]),
      ),
    };
    held.set(name, found);
  }
  return found;
}

/** The describe of a standard object as a real org answered it, or none when the catalogue lacks it. */
export function realDescribe(object: string): RealDescribe | undefined {
  return heldObject(object)?.describe;
}

/** The fields of Account that come with person accounts beside those named `Person…`. */
const PERSON_ACCOUNT_FIELDS = new Set([
  'ispersonaccount',
  'firstname',
  'lastname',
  'middlename',
  'suffix',
  'salutation',
]);

/** The objects that come with multiple currencies. */
const CURRENCY_OBJECTS = new Set(['currencytype', 'datedconversionrate']);

/** The org function a standard field comes with, or none. */
function functionOf(object: string, field: string): keyof OrgFunctions | undefined {
  const lower = field.toLowerCase();
  const owner = object.toLowerCase();
  if (lower === 'currencyisocode') return 'multiCurrency';
  if (owner === 'user' && lower === 'defaultcurrencyisocode') return 'multiCurrency';
  if (owner === 'account' && (lower.startsWith('person') || PERSON_ACCOUNT_FIELDS.has(lower))) {
    return 'personAccounts';
  }
  if (owner === 'contact' && lower === 'ispersonaccount') return 'personAccounts';
  if (owner === 'recordtype' && lower === 'ispersontype') return 'personAccounts';
  return undefined;
}

/**
 * A field of `found` as the org with `functions` holds it, or none: one of
 * its describe unless the function it comes with is off, an audit field
 * creatable where the user may set them, or a state or country code where
 * the object holds its text and the picklists are on.
 */
function fieldOf(found: HeldObject, field: string, functions: OrgFunctions): HeldField | undefined {
  const known = found.fields.get(field.toLowerCase());
  if (known) {
    const needs = functionOf(found.describe.name, known.name);
    if (needs !== undefined && !functions[needs]) return undefined;
    const audit = functions.auditFieldsOnInsert && AUDIT_FIELDS.has(known.name.toLowerCase());
    return audit ? { ...known, flags: new Set([...known.flags, 'create']) } : known;
  }
  const code = /^(.*(?:State|Country))Code$/i.exec(field);
  const text = code ? found.fields.get(code[1].toLowerCase()) : undefined;
  if (!text || !functions.stateAndCountryPicklists) return undefined;
  const needs = functionOf(found.describe.name, text.name);
  if (needs !== undefined && !functions[needs]) return undefined;
  const writes = [...text.flags].filter((flag) => flag === 'create' || flag === 'update');
  return {
    name: field,
    type: 'picklist',
    flags: new Set([...writes, 'filter', 'group', 'sort']),
  };
}

/** {@link CONFIGURATION_COLUMNS} by lower-cased object, each as lower-cased names. */
const CONFIGURED: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(CONFIGURATION_COLUMNS).map(([object, columns]) => [
    object.toLowerCase(),
    new Set(columns.map((column) => column.toLowerCase())),
  ]),
);

/**
 * Whether the catalogue judges `field` on `found`: a standard field, no path
 * or function, and not a configuration column the object lacks there.
 */
function judged(found: HeldObject, field: string): boolean {
  if (field.includes('__') || field.includes('.') || field.includes('(')) return false;
  const lower = field.toLowerCase();
  if (found.fields.has(lower)) return true;
  const owner = found.describe.name.toLowerCase();
  if (PERMISSION_OBJECTS.has(owner) && lower.startsWith('permissions')) return false;
  const configured = (object: string): boolean => CONFIGURED.get(object)?.has(lower) === true;
  return !configured('*') && !configured(owner);
}

/** The words of the org's refusal of a column an object does not have, in a read. */
function noSuchColumn(object: string, field: string): string {
  return (
    `No such column '${field}' on entity '${object}'. If you are attempting to use a custom ` +
    "field, be sure to append the '__c' after the custom field name. Please reference your " +
    'WSDL or the describe call for the appropriate names.'
  );
}

/**
 * The flag a clause of a read asks of a field, and the org's code and words
 * when it lacks it, as SF-C3-TARGET answered them on 2026-12-06: a filter is
 * an `INVALID_FIELD`, a sort or a grouping a `MALFORMED_QUERY`. The org puts
 * the query and the position of the field before these words.
 */
const CLAUSE_FLAGS: ReadonlyArray<{
  clause: 'where' | 'orderBy' | 'groupBy';
  flag: RealFieldFlag;
  errorCode: 'INVALID_FIELD' | 'MALFORMED_QUERY';
  words: (field: string) => string;
}> = [
  {
    clause: 'where',
    flag: 'filter',
    errorCode: 'INVALID_FIELD',
    words: (f) => `field '${f}' can not be filtered in a query call`,
  },
  {
    clause: 'orderBy',
    flag: 'sort',
    errorCode: 'MALFORMED_QUERY',
    words: (f) => `field '${f}' can not be sorted in a query call`,
  },
  {
    clause: 'groupBy',
    flag: 'group',
    errorCode: 'MALFORMED_QUERY',
    words: (f) => `field '${f}' can not be grouped in a query call`,
  },
];

/**
 * The org's refusal of a read, or none: the first it meets, as the org
 * answers one. See the module's comment for what it judges.
 */
export function readRefusal(
  read: RealRead,
  functions: Partial<OrgFunctions> = {},
): RealRefusal | undefined {
  const org = { ...DEFAULT_FUNCTIONS, ...functions };
  if (CURRENCY_OBJECTS.has(read.object.toLowerCase()) && !org.multiCurrency) {
    return {
      object: read.object,
      fields: [],
      meets: 'select',
      errorCode: 'INVALID_TYPE',
      message: `sObject type '${read.object}' is not supported.`,
    };
  }
  const found = heldObject(read.object);
  if (!found) return undefined;
  const clauses: Array<[RealClause, readonly string[]]> = [
    ['select', read.select],
    ['where', read.where ?? []],
    ['orderBy', read.orderBy ?? []],
    ['groupBy', read.groupBy ?? []],
  ];
  for (const [meets, fields] of clauses) {
    for (const field of fields.filter((one) => judged(found, one))) {
      const known = fieldOf(found, field, org);
      if (!known) {
        return {
          object: read.object,
          fields: [field],
          meets,
          errorCode: 'INVALID_FIELD',
          message: noSuchColumn(read.object, field),
        };
      }
      const asked = CLAUSE_FLAGS.find((one) => one.clause === meets);
      if (asked && !known.flags.has(asked.flag)) {
        return {
          object: read.object,
          fields: [field],
          meets,
          errorCode: asked.errorCode,
          message: asked.words(field),
        };
      }
    }
  }
  return undefined;
}

/**
 * The org's refusal of one record of an insert or an update, or none: a
 * column the object does not have first, then every field it will not let a
 * user write so, named together. An update's `Id`, a record's `attributes`
 * and a field whose value is `undefined`, which the JSON a write sends leaves
 * out, are not fields it writes.
 */
export function writeRefusal(
  object: string,
  kind: 'create' | 'update',
  record: Readonly<Record<string, unknown>>,
  functions: Partial<OrgFunctions> = {},
): RealRefusal | undefined {
  const found = heldObject(object);
  if (!found) return undefined;
  const org = { ...DEFAULT_FUNCTIONS, ...functions };
  const written = Object.keys(record).filter(
    (field) =>
      field !== 'attributes' &&
      !(kind === 'update' && field === 'Id') &&
      record[field] !== undefined &&
      judged(found, field),
  );
  const unknown = written.find((field) => !fieldOf(found, field, org));
  if (unknown !== undefined) {
    return {
      object,
      fields: [unknown],
      meets: kind,
      errorCode: 'INVALID_FIELD',
      message: `No such column '${unknown}' on sobject of type ${object}`,
    };
  }
  const flag: RealFieldFlag = kind;
  const readOnly = written.filter((field) => !fieldOf(found, field, org)?.flags.has(flag));
  if (readOnly.length === 0) return undefined;
  return {
    object,
    fields: readOnly,
    meets: kind,
    errorCode: 'INVALID_FIELD_FOR_INSERT_UPDATE',
    message:
      `Unable to create/update fields: ${readOnly.join(', ')}. Please check the security ` +
      'settings of this field and verify that it is read/write for your profile or permission set.',
  };
}

/**
 * Of `columns`, those the real object keeps, in their order: what a fake org
 * that gives every object the same columns describes an object with, once
 * told to answer as the org does. All of them for an object the catalogue
 * does not hold; a custom column always.
 */
export function realColumns(
  object: string,
  columns: readonly string[],
  functions: Partial<OrgFunctions> = {},
): string[] {
  const found = heldObject(object);
  if (!found) return [...columns];
  const org = { ...DEFAULT_FUNCTIONS, ...functions };
  return columns.filter(
    (column) => !judged(found, column) || fieldOf(found, column, org) !== undefined,
  );
}

/**
 * Whether the real org says a user may write `field` so — what its describe
 * calls `createable` or `updateable` —, or nothing of a field the catalogue
 * does not judge: what a fake org's describe says of a field a test gave it.
 */
export function realFieldTakes(
  object: string,
  field: string,
  kind: 'create' | 'update',
  functions: Partial<OrgFunctions> = {},
): boolean | undefined {
  const found = heldObject(object);
  if (!found || !judged(found, field)) return undefined;
  return fieldOf(found, field, { ...DEFAULT_FUNCTIONS, ...functions })?.flags.has(kind) === true;
}

/** The test file running now, from the package's folder, with `/`; `unknown` outside a test. */
function testFileNow(): string {
  const path = expect.getState().testPath;
  return path ? relative(PACKAGE, path).split(sep).join('/') : 'unknown';
}

/**
 * What a fake org does with `refusal` in `options`' mode
 * ({@link realDescribesMode}): in `refuse`, the
 * error to throw, as jsforce rejects with the org's — its code on `errorCode`
 * and `name`, and in `data`; in `survey`, nothing, once the refusal is
 * counted.
 */
export function asTheOrg(
  refusal: RealRefusal | undefined,
  options: RealDescribesOptions,
  asked: AskedBy,
): Error | undefined {
  if (!refusal) return undefined;
  if (realDescribesMode(options) === 'refuse') {
    const { errorCode, message } = refusal;
    return Object.assign(new Error(message), {
      name: errorCode,
      errorCode,
      data: { errorCode, message },
    });
  }
  const line: SurveyedRefusal = {
    testFile: testFileNow(),
    fake: asked.fake,
    object: refusal.object,
    fields: refusal.fields,
    meets: refusal.meets,
    errorCode: refusal.errorCode,
    ...(asked.byDefault === true ? { byDefault: true as const } : {}),
  };
  if (survey.length < SURVEY_KEPT) survey.push(line);
  const file = process.env[SURVEY_FILE_VARIABLE];
  if (file) appendFileSync(file, `${JSON.stringify(line)}\n`);
  return undefined;
}

/**
 * What a fake org answers for one record of a write, in `options`' mode: the
 * org's error for that record in `refuse`, as a REST collection names it;
 * nothing in `survey`, once counted, or when the org takes it.
 */
export function writeAsTheOrg(
  object: string,
  kind: 'create' | 'update',
  record: Readonly<Record<string, unknown>>,
  options: RealDescribesOptions,
  asked: AskedBy,
): { statusCode: string; message: string; fields: string[] } | undefined {
  const refusal = writeRefusal(object, kind, record, options.functions);
  if (!asTheOrg(refusal, options, asked) || !refusal) return undefined;
  return { statusCode: refusal.errorCode, message: refusal.message, fields: [...refusal.fields] };
}

/** The refusals the fake orgs let pass since {@link forgetSurvey}, in order, up to a thousand. */
export function surveyed(): readonly SurveyedRefusal[] {
  return [...survey];
}

/** Forget the refusals counted so far. */
export function forgetSurvey(): void {
  survey.length = 0;
}
