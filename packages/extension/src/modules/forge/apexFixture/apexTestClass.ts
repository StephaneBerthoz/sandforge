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
import type { NamespacedRecordType } from '../../../core/metadata/recordTypeNames.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import type { RehearsedRow, RehearsedUpdate } from '../rehearsal/RehearsalWriter.js';

/** The most records one class creates: past it, a smaller depth is the way. */
export const APEX_TEST_CLASS_MAX_ROWS = 200;

/** What every text area holds in the class, whatever the record held: free text is a person's story. */
export const APEX_TEXT_LITERAL = 'Text written for the test.';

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
}

/** Why a field of the rows is not in the class. */
export type ApexLeftOutWhy =
  /** An owner, a user, a queue: the user who runs the test owns what it creates. */
  | 'user'
  /** A record of the org the class does not create, which a test does not see. */
  | 'orgRecord'
  /** A record type the org does not name, or a package's, which the class cannot name. */
  | 'recordType'
  /** A file's content, or a value of a type a class does not write. */
  | 'notWritten'
  /** An update of a record the org already holds: the class creates its own. */
  | 'orgRecordUpdate';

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
  /** The text areas written with {@link APEX_TEXT_LITERAL}, as `Object.Field`. */
  textsReplaced: string[];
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
    | 'APEX_NOT_ANONYMIZED';
  message: string;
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

/** Types a class writes nothing of: a file's body, an address read whole, a value of no shape. */
const NOT_WRITTEN_TYPES = new Set(['base64', 'address', 'location', 'anyType', 'complexvalue']);

/** Whether the org refuses a record that leaves the field empty. */
function isRequired(facts: ApexFieldFacts | undefined): boolean {
  return (
    facts !== undefined &&
    facts.nillable === false &&
    facts.defaultedOnCreate !== true &&
    facts.createable !== false
  );
}

/** Whether a field names a user, a queue or a group: who owns a record, who it is assigned to. */
function namesAUser(field: string, facts: ApexFieldFacts | undefined): boolean {
  const to = facts?.referenceTo ?? [];
  return to.includes('User') || to.includes('Group') || field === 'OwnerId';
}

/** The master record type: what an object without record types holds. */
const MASTER_RECORD_TYPE = /^012000000000000/;

/** What a value becomes in the class: an expression, nothing, or a reason it is left out. */
type Written =
  | { expr: string; after?: RehearsedRow; text?: true }
  | { skip: true }
  | { leftOut: ApexLeftOutWhy; required: boolean };

/**
 * The Apex test class of the rows, or why none: no row, more than
 * {@link APEX_TEST_CLASS_MAX_ROWS}, or a required field naming a record of
 * the org the class does not create.
 */
export function apexTestClassOf(input: ApexTestClassInput): ApexTestClass {
  const { rows, className } = input;
  if (rows.length === 0) {
    return {
      ok: false,
      code: 'APEX_NOTHING_TO_CREATE',
      message:
        'The clone of this record creates no record: the record was not read, or every record ' +
        'was held back. Check the Record ID and that you can see it. No class was written.',
    };
  }
  if (rows.length > APEX_TEST_CLASS_MAX_ROWS) {
    return {
      ok: false,
      code: 'APEX_TOO_MANY_RECORDS',
      message:
        `The record and what the clone takes with it make ${rows.length} records, past the ` +
        `${APEX_TEST_CLASS_MAX_ROWS} a test class holds. Choose the depth Direct only, or a ` +
        'custom depth of 1, and set a smaller number of records per object. No class was written.',
    };
  }

  const byId = new Map(rows.map((row) => [row.placeholderId.slice(0, 15), row]));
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
      base = `${name.charAt(0).toLowerCase()}${name.slice(1)}`;
      if ([...bases.values()].includes(base)) base = `${base}${bases.size + 1}x`;
      bases.set(row.objectApiName, base);
    }
    const n = (counts.get(row.objectApiName) ?? 0) + 1;
    counts.set(row.objectApiName, n);
    varOf.set(row.seq, `${base}${n}`);
  }

  const written = (objectApiName: string, field: string, value: unknown): Written => {
    if (value === null || value === undefined || field === 'Id' || field === 'attributes') {
      return { skip: true };
    }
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
      // A package's is named apart from the org's own of its name, which the
      // describe's map by DeveloperName does not tell.
      if (!recordType || recordType.namespacePrefix) {
        return { leftOut: 'recordType', required: false };
      }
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
        return isRequired(f) && (f?.referenceTo ?? []).includes('User')
          ? { expr: 'UserInfo.getUserId()' }
          : { leftOut: 'user', required: false };
      }
      return { leftOut: 'orgRecord', required: isRequired(f) };
    }
    if (NOT_WRITTEN_TYPES.has(type)) return { leftOut: 'notWritten', required: false };
    if (type === 'textarea') {
      const max = f?.length && f.length > 0 ? f.length : APEX_TEXT_LITERAL.length;
      return { expr: apexString(APEX_TEXT_LITERAL.slice(0, max)), text: true };
    }
    if (type === 'boolean' || typeof value === 'boolean') {
      return { expr: value === true || value === 'true' ? 'true' : 'false' };
    }
    if (['int', 'long', 'double', 'currency', 'percent'].includes(type)) {
      const expr = apexNumber(value, type);
      return expr ? { expr } : { leftOut: 'notWritten', required: false };
    }
    if (type === 'date' || type === 'datetime' || type === 'time') {
      const expr = apexDateOrTime(value, type);
      return expr ? { expr } : { leftOut: 'notWritten', required: false };
    }
    if (typeof value === 'number') {
      const expr = apexNumber(value, 'double');
      return expr ? { expr } : { leftOut: 'notWritten', required: false };
    }
    if (typeof value === 'string') return { expr: apexString(value) };
    return { leftOut: 'notWritten', required: false };
  };

  const leftOut = new Map<string, ApexLeftOut>();
  const leave = (objectApiName: string, field: string, why: ApexLeftOutWhy): void => {
    const key = `${objectApiName}.${field}.${why}`;
    const kept = leftOut.get(key);
    if (kept) kept.records++;
    else leftOut.set(key, { objectApiName, field, records: 1, why });
  };
  const required = new Set<string>();
  const texts = new Set<string>();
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
      const out = written(row.objectApiName, field, value);
      if ('skip' in out) continue;
      if ('leftOut' in out) {
        if (out.required) required.add(`${row.objectApiName}.${field}`);
        leave(row.objectApiName, field, out.leftOut);
        continue;
      }
      if (out.text) texts.add(`${row.objectApiName}.${field}`);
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
    const row = rowOf(update.recordId);
    if (!row) {
      for (const field of Object.keys(update.fields)) {
        leave(update.objectApiName, field, 'orgRecordUpdate');
      }
      continue;
    }
    for (const [field, value] of Object.entries(update.fields)) {
      const out = written(row.objectApiName, field, value);
      if ('skip' in out) continue;
      if ('leftOut' in out) {
        leave(row.objectApiName, field, out.leftOut);
        continue;
      }
      if (out.text) texts.add(`${row.objectApiName}.${field}`);
      setLater(row, field, out.expr);
    }
  }
  if (required.size > 0) {
    const fields = [...required].sort();
    return {
      ok: false,
      code: 'APEX_REQUIRED_RECORD',
      message:
        `${fields.join(', ')} must name a record, and the one ${fields.length === 1 ? 'it names' : 'they name'} ` +
        'is not created by the class: the org already holds it, and a test does not see the ' +
        "org's records. Start from that record instead, or choose the depth Deep. No class was " +
        'written.',
    };
  }

  // Inserts: the rows in order, those of one object together until one names
  // a record of the group, which must exist first.
  const groups: RehearsedRow[][] = [];
  for (const row of rows) {
    const group = groups[groups.length - 1];
    const named = namesOf.get(row.seq) ?? new Set<number>();
    const namesTheGroup = group?.some((member) => named.has(member.seq)) === true;
    if (group && group[0].objectApiName === row.objectApiName && !namesTheGroup) group.push(row);
    else groups.push([row]);
  }
  const body: string[] = [];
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
    ...headerOf(input, objects, left, [...texts].sort(), keysOf(rows, factsOf)),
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
    updates: later.size,
  };
}

/** Per object, the field a flow test finds its records by: a unique one, else its name or subject. */
function keysOf(
  rows: readonly RehearsedRow[],
  factsOf: (objectApiName: string, field: string) => ApexFieldFacts | undefined,
): string[] {
  const keys = new Map<string, string>();
  for (const row of rows) {
    if (keys.has(row.objectApiName)) continue;
    const set = Object.keys(row.fields).filter((field) => {
      const value = row.fields[field];
      const type = factsOf(row.objectApiName, field)?.type ?? '';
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
  orgRecordUpdate: 'an update of a record the org already holds',
};

/** The comment at the top of the class: what it creates, how to find it, what it leaves out. */
function headerOf(
  input: ApexTestClassInput,
  objects: ReadonlyArray<{ objectApiName: string; records: number }>,
  leftOut: readonly ApexLeftOut[],
  texts: readonly string[],
  keys: readonly string[],
): string[] {
  const lines = [
    '// Test data made by SandForge from one record of an org, anonymized: every personal field',
    "// is rewritten, every text area holds a fixed text. A test sees none of the org's records:",
    '// this class creates its own in @TestSetup, and every test method of the class reads them.',
    '//',
    `// Creates: ${objects.map((o) => `${o.records} ${o.objectApiName}`).join(', ')}.`,
  ];
  if (keys.length > 0) lines.push(`// Find them by: ${keys.join(', ')}.`);
  if (leftOut.length > 0) {
    lines.push('// Left out:');
    for (const left of leftOut) {
      lines.push(
        `//   ${left.objectApiName}.${left.field} (${left.records} record(s)): ${WHY_WORDS[left.why]}.`,
      );
    }
  }
  if (texts.length > 0) lines.push(`// Fixed text in place of: ${texts.join(', ')}.`);
  lines.push(
    '// One-line texts keep what was read, the personal data found in them replaced: read them',
    '// before you commit the class.',
    '//',
    '// Check it in the org, nothing saved, from the project that holds it:',
    `//   ${apexCheckLine(input.className, '<alias>')}`,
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
